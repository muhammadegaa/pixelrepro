/**
 * Shared types for DepositProof pipeline, evaluation, and UI report output.
 */

export const FINDING_LABELS = [
  "no_change",
  "new",
  "already_there",
  "cleaning",
  "cant_tell",
] as const;

export type FindingLabel = (typeof FINDING_LABELS)[number];

export type RenterReviewStatus = "pending" | "confirmed" | "disputed" | "dismissed";

export const EVIDENCE_DISCLAIMER =
  "Visual comparison evidence only — not legal advice, a deposit valuation, or an adjudication verdict. A renter should review every finding before sharing.";

export interface PrivacyAudit {
  metadataStripped: boolean;
  audioStripped: boolean;
  locationTagsBefore: string[];
  locationTagsAfter: string[];
  uploadsDeleted: boolean;
  chainOfCustody?: {
    moveInSha256: string;
    moveOutSha256: string;
    moveInRecordedAt: string | null;
    moveOutRecordedAt: string | null;
  };
}

export interface VideoProbeInfo {
  durationSec: number;
  width: number;
  height: number;
  codec: string;
  rotationDeg?: number;
  hasAudio: boolean;
  tags: Record<string, string>;
}

export interface FrameQualityMetrics {
  index: number;
  timestampSec: number;
  width: number;
  height: number;
  sharpnessLaplacianVar: number;
  meanLuma: number;
  lumaStdDev: number;
  darkClipRatio: number;
  brightClipRatio: number;
  dynamicRangeP95P5: number;
  qualityPass: boolean;
  rejectionReasons: string[];
}

export interface ExtractedFrame {
  metrics: FrameQualityMetrics;
  imagePath: string;
  rgbLowRes: Uint8Array;
  lowResWidth: number;
  lowResHeight: number;
}

export interface ClipQualityReport {
  durationSec: number;
  sampledFrameCount: number;
  passingFrameCount: number;
  status: "ok" | "unusable_blur" | "unusable_exposure" | "unusable_empty";
  reason: string;
  medianSharpness: number;
  medianMeanLuma: number;
  medianDarkClipRatio: number;
  medianBrightClipRatio: number;
  selectedFrames: ExtractedFrame[];
}

export interface MatchedFramePair {
  pairId: string;
  moveInTimestampSec: number;
  moveOutTimestampSec: number;
  moveInImagePath: string;
  moveOutImagePath: string;
  edgeCosineSim: number;
  lumaZncc: number;
  combinedMatchScore: number;
  shiftXFrac: number;
  shiftYFrac: number;
  overlapStatus: "matched" | "unmatched_area";
}

export interface CandidateFinding {
  findingId: string;
  pairId: string;
  label: FindingLabel;
  area: string;
  summary: string;
  moveInEvidence: string;
  moveOutEvidence: string;
  moveInTimestampSec: number;
  moveOutTimestampSec: number;
  confidence: "low" | "medium" | "high";
}

export interface VerificationResult {
  findingId: string;
  initialLabel: FindingLabel;
  finalLabel: FindingLabel;
  disproved: boolean;
  hypothesesChecked: {
    alreadyPresentAtMoveIn: boolean;
    lightingOrShadowArtifact: boolean;
    angleOrFramingMismatch: boolean;
    blurOrExposureUnclear: boolean;
    removableCleaningNotDamage: boolean;
  };
  skepticReasoning: string;
  confidence: "low" | "medium" | "high";
}

export interface FinalFinding {
  findingId: string;
  pairId: string;
  label: FindingLabel;
  initialLabel: FindingLabel;
  wasDowngradedBySkeptic: boolean;
  area: string;
  summary: string;
  moveInEvidence: string;
  moveOutEvidence: string;
  skepticNote: string;
  moveInTimestampSec: number;
  moveOutTimestampSec: number;
  moveInImageRef?: string;
  moveOutImageRef?: string;
  confidence: "low" | "medium" | "high";
  renterReview: {
    status: RenterReviewStatus;
    note: string;
  };
}

export interface ComparisonReport {
  schemaVersion: "1.0.0";
  disclaimer: string;
  generatedAt: string;
  model: {
    provider: "nebius-token-factory";
    modelId: string;
    mode: "full_pipeline" | "plain_baseline" | "offline_stages_only";
    passesExecuted: number;
    apiCallsMade: number;
  };
  privacyAudit: PrivacyAudit;
  localPrecheck: {
    moveInQuality: Omit<ClipQualityReport, "selectedFrames">;
    moveOutQuality: Omit<ClipQualityReport, "selectedFrames">;
    bestMatchScore: number;
    localGateOutcome: "pass" | "blur" | "exposure" | "unmatched";
    localGateReason: string;
  };
  overallLabel: FindingLabel | null;
  matchedPairs: Omit<MatchedFramePair, "moveInImagePath" | "moveOutImagePath">[];
  findings: FinalFinding[];
}
