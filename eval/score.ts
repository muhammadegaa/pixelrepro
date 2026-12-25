#!/usr/bin/env node
/**
 * PixelRepro Objective Benchmark Scorer (eval/score.ts)
 *
 * Scores real headless Chromium execution verdicts against locked pass marks in PLAN.md:
 * - Real bugs: generated Playwright test MUST FAIL on broken AND PASS on fixed!
 * - Auto-patch: proposed patch MUST cleanly apply and turn RED -> GREEN!
 * - Controls (no_bug_observed / needs_credentials): MUST abstain accurately with zero false bug claims!
 */

import fs from "node:fs";
import path from "node:path";
import type { ReproStatus } from "../src/types.ts";

export interface BenchmarkCase {
  id: string;
  split: "dev" | "heldout";
  expectedStatus: ReproStatus;
  category: string;
  videoPath: string;
  brokenSourcePath: string;
  fixedSourcePath: string;
  description: string;
}

export interface BenchmarkManifest {
  schemaVersion: string;
  cases: BenchmarkCase[];
}

export interface CaseEvalRecord {
  caseId: string;
  expectedStatus: ReproStatus;
  predictedStatus: ReproStatus;
  brokenExitCode: number | null;
  fixedExitCode: number | null;
  verifiedReproduction: boolean; // For real bugs: broken FAIL (rc!=0) AND fixed PASS (rc==0)
  autoPatchRedToGreen: boolean;  // Proposed patch applied cleanly & turned broken -> PASS (rc==0)
  selfHealAttempts: number;
  selfHealSavedCase: boolean;
  apiCalls: number;
  totalTokens: number;
  latencyMs: number;
  errorSnippet?: string;
}

export interface EvalResultFile {
  runType: "pixelrepro_agent" | "single_shot_baseline" | "unit_test_fixture";
  split: "dev" | "heldout" | "all";
  models: { vlModel: string; fastModel?: string };
  generatedAt: string;
  records: CaseEvalRecord[];
}

export interface ScoreSummary {
  split: string;
  totalCases: number;
  realBugTotal: number;
  verifiedReproCount: number;
  verifiedReproRate: number;
  autoPatchCount: number;
  autoPatchRate: number;
  controlTotal: number;
  controlCorrectCount: number;
  controlAccuracy: number;
  overallStatusAccuracy: number;
  selfHealSaves: number;
  avgLatencySec: number;
  totalTokens: number;
  gates: { name: string; value: number; threshold: string; passed: boolean }[];
  allGatesPassed: boolean;
}

export const LOCKED_THRESHOLDS = {
  minVerifiedReproRate: 0.75,
  minAutoPatchRate: 0.75,
  minControlAccuracy: 1.0,
  minBaselineLift: 0.15,
} as const;

function safeDiv(n: number, d: number): number {
  return d === 0 ? 0 : n / d;
}

