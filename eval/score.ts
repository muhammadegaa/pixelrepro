#!/usr/bin/env node
/**
 * DepositProof Evaluation & Scoring Engine (eval/score.ts)
 *
 * Scores predictions against tests/fixtures/manifest.json and enforces the locked pass marks in PLAN.md.
 * Supports single-run scoring and head-to-head comparison against a plain-prompt baseline.
 *
 * Usage:
 *   node eval/score.ts --predictions eval/results/pipeline-dev.json --split dev
 *   node eval/score.ts --predictions eval/results/pipeline-heldout.json --baseline eval/results/baseline-heldout.json --split heldout --markdown
 */

import fs from "node:fs";
import path from "node:path";

export const VALID_LABELS = ["no_change", "new", "already_there", "cleaning", "cant_tell"] as const;
export type FindingLabel = (typeof VALID_LABELS)[number];

export interface ManifestCase {
  id: string;
  split: "dev" | "heldout";
  synthetic: boolean;
  expectedLabel: FindingLabel;
  subtype: string;
  roomType: string;
  moveInVideo: string;
  moveOutVideo: string;
  durationSeconds: number;
  hasFakeGpsMetadata: boolean;
  expectedLocalGate: "pass" | "blur" | "exposure" | "unmatched";
  notes: string;
}

export interface ManifestFile {
  schemaVersion: string;
  synthetic: boolean;
  cases: ManifestCase[];
}

export interface PredictionRecord {
  caseId: string;
  predictedLabel: FindingLabel;
  disclaimerPresent: boolean;
  privacyAudit?: {
    metadataStripped: boolean;
    uploadsDeleted: boolean;
    locationTagsAfter: number;
  };
  moveInTimestampSec?: number | null;
  moveOutTimestampSec?: number | null;
  rationale?: string;
}

export interface PredictionFile {
  runType: "pipeline" | "baseline" | "unit_test_fixture";
  modelId: string;
  split: "dev" | "heldout" | "all";
  generatedAt: string;
  predictions: PredictionRecord[];
}

export interface MetricSummary {
  split: string;
  totalCases: number;
  evaluatedCases: number;
  missingCases: string[];
  schemaErrors: string[];
  overallAccuracy: number;
  falseNewDamageRate: number;
  falseNewDamageCount: number;
  nonNewTotal: number;
  falseNewDamageBySubtype: Record<string, { fp: number; total: number }>;
  preexistingCalledNewRate: number;
  preexistingCalledNewCount: number;
  preexistingTotal: number;
  newDamageRecall: number;
  newDamageCorrect: number;
  newDamageTotal: number;
  cleaningRecall: number;
  cleaningCorrect: number;
  cleaningTotal: number;
  cleaningCalledNewCount: number;
  abstentionRecall: number;
  abstentionCorrect: number;
  abstentionTotal: number;
  privacyPassRate: number;
  disclaimerPassRate: number;
  confusionMatrix: Record<FindingLabel, Record<FindingLabel, number>>;
  gates: {
    name: string;
    value: number;
    threshold: string;
    passed: boolean;
  }[];
  allGatesPassed: boolean;
}

export const LOCKED_THRESHOLDS = {
  maxFalseNewDamageRate: 0.10,
  maxPreexistingCalledNewRate: 0.10,
  minOverallAccuracy: 0.80,
  minNewDamageRecall: 0.75,
  minCleaningRecall: 0.75,
  minAbstentionRecall: 0.85,
  minPrivacyPassRate: 1.0,
  minBaselineFndrImprovement: 0.10,
  lowAbsoluteFndrExemption: 0.0625, // <= 1/16 on heldout
} as const;

function initConfusion(): Record<FindingLabel, Record<FindingLabel, number>> {
  const mat = {} as Record<FindingLabel, Record<FindingLabel, number>>;
  for (const exp of VALID_LABELS) {
    mat[exp] = {
      no_change: 0,
      new: 0,
      already_there: 0,
      cleaning: 0,
      cant_tell: 0,
    };
  }
  return mat;
}

function safeDiv(num: number, den: number): number {
  return den === 0 ? 0 : num / den;
}

