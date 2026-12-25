#!/usr/bin/env node
/**
 * Live Head-to-Head Benchmark Runner (scripts/run-eval.ts)
 *
 * Runs BOTH:
 * - PixelRepro 5-Stage Agent (Super-VL + Lightning + Live DOM + Self-Healing + Auto-Patch)
 * - Fair Single-Shot Baseline (Super-VL only, no DOM grounding, no self-healing)
 * and objectively executes BOTH generated Playwright tests in real headless Chromium
 * against BROKEN vs FIXED builds!
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  formatEvalMarkdown,
  scoreEvalResults,
  type BenchmarkCase,
  type BenchmarkManifest,
  type CaseEvalRecord,
  type EvalResultFile,
} from "../eval/score.ts";
import { runSingleShotBaseline } from "../src/agent/baseline.ts";
import {
  executePlaywrightScript,
  runPixelReproPipeline,
  verifyPatchRedToGreen,
} from "../src/agent/pipeline.ts";
import { MissingNebiusApiKeyError, NebiusClient } from "../src/nebius/client.ts";
import type { ReproReport } from "../src/types.ts";
import { cleanupTempWorkDir, createTempWorkDir } from "../src/video/normalize.ts";

const ROOT = process.cwd();
const splitIdx = process.argv.indexOf("--split");
const split = (splitIdx >= 0 ? process.argv[splitIdx + 1] : "dev") as "dev" | "heldout";
if (split !== "dev" && split !== "heldout") {
  console.error("Usage: node scripts/run-eval.ts --split dev|heldout [--concurrency 3]");
  process.exit(1);
}
const concIdx = process.argv.indexOf("--concurrency");
const concurrency = Math.max(1, Math.min(6, concIdx >= 0 ? Number(process.argv[concIdx + 1]) || 3 : 3));

async function evaluateReportObjectively(tc: BenchmarkCase, report: ReproReport): Promise<CaseEvalRecord> {
  const brokenUrl = pathToFileURL(path.join(ROOT, tc.brokenSourcePath)).href;
  const fixedUrl = pathToFileURL(path.join(ROOT, tc.fixedSourcePath)).href;

  if (tc.expectedStatus !== "bug_reproducible" || report.status !== "bug_reproducible" || !report.playwrightScript.trim()) {
    return {
      caseId: tc.id,
      expectedStatus: tc.expectedStatus,
      predictedStatus: report.status,
      brokenExitCode: null,
      fixedExitCode: null,
      verifiedReproduction: false,
      autoPatchRedToGreen: false,
      selfHealAttempts: report.selfHealHistory.length,
      selfHealSavedCase: report.selfHealSavedCase,
      apiCalls: report.apiCalls,
      totalTokens: report.tokenUsage.totalTokens,
      latencyMs: report.latencyMs,
    };
  }

  const tmp = createTempWorkDir("pixelrepro-eval-");
  try {
    const scriptPath = path.join(tmp, `${tc.id}.py`);
    fs.writeFileSync(scriptPath, report.playwrightScript, "utf8");
    const [brokenRun, fixedRun] = await Promise.all([
      executePlaywrightScript(scriptPath, brokenUrl, 25),
      executePlaywrightScript(scriptPath, fixedUrl, 25),
    ]);

    const verifiedReproduction = brokenRun.exitCode !== 0 && fixedRun.exitCode === 0;
    let autoPatchRedToGreen = Boolean(report.patchVerification?.verifiedRedToGreen);

    // For baseline (which doesn't run Stage 5 itself), objectively test its proposed patch too so comparison is 100% fair!
    if (report.mode === "single_shot_baseline" && verifiedReproduction && report.proposedPatch?.search) {
      const pv = await verifyPatchRedToGreen(
        path.join(ROOT, tc.brokenSourcePath),
        report.proposedPatch,
        scriptPath,
        path.join(tmp, "patched"),
        25,
      );
      autoPatchRedToGreen = pv.verifiedRedToGreen;
    }

    return {
      caseId: tc.id,
      expectedStatus: tc.expectedStatus,
      predictedStatus: report.status,
      brokenExitCode: brokenRun.exitCode,
      fixedExitCode: fixedRun.exitCode,
      verifiedReproduction,
      autoPatchRedToGreen,
      selfHealAttempts: report.selfHealHistory.length,
      selfHealSavedCase: report.selfHealSavedCase,
      apiCalls: report.apiCalls,
      totalTokens: report.tokenUsage.totalTokens,
      latencyMs: report.latencyMs,
      errorSnippet:
        fixedRun.exitCode !== 0
          ? `fixed_err: ${fixedRun.stderr.trim().split("\n").slice(-1)[0] ?? ""}`
          : brokenRun.exitCode === 0
            ? "broken_passed_without_catching_bug"
            : undefined,
    };
  } finally {
    cleanupTempWorkDir(tmp);
  }
}

async function main() {
  let client: NebiusClient;
  try {
    client = new NebiusClient();
    const res = await client.resolveLiveModels();
    if (!res.vlModel || !res.fastModel) {
      console.error(`Missing required live Nebius models (VL=${res.vlModel}, Fast=${res.fastModel}).`);
      process.exit(2);
    }
  } catch (err) {
    if (err instanceof MissingNebiusApiKeyError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "benchmarks/manifest.json"), "utf8"),
  ) as BenchmarkManifest;
  const cases = manifest.cases.filter((c) => c.split === split);

  const outDir = path.join(ROOT, "eval/results");
  fs.mkdirSync(outDir, { recursive: true });

  const agentRecords: CaseEvalRecord[] = new Array(cases.length);
  const baseRecords: CaseEvalRecord[] = new Array(cases.length);
  const rawReports: Record<string, { agent: ReproReport; baseline: ReproReport }> = {};

  console.log(`Running LIVE PixelRepro vs Single-Shot Baseline on ${cases.length} ${split} cases (concurrency=${concurrency})...`);
  console.log(`  VL=${client.vlModelId} | Fast=${client.fastModelId}`);

  let nextIdx = 0;
  let done = 0;
  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= cases.length) return;
      const tc = cases[idx];
      const videoPath = path.join(ROOT, tc.videoPath);
      const sourcePath = path.join(ROOT, tc.brokenSourcePath);
      const targetUrl = pathToFileURL(sourcePath).href;

      const runSafe = async <T>(fn: () => Promise<T>, label: string): Promise<T | null> => {
        try {
          return await fn();
        } catch (err) {
          console.error(`  [ERR ${tc.id} ${label}]: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }
      };

      const [agentReport, baseReport] = await Promise.all([
        runSafe(() => runPixelReproPipeline({ videoPath, targetUrl, sourcePath, nebiusClient: client }), "agent"),
        runSafe(() => runSingleShotBaseline({ videoPath, sourcePath, nebiusClient: client }), "baseline"),
      ]);

      const fallbackRecord = (modeErr: string): CaseEvalRecord => ({
        caseId: tc.id,
        expectedStatus: tc.expectedStatus,
        predictedStatus: "no_bug_observed",
        brokenExitCode: null,
        fixedExitCode: null,
        verifiedReproduction: false,
        autoPatchRedToGreen: false,
        selfHealAttempts: 0,
        selfHealSavedCase: false,
        apiCalls: 0,
        totalTokens: 0,
        latencyMs: 0,
        errorSnippet: modeErr,
      });

      const [agentRec, baseRec] = await Promise.all([
        agentReport ? evaluateReportObjectively(tc, agentReport) : Promise.resolve(fallbackRecord("agent_runtime_error")),
        baseReport ? evaluateReportObjectively(tc, baseReport) : Promise.resolve(fallbackRecord("baseline_runtime_error")),
      ]);

      agentRecords[idx] = agentRec;
      baseRecords[idx] = baseRec;
      if (agentReport && baseReport) {
        rawReports[tc.id] = { agent: agentReport, baseline: baseReport };
      }
      done++;

      const fmt = (r: CaseEvalRecord) =>
        tc.expectedStatus === "bug_reproducible"
          ? `${r.predictedStatus}(repro=${r.verifiedReproduction ? "OK" : "NO"},patch=${r.autoPatchRedToGreen ? "OK" : "NO"},heals=${r.selfHealAttempts})`
          : `${r.predictedStatus}(${r.predictedStatus === tc.expectedStatus ? "OK" : "WRONG"})`;

      console.log(`  [${done}/${cases.length}] ${tc.id} -> agent=${fmt(agentRec)} | base=${fmt(baseRec)}`);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, () => worker()));

  const ts = new Date().toISOString();
  const agentFile: EvalResultFile = {
    runType: "pixelrepro_agent",
    split,
    models: { vlModel: client.vlModelId, fastModel: client.fastModelId },
    generatedAt: ts,
    records: agentRecords,
  };
  const baseFile: EvalResultFile = {
    runType: "single_shot_baseline",
    split,
    models: { vlModel: client.vlModelId },
    generatedAt: ts,
    records: baseRecords,
  };

  fs.writeFileSync(path.join(outDir, `agent-${split}.json`), JSON.stringify(agentFile, null, 2));
  fs.writeFileSync(path.join(outDir, `baseline-${split}.json`), JSON.stringify(baseFile, null, 2));
  fs.writeFileSync(path.join(outDir, `raw-${split}.json`), JSON.stringify(rawReports, null, 2));

  const baseSummary = scoreEvalResults(manifest, baseFile, split);
  const agentSummary = scoreEvalResults(manifest, agentFile, split, baseSummary);
  const md = formatEvalMarkdown(agentSummary, baseSummary);
  fs.writeFileSync(path.join(outDir, `report-${split}.md`), md + "\n");

  console.log("\n" + md);
  process.exit(agentSummary.allGatesPassed ? 0 : 2);
}

await main();
