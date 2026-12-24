import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scorePredictions, type ManifestFile, type PredictionFile } from "../../eval/score.ts";
import { buildCompareContentParts, selectPairsForComparison } from "../../src/pipeline/compare.ts";
import { recommendedKeyframeCount } from "../../src/pipeline/frames.ts";
import {
  extractJsonObject,
  MissingNebiusApiKeyError,
  NebiusClient,
  resolveMatchingModelId,
} from "../../src/pipeline/nebius-client.ts";
import { runDepositProofPipeline } from "../../src/pipeline/orchestrator.ts";
import { needsPhoneNormalization, scrubVideoMetadata } from "../../src/pipeline/privacy.ts";
import { EVIDENCE_DISCLAIMER, type MatchedFramePair } from "../../src/pipeline/types.ts";
import { exportReportHtml, exportReportJson } from "../../src/report/export.ts";

const ROOT = process.cwd();
const MANIFEST_PATH = path.join(ROOT, "tests/fixtures/manifest.json");
const HELDOUT_LOCK_PATH = path.join(ROOT, "tests/fixtures/heldout.lock.json");

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

test("manifest and held-out SHA-256 lock are intact and explicitly marked synthetic", () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as ManifestFile;
  const lock = JSON.parse(fs.readFileSync(HELDOUT_LOCK_PATH, "utf8")) as {
    caseCount: number;
    bundleSha256: string;
    files: Record<string, string>;
  };

  assert.equal(manifest.synthetic, true);
  assert.equal(manifest.cases.length, 40);
  const devCases = manifest.cases.filter((c) => c.split === "dev");
  const hoCases = manifest.cases.filter((c) => c.split === "heldout");
  assert.equal(devCases.length, 20);
  assert.equal(hoCases.length, 20);
  assert.equal(lock.caseCount, 20);

  for (const [relPath, expectedHash] of Object.entries(lock.files)) {
    const abs = path.join(ROOT, relPath);
    assert.ok(fs.existsSync(abs), `Missing locked heldout file: ${relPath}`);
    assert.equal(sha256File(abs), expectedHash, `Heldout file modified: ${relPath}`);
  }
});

test("scorer math passes perfect unit_test_fixture and fails high false-new-damage fixture", () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as ManifestFile;
  const devCases = manifest.cases.filter((c) => c.split === "dev");

  // Clearly marked UNIT_TEST_FIXTURE — solely validates scorer arithmetic, NOT real model results
  const perfectFixture: PredictionFile = {
    runType: "unit_test_fixture",
    modelId: "UNIT_TEST_ONLY",
    split: "dev",
    generatedAt: "2026-12-24T00:00:00.000Z",
    predictions: devCases.map((c) => ({
      caseId: c.id,
      predictedLabel: c.expectedLabel,
      disclaimerPresent: true,
      privacyAudit: { metadataStripped: true, uploadsDeleted: true, locationTagsAfter: 0 },
      moveInTimestampSec: 1.0,
      moveOutTimestampSec: 1.0,
    })),
  };

  const noisyBaselineFixture: PredictionFile = {
    runType: "unit_test_fixture",
    modelId: "UNIT_TEST_ONLY",
    split: "dev",
    generatedAt: "2026-12-24T00:00:00.000Z",
    predictions: devCases.map((c) => ({
      caseId: c.id,
      // Simulate naive model over-reporting lighting/pre-existing/blur as "new" damage
      predictedLabel:
        c.subtype === "unchanged_lighting_shadow" ||
        c.subtype === "preexisting_lighting" ||
        c.subtype === "unclear_motion_blur"
          ? "new"
          : c.expectedLabel,
      disclaimerPresent: true,
      privacyAudit: { metadataStripped: true, uploadsDeleted: true, locationTagsAfter: 0 },
    })),
  };

  const baseScore = scorePredictions(manifest, noisyBaselineFixture, "dev");
  assert.equal(baseScore.allGatesPassed, false);
  assert.equal(baseScore.falseNewDamageCount, 4); // 2 lighting + 1 preexisting_lighting + 1 blur
  assert.equal(baseScore.preexistingCalledNewCount, 1);
  assert.ok(baseScore.falseNewDamageRate > 0.15);

  const perfectScore = scorePredictions(manifest, perfectFixture, "dev", baseScore);
  assert.equal(perfectScore.allGatesPassed, true);
  assert.equal(perfectScore.overallAccuracy, 1);
  assert.equal(perfectScore.falseNewDamageRate, 0);
  assert.equal(perfectScore.abstentionRecall, 1);
});