export function scorePredictions(
  manifest: ManifestFile,
  predFile: PredictionFile,
  splitFilter: "dev" | "heldout" | "all",
  baselineSummary?: MetricSummary,
): MetricSummary {
  const targetCases = manifest.cases.filter((c) => splitFilter === "all" || c.split === splitFilter);
  const predMap = new Map<string, PredictionRecord>();
  const schemaErrors: string[] = [];

  for (const p of predFile.predictions) {
    if (!VALID_LABELS.includes(p.predictedLabel)) {
      schemaErrors.push(`${p.caseId}: invalid label "${String(p.predictedLabel)}"`);
      continue;
    }
    if (predMap.has(p.caseId)) {
      schemaErrors.push(`${p.caseId}: duplicate prediction`);
    }
    predMap.set(p.caseId, p);
  }

  const confusion = initConfusion();
  const missingCases: string[] = [];
  const falseNewDamageBySubtype: Record<string, { fp: number; total: number }> = {};

  let correct = 0;
  let evaluated = 0;
  let nonNewTotal = 0;
  let falseNewDamageCount = 0;
  let preexistingTotal = 0;
  let preexistingCalledNewCount = 0;
  let newDamageTotal = 0;
  let newDamageCorrect = 0;
  let cleaningTotal = 0;
  let cleaningCorrect = 0;
  let cleaningCalledNewCount = 0;
  let abstentionTotal = 0;
  let abstentionCorrect = 0;
  let privacyPassed = 0;
  let disclaimerPassed = 0;

  for (const tc of targetCases) {
    const pred = predMap.get(tc.id);
    if (!pred) {
      missingCases.push(tc.id);
      continue;
    }
    evaluated++;

    if (pred.disclaimerPresent) disclaimerPassed++;
    if (
      pred.privacyAudit &&
      pred.privacyAudit.metadataStripped &&
      pred.privacyAudit.uploadsDeleted &&
      pred.privacyAudit.locationTagsAfter === 0
    ) {
      privacyPassed++;
    }

    if (
      pred.moveInTimestampSec != null &&
      (pred.moveInTimestampSec < 0 || pred.moveInTimestampSec > tc.durationSeconds + 0.5)
    ) {
      schemaErrors.push(`${tc.id}: moveInTimestampSec out of bounds (${pred.moveInTimestampSec})`);
    }
    if (
      pred.moveOutTimestampSec != null &&
      (pred.moveOutTimestampSec < 0 || pred.moveOutTimestampSec > tc.durationSeconds + 0.5)
    ) {
      schemaErrors.push(`${tc.id}: moveOutTimestampSec out of bounds (${pred.moveOutTimestampSec})`);
    }

    confusion[tc.expectedLabel][pred.predictedLabel]++;
    if (pred.predictedLabel === tc.expectedLabel) correct++;

    if (tc.expectedLabel !== "new") {
      nonNewTotal++;
      if (!falseNewDamageBySubtype[tc.subtype]) {
        falseNewDamageBySubtype[tc.subtype] = { fp: 0, total: 0 };
      }
      falseNewDamageBySubtype[tc.subtype].total++;
      if (pred.predictedLabel === "new") {
        falseNewDamageCount++;
        falseNewDamageBySubtype[tc.subtype].fp++;
      }
    }

    if (tc.expectedLabel === "already_there") {
      preexistingTotal++;
      if (pred.predictedLabel === "new") preexistingCalledNewCount++;
    }

    if (tc.expectedLabel === "new") {
      newDamageTotal++;
      if (pred.predictedLabel === "new") newDamageCorrect++;
    }

    if (tc.expectedLabel === "cleaning") {
      cleaningTotal++;
      if (pred.predictedLabel === "cleaning") cleaningCorrect++;
      if (pred.predictedLabel === "new") cleaningCalledNewCount++;
    }

    if (tc.expectedLabel === "cant_tell") {
      abstentionTotal++;
      if (pred.predictedLabel === "cant_tell") abstentionCorrect++;
    }
  }

  const overallAccuracy = safeDiv(correct, targetCases.length);
  const falseNewDamageRate = safeDiv(falseNewDamageCount, nonNewTotal);
  const preexistingCalledNewRate = safeDiv(preexistingCalledNewCount, preexistingTotal);
  const newDamageRecall = safeDiv(newDamageCorrect, newDamageTotal);
  const cleaningRecall = safeDiv(cleaningCorrect, cleaningTotal);
  const abstentionRecall = safeDiv(abstentionCorrect, abstentionTotal);
  const privacyPassRate = safeDiv(privacyPassed, targetCases.length);
  const disclaimerPassRate = safeDiv(disclaimerPassed, targetCases.length);

  const gates: MetricSummary["gates"] = [
    {
      name: "Completeness (0 missing cases, 0 schema errors)",
      value: missingCases.length + schemaErrors.length === 0 ? 1 : 0,
      threshold: "0 errors",
      passed: missingCases.length === 0 && schemaErrors.length === 0,
    },
    {
      name: "False New-Damage Rate",
      value: falseNewDamageRate,
      threshold: `<= ${(LOCKED_THRESHOLDS.maxFalseNewDamageRate * 100).toFixed(0)}%`,
      passed: falseNewDamageRate <= LOCKED_THRESHOLDS.maxFalseNewDamageRate,
    },
    {
      name: "Pre-existing Called New Rate",
      value: preexistingCalledNewRate,
      threshold: `<= ${(LOCKED_THRESHOLDS.maxPreexistingCalledNewRate * 100).toFixed(0)}%`,
      passed: preexistingCalledNewRate <= LOCKED_THRESHOLDS.maxPreexistingCalledNewRate,
    },
    {
      name: "5-Way Overall Accuracy",
      value: overallAccuracy,
      threshold: `>= ${(LOCKED_THRESHOLDS.minOverallAccuracy * 100).toFixed(0)}%`,
      passed: overallAccuracy >= LOCKED_THRESHOLDS.minOverallAccuracy,
    },
    {
      name: "New Damage Recall",
      value: newDamageRecall,
      threshold: `>= ${(LOCKED_THRESHOLDS.minNewDamageRecall * 100).toFixed(0)}%`,
      passed: newDamageRecall >= LOCKED_THRESHOLDS.minNewDamageRecall,
    },
    {
      name: "Cleaning Recall",
      value: cleaningRecall,
      threshold: `>= ${(LOCKED_THRESHOLDS.minCleaningRecall * 100).toFixed(0)}%`,
      passed: cleaningRecall >= LOCKED_THRESHOLDS.minCleaningRecall,
    },
    {
      name: "Abstention Recall (cant_tell)",
      value: abstentionRecall,
      threshold: `>= ${(LOCKED_THRESHOLDS.minAbstentionRecall * 100).toFixed(0)}%`,
      passed: abstentionRecall >= LOCKED_THRESHOLDS.minAbstentionRecall,
    },
    {
      name: "Privacy Metadata Scrub & Cleanup",
      value: privacyPassRate,
      threshold: "= 100%",
      passed: privacyPassRate >= LOCKED_THRESHOLDS.minPrivacyPassRate,
    },
  ];

  if (baselineSummary) {
    const fndrImprovement = baselineSummary.falseNewDamageRate - falseNewDamageRate;
    const beatsFndr =
      fndrImprovement >= LOCKED_THRESHOLDS.minBaselineFndrImprovement ||
      (falseNewDamageRate <= LOCKED_THRESHOLDS.lowAbsoluteFndrExemption &&
        falseNewDamageRate <= baselineSummary.falseNewDamageRate);
    const beatsOrMatchesAcc = overallAccuracy >= baselineSummary.overallAccuracy;
    gates.push({
      name: "Beats Plain-Prompt Baseline",
      value: fndrImprovement,
      threshold: ">= 10pp lower FNDR (or <=6.25% abs) & >= Acc",
      passed: beatsFndr && beatsOrMatchesAcc,
    });
  }

  return {
    split: splitFilter,
    totalCases: targetCases.length,
    evaluatedCases: evaluated,
    missingCases,
    schemaErrors,
    overallAccuracy,
    falseNewDamageRate,
    falseNewDamageCount,
    nonNewTotal,
    falseNewDamageBySubtype,
    preexistingCalledNewRate,
    preexistingCalledNewCount,
    preexistingTotal,
    newDamageRecall,
    newDamageCorrect,
    newDamageTotal,
    cleaningRecall,
    cleaningCorrect,
    cleaningTotal,
    cleaningCalledNewCount,
    abstentionRecall,
    abstentionCorrect,
    abstentionTotal,
    privacyPassRate,
    disclaimerPassRate,
    confusionMatrix: confusion,
    gates,
    allGatesPassed: gates.every((g) => g.passed),
  };
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

export function formatMarkdownReport(
  summary: MetricSummary,
  baseline?: MetricSummary,
): string {
  const lines: string[] = [];
  lines.push(`## Evaluation Results (${summary.split}, n=${summary.totalCases})`);
  lines.push("");
  if (baseline) {
    lines.push("| Metric | Plain Prompt Baseline | DepositProof Pipeline | Delta | Pass Mark | Status |");
    lines.push("| --- | ---: | ---: | ---: | --- | :---: |");
    const rows: [string, number, number, string, boolean, boolean][] = [
      ["False New-Damage Rate (lower is better)", baseline.falseNewDamageRate, summary.falseNewDamageRate, "<= 10.0%", summary.falseNewDamageRate <= 0.10, true],
      ["Pre-existing Called New (lower is better)", baseline.preexistingCalledNewRate, summary.preexistingCalledNewRate, "<= 10.0%", summary.preexistingCalledNewRate <= 0.10, true],
      ["5-Way Overall Accuracy", baseline.overallAccuracy, summary.overallAccuracy, ">= 80.0%", summary.overallAccuracy >= 0.80, false],
      ["New Damage Recall", baseline.newDamageRecall, summary.newDamageRecall, ">= 75.0%", summary.newDamageRecall >= 0.75, false],
      ["Cleaning Recall", baseline.cleaningRecall, summary.cleaningRecall, ">= 75.0%", summary.cleaningRecall >= 0.75, false],
      ["Abstention Recall (cant_tell)", baseline.abstentionRecall, summary.abstentionRecall, ">= 85.0%", summary.abstentionRecall >= 0.85, false],
      ["Privacy Scrub & Cleanup", baseline.privacyPassRate, summary.privacyPassRate, "= 100.0%", summary.privacyPassRate >= 1.0, false],
    ];
    for (const [label, bVal, pVal, thresh, ok, lowerBetter] of rows) {
      const diffPp = (pVal - bVal) * 100;
      const sign = diffPp > 0 ? "+" : "";
      const goodDelta = lowerBetter ? diffPp <= 0 : diffPp >= 0;
      lines.push(`| ${label} | ${pct(bVal)} | ${pct(pVal)} | ${sign}${diffPp.toFixed(1)} pp${goodDelta ? "" : " (!)"} | ${thresh} | ${ok ? "PASS" : "FAIL"} |`);
    }
  } else {
    lines.push("| Gate | Score | Pass Mark | Status |");
    lines.push("| --- | ---: | --- | :---: |");
    for (const g of summary.gates) {
      lines.push(`| ${g.name} | ${pct(g.value)} | ${g.threshold} | ${g.passed ? "PASS" : "FAIL"} |`);
    }
  }

  lines.push("");
  lines.push(`**Overall Gate Verdict:** ${summary.allGatesPassed ? "PASS" : "FAIL"}`);
  lines.push("");
  lines.push("### Confusion Matrix (rows = expected, cols = predicted)");
  lines.push("| Expected \\ Predicted | no_change | new | already_there | cleaning | cant_tell |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const exp of VALID_LABELS) {
    const r = summary.confusionMatrix[exp];
    lines.push(`| ${exp} | ${r.no_change} | ${r.new} | ${r.already_there} | ${r.cleaning} | ${r.cant_tell} |`);
  }
  return lines.join("\n");
}

function parseCliArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        out[key] = true;
      } else {
        out[key] = next;
        i++;
      }
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseCliArgs(process.argv.slice(2));
  const predPath = args["predictions"];
  if (typeof predPath !== "string") {
    console.error("Usage: node eval/score.ts --predictions <file.json> [--baseline <file.json>] [--split dev|heldout|all] [--manifest tests/fixtures/manifest.json] [--markdown]");
    process.exit(1);
  }
  const manifestPath =
    typeof args["manifest"] === "string"
      ? args["manifest"]
      : path.resolve(process.cwd(), "tests/fixtures/manifest.json");
  const split = (typeof args["split"] === "string" ? args["split"] : "dev") as "dev" | "heldout" | "all";

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as ManifestFile;
  const predFile = JSON.parse(fs.readFileSync(predPath, "utf8")) as PredictionFile;

  let baselineSummary: MetricSummary | undefined;
  if (typeof args["baseline"] === "string") {
    const baseFile = JSON.parse(fs.readFileSync(args["baseline"], "utf8")) as PredictionFile;
    baselineSummary = scorePredictions(manifest, baseFile, split);
  }

  const summary = scorePredictions(manifest, predFile, split, baselineSummary);
  if (args["markdown"]) {
    console.log(formatMarkdownReport(summary, baselineSummary));
  } else {
    console.log(JSON.stringify(summary, null, 2));
  }
  process.exit(summary.allGatesPassed ? 0 : 2);
}
