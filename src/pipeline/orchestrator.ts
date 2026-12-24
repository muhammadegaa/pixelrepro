/**
 * End-to-End DepositProof Pipeline Orchestrator (src/pipeline/orchestrator.ts)
 *
 * Stage 0: Privacy metadata & audio scrub + ephemeral workspace
 * Stage 1: Clear frame extraction & deterministic blur/exposure gating
 * Stage 2: Lighting-invariant, shift-tolerant cross-video area matching
 * Stage 3: NVIDIA Nemotron 3.5 Super VL side-by-side comparison (Nebius Token Factory)
 * Stage 4: Independent adversarial disprove second check (Nebius Token Factory)
 * Cleanup: Guaranteed deletion of temporary scrubbed videos & frames in `finally`
 */

import path from "node:path";
import { compareMatchedPairs } from "./compare.ts";
import { extractClearFrames } from "./frames.ts";
import { matchAreasAcrossVideos } from "./match.ts";
import { DEFAULT_NEMOTRON_MODEL_ID, fileToDataUrl, NebiusClient } from "./nebius-client.ts";
import { cleanupRunDir, createEphemeralRunDir, scrubVideoPair } from "./privacy.ts";
import {
  EVIDENCE_DISCLAIMER,
  type ComparisonReport,
  type FinalFinding,
  type FindingLabel,
} from "./types.ts";
import { verifyFindingsAdversarially } from "./verify.ts";

export interface PipelineOptions {
  offlineStagesOnly?: boolean;
  includeInlineFrames?: boolean;
  includeNativeVideo?: boolean;
  sampleFps?: number;
  maxKeyframes?: number;
  maxComparePairs?: number;
  nebiusClient?: NebiusClient;
}

/**
 * Priority order when rolling multiple verified findings up to a single room-level verdict
 * for benchmark evaluation:
 *   new > cleaning > already_there > cant_tell > no_change
 */
export function aggregateOverallLabel(
  findings: FinalFinding[],
  stage3Fallback: FindingLabel,
): FindingLabel {
  if (findings.length === 0) return stage3Fallback;
  const labels = new Set(findings.map((f) => f.label));
  if (labels.has("new")) return "new";
  if (labels.has("cleaning")) return "cleaning";
  if (labels.has("already_there")) return "already_there";
  if (labels.has("cant_tell")) return "cant_tell";
  return "no_change";
}

