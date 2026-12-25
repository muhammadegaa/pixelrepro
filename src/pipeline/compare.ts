/**
 * Stage 3 — Multimodal Side-by-Side Comparison via NVIDIA Nemotron 3.5 Super VL (src/pipeline/compare.ts)
 *
 * Compares matched sharp move-in and move-out frame pairs and emits structured candidate findings.
 */

import fs from "node:fs";
import {
  extractJsonObject,
  fileToDataUrl,
  type ChatMessage,
  type ContentPart,
  type NebiusClient,
} from "./nebius-client.ts";
import { FINDING_LABELS, type CandidateFinding, type FindingLabel, type MatchedFramePair } from "./types.ts";

const COMPARE_SYSTEM_PROMPT = `You are a careful, factual visual comparison assistant built to protect UK private renters from unfair deposit deductions.
You ONLY report visual evidence — never legal advice, fault rulings, or cost estimates.

Compare the matched MOVE-IN and MOVE-OUT frame pairs from the same room.
Classify the visual evidence strictly into one of five labels:
- "no_change": Same physical condition with NO visible defects, marks, cracks, burns, or gouges. Ignore shadows, warm/cool lighting shifts, brightness differences, or slight camera angle/zoom differences.
- "new": Permanent physical damage clearly visible in MOVE-OUT and clearly ABSENT in MOVE-IN (e.g. wall gouge, chipped paint exposing plaster/wood, cracked/chipped tile, burn/scorch mark, broken fixture).
- "already_there": A physical mark/crack/burn/gouge/hole/dent that is visible in BOTH MOVE-IN and MOVE-OUT (even if lighting or camera angle changed). Always log visible pre-existing defects as "already_there" (NOT "no_change") so the renter has documented proof it was pre-existing, and NEVER label them "new".
- "cleaning": Removable surface dirt, grease splatter, limescale/soap scum, muddy footprints, coffee/liquid spill, or dust buildup present at MOVE-OUT that was absent at MOVE-IN — NOT permanent structural damage.
- "cant_tell": Footage is too blurry, dark, glared, obscured, or shows different/non-overlapping parts of the room so you cannot reliably compare.

When in doubt between "new" and "already_there" or "cant_tell", DO NOT guess "new". Protect the renter against false new-damage claims.

Return ONLY valid JSON matching this exact schema:
{
  "overallLabel": "no_change" | "new" | "already_there" | "cleaning" | "cant_tell",
  "findings": [
    {
      "pairId": "pair_1",
      "label": "no_change" | "new" | "already_there" | "cleaning" | "cant_tell",
      "area": "short surface/location description (e.g. painted wall left of socket)",
      "summary": "1-2 sentence plain-English factual description of what is seen",
      "moveInEvidence": "what is visible at that exact spot in the move-in frame",
      "moveOutEvidence": "what is visible at that exact spot in the move-out frame",
      "confidence": "low" | "medium" | "high"
    }
  ]
}`;

interface RawCompareResponse {
  overallLabel?: string;
  findings?: Array<{
    pairId?: string;
    label?: string;
    area?: string;
    summary?: string;
    moveInEvidence?: string;
    moveOutEvidence?: string;
    confidence?: string;
  }>;
}

function normalizeLabel(raw: string | undefined): FindingLabel {
  const cleaned = String(raw ?? "").trim().toLowerCase();
  if ((FINDING_LABELS as readonly string[]).includes(cleaned)) {
    return cleaned as FindingLabel;
  }
  return "cant_tell";
}

function normalizeConfidence(raw: string | undefined): "low" | "medium" | "high" {
  const cleaned = String(raw ?? "").trim().toLowerCase();
  if (cleaned === "high" || cleaned === "medium" || cleaned === "low") return cleaned;
  return "low";
}

export function selectPairsForComparison(
  pairs: MatchedFramePair[],
  maxPairs = 6,
): MatchedFramePair[] {
  const matched = pairs.filter((p) => p.overlapStatus === "matched");
  const pool = matched.length > 0 ? matched : pairs;
  if (pool.length <= 2) {
    return [...pool].sort((a, b) => a.moveOutTimestampSec - b.moveOutTimestampSec);
  }

  // Sort chronologically by move-out time so long room pans cover the whole room instead of one corner
  const chronological = [...pool].sort((a, b) => a.moveOutTimestampSec - b.moveOutTimestampSec);
  const limit = Math.min(maxPairs, chronological.length);
  if (chronological.length <= limit) {
    return chronological;
  }

  const chosen: MatchedFramePair[] = [];
  for (let b = 0; b < limit; b++) {
    const start = Math.floor((b * chronological.length) / limit);
    const end = Math.max(start + 1, Math.floor(((b + 1) * chronological.length) / limit));
    let best = chronological[start];
    for (let i = start + 1; i < end; i++) {
      if (chronological[i].combinedMatchScore > best.combinedMatchScore) {
        best = chronological[i];
      }
    }
    chosen.push(best);
  }
  return chosen;
}

export interface NativeVideoCompareInput {
  cleanMoveInPath: string;
  cleanMoveOutPath: string;
  maxCombinedBytes?: number;
}

const DEFAULT_MAX_NATIVE_VIDEO_BYTES = 10 * 1024 * 1024; // 10 MB combined safety cap for base64 data URIs