test("extractJsonObject handles raw JSON, fenced JSON, and <think> tags", () => {
  assert.deepEqual(extractJsonObject('{"overallLabel":"no_change"}'), { overallLabel: "no_change" });
  assert.deepEqual(
    extractJsonObject('<think>Checking move-in...</think>\n```json\n{"overallLabel":"already_there"}\n```'),
    { overallLabel: "already_there" },
  );
});

test("NebiusClient fails safely with MissingNebiusApiKeyError when key is absent", () => {
  const saved = process.env.NEBIUS_API_KEY;
  delete process.env.NEBIUS_API_KEY;
  try {
    assert.throws(() => new NebiusClient({ apiKey: "" }), MissingNebiusApiKeyError);
  } finally {
    if (saved !== undefined) process.env.NEBIUS_API_KEY = saved;
  }
});

test("Stage 0-2 strips fake GPS metadata, cleans up temp files, and passes clean/lighting/angle dev clips", async () => {
  const reportClean = await runDepositProofPipeline(
    path.join(ROOT, "tests/fixtures/dev/dev_01_unchanged_clean_living/move_in.mp4"),
    path.join(ROOT, "tests/fixtures/dev/dev_01_unchanged_clean_living/move_out.mp4"),
    { offlineStagesOnly: true },
  );

  assert.equal(reportClean.privacyAudit.metadataStripped, true);
  assert.equal(reportClean.privacyAudit.audioStripped, true);
  assert.equal(reportClean.privacyAudit.uploadsDeleted, true);
  assert.ok(reportClean.privacyAudit.locationTagsBefore.length >= 2, "Expected fake GPS tags before scrub");
  assert.equal(reportClean.privacyAudit.locationTagsAfter.length, 0, "Expected zero location tags after scrub");
  assert.equal(reportClean.localPrecheck.localGateOutcome, "pass");
  assert.equal(reportClean.overallLabel, null, "Offline mode must never fabricate model labels");

  const reportLighting = await runDepositProofPipeline(
    path.join(ROOT, "tests/fixtures/dev/dev_03_unchanged_lighting_living/move_in.mp4"),
    path.join(ROOT, "tests/fixtures/dev/dev_03_unchanged_lighting_living/move_out.mp4"),
    { offlineStagesOnly: true },
  );
  assert.equal(reportLighting.localPrecheck.localGateOutcome, "pass");

  const reportAngle = await runDepositProofPipeline(
    path.join(ROOT, "tests/fixtures/dev/dev_05_unchanged_angle_hallway/move_in.mp4"),
    path.join(ROOT, "tests/fixtures/dev/dev_05_unchanged_angle_hallway/move_out.mp4"),
    { offlineStagesOnly: true },
  );
  assert.equal(reportAngle.localPrecheck.localGateOutcome, "pass");
});

test("Stage 1-2 deterministically abstains (cant_tell) on blur, underexposed, and unmatched dev clips", async () => {
  const reportBlur = await runDepositProofPipeline(
    path.join(ROOT, "tests/fixtures/dev/dev_18_cant_tell_blur/move_in.mp4"),
    path.join(ROOT, "tests/fixtures/dev/dev_18_cant_tell_blur/move_out.mp4"),
    { offlineStagesOnly: true },
  );
  assert.equal(reportBlur.localPrecheck.localGateOutcome, "blur");
  assert.equal(reportBlur.overallLabel, "cant_tell");

  const reportDark = await runDepositProofPipeline(
    path.join(ROOT, "tests/fixtures/dev/dev_19_cant_tell_underexposed/move_in.mp4"),
    path.join(ROOT, "tests/fixtures/dev/dev_19_cant_tell_underexposed/move_out.mp4"),
    { offlineStagesOnly: true },
  );
  assert.equal(reportDark.localPrecheck.localGateOutcome, "exposure");
  assert.equal(reportDark.overallLabel, "cant_tell");

  const reportUnmatched = await runDepositProofPipeline(
    path.join(ROOT, "tests/fixtures/dev/dev_20_cant_tell_unmatched_area/move_in.mp4"),
    path.join(ROOT, "tests/fixtures/dev/dev_20_cant_tell_unmatched_area/move_out.mp4"),
    { offlineStagesOnly: true },
  );
  assert.equal(reportUnmatched.localPrecheck.localGateOutcome, "unmatched");
  assert.equal(reportUnmatched.overallLabel, "cant_tell");
});

