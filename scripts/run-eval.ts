#!/usr/bin/env node
/**
 * Step 4 Live Evaluation Runner (scripts/run-eval.ts)
 *
 * Runs BOTH the full DepositProof pipeline AND the single plain-prompt baseline
 * against NVIDIA Nemotron 3.5 Super VL on Nebius Token Factory, saves raw results,
 * and scores both against locked pass marks in PLAN.md.
 *
 * Usage:
 *   node scripts/run-eval.ts --split dev
 *   node scripts/run-eval.ts --split heldout
 */

import fs from "node:fs";
import path from "node:path";
import {
  formatMarkdownReport,
  scorePredictions,
  type ManifestFile,
  type PredictionFile,
  type PredictionRecord,
} from "../eval/score.ts";
import { runPlainPromptBaseline } from "../src/pipeline/baseline.ts";
import { MissingNebiusApiKeyError, NebiusClient } from "../src/pipeline/nebius-client.ts";
import { runDepositProofPipeline } from "../src/pipeline/orchestrator.ts";
import type { ComparisonReport } from "../src/pipeline/types.ts";

const ROOT = process.cwd();
const splitIdx = process.argv.indexOf("--split");
const split = (splitIdx >= 0 ? process.argv[splitIdx + 1] : "dev") as "dev" | "heldout";
if (split !== "dev" && split !== "heldout") {
  console.error("Usage: node scripts/run-eval.ts --split dev|heldout");
  process.exit(1);
}

function toPredictionRecord(caseId: string, report: ComparisonReport): PredictionRecord {
  const topPair = report.matchedPairs[0];
  return {
    caseId,
    predictedLabel: report.overallLabel ?? "cant_tell",
    disclaimerPresent: Boolean(report.disclaimer && report.disclaimer.length > 10),
    privacyAudit: {
      metadataStripped: report.privacyAudit.metadataStripped,
      uploadsDeleted: report.privacyAudit.uploadsDeleted,
      locationTagsAfter: report.privacyAudit.locationTagsAfter.length,
    },
    moveInTimestampSec: topPair?.moveInTimestampSec ?? null,
    moveOutTimestampSec: topPair?.moveOutTimestampSec ?? null,
    rationale: report.findings.map((f) => `${f.label}: ${f.summary}`).join(" | "),
  };
}

async function main() {
  let client: NebiusClient;
  try {
    client = new NebiusClient();
    const resolution = await client.resolveLiveModelId();
    if (!resolution.resolvedId) {
      console.error(
        `Configured model "${client.modelId}" not found on Nebius Token Factory. Run "npm run nebius:check" to inspect available models.`,
      );
      process.exit(2);
    }
    if (resolution.matchType !== "exact") {
      console.log(`Auto-resolved Nebius model ID -> ${resolution.resolvedId} (${resolution.matchType})`);
    }
  } catch (err) {
    if (err instanceof MissingNebiusApiKeyError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const limitIdx = process.argv.indexOf("--limit");
  const limit = limitIdx >= 0 ? Number(process.argv[limitIdx + 1]) : undefined;
  const concIdx = process.argv.indexOf("--concurrency");
  const concurrency = Math.max(1, Math.min(8, concIdx >= 0 ? Number(process.argv[concIdx + 1]) || 4 : 4));
  const includeNativeVideo = process.argv.includes("--native-video");

  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "tests/fixtures/manifest.json"), "utf8"),
  ) as ManifestFile;
  const allSplitCases = manifest.cases.filter((c) => c.split === split);
  const cases = limit && Number.isFinite(limit) && limit > 0 ? allSplitCases.slice(0, limit) : allSplitCases;

  const outDir = path.join(ROOT, "eval/results");
  fs.mkdirSync(outDir, { recursive: true });

  const pipelinePreds: PredictionRecord[] = new Array(cases.length);
  const baselinePreds: PredictionRecord[] = new Array(cases.length);
  const rawReports: Record<string, { pipeline: ComparisonReport; baseline: ComparisonReport }> = {};

  console.log(
    `Starting LIVE evaluation on ${cases.length} ${split} cases (concurrency=${concurrency}, nativeVideo=${includeNativeVideo}) using ${client.modelId}...`,
  );

  let nextIdx = 0;
  let completed = 0;
  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= cases.length) return;
      const tc = cases[idx];
      const inPath = path.join(ROOT, tc.moveInVideo);
      const outPath = path.join(ROOT, tc.moveOutVideo);

      const [pipeReport, baseReport] = await Promise.all([
        runDepositProofPipeline(inPath, outPath, { nebiusClient: client, includeNativeVideo }),
        runPlainPromptBaseline(inPath, outPath, client),
      ]);

      pipelinePreds[idx] = toPredictionRecord(tc.id, pipeReport);
      baselinePreds[idx] = toPredictionRecord(tc.id, baseReport);
      rawReports[tc.id] = { pipeline: pipeReport, baseline: baseReport };
      completed++;
      console.log(
        `  [${completed}/${cases.length}] ${tc.id} (expected=${tc.expectedLabel}) -> pipeline=${pipeReport.overallLabel} | baseline=${baseReport.overallLabel}`,
      );
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, () => worker()));

  const timestamp = new Date().toISOString();
  const pipelineFile: PredictionFile = {
    runType: "pipeline",
    modelId: client.modelId,
    split,
    generatedAt: timestamp,
    predictions: pipelinePreds,
  };
  const baselineFile: PredictionFile = {
    runType: "baseline",
    modelId: client.modelId,
    split,
    generatedAt: timestamp,
    predictions: baselinePreds,
  };

  fs.writeFileSync(path.join(outDir, `pipeline-${split}.json`), JSON.stringify(pipelineFile, null, 2));
  fs.writeFileSync(path.join(outDir, `baseline-${split}.json`), JSON.stringify(baselineFile, null, 2));
  fs.writeFileSync(path.join(outDir, `raw-${split}.json`), JSON.stringify(rawReports, null, 2));

  const baselineSummary = scorePredictions(manifest, baselineFile, split);
  const pipelineSummary = scorePredictions(manifest, pipelineFile, split, baselineSummary);
  const md = formatMarkdownReport(pipelineSummary, baselineSummary);
  fs.writeFileSync(path.join(outDir, `report-${split}.md`), md + "\n");

  console.log("\n" + md);
  process.exit(pipelineSummary.allGatesPassed ? 0 : 2);
}

await main();
