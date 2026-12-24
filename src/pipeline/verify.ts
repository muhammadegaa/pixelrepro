/**
 * Stage 4 — Adversarial Skeptic / Disprove Second Check (src/pipeline/verify.ts)
 *
 * Independent second pass using NVIDIA Nemotron 3.5 Super VL whose sole job is to
 * TRY TO DISPROVE each candidate finding before it is shown to the renter.
 */

import {
  extractJsonObject,
  fileToDataUrl,
  type ChatMessage,
  type ContentPart,
  type NebiusClient,
} from "./nebius-client.ts";
import {
  FINDING_LABELS,
  type CandidateFinding,
  type FindingLabel,
  type MatchedFramePair,
  type VerificationResult,
} from "./types.ts";

const SKEPTIC_SYSTEM_PROMPT = `You are a skeptical evidence auditor trying to DISPROVE an initial move-out room finding so a renter is never wrongly accused of new damage.

Inspect the exact MOVE-IN and MOVE-OUT frame pair and actively test 5 ways the initial claim could be wrong:
1. alreadyPresentAtMoveIn: Look closely at the EXACT corresponding spot in the MOVE-IN frame (accounting for small shift/angle/lighting change). Was the defect ALREADY there at move-in? If yes -> finalLabel MUST be "already_there".
2. lightingOrShadowArtifact: Is the claimed difference actually just a shadow, warmer/cooler lighting, reflection, or brightness change with no physical mark? If yes -> finalLabel MUST be "no_change".
3. angleOrFramingMismatch: Are the two frames showing non-overlapping areas or is the spot cut off in either frame? If yes -> finalLabel MUST be "cant_tell".
4. blurOrExposureUnclear: Is either frame too blurry, dark, or glare-washed at the claimed spot to be sure? If yes -> finalLabel MUST be "cant_tell".
5. removableCleaningNotDamage: If the claim is "new" permanent damage, is it actually removable dirt, grease splatter, limescale/soap scum, dust, mud, or a dried spill? If yes -> finalLabel MUST be "cleaning".

Only uphold "new" if the permanent physical damage is unambiguously present in MOVE-OUT, clearly absent from the same visible sharp surface in MOVE-IN, and cannot be explained away by any of the 5 checks above.

Return ONLY valid JSON:
{
  "finalLabel": "no_change" | "new" | "already_there" | "cleaning" | "cant_tell",
  "disproved": true | false,
  "hypothesesChecked": {
    "alreadyPresentAtMoveIn": true | false,
    "lightingOrShadowArtifact": true | false,
    "angleOrFramingMismatch": true | false,
    "blurOrExposureUnclear": true | false,
    "removableCleaningNotDamage": true | false
  },
  "skepticReasoning": "1-2 factual sentences explaining what held up or what disproved the initial claim",
  "confidence": "low" | "medium" | "high"
}`;

interface RawVerifyResponse {
  finalLabel?: string;
  disproved?: boolean;
  hypothesesChecked?: Partial<VerificationResult["hypothesesChecked"]>;
  skepticReasoning?: string;
  confidence?: string;
}

function normalizeLabel(raw: string | undefined, fallback: FindingLabel): FindingLabel {
  const cleaned = String(raw ?? "").trim().toLowerCase();
  if ((FINDING_LABELS as readonly string[]).includes(cleaned)) {
    return cleaned as FindingLabel;
  }
  return fallback;
}