export async function runDepositProofPipeline(
  moveInVideoPath: string,
  moveOutVideoPath: string,
  options: PipelineOptions = {},
): Promise<ComparisonReport> {
  const runDir = createEphemeralRunDir();
  const offlineOnly = Boolean(options.offlineStagesOnly);
  let auditRef: ComparisonReport["privacyAudit"] | null = null;

  try {
    // Stage 0 — Privacy scrub (GPS/location/device tags + audio stripped)
    const { cleanMoveInPath, cleanMoveOutPath, moveInProbe, moveOutProbe, privacyAudit } =
      await scrubVideoPair(moveInVideoPath, moveOutVideoPath, runDir);
    auditRef = privacyAudit;

    // Stage 1 — Clear frame selection & blur/exposure gating
    const framesDir = path.join(runDir, "frames");
    const [moveInQuality, moveOutQuality] = await Promise.all([
      extractClearFrames(cleanMoveInPath, moveInProbe.durationSec, framesDir, "in", {
        sampleFps: options.sampleFps ?? 2,
        maxKeyframes: options.maxKeyframes,
      }),
      extractClearFrames(cleanMoveOutPath, moveOutProbe.durationSec, framesDir, "out", {
        sampleFps: options.sampleFps ?? 2,
        maxKeyframes: options.maxKeyframes,
      }),
    ]);

    // Stage 2 — Cross-video area matching
    const matchedPairs = matchAreasAcrossVideos(
      moveInQuality.selectedFrames,
      moveOutQuality.selectedFrames,
    );
    const bestMatchScore = matchedPairs[0]?.combinedMatchScore ?? 0;

    // Deterministic pre-VLM quality & overlap gate
    let localGateOutcome: "pass" | "blur" | "exposure" | "unmatched" = "pass";
    let localGateReason = "Both clips passed sharpness, exposure, and cross-video area matching.";

    if (moveInQuality.status === "unusable_blur" || moveOutQuality.status === "unusable_blur") {
      localGateOutcome = "blur";
      localGateReason =
        moveOutQuality.status === "unusable_blur" ? moveOutQuality.reason : moveInQuality.reason;
    } else if (
      moveInQuality.status === "unusable_exposure" ||
      moveOutQuality.status === "unusable_exposure" ||
      moveInQuality.status === "unusable_empty" ||
      moveOutQuality.status === "unusable_empty"
    ) {
      localGateOutcome = "exposure";
      localGateReason =
        moveOutQuality.status !== "ok" ? moveOutQuality.reason : moveInQuality.reason;
    } else if (matchedPairs.length === 0 || matchedPairs.every((p) => p.overlapStatus === "unmatched_area")) {
      localGateOutcome = "unmatched";
      localGateReason = `No overlapping room view matched between move-in and move-out (best structural score=${bestMatchScore.toFixed(3)}).`;
    }

    const { selectedFrames: _inFrames, ...moveInQualityMeta } = moveInQuality;
    const { selectedFrames: _outFrames, ...moveOutQualityMeta } = moveOutQuality;
    const publicPairs = matchedPairs.map(
      ({ moveInImagePath: _a, moveOutImagePath: _b, ...rest }) => rest,
    );

    const baseReport: ComparisonReport = {
      schemaVersion: "1.0.0",
      disclaimer: EVIDENCE_DISCLAIMER,
      generatedAt: new Date().toISOString(),
      model: {
        provider: "nebius-token-factory",
        modelId: options.nebiusClient?.modelId ?? DEFAULT_NEMOTRON_MODEL_ID,
        mode: offlineOnly ? "offline_stages_only" : "full_pipeline",
        passesExecuted: 0,
        apiCallsMade: 0,
      },
      privacyAudit,
      localPrecheck: {
        moveInQuality: moveInQualityMeta,
        moveOutQuality: moveOutQualityMeta,
        bestMatchScore,
        localGateOutcome,
        localGateReason,
      },
      overallLabel: null,
      matchedPairs: publicPairs,
      findings: [],
    };

    // Short-circuit deterministically when footage is unreadable or non-overlapping:
    // Prevents any VLM from hallucinating new damage on blurry/dark/different-wall video!
    const includeInlineFrames = Boolean(options.includeInlineFrames);
    const pairById = new Map(matchedPairs.map((p) => [p.pairId, p]));

    if (localGateOutcome !== "pass") {
      const topPair = matchedPairs[0];
      baseReport.overallLabel = "cant_tell";
      baseReport.findings = [
        {
          findingId: "f_local_gate",
          pairId: topPair?.pairId ?? "pair_none",
          label: "cant_tell",
          initialLabel: "cant_tell",
          wasDowngradedBySkeptic: false,
          area: "whole clip",
          summary: `Cannot reliably compare footage: ${localGateReason}`,
          moveInEvidence: moveInQuality.reason,
          moveOutEvidence: moveOutQuality.reason,
          skepticNote: "Blocked deterministically before model comparison to prevent false accusations.",
          moveInTimestampSec: topPair?.moveInTimestampSec ?? 0,
          moveOutTimestampSec: topPair?.moveOutTimestampSec ?? 0,
          ...(includeInlineFrames && topPair
            ? {
                moveInImageRef: fileToDataUrl(topPair.moveInImagePath, "image/jpeg"),
                moveOutImageRef: fileToDataUrl(topPair.moveOutImagePath, "image/jpeg"),
              }
            : {}),
          confidence: "high",
          renterReview: { status: "pending", note: "" },
        },
      ];
      return baseReport;
    }

    // In offline-stages-only mode (before NEBIUS_API_KEY arrives), stop cleanly here.
    // NEVER invent or mock model output.
    if (offlineOnly) {
      return baseReport;
    }

    // Stages 3 & 4 — Live Nebius Token Factory calls to NVIDIA Nemotron 3.5 Super VL
    const client = options.nebiusClient ?? new NebiusClient();
    baseReport.model.modelId = client.modelId;

    const stage3 = await compareMatchedPairs(
      client,
      matchedPairs,
      options.maxComparePairs ?? 6,
      options.includeNativeVideo ? { cleanMoveInPath, cleanMoveOutPath } : undefined,
    );
    const stage4 = await verifyFindingsAdversarially(client, stage3.candidates, matchedPairs);

    const verifyMap = new Map(stage4.verifications.map((v) => [v.findingId, v]));
    const finalFindings: FinalFinding[] = stage3.candidates.map((cand) => {
      const v = verifyMap.get(cand.findingId);
      const finalLabel = v?.finalLabel ?? cand.label;
      const pair = pairById.get(cand.pairId) ?? matchedPairs[0];
      return {
        findingId: cand.findingId,
        pairId: cand.pairId,
        label: finalLabel,
        initialLabel: cand.label,
        wasDowngradedBySkeptic: finalLabel !== cand.label,
        area: cand.area,
        summary: cand.summary,
        moveInEvidence: cand.moveInEvidence,
        moveOutEvidence: cand.moveOutEvidence,
        skepticNote: v?.skepticReasoning ?? "Verified.",
        moveInTimestampSec: cand.moveInTimestampSec,
        moveOutTimestampSec: cand.moveOutTimestampSec,
        ...(includeInlineFrames && pair
          ? {
              moveInImageRef: fileToDataUrl(pair.moveInImagePath, "image/jpeg"),
              moveOutImageRef: fileToDataUrl(pair.moveOutImagePath, "image/jpeg"),
            }
          : {}),
        confidence: v?.confidence ?? cand.confidence,
        renterReview: { status: "pending", note: "" },
      };
    });

    baseReport.model.passesExecuted = stage4.apiCalls > 0 ? 2 : 1;
    baseReport.model.apiCallsMade = stage3.apiCalls + stage4.apiCalls;
    baseReport.findings = finalFindings;
    baseReport.overallLabel = aggregateOverallLabel(finalFindings, stage3.overallLabel);

    return baseReport;
  } finally {
    const deleted = cleanupRunDir(runDir);
    if (auditRef) {
      auditRef.uploadsDeleted = deleted;
    }
    if (!deleted) {
      console.error(`Warning: failed to remove ephemeral run dir ${runDir}`);
    }
  }
}
