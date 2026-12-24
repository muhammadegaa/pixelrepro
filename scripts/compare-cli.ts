#!/usr/bin/env node
/**
 * DepositProof CLI Room Comparison & Evidence Pack Generator (scripts/compare-cli.ts)
 *
 * Compares any move-in and move-out room video (MP4/MOV) locally and writes a
 * print-ready HTML/PDF evidence pack and/or JSON report.
 *
 * Usage:
 *   npm run compare -- --in move_in.mov --out move_out.mov --room "Kitchen" --html report.html
 *   npm run compare -- --in move_in.mp4 --out move_out.mp4 --room "Kitchen" --native-video --html report.html --json report.json
 *   npm run compare -- --in move_in.mp4 --out move_out.mp4 --offline --html offline-check.html
 */

import fs from "node:fs";
import path from "node:path";
import { MissingNebiusApiKeyError, NebiusClient } from "../src/pipeline/nebius-client.ts";
import { runDepositProofPipeline } from "../src/pipeline/orchestrator.ts";
import { exportReportHtml, exportReportJson } from "../src/report/export.ts";

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      out[key] = true;
    } else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const inFile = typeof args["in"] === "string" ? path.resolve(args["in"]) : "";
  const outFile = typeof args["out"] === "string" ? path.resolve(args["out"]) : "";

  if (!inFile || !outFile || !fs.existsSync(inFile) || !fs.existsSync(outFile)) {
    console.error(
      "Usage: npm run compare -- --in <move_in.mp4|mov> --out <move_out.mp4|mov> [--room <name>] [--move-in-date YYYY-MM-DD] [--move-out-date YYYY-MM-DD] [--native-video] [--offline] [--html out.html] [--json out.json]",
    );
    process.exit(1);
  }

  const offlineStagesOnly = Boolean(args["offline"]);
  const includeNativeVideo = Boolean(args["native-video"]);
  const roomName = typeof args["room"] === "string" ? args["room"] : "Rental Room";
  const moveInDate = typeof args["move-in-date"] === "string" ? args["move-in-date"] : undefined;
  const moveOutDate = typeof args["move-out-date"] === "string" ? args["move-out-date"] : undefined;

  let nebiusClient: NebiusClient | undefined;
  if (!offlineStagesOnly) {
    try {
      nebiusClient = new NebiusClient();
      const res = await nebiusClient.resolveLiveModelId();
      if (!res.resolvedId) {
        console.error(
          `Configured model "${nebiusClient.modelId}" not found on Nebius Token Factory. Run "npm run nebius:check".`,
        );
        process.exit(2);
      }
    } catch (err) {
      if (err instanceof MissingNebiusApiKeyError) {
        console.error(err.message);
        process.exit(1);
      }
      throw err;
    }
  }

  const report = await runDepositProofPipeline(inFile, outFile, {
    offlineStagesOnly,
    includeInlineFrames: true,
    includeNativeVideo,
    nebiusClient,
  });

  const exportOpts = { roomName, moveInDate, moveOutDate };

  if (typeof args["html"] === "string") {
    const htmlPath = path.resolve(args["html"]);
    fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
    fs.writeFileSync(htmlPath, exportReportHtml(report, exportOpts), "utf8");
    console.log(`Wrote printable HTML evidence pack: ${htmlPath}`);
  }

  if (typeof args["json"] === "string") {
    const jsonPath = path.resolve(args["json"]);
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    fs.writeFileSync(jsonPath, exportReportJson(report, exportOpts), "utf8");
    console.log(`Wrote JSON evidence pack: ${jsonPath}`);
  }

  console.log("");
  console.log(`Room: ${roomName}`);
  console.log(`Local gate: ${report.localPrecheck.localGateOutcome} (best match=${report.localPrecheck.bestMatchScore.toFixed(3)})`);
  console.log(
    `Privacy: metadataStripped=${report.privacyAudit.metadataStripped}, audioStripped=${report.privacyAudit.audioStripped}, uploadsDeleted=${report.privacyAudit.uploadsDeleted}`,
  );
  console.log(`Overall label: ${report.overallLabel ?? "offline_only (no AI call made)"}`);
  console.log(`Findings: ${report.findings.length}`);
  for (const f of report.findings) {
    console.log(`  - [${f.label}] ${f.area} (in=${f.moveInTimestampSec}s, out=${f.moveOutTimestampSec}s): ${f.summary}`);
  }
}

await main();