export async function verifySingleFinding(
  client: NebiusClient,
  candidate: CandidateFinding,
  pair: MatchedFramePair,
): Promise<VerificationResult> {
  const content: ContentPart[] = [
    {
      type: "text",
      text: [
        `INITIAL CANDIDATE FINDING TO CHALLENGE:`,
        `- Proposed label: ${candidate.label}`,
        `- Area: ${candidate.area}`,
        `- Claimed summary: ${candidate.summary}`,
        `- Claimed move-in evidence: ${candidate.moveInEvidence}`,
        `- Claimed move-out evidence: ${candidate.moveOutEvidence}`,
        ``,
        `Try to DISPROVE this finding using the two images below.`,
      ].join("\n"),
    },
    {
      type: "text",
      text: `IMAGE 1 — MOVE-IN (t=${pair.moveInTimestampSec}s):`,
    },
    {
      type: "image_url",
      image_url: { url: fileToDataUrl(pair.moveInImagePath, "image/jpeg") },
    },
    {
      type: "text",
      text: `IMAGE 2 — MOVE-OUT (t=${pair.moveOutTimestampSec}s):`,
    },
    {
      type: "image_url",
      image_url: { url: fileToDataUrl(pair.moveOutImagePath, "image/jpeg") },
    },
    {
      type: "text",
      text: "Respond with strict JSON only.",
    },
  ];

  const messages: ChatMessage[] = [
    { role: "system", content: SKEPTIC_SYSTEM_PROMPT },
    { role: "user", content },
  ];

  const response = await client.chatCompletion(messages, { temperature: 0.0, maxTokens: 900 });
  const parsed = extractJsonObject<RawVerifyResponse>(response.content);

  const hypotheses = {
    alreadyPresentAtMoveIn: Boolean(parsed.hypothesesChecked?.alreadyPresentAtMoveIn),
    lightingOrShadowArtifact: Boolean(parsed.hypothesesChecked?.lightingOrShadowArtifact),
    angleOrFramingMismatch: Boolean(parsed.hypothesesChecked?.angleOrFramingMismatch),
    blurOrExposureUnclear: Boolean(parsed.hypothesesChecked?.blurOrExposureUnclear),
    removableCleaningNotDamage: Boolean(parsed.hypothesesChecked?.removableCleaningNotDamage),
  };

  let finalLabel = normalizeLabel(parsed.finalLabel, candidate.label);

  // Enforce deterministic safety guardrails if the skeptic flagged a falsification hypothesis
  if (hypotheses.blurOrExposureUnclear || hypotheses.angleOrFramingMismatch) {
    finalLabel = "cant_tell";
  } else if (hypotheses.lightingOrShadowArtifact && !hypotheses.alreadyPresentAtMoveIn) {
    finalLabel = "no_change";
  } else if (hypotheses.alreadyPresentAtMoveIn && finalLabel === "new") {
    finalLabel = "already_there";
  } else if (hypotheses.removableCleaningNotDamage && finalLabel === "new") {
    finalLabel = "cleaning";
  }

  const disproved = Boolean(parsed.disproved) || finalLabel !== candidate.label;
  const confRaw = String(parsed.confidence ?? "medium").toLowerCase();
  const confidence: "low" | "medium" | "high" =
    confRaw === "high" || confRaw === "medium" || confRaw === "low" ? confRaw : "medium";

  return {
    findingId: candidate.findingId,
    initialLabel: candidate.label,
    finalLabel,
    disproved,
    hypothesesChecked: hypotheses,
    skepticReasoning: String(parsed.skepticReasoning ?? "Skeptic verification completed.").trim(),
    confidence,
  };
}

export async function verifyFindingsAdversarially(
  client: NebiusClient,
  candidates: CandidateFinding[],
  pairs: MatchedFramePair[],
): Promise<{ verifications: VerificationResult[]; apiCalls: number }> {
  const pairMap = new Map(pairs.map((p) => [p.pairId, p]));
  const fallbackPair = pairs[0];
  const verifications: VerificationResult[] = [];
  let apiCalls = 0;

  for (const cand of candidates) {
    if (cand.label === "no_change") {
      verifications.push({
        findingId: cand.findingId,
        initialLabel: "no_change",
        finalLabel: "no_change",
        disproved: false,
        hypothesesChecked: {
          alreadyPresentAtMoveIn: false,
          lightingOrShadowArtifact: false,
          angleOrFramingMismatch: false,
          blurOrExposureUnclear: false,
          removableCleaningNotDamage: false,
        },
        skepticReasoning: "No defect claimed in Stage 3.",
        confidence: cand.confidence,
      });
      continue;
    }

    const pair = pairMap.get(cand.pairId) ?? fallbackPair;
    if (!pair) continue;

    const v = await verifySingleFinding(client, cand, pair);
    verifications.push(v);
    apiCalls++;
  }

  return { verifications, apiCalls };
}
