/**
 * Fair Strong Single-Shot Baseline (src/agent/baseline.ts)
 *
 * Uses the EXACT SAME NVIDIA Nemotron 3.5 Super VL model, exact same normalized raw `video_url`,
 * exact same source code, and full clear status/Playwright/patch instructions — in ONE shot,
 * WITHOUT Stage 2 live DOM grounding and WITHOUT Stage 4 live Chromium execution & self-healing.
 */

import fs from "node:fs";
import path from "node:path";
import { fileToDataUrl, NebiusClient, type ChatMessage } from "../nebius/client.ts";
import { REPRO_STATUSES, type MinimalPatch, type ReproReport, type ReproStatus } from "../types.ts";
import { cleanupTempWorkDir, createTempWorkDir, normalizeBugVideo } from "../video/normalize.ts";

const FAIR_BASELINE_PROMPT = `You are a senior QA & frontend engineer.
You are given a raw screen recording (.mp4) of a user interacting with a web app, plus the app's source code.

First classify the recording honestly:
- "needs_credentials": The video shows an authenticated/logged-in view, while the app entry page requires login credentials that aren't provided.
- "no_bug_observed": The video shows a working workflow with no real visual or functional bug.
- "bug_reproducible": A real bug is shown in the video.

If "bug_reproducible":
1. List observed user steps, bug summary, and exact code root cause.
2. Write a standalone Python Playwright script (playwright.sync_api.sync_playwright) reading target URL from sys.argv[1], headless Chromium 1024x640, no force=True on clicks, asserting expected correct behavior so it fails on the broken app and passes once fixed, closing browser in try/finally.
3. Propose a minimal exact search-and-replace patch against the source code.

Return ONLY valid JSON:
{
  "status": "bug_reproducible" | "no_bug_observed" | "needs_credentials",
  "statusReason": "1-2 sentence explanation",
  "observedSteps": ["step 1"],
  "bugSummary": "brief description",
  "rootCause": "exact root cause",
  "playwrightScript": "complete Python Playwright script or empty string",
  "proposedPatch": {
    "fileName": "filename",
    "search": "verbatim snippet",
    "replace": "fixed snippet",
    "explanation": "why this fixes it"
  } | null
}`;

export async function runSingleShotBaseline(input: {
  videoPath: string;
  sourcePath?: string;
  nebiusClient?: NebiusClient;
}): Promise<ReproReport> {
  const t0 = Date.now();
  const runDir = createTempWorkDir("pixelrepro-base-");
  const client = input.nebiusClient ?? new NebiusClient();

  try {
    const videoInfo = await normalizeBugVideo(input.videoPath, runDir);
    const { originalPath: _o, normalizedPath, ...publicVideoInfo } = videoInfo;
    const sourceCode = input.sourcePath ? fs.readFileSync(input.sourcePath, "utf8") : "";
    const sourceName = input.sourcePath ? path.basename(input.sourcePath) : "";

    const messages: ChatMessage[] = [
      { role: "system", content: FAIR_BASELINE_PROMPT },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: sourceCode
              ? `Watch the raw screen recording and inspect the source file (${sourceName}) below:\n\n${sourceCode}`
              : "Watch the raw screen recording below:",
          },
          {
            type: "video_url",
            video_url: { url: fileToDataUrl(normalizedPath, "video/mp4") },
          },
          { type: "text", text: "Return strict JSON only." },
        ],
      },
    ];

    const res = await client.chatCompletionJson<{
      status?: string;
      statusReason?: string;
      observedSteps?: string[];
      bugSummary?: string;
      rootCause?: string;
      playwrightScript?: string;
      proposedPatch?: MinimalPatch | null;
    }>(messages, {
      model: client.vlModelId,
      temperature: 0.0,
      maxTokens: 8192,
    });

    const rawStatus = String(res.parsed.status ?? "bug_reproducible").trim().toLowerCase();
    const status: ReproStatus = (REPRO_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as ReproStatus)
      : "bug_reproducible";

    return {
      schemaVersion: "1.0.0",
      generatedAt: new Date().toISOString(),
      mode: "single_shot_baseline",
      modelsUsed: { vlModel: client.vlModelId },
      apiCalls: res.apiCalls,
      tokenUsage: res.totalUsage,
      latencyMs: Date.now() - t0,
      status,
      statusReason: String(res.parsed.statusReason ?? "").trim(),
      videoInfo: publicVideoInfo,
      observedSteps: res.parsed.observedSteps ?? [],
      bugSummary: String(res.parsed.bugSummary ?? "").trim(),
      rootCause: String(res.parsed.rootCause ?? "").trim(),
      playwrightScript: String(res.parsed.playwrightScript ?? "").trim(),
      proposedPatch: res.parsed.proposedPatch ?? null,
      selfHealHistory: [],
      selfHealSavedCase: false,
      reproductionVerifiedOnBroken: false,
    };
  } finally {
    cleanupTempWorkDir(runDir);
  }
}
