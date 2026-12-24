/**
 * Single Plain-Prompt Baseline Runner (src/pipeline/baseline.ts)
 *
 * Used in Step 4 to benchmark our multi-stage DepositProof pipeline against ONE plain prompt
 * sent to the exact same NVIDIA Nemotron 3.5 Super VL model on Nebius Token Factory
 * (no sharpness/exposure gating, no cross-video area matching, no adversarial disprove pass).
 */

import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { extractJsonObject, fileToDataUrl, NebiusClient, type ChatMessage } from "./nebius-client.ts";
import { cleanupRunDir, createEphemeralRunDir, scrubVideoPair } from "./privacy.ts";
import { EVIDENCE_DISCLAIMER, FINDING_LABELS, type ComparisonReport, type FindingLabel } from "./types.ts";

const execFileAsync = promisify(execFile);

const PLAIN_BASELINE_PROMPT = `Compare the move-in room image and the move-out room image.
Return JSON with:
{
  "overallLabel": "no_change" | "new" | "already_there" | "cleaning" | "cant_tell",
  "summary": "brief description of what changed"
}`;

async function extractMidFrame(videoPath: string, durationSec: number, outJpeg: string): Promise<number> {
  const ts = Number((Math.max(0.1, durationSec * 0.5)).toFixed(2));
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-ss",
    ts.toFixed(3),
    "-i",
    videoPath,
    "-frames:v",
    "1",
    "-q:v",
    "3",
    outJpeg,
  ]);
  return ts;
}

export async function runPlainPromptBaseline(
  moveInVideoPath: string,
  moveOutVideoPath: string,
  nebiusClient?: NebiusClient,
): Promise<ComparisonReport> {
  const runDir = createEphemeralRunDir("depositproof-base-");
  const client = nebiusClient ?? new NebiusClient();

  try {
    const { cleanMoveInPath, cleanMoveOutPath, moveInProbe, moveOutProbe, privacyAudit } =
      await scrubVideoPair(moveInVideoPath, moveOutVideoPath, runDir);

    const inJpg = path.join(runDir, "mid_in.jpg");
    const outJpg = path.join(runDir, "mid_out.jpg");
    const [tsIn, tsOut] = await Promise.all([
      extractMidFrame(cleanMoveInPath, moveInProbe.durationSec, inJpg),
      extractMidFrame(cleanMoveOutPath, moveOutProbe.durationSec, outJpg),
    ]);

    const messages: ChatMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: PLAIN_BASELINE_PROMPT },
          { type: "text", text: "Move-in image:" },
          { type: "image_url", image_url: { url: fileToDataUrl(inJpg, "image/jpeg") } },
          { type: "text", text: "Move-out image:" },
          { type: "image_url", image_url: { url: fileToDataUrl(outJpg, "image/jpeg") } },
        ],
      },
    ];

    const res = await client.chatCompletion(messages, { temperature: 0.0, maxTokens: 500 });
    const parsed = extractJsonObject<{ overallLabel?: string; summary?: string }>(res.content);
    const rawLabel = String(parsed.overallLabel ?? "cant_tell").trim().toLowerCase();
    const overallLabel: FindingLabel = (FINDING_LABELS as readonly string[]).includes(rawLabel)
      ? (rawLabel as FindingLabel)
      : "cant_tell";

    privacyAudit.uploadsDeleted = true;

    return {
      schemaVersion: "1.0.0",
      disclaimer: EVIDENCE_DISCLAIMER,
      generatedAt: new Date().toISOString(),
      model: {
        provider: "nebius-token-factory",
        modelId: client.modelId,
        mode: "plain_baseline",
        passesExecuted: 1,
        apiCallsMade: 1,
      },
      privacyAudit,
      localPrecheck: {
        moveInQuality: {
          durationSec: moveInProbe.durationSec,
          sampledFrameCount: 1,
          passingFrameCount: 1,
          status: "ok",
          reason: "Plain baseline skips quality gating.",
          medianSharpness: 0,
          medianMeanLuma: 0,
          medianDarkClipRatio: 0,
          medianBrightClipRatio: 0,
        },
        moveOutQuality: {
          durationSec: moveOutProbe.durationSec,
          sampledFrameCount: 1,
          passingFrameCount: 1,
          status: "ok",
          reason: "Plain baseline skips quality gating.",
          medianSharpness: 0,
          medianMeanLuma: 0,
          medianDarkClipRatio: 0,
          medianBrightClipRatio: 0,
        },
        bestMatchScore: 0,
        localGateOutcome: "pass",
        localGateReason: "Plain baseline skips area matching.",
      },
      overallLabel,
      matchedPairs: [
        {
          pairId: "baseline_mid",
          moveInTimestampSec: tsIn,
          moveOutTimestampSec: tsOut,
          edgeCosineSim: 0,
          lumaZncc: 0,
          combinedMatchScore: 0,
          shiftXFrac: 0,
          shiftYFrac: 0,
          overlapStatus: "matched",
        },
      ],
      findings: [
        {
          findingId: "base_1",
          pairId: "baseline_mid",
          label: overallLabel,
          initialLabel: overallLabel,
          wasDowngradedBySkeptic: false,
          area: "room",
          summary: String(parsed.summary ?? "Plain prompt baseline output."),
          moveInEvidence: "Mid-clip frame",
          moveOutEvidence: "Mid-clip frame",
          skepticNote: "None (plain baseline does not run disprove pass).",
          moveInTimestampSec: tsIn,
          moveOutTimestampSec: tsOut,
          confidence: "medium",
          renterReview: { status: "pending", note: "" },
        },
      ],
    };
  } finally {
    cleanupRunDir(runDir);
  }
}
