#!/usr/bin/env node
/**
 * Runs Stages 0, 1, and 2 (privacy scrub, clear frame selection, cross-video area matching,
 * and deterministic blur/exposure/unmatched gating) on real synthetic MP4 pairs WITHOUT calling
 * Nebius Token Factory. Defaults to `--split dev` so `heldout` stays completely blind.
 */

import fs from "node:fs";
import path from "node:path";
import type { ManifestFile } from "../eval/score.ts";
import { runDepositProofPipeline } from "../src/pipeline/orchestrator.ts";

const ROOT = process.cwd();
const manifestPath = path.join(ROOT, "tests/fixtures/manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as ManifestFile;

const splitArgIdx = process.argv.indexOf("--split");
const split = (splitArgIdx >= 0 ? process.argv[splitArgIdx + 1] : "dev") as "dev" | "heldout";
if (split !== "dev" && split !== "heldout") {
  console.error("Invalid --split value. Use dev or heldout.");
  process.exit(1);
}

const cases = manifest.cases.filter((c) => c.split === split);
let gateMatches = 0;
let privacyPassed = 0;
let gpsCasesSeen = 0;
let gpsCasesStripped = 0;

console.log(`Running offline pipeline Stages 0-2 on ${cases.length} ${split} synthetic MP4 pairs...`);
console.log("");
console.log("| Case | Expected Gate | Actual Gate | Sharp(out) | Luma(out) | Match | GPS Scrub | Status |");
console.log("| --- | --- | --- | ---: | ---: | ---: | :---: | :---: |");

for (const tc of cases) {
  const inPath = path.join(ROOT, tc.moveInVideo);
  const outPath = path.join(ROOT, tc.moveOutVideo);
  const report = await runDepositProofPipeline(inPath, outPath, { offlineStagesOnly: true });

  const actualGate = report.localPrecheck.localGateOutcome;
  const okGate = actualGate === tc.expectedLocalGate;
  if (okGate) gateMatches++;

  const privOk =
    report.privacyAudit.metadataStripped &&
    report.privacyAudit.uploadsDeleted &&
    report.privacyAudit.locationTagsAfter.length === 0;
  if (privOk) privacyPassed++;

  if (tc.hasFakeGpsMetadata) {
    gpsCasesSeen++;
    if (report.privacyAudit.locationTagsBefore.length > 0 && report.privacyAudit.locationTagsAfter.length === 0) {
      gpsCasesStripped++;
    }
  }

  const outQ = report.localPrecheck.moveOutQuality;
  const gpsStr = tc.hasFakeGpsMetadata
    ? `${report.privacyAudit.locationTagsBefore.length}->${report.privacyAudit.locationTagsAfter.length}`
    : "clean";

  console.log(
    `| ${tc.id} | ${tc.expectedLocalGate} | ${actualGate} | ${outQ.medianSharpness.toFixed(1)} | ${outQ.medianMeanLuma.toFixed(1)} | ${report.localPrecheck.bestMatchScore.toFixed(3)} | ${gpsStr} | ${okGate && privOk ? "PASS" : "FAIL"} |`,
  );
}

console.log("");
console.log(`Offline Stage 0-2 Summary (${split}):`);
console.log(`- Local Quality & Matching Gate Accuracy: ${gateMatches}/${cases.length} (${((gateMatches / cases.length) * 100).toFixed(1)}%)`);
console.log(`- Privacy Scrub & Ephemeral Cleanup:      ${privacyPassed}/${cases.length} (${((privacyPassed / cases.length) * 100).toFixed(1)}%)`);
console.log(`- Injected GPS Tag Removal Verified:      ${gpsCasesStripped}/${gpsCasesSeen}`);
console.log(`- Stages 3-4 (Nemotron 3.5 Super VL):     NOT RUN (awaiting NEBIUS_API_KEY in .env)`);

process.exit(gateMatches === cases.length && privacyPassed === cases.length ? 0 : 1);
