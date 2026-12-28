import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { scoreEvalResults, type BenchmarkManifest, type EvalResultFile } from "../../eval/score.ts";
import { collectRepoSources, executePlaywrightScript, resolvePythonBin } from "../../src/agent/pipeline.ts";
import { extractJsonObject, MissingNebiusApiKeyError, NebiusClient } from "../../src/nebius/client.ts";
import { parseGitHubRepoUrl } from "../../src/repo/github.ts";
import { RunRateLimiter, validateEditablePlaywrightScript, validatePublicTargetUrl } from "../../src/server/security.ts";
import { exportGitHubIssueMarkdown, exportHtmlReport } from "../../src/report/export.ts";
import type { ReproReport } from "../../src/types.ts";
import {
  cleanupTempWorkDir,
  createTempWorkDir,
  extractReplayEndFramePng,
  normalizeBugVideo,
} from "../../src/video/normalize.ts";

const ROOT = process.cwd();
const MANIFEST_PATH = path.join(ROOT, "benchmarks/manifest.json");
const LOCK_PATH = path.join(ROOT, "benchmarks/heldout.lock.json");
const RUNNER_PATH = path.join(ROOT, "src/browser/runner.py");

function sha256(p: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

test("12-case benchmark manifest and blind heldout SHA-256 lock are intact", () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as BenchmarkManifest;
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8")) as {
    caseCount: number;
    bundleSha256: string;
    files: Record<string, string>;
  };
  assert.equal(manifest.cases.length, 12);
  assert.equal(manifest.cases.filter((c) => c.split === "dev").length, 6);
  assert.equal(manifest.cases.filter((c) => c.split === "heldout").length, 6);
  assert.equal(lock.caseCount, 6);

  for (const [rel, hash] of Object.entries(lock.files)) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Missing locked file: ${rel}`);
    assert.equal(sha256(abs), hash, `Heldout file tampered: ${rel}`);
  }
});

test("video normalizer strips audio/metadata, extracts crisp final PNG frame, and deletes temp dir", async () => {
  const tmp = createTempWorkDir("pr-norm-test-");
  try {
    const srcMp4 = path.join(ROOT, "benchmarks/videos/dev/dev_01_cart_promo_desync.mp4");
    const info = await normalizeBugVideo(srcMp4, tmp);
    assert.equal(info.audioStripped, true);
    assert.equal(info.metadataStripped, true);
    assert.ok(info.sizeBytes > 1000);
    assert.ok(info.width <= 1280 && info.height <= 720);
    assert.ok(info.finalFramePath && fs.existsSync(info.finalFramePath) && fs.statSync(info.finalFramePath).size > 1000);
  } finally {
    assert.equal(cleanupTempWorkDir(tmp), true);
  }
});

test("parseGitHubRepoUrl parses valid repos & /tree subpaths and blocks unsafe URLs", () => {
  assert.deepEqual(parseGitHubRepoUrl("https://github.com/tastejs/todomvc"), {
    owner: "tastejs",
    repo: "todomvc",
    cloneUrl: "https://github.com/tastejs/todomvc.git",
    branch: undefined,
    subpath: undefined,
  });
  assert.deepEqual(parseGitHubRepoUrl("https://github.com/tastejs/todomvc/tree/master/examples/javascript-es5/dist"), {
    owner: "tastejs",
    repo: "todomvc",
    cloneUrl: "https://github.com/tastejs/todomvc.git",
    branch: "master",
    subpath: "examples/javascript-es5/dist",
  });
  assert.throws(() => parseGitHubRepoUrl("file:///etc/passwd"));
  assert.throws(() => parseGitHubRepoUrl("https://evil.com/foo/bar"));
  assert.throws(() => parseGitHubRepoUrl("https://github.com/-bad/repo"));
  assert.throws(() => parseGitHubRepoUrl("https://github.com/a/b/tree/main/../../etc"));
});

test("SSRF URL guard blocks private/localhost/file URLs and rate limiter enforces concurrency + hourly cap", () => {
  assert.equal(validatePublicTargetUrl("https://example.com/checkout"), "https://example.com/checkout");
  assert.throws(() => validatePublicTargetUrl("file:///etc/passwd"));
  assert.throws(() => validatePublicTargetUrl("http://127.0.0.1:3000/"));
  assert.throws(() => validatePublicTargetUrl("http://localhost:8080/"));
  assert.throws(() => validatePublicTargetUrl("http://169.254.169.254/latest/meta-data/"));
  assert.throws(() => validatePublicTargetUrl("http://192.168.1.5/admin"));

  const limiter = new RunRateLimiter({ maxPerWindow: 2, windowMs: 60_000, maxConcurrent: 1 });
  const a = limiter.acquire("1.2.3.4");
  assert.equal(a.ok, true);
  // Concurrent limit blocks second simultaneous run
  const b = limiter.acquire("5.6.7.8");
  assert.equal(b.ok, false);
  if (a.ok) a.release();

  const c = limiter.acquire("1.2.3.4");
  assert.equal(c.ok, true);
  if (c.ok) c.release();

  // Third run from same IP within window blocked by hourly cap
  const d = limiter.acquire("1.2.3.4");
  assert.equal(d.ok, false);
});

test("Playwright DOM inspector detects normal app vs login wall accurately", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pr-dom-"));
  try {
    const appUrl = pathToFileURL(path.join(ROOT, "benchmarks/apps/dev/dev_01_cart_promo_desync/broken.html")).href;
    const appDom = JSON.parse(execFileSync(resolvePythonBin(), [RUNNER_PATH, "inspect", appUrl, tmp], { encoding: "utf8" })) as {
      looksLikeLoginWall: boolean;
      interactiveElements: { testId: string }[];
    };
    assert.equal(appDom.looksLikeLoginWall, false);
    assert.ok(appDom.interactiveElements.some((e) => e.testId === "add-keyboard"));

    const loginUrl = pathToFileURL(path.join(ROOT, "benchmarks/apps/dev/dev_06_control_login_wall/broken.html")).href;
    const loginDom = JSON.parse(execFileSync(resolvePythonBin(), [RUNNER_PATH, "inspect", loginUrl, tmp], { encoding: "utf8" })) as {
      hasPasswordInput: boolean;
      looksLikeLoginWall: boolean;
    };
    assert.equal(loginDom.hasPasswordInput, true);
    assert.equal(loginDom.looksLikeLoginWall, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scorer math enforces reproduction, auto-patch, control abstention, and baseline lift gates", () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as BenchmarkManifest;
  const devCases = manifest.cases.filter((c) => c.split === "dev");

  const baseFixture: EvalResultFile = {
    runType: "unit_test_fixture",
    split: "dev",
    models: { vlModel: "UNIT_TEST" },
    generatedAt: "2026-12-25T00:00:00Z",
    records: devCases.map((c, i) => ({
      caseId: c.id,
      expectedStatus: c.expectedStatus,
      predictedStatus: c.expectedStatus,
      brokenExitCode: c.expectedStatus === "bug_reproducible" ? 1 : null,
      fixedExitCode: c.expectedStatus === "bug_reproducible" ? (i < 2 ? 0 : 1) : null,
      verifiedReproduction: c.expectedStatus === "bug_reproducible" && i < 2,
      autoPatchRedToGreen: c.expectedStatus === "bug_reproducible" && i < 2,
      selfHealAttempts: 0,
      selfHealSavedCase: false,
      apiCalls: 1,
      totalTokens: 1000,
      latencyMs: 5000,
    })),
  };

  const perfectFixture: EvalResultFile = {
    ...baseFixture,
    records: devCases.map((c) => ({
      caseId: c.id,
      expectedStatus: c.expectedStatus,
      predictedStatus: c.expectedStatus,
      brokenExitCode: c.expectedStatus === "bug_reproducible" ? 1 : null,
      fixedExitCode: c.expectedStatus === "bug_reproducible" ? 0 : null,
      verifiedReproduction: c.expectedStatus === "bug_reproducible",
      autoPatchRedToGreen: c.expectedStatus === "bug_reproducible",
      selfHealAttempts: 1,
      selfHealSavedCase: false,
      apiCalls: 3,
      totalTokens: 3000,
      latencyMs: 12000,
    })),
  };

  const bScore = scoreEvalResults(manifest, baseFixture, "dev");
  assert.equal(bScore.allGatesPassed, false);
  const pScore = scoreEvalResults(manifest, perfectFixture, "dev", bScore);
  assert.equal(pScore.allGatesPassed, true);
  assert.equal(pScore.verifiedReproRate, 1);
  assert.equal(pScore.controlAccuracy, 1);
});

test("Nebius client JSON parser, missing-key guard, and XSS-safe HTML/Markdown export", () => {
  assert.deepEqual(extractJsonObject('<think>ok</think>\n```json\n{"status":"no_bug_observed"}\n```'), {
    status: "no_bug_observed",
  });
  const saved = process.env.NEBIUS_API_KEY;
  delete process.env.NEBIUS_API_KEY;
  try {
    assert.throws(() => new NebiusClient({ apiKey: "" }), MissingNebiusApiKeyError);
  } finally {
    if (saved !== undefined) process.env.NEBIUS_API_KEY = saved;
  }

  const sampleReport: ReproReport = {
    schemaVersion: "1.0.0",
    generatedAt: "2026-12-25T00:00:00Z",
    mode: "pixelrepro_agent",
    modelsUsed: { vlModel: "nvidia/Nemotron-3.5-Super-VL", fastModel: "nvidia/Nemotron-3_5-Lightning" },
    apiCalls: 3,
    tokenUsage: { promptTokens: 100, completionTokens: 50, reasoningTokens: 20, videoTokens: 80, totalTokens: 150 },
    latencyMs: 5000,
    status: "bug_reproducible",
    statusReason: "Confirmed",
    videoInfo: { durationSec: 5, width: 1024, height: 640, sizeBytes: 40000, audioStripped: true, metadataStripped: true, transcoded: false },
    observedSteps: ["Click <script>alert(1)</script>"],
    bugSummary: "Discount stale",
    rootCause: "Cached value",
    playwrightScript: "print('ok')",
    proposedPatch: { fileName: "broken.html", search: "old", replace: "new", explanation: "recompute" },
    selfHealHistory: [],
    selfHealSavedCase: false,
    reproductionVerifiedOnBroken: true,
    patchVerification: { patchApplied: true, verifiedRedToGreen: true },
  };

  const html = exportHtmlReport(sampleReport);
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  const md = exportGitHubIssueMarkdown(sampleReport);
  assert.ok(md.includes("RED→GREEN=YES (GREEN)"));
});

test("multi-file repo collector reads all 11 MIT TodoMVC modules and replay wrapper records a valid MP4", async () => {
  const ossDir = path.join(ROOT, "benchmarks/oss/oss_01_todomvc_clear_completed");
  const collected = collectRepoSources(ossDir);
  assert.equal(collected.isDirectory, true);
  assert.ok(collected.files.length >= 10);
  assert.ok(collected.files.some((f) => f.relPath === "controller.js"));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pr-vid-wrap-"));
  try {
    const scriptPath = path.join(tmp, "mini.py");
    const mp4Out = path.join(tmp, "replay.mp4");
    fs.writeFileSync(
      scriptPath,
      [
        "import sys",
        "from playwright.sync_api import sync_playwright",
        "with sync_playwright() as p:",
        "    b = p.chromium.launch(headless=True)",
        "    ctx = b.new_context()",
        "    page = ctx.new_page()",
        "    page.goto(sys.argv[1])",
        "    page.wait_for_timeout(200)",
        "    ctx.close()",
        "    b.close()",
      ].join("\n"),
      "utf8",
    );
    const url = pathToFileURL(path.join(ossDir, "index.html")).href;
    const res = await executePlaywrightScript(scriptPath, url, 25, mp4Out);
    assert.equal(res.exitCode, 0, `Replay wrapper failed: ${res.stderr}`);
    assert.equal(res.replayVideoPath, mp4Out);
    assert.ok(fs.existsSync(mp4Out) && fs.statSync(mp4Out).size > 500);
    const frameOut = path.join(tmp, "replay_end.png");
    const frameSaved = await extractReplayEndFramePng(mp4Out, frameOut);
    assert.equal(frameSaved, frameOut);
    assert.ok(fs.existsSync(frameOut) && fs.statSync(frameOut).size > 500);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("validateEditablePlaywrightScript allows clean Playwright assertions and blocks unsafe system calls", () => {
  const safe = [
    "import sys",
    "from playwright.sync_api import sync_playwright",
    "with sync_playwright() as p:",
    "    browser = p.chromium.launch(headless=True)",
    "    page = browser.new_page()",
    "    page.goto(sys.argv[1])",
    "    assert page.title() != ''",
    "    browser.close()",
  ].join("\n");
  assert.equal(validateEditablePlaywrightScript(safe), safe);
  assert.throws(() => validateEditablePlaywrightScript("import subprocess\nfrom playwright.sync_api import sync_playwright"));
  assert.throws(() => validateEditablePlaywrightScript("import os\nfrom playwright.sync_api import sync_playwright\nos.system('id')"));
  assert.throws(() => validateEditablePlaywrightScript("from playwright.sync_api import sync_playwright\nopen('/etc/passwd')"));
  assert.throws(() => validateEditablePlaywrightScript("print('not playwright')"));
});