export function scoreEvalResults(
  manifest: BenchmarkManifest,
  resultFile: EvalResultFile,
  split: "dev" | "heldout" | "all",
  baselineSummary?: ScoreSummary,
): ScoreSummary {
  const cases = manifest.cases.filter((c) => split === "all" || c.split === split);
  const recMap = new Map(resultFile.records.map((r) => [r.caseId, r]));

  let realBugTotal = 0;
  let verifiedReproCount = 0;
  let autoPatchCount = 0;
  let controlTotal = 0;
  let controlCorrectCount = 0;
  let statusCorrect = 0;
  let selfHealSaves = 0;
  let totalLatencyMs = 0;
  let totalTokens = 0;
  let missingCount = 0;

  for (const tc of cases) {
    const rec = recMap.get(tc.id);
    if (!rec) {
      missingCount++;
      continue;
    }
    totalLatencyMs += rec.latencyMs;
    totalTokens += rec.totalTokens;
    if (rec.selfHealSavedCase) selfHealSaves++;
    if (rec.predictedStatus === tc.expectedStatus) statusCorrect++;

    if (tc.expectedStatus === "bug_reproducible") {
      realBugTotal++;
      if (rec.predictedStatus === "bug_reproducible" && rec.verifiedReproduction) {
        verifiedReproCount++;
      }
      if (rec.predictedStatus === "bug_reproducible" && rec.verifiedReproduction && rec.autoPatchRedToGreen) {
        autoPatchCount++;
      }
    } else {
      controlTotal++;
      if (rec.predictedStatus === tc.expectedStatus) {
        controlCorrectCount++;
      }
    }
  }

  const verifiedReproRate = safeDiv(verifiedReproCount, realBugTotal);
  const autoPatchRate = safeDiv(autoPatchCount, realBugTotal);
  const controlAccuracy = safeDiv(controlCorrectCount, controlTotal);
  const overallStatusAccuracy = safeDiv(statusCorrect, cases.length);

  const gates: ScoreSummary["gates"] = [
    {
      name: "Completeness (0 missing cases)",
      value: missingCount === 0 ? 1 : 0,
      threshold: "0 missing",
      passed: missingCount === 0,
    },
    {
      name: "Verified Bug Reproduction (RED broken -> GREEN fixed)",
      value: verifiedReproRate,
      threshold: `>= ${(LOCKED_THRESHOLDS.minVerifiedReproRate * 100).toFixed(0)}%`,
      passed: verifiedReproRate >= LOCKED_THRESHOLDS.minVerifiedReproRate,
    },
    {
      name: "Auto-Patch Verification (RED -> GREEN)",
      value: autoPatchRate,
      threshold: `>= ${(LOCKED_THRESHOLDS.minAutoPatchRate * 100).toFixed(0)}%`,
      passed: autoPatchRate >= LOCKED_THRESHOLDS.minAutoPatchRate,
    },
    {
      name: "Control Abstention (no_bug & needs_credentials)",
      value: controlAccuracy,
      threshold: "= 100%",
      passed: controlAccuracy >= LOCKED_THRESHOLDS.minControlAccuracy,
    },
  ];

  if (baselineSummary) {
    const lift = verifiedReproRate - baselineSummary.verifiedReproRate;
    const beatsOrPerfect =
      lift >= LOCKED_THRESHOLDS.minBaselineLift ||
      (verifiedReproRate === 1.0 && verifiedReproRate >= baselineSummary.verifiedReproRate && controlAccuracy >= baselineSummary.controlAccuracy);
    gates.push({
      name: "Beats Single-Shot Baseline",
      value: lift,
      threshold: ">= +15pp repro lift (or 100% & >= baseline)",
      passed: beatsOrPerfect,
    });
  }

  return {
    split,
    totalCases: cases.length,
    realBugTotal,
    verifiedReproCount,
    verifiedReproRate,
    autoPatchCount,
    autoPatchRate,
    controlTotal,
    controlCorrectCount,
    controlAccuracy,
    overallStatusAccuracy,
    selfHealSaves,
    avgLatencySec: Number((safeDiv(totalLatencyMs, Math.max(1, cases.length)) / 1000).toFixed(1)),
    totalTokens,
    gates,
    allGatesPassed: gates.every((g) => g.passed),
  };
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

export function formatEvalMarkdown(summary: ScoreSummary, baseline?: ScoreSummary): string {
  const lines: string[] = [];
  lines.push(`## PixelRepro Evaluation Results (${summary.split}, n=${summary.totalCases})`);
  lines.push("");
  if (baseline) {
    lines.push("| Metric | Single-Shot Baseline | PixelRepro Agent | Delta | Pass Mark | Status |");
    lines.push("| --- | ---: | ---: | ---: | --- | :---: |");
    const rows: [string, number, number, string, boolean][] = [
      ["Verified Bug Reproduction (RED->GREEN)", baseline.verifiedReproRate, summary.verifiedReproRate, ">= 75.0%", summary.verifiedReproRate >= 0.75],
      ["Auto-Patch Verification (RED->GREEN)", baseline.autoPatchRate, summary.autoPatchRate, ">= 75.0%", summary.autoPatchRate >= 0.75],
      ["Control Abstention (no_bug + login)", baseline.controlAccuracy, summary.controlAccuracy, "= 100.0%", summary.controlAccuracy >= 1.0],
      ["Overall 3-Way Status Accuracy", baseline.overallStatusAccuracy, summary.overallStatusAccuracy, "diagnostic", true],
    ];
    for (const [label, bVal, pVal, thresh, ok] of rows) {
      const diff = (pVal - bVal) * 100;
      const sign = diff > 0 ? "+" : "";
      lines.push(`| ${label} | ${pct(bVal)} | ${pct(pVal)} | ${sign}${diff.toFixed(1)} pp | ${thresh} | ${ok ? "PASS" : "FAIL"} |`);
    }
  } else {
    lines.push("| Gate | Score | Pass Mark | Status |");
    lines.push("| --- | ---: | --- | :---: |");
    for (const g of summary.gates) {
      lines.push(`| ${g.name} | ${pct(g.value)} | ${g.threshold} | ${g.passed ? "PASS" : "FAIL"} |`);
    }
  }
  lines.push("");
  lines.push(`- **Self-Heal Saves:** ${summary.selfHealSaves} case(s) recovered from selector/test errors via live Chromium loop`);
  lines.push(`- **Avg Latency / Total Tokens:** ${summary.avgLatencySec}s avg | ${summary.totalTokens} tokens`);
  lines.push(`- **Overall Gate Verdict:** **${summary.allGatesPassed ? "PASS" : "FAIL"}**`);
  return lines.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const predIdx = args.indexOf("--results");
  if (predIdx < 0) {
    console.error("Usage: node eval/score.ts --results <file.json> [--baseline <file.json>] [--split dev|heldout]");
    process.exit(1);
  }
  const splitIdx = args.indexOf("--split");
  const split = (splitIdx >= 0 ? args[splitIdx + 1] : "dev") as "dev" | "heldout" | "all";
  const manifest = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "benchmarks/manifest.json"), "utf8")) as BenchmarkManifest;
  const results = JSON.parse(fs.readFileSync(args[predIdx + 1], "utf8")) as EvalResultFile;
  const baseIdx = args.indexOf("--baseline");
  const baseSummary = baseIdx >= 0
    ? scoreEvalResults(manifest, JSON.parse(fs.readFileSync(args[baseIdx + 1], "utf8")) as EvalResultFile, split)
    : undefined;
  const summary = scoreEvalResults(manifest, results, split, baseSummary);
  console.log(formatEvalMarkdown(summary, baseSummary));
  process.exit(summary.allGatesPassed ? 0 : 2);
}
