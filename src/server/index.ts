#!/usr/bin/env node
/**
 * PixelRepro Live Web Server (src/server/index.ts)
 *
 * Zero-dependency Node 24 TypeScript HTTP server providing:
 * - Static developer UI (src/web/)
 * - Preset catalog API (GET /api/presets) covering real 11-file TodoMVC OSS bugs + benchmark cases
 * - Live SSE streaming analysis (POST /api/run/preset & POST /api/run/upload) running
 *   NVIDIA Nemotron 3.5 Super VL + Lightning on Nebius Token Factory + live headless Chromium
 * - Safe streaming of raw customer MP4s + generated RED/GREEN Chromium replay MP4s
 * - 1-click HTML / GitHub Issue Markdown / Playwright .py downloads
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  executePlaywrightScript,
  runPixelReproPipeline,
  verifyPatchRedToGreen,
} from "../agent/pipeline.ts";
import { MissingNebiusApiKeyError, NebiusClient } from "../nebius/client.ts";
import { clonePublicGitHubRepo } from "../repo/github.ts";
import { exportGitHubIssueMarkdown, exportHtmlReport } from "../report/export.ts";
import type { MinimalPatch, ReproReport } from "../types.ts";
import {
  cleanupTempWorkDir,
  createTempWorkDir,
  extractReplayEndFramePng,
} from "../video/normalize.ts";
import {
  RunRateLimiter,
  validateEditablePlaywrightScript,
  validatePublicTargetUrl,
} from "./security.ts";

const ROOT = process.cwd();
const WEB_DIR = path.join(ROOT, "src/web");
const RUNS_DIR = path.join(ROOT, "runs");
const FRAMES_CACHE_DIR = path.join(RUNS_DIR, "_frames");
fs.mkdirSync(RUNS_DIR, { recursive: true });
fs.mkdirSync(FRAMES_CACHE_DIR, { recursive: true });

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";

interface PresetCase {
  id: string;
  title: string;
  badge: string;
  category: string;
  repoType: "11-file MIT OSS (tastejs/todomvc)" | "Single-file Web App";
  description: string;
  videoRelPath: string;
  sourceRelPath: string;
  entryRelPath: string;
  expectedStatus: string;
}

const PRESETS: PresetCase[] = [
  {
    id: "oss_01_todomvc_clear_completed",
    title: "TodoMVC: 'Clear completed' deletes active tasks",
    badge: "11-File OSS Repo",
    category: "Multi-File Logic Bug",
    repoType: "11-file MIT OSS (tastejs/todomvc)",
    description: "Real MIT tastejs/todomvc repo (11 files). Clicking 'Clear completed' removes active items instead of completed ones — zero console errors.",
    videoRelPath: "benchmarks/videos/oss/oss_01_todomvc_clear_completed.mp4",
    sourceRelPath: "benchmarks/oss/oss_01_todomvc_clear_completed",
    entryRelPath: "index.html",
    expectedStatus: "bug_reproducible",
  },
  {
    id: "oss_02_todomvc_active_counter",
    title: "TodoMVC: Active items counter never decrements",
    badge: "11-File OSS Repo",
    category: "Multi-File State Bug",
    repoType: "11-file MIT OSS (tastejs/todomvc)",
    description: "Real MIT tastejs/todomvc repo (11 files). Completing a task leaves '2 items left' unchanged in the footer.",
    videoRelPath: "benchmarks/videos/oss/oss_02_todomvc_active_counter.mp4",
    sourceRelPath: "benchmarks/oss/oss_02_todomvc_active_counter",
    entryRelPath: "index.html",
    expectedStatus: "bug_reproducible",
  },
  {
    id: "dev_03_overlay_blocks_submit",
    title: "Harbour Dental: Banner overlaps Confirm button",
    badge: "Sentry-Blind CSS",
    category: "Visual Layout Bug",
    repoType: "Single-file Web App",
    description: "Typing appointment notes shows a yellow banner at z-index: 20 that covers and intercepts clicks on Confirm Booking. Zero JS errors.",
    videoRelPath: "benchmarks/videos/dev/dev_03_overlay_blocks_submit.mp4",
    sourceRelPath: "benchmarks/apps/dev/dev_03_overlay_blocks_submit/broken.html",
    entryRelPath: "",
    expectedStatus: "bug_reproducible",
  },
  {
    id: "dev_01_cart_promo_desync",
    title: "Northwind Store: Promo discount stays stale",
    badge: "Silent Math Bug",
    category: "Checkout State",
    repoType: "Single-file Web App",
    description: "Applying SAVE20 then adding a second item leaves the discount frozen at -£20 instead of recalculating -£30.",
    videoRelPath: "benchmarks/videos/dev/dev_01_cart_promo_desync.mp4",
    sourceRelPath: "benchmarks/apps/dev/dev_01_cart_promo_desync/broken.html",
    entryRelPath: "",
    expectedStatus: "bug_reproducible",
  },
  {
    id: "dev_04_search_pagination_reset",
    title: "TicketDesk: Searching from Page 2 renders empty",
    badge: "Pagination Bug",
    category: "Filter State",
    repoType: "Single-file Web App",
    description: "Navigating to Page 2 then searching 'payment' shows an empty table because currentPage never resets to 1.",
    videoRelPath: "benchmarks/videos/dev/dev_04_search_pagination_reset.mp4",
    sourceRelPath: "benchmarks/apps/dev/dev_04_search_pagination_reset/broken.html",
    entryRelPath: "",
    expectedStatus: "bug_reproducible",
  },
  {
    id: "dev_06_control_login_wall",
    title: "MetricVault: Auth-Gated Login Wall Control",
    badge: "Honest Abstain",
    category: "Login Wall Guard",
    repoType: "Single-file Web App",
    description: "Video shows a logged-in dashboard, but target URL hits a Sign-In wall. Proves PixelRepro abstains cleanly as needs_credentials.",
    videoRelPath: "benchmarks/videos/dev/dev_06_control_login_wall.mp4",
    sourceRelPath: "benchmarks/apps/dev/dev_06_control_login_wall/broken.html",
    entryRelPath: "",
    expectedStatus: "needs_credentials",
  },
  {
    id: "dev_05_control_working_booking",
    title: "Harbour Dental: Clean Working Flow Control",
    badge: "Zero False Bug",
    category: "Clean Control",
    repoType: "Single-file Web App",
    description: "Normal booking flow with zero defect. Proves PixelRepro returns no_bug_observed instead of hallucinating a bug.",
    videoRelPath: "benchmarks/videos/dev/dev_05_control_working_booking.mp4",
    sourceRelPath: "benchmarks/apps/dev/dev_05_control_working_booking/broken.html",
    entryRelPath: "",
    expectedStatus: "no_bug_observed",
  },
];

interface StoredRun {
  runId: string;
  presetId?: string;
  title: string;
  rawVideoPath: string;
  brokenReplayPath?: string;
  fixedReplayPath?: string;
  brokenFramePath?: string;
  fixedFramePath?: string;
  targetUrl?: string;
  sourcePath?: string;
  entryRelPath?: string;
  userHint?: string;
  report: ReproReport;
}

const runStore = new Map<string, StoredRun>();
const rateLimiter = new RunRateLimiter();
const MAX_STORED_DYNAMIC_RUNS = 20;

function getClientIp(req: http.IncomingMessage): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  return req.socket.remoteAddress ?? "unknown";
}

function pruneOldDynamicRuns() {
  const dynamicIds = [...runStore.keys()].filter((id) => !id.startsWith("cached_"));
  while (dynamicIds.length > MAX_STORED_DYNAMIC_RUNS) {
    const oldest = dynamicIds.shift()!;
    runStore.delete(oldest);
    fs.rmSync(path.join(RUNS_DIR, oldest), { recursive: true, force: true });
  }
}

function preloadCachedOssRuns() {
  for (const preset of PRESETS.filter((p) => p.id.startsWith("oss_"))) {
    const candidates = [
      path.join(ROOT, "eval/results/oss", preset.id),
      path.join(ROOT, "benchmarks/demo-cache", preset.id),
    ];
    const dir = candidates.find((d) => fs.existsSync(path.join(d, "report.json")));
    if (!dir) continue;
    const reportPath = path.join(dir, "report.json");
    try {
      const report = JSON.parse(fs.readFileSync(reportPath, "utf8")) as ReproReport;
      if (!report.reproductionVerifiedOnBroken) continue;
      const runId = `cached_${preset.id}`;
      const brokenPath = path.join(dir, "repro_broken.mp4");
      const fixedPath = path.join(dir, "repro_fixed.mp4");
      const sourcePath = path.join(ROOT, preset.sourceRelPath);
      const targetFile = preset.entryRelPath ? path.join(sourcePath, preset.entryRelPath) : sourcePath;
      runStore.set(runId, {
        runId,
        presetId: preset.id,
        title: preset.title,
        rawVideoPath: path.join(ROOT, preset.videoRelPath),
        brokenReplayPath: fs.existsSync(brokenPath) ? brokenPath : undefined,
        fixedReplayPath: fs.existsSync(fixedPath) ? fixedPath : undefined,
        sourcePath,
        entryRelPath: preset.entryRelPath || undefined,
        targetUrl: pathToFileURL(targetFile).href,
        report,
      });
    } catch {
      // Ignore partial cache
    }
  }
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".py": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function streamVideoFile(req: http.IncomingMessage, res: http.ServerResponse, filePath: string) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end("Video not found");
    return;
  }
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d+)-(\d*)/);
    const start = match ? Number(match[1]) : 0;
    const end = match && match[2] ? Math.min(Number(match[2]), fileSize - 1) : fileSize - 1;
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      "Content-Type": "video/mp4",
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      "Content-Length": fileSize,
      "Accept-Ranges": "bytes",
      "Content-Type": "video/mp4",
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error("Request body exceeded 25 MB limit.");
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
}

async function ensureReplayFrame(run: StoredRun, kind: "broken" | "fixed"): Promise<string | undefined> {
  const existing = kind === "broken" ? run.brokenFramePath : run.fixedFramePath;
  if (existing && fs.existsSync(existing)) return existing;
  const videoPath = kind === "broken" ? run.brokenReplayPath : run.fixedReplayPath;
  if (!videoPath || !fs.existsSync(videoPath)) return undefined;
  const outPng = path.join(FRAMES_CACHE_DIR, `${run.runId}_${kind}.png`);
  if (!fs.existsSync(outPng)) {
    const saved = await extractReplayEndFramePng(videoPath, outPng);
    if (!saved) return undefined;
  }
  if (kind === "broken") run.brokenFramePath = outPng;
  else run.fixedFramePath = outPng;
  return outPng;
}

function serializeRunForClient(run: StoredRun) {
  return {
    runId: run.runId,
    presetId: run.presetId,
    title: run.title,
    userHint: run.userHint || "",
    canReverify: {
      test: Boolean(run.targetUrl),
      patch: Boolean(run.sourcePath && fs.existsSync(run.sourcePath)),
    },
    videos: {
      rawUrl: `/api/runs/${run.runId}/video/raw`,
      brokenReplayUrl: run.brokenReplayPath ? `/api/runs/${run.runId}/video/broken` : null,
      fixedReplayUrl: run.fixedReplayPath ? `/api/runs/${run.runId}/video/fixed` : null,
    },
    frames: {
      brokenFrameUrl: run.brokenReplayPath ? `/api/runs/${run.runId}/frame/broken` : null,
      fixedFrameUrl: run.fixedReplayPath ? `/api/runs/${run.runId}/frame/fixed` : null,
    },
    exports: {
      htmlUrl: `/api/runs/${run.runId}/export/html`,
      markdownUrl: `/api/runs/${run.runId}/export/md`,
      scriptUrl: `/api/runs/${run.runId}/export/py`,
    },
    markdown: exportGitHubIssueMarkdown(run.report),
    report: run.report,
  };
}

function initSse(res: http.ServerResponse) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  return (event: string, data: unknown) => {
    if (!res.writableEnded && !res.destroyed) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };
}

function attachAbortController(req: http.IncomingMessage, res: http.ServerResponse): AbortController {
  const controller = new AbortController();
  const abort = () => {
    if (!res.writableEnded && !controller.signal.aborted) {
      controller.abort();
    }
  };
  req.on("aborted", abort);
  res.on("close", abort);
  return controller;
}

async function handlePresetRun(req: http.IncomingMessage, res: http.ServerResponse) {
  const lease = rateLimiter.acquire(getClientIp(req));
  if (!lease.ok) {
    sendJson(res, lease.status, { error: lease.error });
    return;
  }

  let body: { presetId: string; userHint?: string };
  try {
    body = await readJsonBody<{ presetId: string; userHint?: string }>(req);
  } catch (err) {
    lease.release();
    sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid JSON body" });
    return;
  }

  const preset = PRESETS.find((p) => p.id === body.presetId);
  if (!preset) {
    lease.release();
    sendJson(res, 404, { error: "Preset not found" });
    return;
  }

  const sendEvent = initSse(res);
  const controller = attachAbortController(req, res);
  const runId = `run_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const artifactsDir = path.join(RUNS_DIR, runId);
  fs.mkdirSync(artifactsDir, { recursive: true });

  try {
    const client = new NebiusClient();
    sendEvent("progress", {
      stage: "normalize",
      message: "Connecting to Nebius Token Factory (Nemotron 3.5 Super VL + Lightning)...",
    });
    await client.resolveLiveModels(controller.signal);

    const videoPath = path.join(ROOT, preset.videoRelPath);
    const sourcePath = path.join(ROOT, preset.sourceRelPath);
    const targetFile = preset.entryRelPath ? path.join(sourcePath, preset.entryRelPath) : sourcePath;
    const targetUrl = pathToFileURL(targetFile).href;
    const userHint = body.userHint?.trim() || "";

    const report = await runPixelReproPipeline({
      videoPath,
      targetUrl,
      sourcePath,
      entryRelPath: preset.entryRelPath || undefined,
      artifactsDir,
      userHint: userHint || undefined,
      signal: controller.signal,
      nebiusClient: client,
      onProgress: (ev) => sendEvent("progress", ev),
    });

    const stored: StoredRun = {
      runId,
      presetId: preset.id,
      title: preset.title,
      rawVideoPath: videoPath,
      brokenReplayPath: report.artifacts?.brokenReplayVideoPath,
      fixedReplayPath: report.artifacts?.fixedReplayVideoPath,
      sourcePath,
      entryRelPath: preset.entryRelPath || undefined,
      targetUrl,
      userHint: userHint || undefined,
      report,
    };
    runStore.set(runId, stored);
    pruneOldDynamicRuns();
    sendEvent("result", serializeRunForClient(stored));
  } catch (err) {
    if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
      sendEvent("cancelled", { message: "Run stopped by user." });
    } else {
      const msg =
        err instanceof MissingNebiusApiKeyError
          ? "NEBIUS_API_KEY is not configured in .env on the server."
          : err instanceof Error
            ? err.message
            : String(err);
      sendEvent("error", { error: msg });
    }
  } finally {
    lease.release();
    if (!res.writableEnded) res.end();
  }
}

async function handleCustomUploadRun(req: http.IncomingMessage, res: http.ServerResponse) {
  const lease = rateLimiter.acquire(getClientIp(req));
  if (!lease.ok) {
    sendJson(res, lease.status, { error: lease.error });
    return;
  }

  let body: {
    title?: string;
    videoBase64: string;
    videoExt?: string;
    targetUrl?: string;
    githubUrl?: string;
    sourceCode?: string;
    sourceFileName?: string;
    userHint?: string;
  };
  try {
    body = await readJsonBody(req);
  } catch (err) {
    lease.release();
    sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid JSON body" });
    return;
  }

  if (!body.videoBase64) {
    lease.release();
    sendJson(res, 400, { error: "Missing uploaded video payload." });
    return;
  }

  const sendEvent = initSse(res);
  const controller = attachAbortController(req, res);
  const runId = `custom_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const artifactsDir = path.join(RUNS_DIR, runId);
  fs.mkdirSync(artifactsDir, { recursive: true });
  let tempCloneRoot = "";

  try {
    const ext = (body.videoExt || ".mp4").replace(/[^a-z0-9.]/gi, "") || ".mp4";
    const rawVideoPath = path.join(artifactsDir, `uploaded_raw${ext.startsWith(".") ? ext : `.${ext}`}`);
    const base64Clean = body.videoBase64.includes(",") ? body.videoBase64.split(",")[1] : body.videoBase64;
    fs.writeFileSync(rawVideoPath, Buffer.from(base64Clean, "base64"));

    let sourcePath: string | undefined;
    let entryRelPath: string | undefined;
    let targetUrl = body.targetUrl?.trim() ? validatePublicTargetUrl(body.targetUrl) : "";

    if (body.githubUrl?.trim()) {
      sendEvent("progress", { stage: "normalize", message: `Shallow-cloning public GitHub repo ${body.githubUrl.trim()}...` });
      tempCloneRoot = createTempWorkDir("pixelrepro-gh-");
      const cloned = await clonePublicGitHubRepo(body.githubUrl.trim(), tempCloneRoot);
      // Persist cloned repo inside artifactsDir so instant Chromium re-verify works too (auto-pruned with run)
      const persistedRepo = path.join(artifactsDir, "repo");
      fs.cpSync(cloned.repoDir, persistedRepo, { recursive: true });
      sourcePath = persistedRepo;
      entryRelPath = cloned.entryRelPath || undefined;
      if (!targetUrl && cloned.entryRelPath) {
        targetUrl = pathToFileURL(path.join(persistedRepo, cloned.entryRelPath)).href;
      }
    } else if (body.sourceCode?.trim()) {
      const safeName = path.basename(body.sourceFileName || "app.html").replace(/[^a-zA-Z0-9._-]/g, "_") || "app.html";
      sourcePath = path.join(artifactsDir, safeName);
      fs.writeFileSync(sourcePath, body.sourceCode, "utf8");
      if (!targetUrl) targetUrl = pathToFileURL(sourcePath).href;
    }

    if (!targetUrl) {
      throw new Error("Provide a public target URL, a public GitHub repo URL (with index.html), or pasted HTML source.");
    }

    const client = new NebiusClient();
    sendEvent("progress", { stage: "normalize", message: "Connecting to Nebius Token Factory (Nemotron 3.5 Super VL + Lightning)..." });
    await client.resolveLiveModels(controller.signal);

    const userHint = body.userHint?.trim() || "";
    const report = await runPixelReproPipeline({
      videoPath: rawVideoPath,
      targetUrl,
      sourcePath,
      entryRelPath,
      artifactsDir,
      userHint: userHint || undefined,
      signal: controller.signal,
      nebiusClient: client,
      onProgress: (ev) => sendEvent("progress", ev),
    });

    const stored: StoredRun = {
      runId,
      title: body.title?.trim() || "Custom Raw Bug Video",
      rawVideoPath,
      brokenReplayPath: report.artifacts?.brokenReplayVideoPath,
      fixedReplayPath: report.artifacts?.fixedReplayVideoPath,
      sourcePath,
      entryRelPath,
      targetUrl,
      userHint: userHint || undefined,
      report,
    };
    runStore.set(runId, stored);
    pruneOldDynamicRuns();
    sendEvent("result", serializeRunForClient(stored));
  } catch (err) {
    if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
      sendEvent("cancelled", { message: "Run stopped by user." });
    } else {
      sendEvent("error", { error: err instanceof Error ? err.message : String(err) });
    }
  } finally {
    if (tempCloneRoot) cleanupTempWorkDir(tempCloneRoot);
    lease.release();
    if (!res.writableEnded) res.end();
  }
}

async function handleReverifyRun(req: http.IncomingMessage, res: http.ServerResponse, sourceRunId: string) {
  const baseRun = runStore.get(sourceRunId);
  if (!baseRun) {
    sendJson(res, 404, { error: "Run not found." });
    return;
  }
  if (!baseRun.targetUrl) {
    sendJson(res, 400, { error: "This run does not have a live target URL available for re-verification." });
    return;
  }

  const lease = rateLimiter.acquire(getClientIp(req));
  if (!lease.ok) {
    sendJson(res, lease.status, { error: lease.error });
    return;
  }

  let body: { playwrightScript?: string; proposedPatch?: MinimalPatch | null };
  try {
    body = await readJsonBody(req, 2 * 1024 * 1024);
  } catch (err) {
    lease.release();
    sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid JSON body" });
    return;
  }

  const runId = `reverify_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const artifactsDir = path.join(RUNS_DIR, runId);
  fs.mkdirSync(artifactsDir, { recursive: true });
  const t0 = Date.now();

  try {
    const rawScript = body.playwrightScript !== undefined ? body.playwrightScript : baseRun.report.playwrightScript;
    const playwrightScript = validateEditablePlaywrightScript(rawScript);
    const proposedPatch: MinimalPatch | null =
      body.proposedPatch !== undefined ? body.proposedPatch : (baseRun.report.proposedPatch ?? null);

    const scriptPath = path.join(artifactsDir, "repro_test.py");
    fs.writeFileSync(scriptPath, playwrightScript, "utf8");

    const brokenReplayTarget = path.join(artifactsDir, "repro_broken.mp4");
    const fixedReplayTarget = path.join(artifactsDir, "repro_fixed.mp4");

    const brokenExec = await executePlaywrightScript(scriptPath, baseRun.targetUrl, 25, brokenReplayTarget);
    const reproductionVerifiedOnBroken = brokenExec.exitCode !== 0 && !brokenExec.timedOut;

    let patchVerification = baseRun.report.patchVerification;
    let fixedReplayPath: string | undefined;

    if (proposedPatch?.search && baseRun.sourcePath && fs.existsSync(baseRun.sourcePath)) {
      patchVerification = await verifyPatchRedToGreen(
        baseRun.sourcePath,
        proposedPatch,
        scriptPath,
        path.join(artifactsDir, "patched_reverify"),
        25,
        baseRun.entryRelPath ?? "",
        fixedReplayTarget,
      );
      fixedReplayPath = patchVerification.fixedRun?.replayVideoPath;
      // Ensure verifiedRedToGreen only holds when broken actually failed AND patched passed
      if (!reproductionVerifiedOnBroken) {
        patchVerification = { ...patchVerification, verifiedRedToGreen: false };
      }
    } else {
      patchVerification = undefined;
    }

    const updatedHistory = [
      ...(baseRun.report.selfHealHistory || []),
      {
        attempt: (baseRun.report.selfHealHistory?.length ?? 0) + 1,
        execution: brokenExec,
        triageVerdict: (
          brokenExec.exitCode === 0
            ? "test_passed_no_bug"
            : reproductionVerifiedOnBroken
              ? "real_bug_reproduced"
              : "test_error_needs_heal"
        ) as "real_bug_reproduced" | "test_error_needs_heal" | "test_passed_no_bug",
        triageModel: "human-in-the-loop (0 LLM calls)",
        triageReason:
          reproductionVerifiedOnBroken && patchVerification?.verifiedRedToGreen
            ? "Human-edited test & patch verified RED → GREEN directly in headless Chromium."
            : reproductionVerifiedOnBroken
              ? patchVerification?.applyError
                ? `RED reproduced, but patch could not apply: ${patchVerification.applyError}`
                : patchVerification && !patchVerification.verifiedRedToGreen
                  ? "RED reproduced on broken app, but test still failed after applying patch."
                  : "Human-edited Playwright test reproduced RED failure in Chromium."
              : "Edited Playwright test exited 0 (passed) on the broken app — add or tighten an assertion to catch the bug.",
        healed: true,
      },
    ];

    const updatedReport: ReproReport = {
      ...baseRun.report,
      generatedAt: new Date().toISOString(),
      status: "bug_reproducible",
      latencyMs: Date.now() - t0,
      playwrightScript,
      proposedPatch,
      selfHealHistory: updatedHistory,
      reproductionVerifiedOnBroken,
      patchVerification,
      artifacts: {
        sourceFilesRead: baseRun.report.artifacts?.sourceFilesRead ?? [],
        brokenReplayVideoPath: brokenExec.replayVideoPath,
        fixedReplayVideoPath: fixedReplayPath,
      },
    };

    const stored: StoredRun = {
      runId,
      presetId: baseRun.presetId,
      title: baseRun.title,
      rawVideoPath: baseRun.rawVideoPath,
      brokenReplayPath: brokenExec.replayVideoPath,
      fixedReplayPath,
      sourcePath: baseRun.sourcePath,
      entryRelPath: baseRun.entryRelPath,
      targetUrl: baseRun.targetUrl,
      userHint: baseRun.userHint,
      report: updatedReport,
    };
    runStore.set(runId, stored);
    pruneOldDynamicRuns();
    sendJson(res, 200, serializeRunForClient(stored));
  } catch (err) {
    fs.rmSync(artifactsDir, { recursive: true, force: true });
    sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
  } finally {
    lease.release();
  }
}

preloadCachedOssRuns();

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const pathname = urlObj.pathname;

  try {
    if (req.method === "GET" && pathname === "/api/health") {
      return sendJson(res, 200, { ok: true, cachedRuns: runStore.size, presets: PRESETS.length });
    }

    if (req.method === "GET" && pathname === "/api/presets") {
      const enriched = PRESETS.map((p) => {
        const cachedId = `cached_${p.id}`;
        return {
          ...p,
          rawVideoUrl: `/api/presets/${p.id}/video`,
          cachedRunId: runStore.has(cachedId) ? cachedId : null,
        };
      });
      return sendJson(res, 200, { presets: enriched });
    }

    const presetVidMatch = pathname.match(/^\/api\/presets\/([a-zA-Z0-9_-]+)\/video$/);
    if (req.method === "GET" && presetVidMatch) {
      const preset = PRESETS.find((p) => p.id === presetVidMatch[1]);
      if (!preset) {
        res.writeHead(404);
        return res.end("Preset video not found");
      }
      return streamVideoFile(req, res, path.join(ROOT, preset.videoRelPath));
    }

    const runGetMatch = pathname.match(/^\/api\/runs\/([a-zA-Z0-9_-]+)$/);
    if (req.method === "GET" && runGetMatch) {
      const stored = runStore.get(runGetMatch[1]);
      if (!stored) return sendJson(res, 404, { error: "Run not found" });
      return sendJson(res, 200, serializeRunForClient(stored));
    }

    const runVidMatch = pathname.match(/^\/api\/runs\/([a-zA-Z0-9_-]+)\/video\/(raw|broken|fixed)$/);
    if (req.method === "GET" && runVidMatch) {
      const stored = runStore.get(runVidMatch[1]);
      if (!stored) {
        res.writeHead(404);
        return res.end("Run not found");
      }
      const kind = runVidMatch[2];
      const target =
        kind === "raw"
          ? stored.rawVideoPath
          : kind === "broken"
            ? stored.brokenReplayPath
            : stored.fixedReplayPath;
      if (!target) {
        res.writeHead(404);
        return res.end("Replay video not available");
      }
      return streamVideoFile(req, res, target);
    }

    const runFrameMatch = pathname.match(/^\/api\/runs\/([a-zA-Z0-9_-]+)\/frame\/(broken|fixed)$/);
    if (req.method === "GET" && runFrameMatch) {
      const stored = runStore.get(runFrameMatch[1]);
      if (!stored) {
        res.writeHead(404);
        return res.end("Run not found");
      }
      const framePath = await ensureReplayFrame(stored, runFrameMatch[2] as "broken" | "fixed");
      if (!framePath || !fs.existsSync(framePath)) {
        res.writeHead(404);
        return res.end("Final frame not available");
      }
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=3600",
      });
      return fs.createReadStream(framePath).pipe(res);
    }

    const runReverifyMatch = pathname.match(/^\/api\/runs\/([a-zA-Z0-9_-]+)\/reverify$/);
    if (req.method === "POST" && runReverifyMatch) {
      return await handleReverifyRun(req, res, runReverifyMatch[1]);
    }

    const runExportMatch = pathname.match(/^\/api\/runs\/([a-zA-Z0-9_-]+)\/export\/(html|md|py)$/);
    if (req.method === "GET" && runExportMatch) {
      const stored = runStore.get(runExportMatch[1]);
      if (!stored) return sendJson(res, 404, { error: "Run not found" });
      const fmt = runExportMatch[2];
      if (fmt === "html") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Disposition": `attachment; filename="pixelrepro-${stored.runId}.html"`,
        });
        return res.end(exportHtmlReport(stored.report));
      }
      if (fmt === "md") {
        res.writeHead(200, {
          "Content-Type": "text/markdown; charset=utf-8",
          "Content-Disposition": `attachment; filename="pixelrepro-${stored.runId}.md"`,
        });
        return res.end(exportGitHubIssueMarkdown(stored.report));
      }
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="repro_${stored.runId}.py"`,
      });
      return res.end(stored.report.playwrightScript || "# No script generated for this status.\n");
    }

    if (req.method === "POST" && pathname === "/api/run/preset") {
      return await handlePresetRun(req, res);
    }

    if (req.method === "POST" && pathname === "/api/run/upload") {
      return await handleCustomUploadRun(req, res);
    }

    // Serve static frontend assets from src/web/
    const relStatic = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const absStatic = path.resolve(WEB_DIR, relStatic);
    if (!absStatic.startsWith(WEB_DIR) || !fs.existsSync(absStatic) || fs.statSync(absStatic).isDirectory()) {
      res.writeHead(404);
      return res.end("Not found");
    }
    const ext = path.extname(absStatic).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
    fs.createReadStream(absStatic).pipe(res);
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`PixelRepro live web app listening at http://${HOST}:${PORT}`);
  console.log(`Loaded ${PRESETS.length} real bug presets (${runStore.size} cached OSS replays ready).`);
});
