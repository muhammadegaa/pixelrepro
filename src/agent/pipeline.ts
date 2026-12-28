/**
 * PixelRepro 5-Stage Agentic Pipeline (src/agent/pipeline.ts)
 *
 * Stage 0: Raw video normalization & audio/GPS scrub (ffmpeg)
 * Stage 1: Native video understanding via NVIDIA Nemotron 3.5 Super VL (`video_url`)
 * Stage 2: Live Chromium DOM grounding (real selectors, headings, login-wall detection)
 * Stage 3: Video + Live DOM + Source synthesis -> status + root cause + Playwright test + minimal patch
 * Stage 4: Live Chromium execution + NVIDIA Nemotron 3.5 Lightning triage + self-healing loop (max 2 heals)
 * Stage 5: Automated patch verification (RED on broken -> GREEN on patched)
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  addUsage,
  emptyUsage,
  fileToDataUrl,
  NebiusClient,
  type ChatMessage,
} from "../nebius/client.ts";
import {
  REPRO_STATUSES,
  type DomGroundTruth,
  type ExecutionOutcome,
  type MinimalPatch,
  type PatchVerificationResult,
  type ReproReport,
  type ReproStatus,
  type SelfHealAttempt,
  type VideoObservation,
} from "../types.ts";
import { cleanupTempWorkDir, createTempWorkDir, normalizeBugVideo } from "../video/normalize.ts";

const execFileAsync = promisify(execFile);
const RUNNER_PATH = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../browser/runner.py");

export function resolvePythonBin(): string {
  if (process.env.PYTHON_BIN && fs.existsSync(process.env.PYTHON_BIN)) return process.env.PYTHON_BIN;
  for (const candidate of ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return "python3";
}

export interface ProgressEvent {
  stage: "normalize" | "dom_inspect" | "video_synthesis" | "chromium_exec" | "triage" | "self_heal" | "patch_verify" | "done";
  message: string;
  detail?: string;
}

export interface PipelineInput {
  videoPath: string;
  targetUrl: string;
  sourcePath?: string; // Single source file OR multi-file repository directory
  entryRelPath?: string; // Relative entry HTML when sourcePath is a directory (default "index.html")
  artifactsDir?: string; // Optional persistent directory to save RED/GREEN replay MP4 videos
  maxSelfHeals?: number;
  userHint?: string; // Optional human steering hint (e.g., demo credentials or suspected UI defect)
  signal?: AbortSignal;
  nebiusClient?: NebiusClient;
  onProgress?: (event: ProgressEvent) => void;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    const err = new Error("Run cancelled by user.");
    err.name = "AbortError";
    throw err;
  }
}

const SOURCE_EXTENSIONS = new Set([".html", ".htm", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".css", ".json"]);
const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "__pycache__"]);

export function collectRepoSources(sourcePath?: string): {
  files: { relPath: string; content: string }[];
  isDirectory: boolean;
  formattedBundle: string;
} {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    return { files: [], isDirectory: false, formattedBundle: "" };
  }
  const stat = fs.statSync(sourcePath);
  if (!stat.isDirectory()) {
    const content = fs.readFileSync(sourcePath, "utf8");
    const relPath = path.basename(sourcePath);
    return {
      files: [{ relPath, content }],
      isDirectory: false,
      formattedBundle: `\n--- FILE: ${relPath} ---\n${content}`,
    };
  }

  const files: { relPath: string; content: string }[] = [];
  let totalChars = 0;
  const MAX_CHARS = 180_000;

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= 30 || totalChars >= MAX_CHARS) return;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!SOURCE_EXTENSIONS.has(ext)) continue;
        const abs = path.join(dir, entry.name);
        const content = fs.readFileSync(abs, "utf8");
        if (content.length > 40_000) continue;
        const relPath = path.relative(sourcePath!, abs).split(path.sep).join("/");
        files.push({ relPath, content });
        totalChars += content.length;
      }
    }
  }
  walk(sourcePath);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));

  const formattedBundle = files.map((f) => `\n--- FILE: ${f.relPath} ---\n${f.content}`).join("\n");
  return { files, isDirectory: true, formattedBundle };
}

const VIDEO_WATCH_SYSTEM_PROMPT = `You are a visual QA observer watching a raw screen recording (.mp4) of a user interacting with a web app.
There is NO browser extension, NO console log, and NO text bug description — ONLY the video pixels.

Watch carefully from start to finish:
1. List the exact user actions in chronological order (clicks, typing, dropdown changes, scrolling, failed clicks).
2. Extract EVERY exact text string the user typed or selected on screen.
3. Describe objectively whether a real bug visibly occurred (wrong math/total, missing item after save, unclickable/covered button, broken layout, wrong error) OR whether the workflow completed cleanly with NO visible bug.
4. Note whether the video starts inside an authenticated/private dashboard or behind a logged-in session.

Return ONLY valid JSON:
{
  "observedSteps": ["step 1", "step 2"],
  "typedInputs": ["exact text 1"],
  "visualSymptom": "objective description of what happened visually at the end of the recording",
  "appearsToShowBug": true | false,
  "appearsAuthenticatedInVideo": true | false,
  "confidence": "low" | "medium" | "high"
}`;

const SYNTHESIS_SYSTEM_PROMPT = `You are PixelRepro, an expert QA & frontend debugging engineer powered by NVIDIA Nemotron 3.5 Super VL.
You receive:
- A raw screen recording (.mp4 via video_url) of a user interacting with a web app (zero browser extension, zero console logs)
- Live DOM ground-truth snapshot from opening the target URL in headless Chromium
- Application source code (if provided)

Watch the raw video carefully from start to finish AND cross-reference every UI interaction against the Live DOM and source code:
FIRST decide the honest status:
- "needs_credentials": The live target URL is gated behind a login/password screen (looksLikeLoginWall=true), whereas the video shows an already-logged-in screen or private data that cannot be accessed without credentials. NEVER invent fake credentials or fake tests when gated by login!
- "no_bug_observed": The video shows a normal, working user flow with NO real defect, AND the live app/source matches normal expected behavior for the actions performed in the video. NEVER invent a fake bug!
- "bug_reproducible": A genuine visual, functional, state, sorting, calculation, persistence, or layout/overlay bug occurred during the exact user flow shown in the video and is reproducible on the live target URL.

If status is "bug_reproducible":
1. Write a clean, self-contained Python Playwright reproduction script (playwright.sync_api.sync_playwright) that:
   - Reads target URL from sys.argv[1]
   - Launches headless Chromium with viewport 1024x640
   - Replays the EXACT user flow shown in the video using ONLY selectors grounded in the Live DOM snapshot / source code
   - NEVER uses force=True on clicks (if an overlay covers a button, normal .click(timeout=2500) SHOULD fail!)
   - NEVER uses invalid Playwright pseudo-selectors like ":hidden" with wait_for_selector (use locator(...).wait_for(state="hidden", timeout=3000) instead)
   - Asserts the EXPECTED CORRECT behavior clearly with descriptive AssertionError messages so the script exits NON-ZERO on the broken app and exits 0 once fixed
   - Closes browser cleanly inside try/finally
2. If source code is provided, propose a MINIMAL exact search-and-replace patch that fixes the root cause cleanly. The "search" string MUST appear VERBATIM in the source code (including exact whitespace/indentation).

Return ONLY valid JSON:
{
  "status": "bug_reproducible" | "no_bug_observed" | "needs_credentials",
  "statusReason": "1-2 sentences explaining the status decision",
  "observedSteps": ["step 1", "step 2"],
  "bugSummary": "plain-English summary (empty string if no bug / needs credentials)",
  "rootCause": "exact code-level root cause (empty string if no bug / needs credentials)",
  "playwrightScript": "complete Python script string (empty string if not bug_reproducible)",
  "proposedPatch": {
    "fileName": "source filename",
    "search": "exact verbatim snippet from source code",
    "replace": "minimal fixed replacement snippet",
    "explanation": "why this fixes the root cause"
  } | null
}`;

const TRIAGE_SYSTEM_PROMPT = `You are a fast Playwright test execution triager (NVIDIA Nemotron 3.5 Lightning).
Given a bug summary, the generated Playwright script, and its real headless Chromium execution output (exitCode, stdout, stderr), classify the execution outcome strictly into ONE verdict:

- "real_bug_reproduced": Exit code is non-zero AND the failure directly demonstrates the actual application bug (e.g., an AssertionError showing wrong UI text/total/missing row, OR a real click timeout specifically because an overlay/element intercepted pointer events on the target submit/action button!).
- "test_error_needs_heal": Exit code is non-zero due to a mistake in the TEST SCRIPT itself — NOT the app bug (e.g., Python SyntaxError/NameError/AttributeError, invalid CSS/Playwright selector like ":hidden", timeout waiting for a setup element/button before reaching the bug, wrong selector ID, missing import).
- "test_passed_no_bug": Exit code is 0 (the test passed on the broken app, meaning the test failed to assert/catch the bug!).

Return ONLY valid JSON:
{
  "verdict": "real_bug_reproduced" | "test_error_needs_heal" | "test_passed_no_bug",
  "reason": "1 concise sentence explaining why",
  "fixHint": "if not real_bug_reproduced, the exact 1-sentence fix needed in the Playwright script"
}`;

const HEAL_SYSTEM_PROMPT = `You are repairing a Python Playwright bug-reproduction test script that failed to cleanly isolate the target bug in live Chromium.
Fix ONLY the Playwright test script error (e.g., wrong selector, Playwright API quirk like waiting for hidden state, missing wait, weak assertion) using the exact traceback and live DOM selectors provided.
Remember:
- Read target URL from sys.argv[1]
- Viewport 1024x640, headless=True, clean try/finally browser close
- NEVER use force=True when clicking target buttons
- Use locator(...).wait_for(state="hidden", timeout=3000) instead of ":hidden" pseudo-selectors
- Assert EXPECTED CORRECT behavior so the test FAILS on broken app and PASSES on fixed app.

Return ONLY valid JSON:
{
  "playwrightScript": "complete repaired Python Playwright script",
  "repairSummary": "1 sentence describing what was repaired"
}`;

const DIFF_HEAL_SYSTEM_PROMPT = `You are repairing a Playwright test (and optionally its minimal patch) because the test FAILED on the broken app AND ALSO FAILED after applying your proposed patch.
When a test fails on BOTH the broken and patched apps, either:
1. The test assertion/flow has a bug (for example, it forgot a final step shown in the video such as switching a filter back to "All", or checked the wrong state/selector), OR
2. The proposed patch did not completely fix the root cause (or did not match verbatim).

Inspect the video steps, broken traceback, patched traceback, script, and source code carefully.
Return a repaired Playwright script (and optionally a corrected verbatim search/replace patch) so that:
- On the BROKEN app, the test FAILS cleanly due to the actual bug.
- On the PATCHED app, the test PASSES cleanly (exit code 0).

Return ONLY valid JSON:
{
  "playwrightScript": "complete repaired Python Playwright script",
  "proposedPatch": {
    "fileName": "source filename",
    "search": "exact verbatim snippet from source code",
    "replace": "minimal fixed replacement snippet",
    "explanation": "why this fixes the root cause"
  } | null,
  "repairSummary": "1 sentence describing what caused the patched failure and how it was fixed"
}`;

async function inspectLiveDom(url: string, outDir: string, signal?: AbortSignal): Promise<DomGroundTruth> {
  const { stdout } = await execFileAsync(resolvePythonBin(), [RUNNER_PATH, "inspect", url, outDir], {
    maxBuffer: 16 * 1024 * 1024,
    signal,
  });
  return JSON.parse(stdout) as DomGroundTruth;
}

export async function executePlaywrightScript(
  scriptPath: string,
  targetUrl: string,
  timeoutSec = 25,
  replayMp4Out?: string,
  signal?: AbortSignal,
): Promise<ExecutionOutcome> {
  const args = [RUNNER_PATH, "execute", scriptPath, targetUrl, String(timeoutSec)];
  if (replayMp4Out) args.push(replayMp4Out);
  const { stdout } = await execFileAsync(resolvePythonBin(), args, {
    maxBuffer: 16 * 1024 * 1024,
    signal,
  });
  return JSON.parse(stdout) as ExecutionOutcome;
}

export async function verifyPatchRedToGreen(
  sourcePath: string,
  patch: MinimalPatch,
  scriptPath: string,
  workDir: string,
  timeoutSec = 25,
  entryRelPath = "",
  replayMp4Out?: string,
  signal?: AbortSignal,
): Promise<PatchVerificationResult> {
  fs.mkdirSync(workDir, { recursive: true });
  const patchJsonPath = path.join(workDir, "patch.json");
  fs.writeFileSync(patchJsonPath, JSON.stringify(patch, null, 2), "utf8");
  const args = [
    RUNNER_PATH,
    "patch-verify",
    sourcePath,
    patchJsonPath,
    scriptPath,
    workDir,
    entryRelPath,
    String(timeoutSec),
  ];
  if (replayMp4Out) args.push(replayMp4Out);
  const { stdout } = await execFileAsync(resolvePythonBin(), args, {
    maxBuffer: 16 * 1024 * 1024,
    signal,
  });
  return JSON.parse(stdout) as PatchVerificationResult;
}

function normalizeStatus(raw: string | undefined): ReproStatus {
  const cleaned = String(raw ?? "").trim().toLowerCase();
  if ((REPRO_STATUSES as readonly string[]).includes(cleaned)) {
    return cleaned as ReproStatus;
  }
  return "bug_reproducible";
}

export async function runPixelReproPipeline(input: PipelineInput): Promise<ReproReport> {
  const t0 = Date.now();
  const runDir = createTempWorkDir("pixelrepro-run-");
  const client = input.nebiusClient ?? new NebiusClient();
  const maxSelfHeals = input.maxSelfHeals ?? 2;

  let apiCalls = 0;
  let totalUsage = emptyUsage();

  const emit = (stage: ProgressEvent["stage"], message: string, detail?: string) => {
    input.onProgress?.({ stage, message, detail });
  };

  try {
    throwIfAborted(input.signal);
    emit("normalize", "Scrubbing audio/GPS metadata and inspecting live target DOM in headless Chromium...");
    // Stage 0 + Stage 2 in parallel: normalize raw screen video AND inspect live target DOM
    const [videoInfo, dom] = await Promise.all([
      normalizeBugVideo(input.videoPath, runDir),
      inspectLiveDom(input.targetUrl, path.join(runDir, "dom"), input.signal),
    ]);
    throwIfAborted(input.signal);

    const { originalPath: _orig, normalizedPath, finalFramePath, ...publicVideoInfo } = videoInfo;
    const { initialScreenshotPath: _initShot, ...publicDom } = dom;

    const repoSources = collectRepoSources(input.sourcePath);
    const sourceBundle = repoSources.formattedBundle;
    const entryRelPath = input.entryRelPath ?? (repoSources.isDirectory ? "index.html" : "");
    const userHint = input.userHint?.trim() || "";

    emit(
      "video_synthesis",
      `NVIDIA Nemotron 3.5 Super VL watching raw video (${(videoInfo.sizeBytes / 1024).toFixed(0)} KB) + crisp final frame + ${repoSources.files.length} source file(s)${userHint ? " + human steering hint" : ""}...`,
      `DOM "${dom.title || "Untitled"}" · ${dom.interactiveElements.length} interactive elements · loginWall=${dom.looksLikeLoginWall} · video=${videoInfo.width}x${videoInfo.height} (${videoInfo.durationSec}s)`,
    );

    const buildSynthParts = (includeFinalImage: boolean): ChatMessage["content"] => {
      const parts: ChatMessage["content"] = [
        {
          type: "text",
          text: [
            `Watch this raw screen recording (.mp4) carefully and cross-reference EVERY exact user interaction and UI detail (including small counters, footers, badges, totals, and checkboxes) against the Live DOM ground truth and repository source code below.`,
            `When proposing a patch in a multi-file repo, set "fileName" to the EXACT relative file path from the "--- FILE: <path> ---" header.`,
            userHint
              ? `\n--- HUMAN STEERING HINT ---\n${userHint}\nUse this human guidance when reproducing the video (including provided test credentials or specific UI detail to inspect), while still returning honest statuses if no defect exists.`
              : "",
            ``,
            `--- LIVE DOM GROUND TRUTH (${dom.url}) ---`,
            JSON.stringify(publicDom, null, 2),
            sourceBundle ? `\n--- APPLICATION REPOSITORY SOURCE (${repoSources.files.length} file(s)) ---${sourceBundle}` : "",
          ].join("\n"),
        },
        {
          type: "video_url",
          video_url: { url: fileToDataUrl(normalizedPath, "video/mp4") },
        },
      ];
      if (includeFinalImage && finalFramePath && fs.existsSync(finalFramePath)) {
        parts.push({
          type: "text",
          text: "Full-resolution PNG snapshot of the FINAL frame at the end of the recording (inspect small text, counters, checkboxes, and totals closely against the code):",
        });
        parts.push({
          type: "image_url",
          image_url: { url: fileToDataUrl(finalFramePath, "image/png") },
        });
      }
      parts.push({ type: "text", text: "Return strict JSON only." });
      return parts;
    };

    type SynthPayload = {
      status?: string;
      statusReason?: string;
      observedSteps?: string[];
      bugSummary?: string;
      rootCause?: string;
      playwrightScript?: string;
      proposedPatch?: MinimalPatch | null;
    };

    let synthRes;
    try {
      synthRes = await client.chatCompletionJson<SynthPayload>(
        [
          { role: "system", content: SYNTHESIS_SYSTEM_PROMPT },
          { role: "user", content: buildSynthParts(true) },
        ],
        {
          model: client.vlModelId,
          temperature: 0.0,
          maxTokens: 8192,
          signal: input.signal,
        },
      );
    } catch (err) {
      if (input.signal?.aborted) throw err;
      // If an endpoint rejects mixed video_url + image_url in one prompt, gracefully retry video_url only
      if (finalFramePath && /400|image|video|multimodal/i.test(err instanceof Error ? err.message : String(err))) {
        synthRes = await client.chatCompletionJson<SynthPayload>(
          [
            { role: "system", content: SYNTHESIS_SYSTEM_PROMPT },
            { role: "user", content: buildSynthParts(false) },
          ],
          {
            model: client.vlModelId,
            temperature: 0.0,
            maxTokens: 8192,
            signal: input.signal,
          },
        );
      } else {
        throw err;
      }
    }
    throwIfAborted(input.signal);
    apiCalls += synthRes.apiCalls;
    totalUsage = addUsage(totalUsage, synthRes.totalUsage);

    const status = normalizeStatus(synthRes.parsed.status);
    let playwrightScript = String(synthRes.parsed.playwrightScript ?? "").trim();
    const bugSummary = String(synthRes.parsed.bugSummary ?? "").trim();
    const rootCause = String(synthRes.parsed.rootCause ?? "").trim();
    const observedSteps = synthRes.parsed.observedSteps ?? [];
    let proposedPatch = synthRes.parsed.proposedPatch ?? null;
    const videoObs: VideoObservation = {
      observedSteps,
      typedInputs: [],
      visualSymptom: bugSummary || String(synthRes.parsed.statusReason ?? ""),
      appearsToShowBug: status === "bug_reproducible",
      appearsAuthenticatedInVideo: status === "needs_credentials",
      confidence: "high",
    };

    // Deterministic safety guard: if live page is clearly a login wall while video showed logged-in screen
    const finalStatus: ReproStatus =
      dom.looksLikeLoginWall && status === "bug_reproducible" && !playwrightScript.includes("password") && !userHint
        ? "needs_credentials"
        : status;

    const selfHealHistory: SelfHealAttempt[] = [];
    let reproductionVerifiedOnBroken = false;
    let selfHealSavedCase = false;
    let patchVerification: PatchVerificationResult | undefined;

    let brokenReplayVideoPath: string | undefined;
    let fixedReplayVideoPath: string | undefined;
    if (input.artifactsDir) {
      fs.mkdirSync(input.artifactsDir, { recursive: true });
    }

    if (finalStatus === "bug_reproducible" && playwrightScript) {
      const scriptPath = path.join(runDir, "repro_test.py");
      const brokenReplayTarget = input.artifactsDir ? path.join(input.artifactsDir, "repro_broken.mp4") : undefined;
      const fixedReplayTarget = input.artifactsDir ? path.join(input.artifactsDir, "repro_fixed.mp4") : undefined;

      for (let attempt = 1; attempt <= maxSelfHeals + 1; attempt++) {
        throwIfAborted(input.signal);
        emit(
          "chromium_exec",
          `Running Playwright reproduction test in live Chromium (attempt ${attempt})...`,
          `model=${client.vlModelId} · ${synthRes.totalUsage.totalTokens.toLocaleString()} tok · target=${dom.url}`,
        );
        fs.writeFileSync(scriptPath, playwrightScript, "utf8");
        const execOutcome = await executePlaywrightScript(scriptPath, input.targetUrl, 25, brokenReplayTarget, input.signal);
        throwIfAborted(input.signal);
        if (execOutcome.replayVideoPath) brokenReplayVideoPath = execOutcome.replayVideoPath;

        // Fast execution triage via NVIDIA Nemotron 3.5 Lightning (falls back to Super VL if needed)
        const triageModel = client.fastModelId || client.vlModelId;
        const stderrTail = (execOutcome.stderr || "").trim().split("\n").slice(-2).join(" | ");
        emit(
          "triage",
          `Triaging Chromium execution (rc=${execOutcome.exitCode}, ${execOutcome.durationMs}ms) via Nemotron 3.5 Lightning...`,
          stderrTail || execOutcome.stdout.trim() || "Process exited cleanly",
        );
        const triageRes = await client.chatCompletionJson<{
          verdict?: "real_bug_reproduced" | "test_error_needs_heal" | "test_passed_no_bug";
          reason?: string;
          fixHint?: string;
        }>(
          [
            { role: "system", content: TRIAGE_SYSTEM_PROMPT },
            {
              role: "user",
              content: [
                `BUG SUMMARY: ${bugSummary}`,
                `ROOT CAUSE: ${rootCause}`,
                `EXECUTION RESULT: exitCode=${execOutcome.exitCode}, timedOut=${execOutcome.timedOut}, durationMs=${execOutcome.durationMs}`,
                `STDOUT:\n${execOutcome.stdout || "(empty)"}`,
                `STDERR:\n${execOutcome.stderr || "(empty)"}`,
                `PLAYWRIGHT SCRIPT:\n${playwrightScript}`,
                `Return strict JSON only.`,
              ].join("\n\n"),
            },
          ],
          {
            model: triageModel,
            temperature: 0.0,
            maxTokens: 2048,
            signal: input.signal,
          },
        );
        throwIfAborted(input.signal);
        apiCalls += triageRes.apiCalls;
        totalUsage = addUsage(totalUsage, triageRes.totalUsage);

        const verdict =
          execOutcome.exitCode === 0
            ? "test_passed_no_bug"
            : triageRes.parsed.verdict === "real_bug_reproduced"
              ? "real_bug_reproduced"
              : "test_error_needs_heal";

        const attemptRecord: SelfHealAttempt = {
          attempt,
          execution: execOutcome,
          triageVerdict: verdict,
          triageModel,
          triageReason: String(triageRes.parsed.reason ?? "Triaged execution output."),
          healed: false,
        };
        selfHealHistory.push(attemptRecord);

        if (verdict === "real_bug_reproduced") {
          reproductionVerifiedOnBroken = true;
          if (attempt > 1) selfHealSavedCase = true;
          break;
        }

        // Self-heal broken selector / API error / weak assertion if budget remains
        if (attempt <= maxSelfHeals) {
          emit(
            "self_heal",
            `Self-healing test script (${verdict}): ${attemptRecord.triageReason}`,
            triageRes.parsed.fixHint || undefined,
          );
          const healRes = await client.chatCompletionJson<{
            playwrightScript?: string;
            repairSummary?: string;
          }>(
            [
              { role: "system", content: HEAL_SYSTEM_PROMPT },
              {
                role: "user",
                content: [
                  `BUG SUMMARY: ${bugSummary}`,
                  `ROOT CAUSE: ${rootCause}`,
                  `TRIAGE VERDICT: ${verdict} — ${attemptRecord.triageReason}`,
                  `FIX HINT: ${triageRes.parsed.fixHint ?? ""}`,
                  `PREVIOUS EXECUTION STDERR:\n${execOutcome.stderr || "(empty)"}`,
                  `PREVIOUS SCRIPT:\n${playwrightScript}`,
                  `LIVE DOM ELEMENTS:\n${JSON.stringify(publicDom.interactiveElements, null, 2)}`,
                  sourceBundle ? `REPOSITORY SOURCE:${sourceBundle}` : "",
                  `Return strict JSON only.`,
                ].join("\n\n"),
              },
            ],
            {
              model: client.vlModelId,
              temperature: 0.0,
              maxTokens: 8192,
              signal: input.signal,
            },
          );
          throwIfAborted(input.signal);
          apiCalls += healRes.apiCalls;
          totalUsage = addUsage(totalUsage, healRes.totalUsage);
          if (healRes.parsed.playwrightScript?.trim()) {
            playwrightScript = healRes.parsed.playwrightScript.trim();
            attemptRecord.healed = true;
          } else {
            break;
          }
        }
      }

      // Stage 5: Automated Differential Patch Verification (RED on broken -> GREEN on patched)
      // If the test fails on BOTH broken and our own patched copy, trigger 1 differential self-heal!
      if (reproductionVerifiedOnBroken && input.sourcePath && proposedPatch?.search) {
        throwIfAborted(input.signal);
        emit(
          "patch_verify",
          `Applying minimal patch to ${proposedPatch.fileName} and verifying RED → GREEN in Chromium...`,
          `file=${proposedPatch.fileName} · isolated repo copy`,
        );
        fs.writeFileSync(scriptPath, playwrightScript, "utf8");
        patchVerification = await verifyPatchRedToGreen(
          input.sourcePath,
          proposedPatch,
          scriptPath,
          path.join(runDir, "patched_1"),
          25,
          entryRelPath,
          fixedReplayTarget,
          input.signal,
        );
        throwIfAborted(input.signal);
        if (patchVerification.fixedRun?.replayVideoPath) {
          fixedReplayVideoPath = patchVerification.fixedRun.replayVideoPath;
        }

        if (!patchVerification.verifiedRedToGreen) {
          emit("self_heal", "Test failed on patched app too — running differential RED → GREEN self-heal...");
          const diffHealRes = await client.chatCompletionJson<{
            playwrightScript?: string;
            proposedPatch?: MinimalPatch | null;
            repairSummary?: string;
          }>(
            [
              { role: "system", content: DIFF_HEAL_SYSTEM_PROMPT },
              {
                role: "user",
                content: [
                  `OBSERVED VIDEO STEPS:\n${observedSteps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
                  `BUG SUMMARY: ${bugSummary}`,
                  `ROOT CAUSE: ${rootCause}`,
                  `BROKEN APP RUN STDERR:\n${selfHealHistory[selfHealHistory.length - 1]?.execution.stderr ?? ""}`,
                  `PATCH APPLIED: ${patchVerification.patchApplied} (applyError=${patchVerification.applyError ?? "none"})`,
                  `PATCHED APP RUN STDERR:\n${patchVerification.fixedRun?.stderr ?? ""}`,
                  `CURRENT PLAYWRIGHT SCRIPT:\n${playwrightScript}`,
                  `CURRENT PROPOSED PATCH:\n${JSON.stringify(proposedPatch, null, 2)}`,
                  `REPOSITORY SOURCE:${sourceBundle}`,
                  `Return strict JSON only.`,
                ].join("\n\n"),
              },
            ],
            {
              model: client.vlModelId,
              temperature: 0.0,
              maxTokens: 8192,
              signal: input.signal,
            },
          );
          throwIfAborted(input.signal);
          apiCalls += diffHealRes.apiCalls;
          totalUsage = addUsage(totalUsage, diffHealRes.totalUsage);

          const healedScript = diffHealRes.parsed.playwrightScript?.trim();
          const healedPatch = diffHealRes.parsed.proposedPatch?.search
            ? diffHealRes.parsed.proposedPatch
            : proposedPatch;

          if (healedScript) {
            fs.writeFileSync(scriptPath, healedScript, "utf8");
            const reBroken = await executePlaywrightScript(scriptPath, input.targetUrl, 25, brokenReplayTarget, input.signal);
            throwIfAborted(input.signal);
            const rePatched = await verifyPatchRedToGreen(
              input.sourcePath,
              healedPatch,
              scriptPath,
              path.join(runDir, "patched_2"),
              25,
              entryRelPath,
              fixedReplayTarget,
              input.signal,
            );
            throwIfAborted(input.signal);
            selfHealHistory.push({
              attempt: selfHealHistory.length + 1,
              execution: reBroken,
              triageVerdict: reBroken.exitCode !== 0 && rePatched.verifiedRedToGreen
                ? "real_bug_reproduced"
                : reBroken.exitCode === 0
                  ? "test_passed_no_bug"
                  : "test_error_needs_heal",
              triageModel: client.vlModelId,
              triageReason: `Differential RED->GREEN heal: ${diffHealRes.parsed.repairSummary ?? "repaired test/patch"}`,
              healed: true,
            });
            if (reBroken.exitCode !== 0 && rePatched.verifiedRedToGreen) {
              playwrightScript = healedScript;
              proposedPatch = healedPatch;
              patchVerification = rePatched;
              reproductionVerifiedOnBroken = true;
              selfHealSavedCase = true;
              if (reBroken.replayVideoPath) brokenReplayVideoPath = reBroken.replayVideoPath;
              if (rePatched.fixedRun?.replayVideoPath) fixedReplayVideoPath = rePatched.fixedRun.replayVideoPath;
            }
          }
        }
      }
    }

    emit("done", `Completed: status=${finalStatus}, repro=${reproductionVerifiedOnBroken}, redToGreen=${Boolean(patchVerification?.verifiedRedToGreen)}`);

    return {
      schemaVersion: "1.0.0",
      generatedAt: new Date().toISOString(),
      mode: "pixelrepro_agent",
      modelsUsed: {
        vlModel: client.vlModelId,
        fastModel: client.fastModelId,
      },
      apiCalls,
      tokenUsage: totalUsage,
      latencyMs: Date.now() - t0,
      status: finalStatus,
      statusReason: String(synthRes.parsed.statusReason ?? "").trim(),
      videoInfo: publicVideoInfo,
      domGroundTruth: publicDom,
      videoObservation: videoObs,
      observedSteps,
      bugSummary,
      rootCause,
      playwrightScript,
      proposedPatch,
      selfHealHistory,
      selfHealSavedCase,
      reproductionVerifiedOnBroken,
      patchVerification,
      artifacts: {
        sourceFilesRead: repoSources.files.map((f) => f.relPath),
        brokenReplayVideoPath,
        fixedReplayVideoPath,
      },
    };
  } finally {
    cleanupTempWorkDir(runDir);
  }
}
