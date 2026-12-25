#!/usr/bin/env node
/**
 * Live Nebius Token Factory Dual-Model Check (scripts/check-nebius.ts)
 * Verifies BOTH nvidia/Nemotron-3.5-Super-VL and nvidia/Nemotron-3_5-Lightning.
 */

import { MissingNebiusApiKeyError, NebiusClient } from "../src/nebius/client.ts";

const runSmoke = process.argv.includes("--smoke");

async function main() {
  try {
    const client = new NebiusClient();
    const { vlModel, fastModel, totalModels } = await client.resolveLiveModels();
    console.log(`Connected to Nebius Token Factory (${totalModels} models).`);
    console.log(`  VL Model:   ${vlModel ?? "NOT FOUND"}`);
    console.log(`  Fast Model: ${fastModel ?? "NOT FOUND"}`);
    if (!vlModel || !fastModel) process.exit(2);

    if (runSmoke) {
      const [vlSmoke, fastSmoke] = await Promise.all([
        client.chatCompletionJson<{ ok: boolean }>(
          [{ role: "user", content: 'Reply with strict JSON only: {"ok": true}' }],
          { model: vlModel, maxTokens: 1024 },
        ),
        client.chatCompletionJson<{ ok: boolean }>(
          [{ role: "user", content: 'Reply with strict JSON only: {"ok": true}' }],
          { model: fastModel, maxTokens: 1024 },
        ),
      ]);
      console.log(`  VL smoke OK:   ${JSON.stringify(vlSmoke.parsed)} (${vlSmoke.totalUsage.totalTokens} tokens)`);
      console.log(`  Fast smoke OK: ${JSON.stringify(fastSmoke.parsed)} (${fastSmoke.totalUsage.totalTokens} tokens)`);
    }
  } catch (err) {
    if (err instanceof MissingNebiusApiKeyError) {
      console.error(err.message);
      process.exit(1);
    }
    console.error("Nebius check failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

await main();
