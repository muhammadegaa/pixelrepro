#!/usr/bin/env node
/**
 * PixelRepro CLI Runner (scripts/repro-cli.ts)
 *
 * Usage:
 *   npm run repro -- --video bug.mp4 --url file:///path/to/app.html --source app.html --html report.html --md issue.md
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runPixelReproPipeline } from "../src/agent/pipeline.ts";
import { MissingNebiusApiKeyError, NebiusClient } from "../src/nebius/client.ts";
import { exportGitHubIssueMarkdown, exportHtmlReport } from "../src/report/export.ts";

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const videoPath = typeof args["video"] === "string" ? path.resolve(args["video"]) : "";
  const sourcePath = typeof args["source"] === "string" ? path.resolve(args["source"]) : undefined;
  const targetUrl =
    typeof args["url"] === "string"
      ? args["url"]
      : sourcePath
        ? pathToFileURL(sourcePath).href
        : "";

  if (!videoPath || !targetUrl || !fs.existsSync(videoPath)) {
    console.error("Usage: npm run repro -- --video <bug.mp4> --url <url> [--source <file.html>] [--html out.html] [--md out.md] [--json out.json] [--script out.py]");
    process.exit(1);
  }

  let client: NebiusClient;
  try {
    client = new NebiusClient();
    await client.resolveLiveModels();
  } catch (err) {
    if (err instanceof MissingNebiusApiKeyError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const report = await runPixelReproPipeline({
    videoPath,
    targetUrl,
    sourcePath,
    nebiusClient: client,
  });

  if (typeof args["html"] === "string") {
    const p = path.resolve(args["html"]);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, exportHtmlReport(report), "utf8");
    console.log(`Wrote HTML report: ${p}`);
  }
  if (typeof args["md"] === "string") {
    const p = path.resolve(args["md"]);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, exportGitHubIssueMarkdown(report), "utf8");
    console.log(`Wrote GitHub Issue Markdown: ${p}`);
  }
  if (typeof args["json"] === "string") {
    const p = path.resolve(args["json"]);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(report, null, 2), "utf8");
    console.log(`Wrote JSON report: ${p}`);
  }
  if (typeof args["script"] === "string" && report.playwrightScript) {
    const p = path.resolve(args["script"]);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, report.playwrightScript, "utf8");
    console.log(`Wrote Playwright test: ${p}`);
  }

  console.log("");
  console.log(`Status:       ${report.status} (${report.statusReason})`);
  console.log(`Reproduced:   ${report.reproductionVerifiedOnBroken ? "YES (RED)" : "NO"}`);
  console.log(`Auto-Patch:   ${report.patchVerification?.verifiedRedToGreen ? "VERIFIED RED->GREEN" : "N/A"}`);
  console.log(`Self-Heals:   ${report.selfHealHistory.length} run(s) (saved=${report.selfHealSavedCase})`);
  console.log(`Tokens/Time:  ${report.tokenUsage.totalTokens} tokens in ${(report.latencyMs / 1000).toFixed(1)}s`);
}

await main();
