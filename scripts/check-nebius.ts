#!/usr/bin/env node
/**
 * Live Nebius Token Factory Model Verification Script (scripts/check-nebius.ts)
 * Run once NEBIUS_API_KEY is placed in .env to verify exact model ID, case-insensitive resolution,
 * and optional multimodal smoke connectivity (`--smoke`).
 */

import { MissingNebiusApiKeyError, NebiusClient } from "../src/pipeline/nebius-client.ts";

const runSmoke = process.argv.includes("--smoke");

async function main() {
  try {
    const client = new NebiusClient();
    const { resolvedId, matchType, availableModels } = await client.resolveLiveModelId();
    const nemotronModels = availableModels.filter((m) => /nemotron/i.test(m.id));

    console.log(`Connected to Nebius Token Factory. Total models returned: ${availableModels.length}`);
    console.log(`Resolved model ID: ${resolvedId ?? "NOT FOUND"} (match=${matchType})`);
    if (resolvedId && matchType !== "exact") {
      console.log(`Tip: set NEBIUS_MODEL_ID=${resolvedId} in .env for an exact match.`);
    }
    console.log("Nemotron models currently listed:");
    for (const m of nemotronModels) {
      console.log(`  - ${m.id}`);
    }

    if (!resolvedId) {
      process.exit(2);
    }

    if (runSmoke) {
      const smoke = await client.chatCompletion(
        [{ role: "user", content: 'Reply with strict JSON only: {"ok": true}' }],
        { temperature: 0, maxTokens: 1024 },
      );
      console.log(
        `Smoke completion OK (${smoke.model}, finish=${smoke.finishReason}, tokens=${JSON.stringify(smoke.usage)}):`,
      );
      console.log(`  content: ${smoke.content.trim().slice(0, 200)}`);
      if (smoke.reasoningContent) {
        console.log(`  reasoning_len: ${smoke.reasoningContent.length} chars`);
      }
    }

    process.exit(0);
  } catch (err) {
    if (err instanceof MissingNebiusApiKeyError) {
      console.error(err.message);
      process.exit(1);
    }
    console.error("Nebius connectivity check failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

await main();
