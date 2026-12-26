#!/usr/bin/env node
/**
 * Real Multi-File Open-Source Validation Runner (scripts/run-oss-eval.ts)
 * Runs PixelRepro live on MIT-licensed tastejs/todomvc (11 source files per repo),
 * recording RED broken replay & GREEN patched replay MP4 videos!
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runPixelReproPipeline } from "../src/agent/pipeline.ts";
import { NebiusClient } from "../src/nebius/client.ts";

const ROOT = process.cwd();

interface OssManifest {
  upstream: string;
  cases: {
    id: string;
    repoDir: string;
    entryRelPath: string;
    videoPath: string;
    bugFile: string;
    description: string;
  }[];
}

async function main() {
  const client = new NebiusClient();
  await client.resolveLiveModels();
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "benchmarks/oss/manifest.json"), "utf8"),
  ) as OssManifest;

  console.log(`Running PixelRepro on ${manifest.cases.length} real multi-file OSS repos (${manifest.upstream})...`);
  const outRoot = path.join(ROOT, "eval/results/oss");
  fs.mkdirSync(outRoot, { recursive: true });

  const results = await Promise.all(
    manifest.cases.map(async (tc) => {
      const repoDir = path.join(ROOT, tc.repoDir);
      const entryUrl = pathToFileURL(path.join(repoDir, tc.entryRelPath)).href;
      const videoPath = path.join(ROOT, tc.videoPath);
      const artifactsDir = path.join(outRoot, tc.id);

      const report = await runPixelReproPipeline({
        videoPath,
        targetUrl: entryUrl,
        sourcePath: repoDir,
        entryRelPath: tc.entryRelPath,
        artifactsDir,
        nebiusClient: client,
      });

      fs.writeFileSync(path.join(artifactsDir, "report.json"), JSON.stringify(report, null, 2));
      return { tc, report };
    }),
  );

  console.log("\n| OSS Case (11-file TodoMVC) | Files Read | Localized File | Broken Repro (RED) | Auto-Patch (GREEN) | Replay Videos | Time |");
  console.log("| --- | ---: | --- | :---: | :---: | :---: | ---: |");
  let allPass = true;
  for (const { tc, report } of results) {
    const ok = report.reproductionVerifiedOnBroken && Boolean(report.patchVerification?.verifiedRedToGreen);
    if (!ok) allPass = false;
    const filesRead = report.artifacts?.sourceFilesRead.length ?? 0;
    const localized = report.proposedPatch?.fileName ?? "(none)";
    const hasBothReplays = Boolean(report.artifacts?.brokenReplayVideoPath && report.artifacts?.fixedReplayVideoPath);
    console.log(
      `| ${tc.id} | ${filesRead} | \`${localized}\` | ${report.reproductionVerifiedOnBroken ? "RED OK" : "NO"} | ${report.patchVerification?.verifiedRedToGreen ? "GREEN OK" : "NO"} | ${hasBothReplays ? "RED+GREEN MP4" : "partial"} | ${(report.latencyMs / 1000).toFixed(1)}s |`,
    );
  }
  process.exit(allPass ? 0 : 2);
}

await main();
