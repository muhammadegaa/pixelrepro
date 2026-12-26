/**
 * Core types for PixelRepro — Zero-extension raw bug video -> verified Playwright test & fix.
 */

export const REPRO_STATUSES = [
  "bug_reproducible",
  "no_bug_observed",
  "needs_credentials",
] as const;

export type ReproStatus = (typeof REPRO_STATUSES)[number];

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  videoTokens: number;
  totalTokens: number;
}

export interface NormalizedVideoInfo {
  originalPath: string;
  normalizedPath: string;
  durationSec: number;
  width: number;
  height: number;
  sizeBytes: number;
  audioStripped: boolean;
  metadataStripped: boolean;
  transcoded: boolean;
}

export interface DomElementSummary {
  tag: string;
  id: string;
  name: string;
  testId: string;
  type: string;
  role: string;
  text: string;
  placeholder: string;
  visible: boolean;
  selectorHint: string;
}

export interface DomGroundTruth {
  url: string;
  title: string;
  hasPasswordInput: boolean;
  looksLikeLoginWall: boolean;
  visibleHeadings: string[];
  interactiveElements: DomElementSummary[];
  initialScreenshotPath?: string;
}

export interface VideoObservation {
  observedSteps: string[];
  typedInputs: string[];
  visualSymptom: string;
  appearsToShowBug: boolean;
  appearsAuthenticatedInVideo: boolean;
  confidence: "low" | "medium" | "high";
}

export interface MinimalPatch {
  fileName: string;
  search: string;
  replace: string;
  explanation: string;
}

export interface ExecutionOutcome {
  exitCode: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  replayVideoPath?: string;
}

export interface SelfHealAttempt {
  attempt: number;
  execution: ExecutionOutcome;
  triageVerdict: "real_bug_reproduced" | "test_error_needs_heal" | "test_passed_no_bug";
  triageModel: string;
  triageReason: string;
  healed: boolean;
}

export interface PatchVerificationResult {
  patchApplied: boolean;
  applyError?: string;
  fixedRun?: ExecutionOutcome;
  verifiedRedToGreen: boolean;
}

export interface ReproReport {
  schemaVersion: "1.0.0";
  generatedAt: string;
  mode: "pixelrepro_agent" | "single_shot_baseline";
  modelsUsed: {
    vlModel: string;
    fastModel?: string;
  };
  apiCalls: number;
  tokenUsage: TokenUsage;
  latencyMs: number;
  status: ReproStatus;
  statusReason: string;
  videoInfo: Omit<NormalizedVideoInfo, "originalPath" | "normalizedPath">;
  domGroundTruth?: Omit<DomGroundTruth, "initialScreenshotPath">;
  videoObservation?: VideoObservation;
  observedSteps: string[];
  bugSummary: string;
  rootCause: string;
  playwrightScript: string;
  proposedPatch?: MinimalPatch | null;
  selfHealHistory: SelfHealAttempt[];
  selfHealSavedCase: boolean;
  reproductionVerifiedOnBroken: boolean;
  patchVerification?: PatchVerificationResult;
  artifacts?: {
    sourceFilesRead: string[];
    brokenReplayVideoPath?: string;
    fixedReplayVideoPath?: string;
  };
}