export function buildCompareContentParts(
  pairs: MatchedFramePair[],
  maxPairs = 6,
  nativeVideo?: NativeVideoCompareInput,
): { content: ContentPart[]; selected: MatchedFramePair[]; usedNativeVideo: boolean } {
  const selected = selectPairsForComparison(pairs, maxPairs);
  const content: ContentPart[] = [];

  let usedNativeVideo = false;
  if (nativeVideo) {
    const inSize = fs.statSync(nativeVideo.cleanMoveInPath).size;
    const outSize = fs.statSync(nativeVideo.cleanMoveOutPath).size;
    const cap = nativeVideo.maxCombinedBytes ?? DEFAULT_MAX_NATIVE_VIDEO_BYTES;
    if (inSize + outSize <= cap) {
      usedNativeVideo = true;
      content.push({
        type: "text",
        text: `Compare the full scrubbed MOVE-IN and MOVE-OUT MP4 room walkthroughs natively, cross-referenced against the ${selected.length} matched sharp anchor frame pair(s) below. Look carefully at BOTH walkthroughs before calling any mark "new".`,
      });
      content.push({ type: "text", text: "--- FULL MOVE-IN WALKTHROUGH VIDEO (scrubbed MP4) ---" });
      content.push({
        type: "video_url",
        video_url: { url: fileToDataUrl(nativeVideo.cleanMoveInPath, "video/mp4") },
      });
      content.push({ type: "text", text: "--- FULL MOVE-OUT WALKTHROUGH VIDEO (scrubbed MP4) ---" });
      content.push({
        type: "video_url",
        video_url: { url: fileToDataUrl(nativeVideo.cleanMoveOutPath, "video/mp4") },
      });
    }
  }

  if (!usedNativeVideo) {
    content.push({
      type: "text",
      text: `Compare ${selected.length} matched frame pair(s) from move-in vs move-out. Look carefully at BOTH frames before claiming any difference is "new".`,
    });
  }

  for (const pair of selected) {
    content.push({
      type: "text",
      text: `--- ${pair.pairId}: MOVE-IN frame at t=${pair.moveInTimestampSec}s (structural overlap score=${pair.combinedMatchScore}) ---`,
    });
    content.push({
      type: "image_url",
      image_url: { url: fileToDataUrl(pair.moveInImagePath, "image/jpeg") },
    });
    content.push({
      type: "text",
      text: `--- ${pair.pairId}: MOVE-OUT frame at t=${pair.moveOutTimestampSec}s ---`,
    });
    content.push({
      type: "image_url",
      image_url: { url: fileToDataUrl(pair.moveOutImagePath, "image/jpeg") },
    });
  }

  content.push({
    type: "text",
    text: "Respond with strict JSON only.",
  });

  return { content, selected, usedNativeVideo };
}

export async function compareMatchedPairs(
  client: NebiusClient,
  pairs: MatchedFramePair[],
  maxPairs = 6,
  nativeVideo?: NativeVideoCompareInput,
): Promise<{
  overallLabel: FindingLabel;
  candidates: CandidateFinding[];
  apiCalls: number;
  usedNativeVideo: boolean;
}> {
  const { content, selected, usedNativeVideo } = buildCompareContentParts(pairs, maxPairs, nativeVideo);

  const messages: ChatMessage[] = [
    { role: "system", content: COMPARE_SYSTEM_PROMPT },
    { role: "user", content },
  ];

  const { parsed, apiCalls } = await client.chatCompletionJson<RawCompareResponse>(messages, {
    temperature: 0.0,
    maxTokens: 4096,
  });

  const pairMap = new Map(selected.map((p) => [p.pairId, p]));
  const fallbackPair = selected[0];

  const candidates: CandidateFinding[] = (parsed.findings ?? []).map((f, idx) => {
    const matchedPair = (f.pairId && pairMap.get(f.pairId)) || fallbackPair;
    return {
      findingId: `f_${idx + 1}`,
      pairId: matchedPair.pairId,
      label: normalizeLabel(f.label),
      area: String(f.area ?? "room surface").trim(),
      summary: String(f.summary ?? "Visual observation recorded.").trim(),
      moveInEvidence: String(f.moveInEvidence ?? "See move-in frame.").trim(),
      moveOutEvidence: String(f.moveOutEvidence ?? "See move-out frame.").trim(),
      moveInTimestampSec: matchedPair.moveInTimestampSec,
      moveOutTimestampSec: matchedPair.moveOutTimestampSec,
      confidence: normalizeConfidence(f.confidence),
    };
  });

  const overallLabel = normalizeLabel(parsed.overallLabel ?? candidates[0]?.label ?? "no_change");

  if (candidates.length === 0 && overallLabel !== "no_change" && fallbackPair) {
    candidates.push({
      findingId: "f_1",
      pairId: fallbackPair.pairId,
      label: overallLabel,
      area: "room area",
      summary: `Initial comparison classified this room pair as ${overallLabel}.`,
      moveInEvidence: "See move-in frame.",
      moveOutEvidence: "See move-out frame.",
      moveInTimestampSec: fallbackPair.moveInTimestampSec,
      moveOutTimestampSec: fallbackPair.moveOutTimestampSec,
      confidence: "low",
    });
  }

  return { overallLabel, candidates, apiCalls, usedNativeVideo };
}