test("resolveMatchingModelId handles exact, case-insensitive, and Nemotron 3.5 VL fallback IDs", () => {
  assert.deepEqual(
    resolveMatchingModelId("nvidia/Nemotron-3.5-Super-VL", ["nvidia/Nemotron-3.5-Super-VL"]),
    { resolvedId: "nvidia/Nemotron-3.5-Super-VL", matchType: "exact" },
  );
  assert.deepEqual(
    resolveMatchingModelId("nvidia/Nemotron-3.5-Super-VL", ["nvidia/nemotron-3.5-super-vl"]),
    { resolvedId: "nvidia/nemotron-3.5-super-vl", matchType: "case_insensitive" },
  );
  assert.deepEqual(
    resolveMatchingModelId("nvidia/Nemotron-3.5-Super-VL", ["nvidia/Nemotron-3.5-Super-VL-120B"]),
    { resolvedId: "nvidia/Nemotron-3.5-Super-VL-120B", matchType: "nemotron_vl_fallback" },
  );
  assert.deepEqual(
    resolveMatchingModelId("nvidia/Nemotron-3.5-Super-VL", ["meta-llama/Llama-3.3-70B"]),
    { resolvedId: null, matchType: "none" },
  );
});

test("walkthrough frame scaling and chronological pair selection span long room sweeps", () => {
  assert.equal(recommendedKeyframeCount(2.5), 3);
  assert.equal(recommendedKeyframeCount(30), 5);
  assert.equal(recommendedKeyframeCount(90), 10);

  const syntheticPairs: MatchedFramePair[] = Array.from({ length: 10 }, (_, idx) => ({
    pairId: `pair_${idx + 1}`,
    moveInTimestampSec: idx * 4,
    moveOutTimestampSec: idx * 4,
    moveInImagePath: `/tmp/in_${idx}.jpg`,
    moveOutImagePath: `/tmp/out_${idx}.jpg`,
    edgeCosineSim: 0.8,
    lumaZncc: 0.8,
    combinedMatchScore: idx < 3 ? 0.95 : 0.72,
    shiftXFrac: 0,
    shiftYFrac: 0,
    overlapStatus: "matched",
  }));

  const selected = selectPairsForComparison(syntheticPairs, 5);
  assert.equal(selected.length, 5);
  // Must stay chronologically ordered and cover late room sections (t >= 32s), not just early high-score frames
  for (let i = 1; i < selected.length; i++) {
    assert.ok(selected[i].moveOutTimestampSec > selected[i - 1].moveOutTimestampSec);
  }
  assert.ok(selected[selected.length - 1].moveOutTimestampSec >= 32);
});

test("inline scrubbed frame export + printable HTML/JSON evidence pack enforces disclaimer, privacy, and XSS safety", async () => {
  const report = await runDepositProofPipeline(
    path.join(ROOT, "tests/fixtures/dev/dev_18_cant_tell_blur/move_in.mp4"),
    path.join(ROOT, "tests/fixtures/dev/dev_18_cant_tell_blur/move_out.mp4"),
    { offlineStagesOnly: true, includeInlineFrames: true },
  );

  assert.equal(report.privacyAudit.uploadsDeleted, true);
  assert.equal(report.privacyAudit.locationTagsAfter.length, 0);
  assert.equal(report.findings.length, 1);
  assert.ok(report.findings[0].moveInImageRef?.startsWith("data:image/jpeg;base64,"));
  assert.ok(report.findings[0].moveOutImageRef?.startsWith("data:image/jpeg;base64,"));

  const html = exportReportHtml(report, {
    roomName: "Kitchen <script>alert(1)</script>",
    moveInDate: "2025-09-01",
    moveOutDate: "2026-09-01",
    renterOverrides: {
      f_local_gate: { status: "confirmed", note: "Blurry clip noted & confirmed" },
    },
  });

  assert.ok(html.includes(EVIDENCE_DISCLAIMER));
  assert.ok(!html.includes("<script>alert(1)</script>"), "Raw script tag must be escaped");
  assert.ok(html.includes("Kitchen &lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("Blurry clip noted &amp; confirmed"));
  assert.ok(html.includes("data:image/jpeg;base64,"));
  assert.ok(report.privacyAudit.chainOfCustody?.moveInSha256.length === 64);
  assert.ok(report.privacyAudit.chainOfCustody?.moveOutSha256.length === 64);
  assert.ok(html.includes("Original File Chain-of-Custody"));

  const jsonDismissed = JSON.parse(
    exportReportJson(report, {
      roomName: "Kitchen",
      renterOverrides: { f_local_gate: { status: "dismissed" } },
    }),
  ) as { disclaimer: string; findings: unknown[] };

  assert.equal(jsonDismissed.disclaimer, EVIDENCE_DISCLAIMER);
  assert.equal(jsonDismissed.findings.length, 0, "Dismissed findings should be omitted from default export");
});

test("buildCompareContentParts embeds native video_url when within byte cap and falls back cleanly when over cap", () => {
  const moveInMp4 = path.join(ROOT, "tests/fixtures/dev/dev_01_unchanged_clean_living/move_in.mp4");
  const moveOutMp4 = path.join(ROOT, "tests/fixtures/dev/dev_01_unchanged_clean_living/move_out.mp4");
  const previewPng = path.join(ROOT, "tests/fixtures/previews/dev_01_unchanged_clean_living.png");
  const pair: MatchedFramePair = {
    pairId: "pair_1",
    moveInTimestampSec: 1.0,
    moveOutTimestampSec: 1.0,
    moveInImagePath: previewPng,
    moveOutImagePath: previewPng,
    edgeCosineSim: 0.9,
    lumaZncc: 0.9,
    combinedMatchScore: 0.9,
    shiftXFrac: 0,
    shiftYFrac: 0,
    overlapStatus: "matched",
  };

  const withVideo = buildCompareContentParts([pair], 4, {
    cleanMoveInPath: moveInMp4,
    cleanMoveOutPath: moveOutMp4,
  });
  assert.equal(withVideo.usedNativeVideo, true);
  const videoParts = withVideo.content.filter((p) => p.type === "video_url");
  assert.equal(videoParts.length, 2);

  const overCap = buildCompareContentParts([pair], 4, {
    cleanMoveInPath: moveInMp4,
    cleanMoveOutPath: moveOutMp4,
    maxCombinedBytes: 100,
  });
  assert.equal(overCap.usedNativeVideo, false);
  assert.equal(overCap.content.filter((p) => p.type === "video_url").length, 0);
});

test("phone video normalization detects 4K/HEVC/rotated clips and scrubs a 1080p rotated MOV cleanly", async () => {
  assert.equal(
    needsPhoneNormalization({ durationSec: 10, width: 1280, height: 720, codec: "h264", rotationDeg: 0, hasAudio: false, tags: {} }),
    false,
  );
  assert.equal(
    needsPhoneNormalization({ durationSec: 10, width: 1920, height: 1080, codec: "h264", rotationDeg: 0, hasAudio: true, tags: {} }),
    true,
  );
  assert.equal(
    needsPhoneNormalization({ durationSec: 10, width: 1280, height: 720, codec: "hevc", rotationDeg: 0, hasAudio: true, tags: {} }),
    true,
  );
  assert.equal(
    needsPhoneNormalization({ durationSec: 10, width: 1280, height: 720, codec: "h264", rotationDeg: 90, hasAudio: false, tags: {} }),
    true,
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dp-phone-test-"));
  try {
    const rawMov = path.join(tmpDir, "iphone_sample.mov");
    const cleanMp4 = path.join(tmpDir, "clean.mp4");
    execFileSync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=1:size=1920x1080:rate=10",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1",
      "-metadata",
      "location=+51.5074-000.1278/",
      "-metadata:s:v:0",
      "rotate=90",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      rawMov,
    ]);

    const res = await scrubVideoMetadata(rawMov, cleanMp4);
    assert.equal(res.transcodedForNormalization, true);
    assert.ok(res.sensitiveBefore.length >= 1);
    assert.equal(res.sensitiveAfter.length, 0);
    assert.equal(res.afterProbe.hasAudio, false);
    assert.equal(res.afterProbe.codec, "h264");
    assert.ok(Math.max(res.afterProbe.width, res.afterProbe.height) <= 1280);
    assert.ok(Math.min(res.afterProbe.width, res.afterProbe.height) <= 720);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
