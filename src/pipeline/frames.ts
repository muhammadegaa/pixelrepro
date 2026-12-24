/**
 * Stage 1 — Clear Frame Extraction & Quality Gating (src/pipeline/frames.ts)
 *
 * Pure TypeScript + FFmpeg (no Python/OpenCV dependency required at runtime):
 * - Samples frames within Nemotron 3.5 Super VL limits (<= 2 min, <= 2 FPS at <=720p).
 * - Computes discrete 2D Laplacian variance (sharpness/blur) and luminance/exposure histograms.
 * - Selects temporally spread sharpest keyframes and exports them as clean JPEGs.
 * - Deterministically flags severely blurry, pitch-dark, or glare-washed clips.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ClipQualityReport, ExtractedFrame, FrameQualityMetrics } from "./types.ts";

const execFileAsync = promisify(execFile);

export const QUALITY_THRESHOLDS = {
  // Analysis grid for fast, resolution-normalized sharpness & exposure scoring
  scoreWidth: 320,
  scoreHeight: 180,
  // Downsampled grid kept for cross-video structural area matching
  matchWidth: 80,
  matchHeight: 45,
  // Sharpness threshold on 320x180 luma Laplacian variance
  minSharpnessLaplacianVar: 22.0,
  // Exposure guardrails
  minMeanLuma: 38.0,
  maxMeanLuma: 245.0,
  maxDarkClipRatio: 0.55,
  maxBrightClipRatio: 0.65,
  minDynamicRangeP95P5: 28.0,
  // Nemotron 3.5 Super VL documented video ceilings
  maxVideoDurationSec: 120,
  maxSampledFrames: 128,
} as const;

export interface FrameExtractionOptions {
  sampleFps?: number;
  maxKeyframes?: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function computeFrameQuality(
  rgb: Uint8Array,
  width: number,
  height: number,
  index: number,
  timestampSec: number,
): FrameQualityMetrics {
  const n = width * height;
  const luma = new Float32Array(n);
  const hist = new Uint32Array(256);

  let sum = 0;
  let darkCount = 0;
  let brightCount = 0;

  for (let i = 0; i < n; i++) {
    const r = rgb[i * 3];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = y;
    sum += y;
    const bin = Math.max(0, Math.min(255, Math.round(y)));
    hist[bin]++;
    if (y < 24) darkCount++;
    if (y >= 252) brightCount++;
  }

  const meanLuma = sum / n;
  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const d = luma[i] - meanLuma;
    varSum += d * d;
  }
  const lumaStdDev = Math.sqrt(varSum / n);

  // Percentiles p5 and p95 from luma histogram
  const p5Target = Math.floor(n * 0.05);
  const p95Target = Math.floor(n * 0.95);
  let cum = 0;
  let p5 = 0;
  let p95 = 255;
  let foundP5 = false;
  for (let b = 0; b < 256; b++) {
    cum += hist[b];
    if (!foundP5 && cum >= p5Target) {
      p5 = b;
      foundP5 = true;
    }
    if (cum >= p95Target) {
      p95 = b;
      break;
    }
  }
  const dynamicRangeP95P5 = p95 - p5;

  // 4-neighbor discrete Laplacian variance on interior pixels
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const lap =
        luma[idx - width] +
        luma[idx + width] +
        luma[idx - 1] +
        luma[idx + 1] -
        4 * luma[idx];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount++;
    }
  }
  const lapMean = lapSum / Math.max(1, lapCount);
  const sharpnessLaplacianVar = Math.max(0, lapSqSum / Math.max(1, lapCount) - lapMean * lapMean);

  const darkClipRatio = darkCount / n;
  const brightClipRatio = brightCount / n;

  const rejectionReasons: string[] = [];
  if (sharpnessLaplacianVar < QUALITY_THRESHOLDS.minSharpnessLaplacianVar) {
    rejectionReasons.push(`blur(lapVar=${sharpnessLaplacianVar.toFixed(1)})`);
  }
  if (meanLuma < QUALITY_THRESHOLDS.minMeanLuma || darkClipRatio > QUALITY_THRESHOLDS.maxDarkClipRatio) {
    rejectionReasons.push(`underexposed(mean=${meanLuma.toFixed(1)},dark=${(darkClipRatio * 100).toFixed(0)}%)`);
  }
  if (meanLuma > QUALITY_THRESHOLDS.maxMeanLuma || brightClipRatio > QUALITY_THRESHOLDS.maxBrightClipRatio) {
    rejectionReasons.push(`glare_overexposed(mean=${meanLuma.toFixed(1)},bright=${(brightClipRatio * 100).toFixed(0)}%)`);
  }
  if (dynamicRangeP95P5 < QUALITY_THRESHOLDS.minDynamicRangeP95P5) {
    rejectionReasons.push(`low_contrast(range=${dynamicRangeP95P5})`);
  }

  return {
    index,
    timestampSec: Number(timestampSec.toFixed(2)),
    width,
    height,
    sharpnessLaplacianVar: Number(sharpnessLaplacianVar.toFixed(2)),
    meanLuma: Number(meanLuma.toFixed(2)),
    lumaStdDev: Number(lumaStdDev.toFixed(2)),
    darkClipRatio: Number(darkClipRatio.toFixed(4)),
    brightClipRatio: Number(brightClipRatio.toFixed(4)),
    dynamicRangeP95P5,
    qualityPass: rejectionReasons.length === 0,
    rejectionReasons,
  };
}

function downsampleRgb(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8Array {
  const dst = new Uint8Array(dstW * dstH * 3);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.max(sy0 + 1, Math.min(srcH, Math.floor((y + 1) * scaleY)));
    for (let x = 0; x < dstW; x++) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.max(sx0 + 1, Math.min(srcW, Math.floor((x + 1) * scaleX)));
      let r = 0;
      let g = 0;
      let b = 0;
      let cnt = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const row = sy * srcW;
        for (let sx = sx0; sx < sx1; sx++) {
          const i = (row + sx) * 3;
          r += src[i];
          g += src[i + 1];
          b += src[i + 2];
          cnt++;
        }
      }
      const o = (y * dstW + x) * 3;
      dst[o] = Math.round(r / cnt);
      dst[o + 1] = Math.round(g / cnt);
      dst[o + 2] = Math.round(b / cnt);
    }
  }
  return dst;
}

async function decodeRawFrames(
  videoPath: string,
  sampleFps: number,
  width: number,
  height: number,
): Promise<Uint8Array[]> {
  const { stdout } = await execFileAsync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      videoPath,
      "-vf",
      `fps=${sampleFps},scale=${width}:${height}:flags=area`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-",
    ],
    { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
  );

  const buf = stdout as unknown as Buffer;
  const frameBytes = width * height * 3;
  const count = Math.floor(buf.length / frameBytes);
  const frames: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    frames.push(new Uint8Array(buf.buffer, buf.byteOffset + i * frameBytes, frameBytes));
  }
  return frames;
}

async function exportSingleKeyframeJpeg(
  videoPath: string,
  timestampSec: number,
  outJpegPath: string,
): Promise<void> {
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-ss",
    timestampSec.toFixed(3),
    "-i",
    videoPath,
    "-frames:v",
    "1",
    "-q:v",
    "3",
    outJpegPath,
  ]);
}

export function recommendedKeyframeCount(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 6) return 3;
  // Scale cleanly across longer room walkthroughs (up to 10 evenly spread keyframes within 120s)
  return Math.max(3, Math.min(10, Math.ceil(durationSec / 6)));
}

export async function extractClearFrames(
  videoPath: string,
  durationSec: number,
  outDir: string,
  prefix: string,
  opts: FrameExtractionOptions = {},
): Promise<ClipQualityReport> {
  fs.mkdirSync(outDir, { recursive: true });

  const requestedFps = opts.sampleFps ?? 2;
  const maxKeyframes = opts.maxKeyframes ?? recommendedKeyframeCount(durationSec);
  const effectiveDuration = Math.min(durationSec || 2.5, QUALITY_THRESHOLDS.maxVideoDurationSec);
  const cappedFps = Math.min(requestedFps, QUALITY_THRESHOLDS.maxSampledFrames / Math.max(0.5, effectiveDuration));

  const rawFrames = await decodeRawFrames(
    videoPath,
    cappedFps,
    QUALITY_THRESHOLDS.scoreWidth,
    QUALITY_THRESHOLDS.scoreHeight,
  );

  if (rawFrames.length === 0) {
    return {
      durationSec,
      sampledFrameCount: 0,
      passingFrameCount: 0,
      status: "unusable_empty",
      reason: "No decodable frames extracted from video.",
      medianSharpness: 0,
      medianMeanLuma: 0,
      medianDarkClipRatio: 0,
      medianBrightClipRatio: 0,
      selectedFrames: [],
    };
  }

  const allMetrics = rawFrames.map((rgb, idx) =>
    computeFrameQuality(
      rgb,
      QUALITY_THRESHOLDS.scoreWidth,
      QUALITY_THRESHOLDS.scoreHeight,
      idx,
      (idx + 0.5) / cappedFps,
    ),
  );

  const passingIndices = allMetrics.filter((m) => m.qualityPass).map((m) => m.index);
  const medSharp = median(allMetrics.map((m) => m.sharpnessLaplacianVar));
  const medLuma = median(allMetrics.map((m) => m.meanLuma));
  const medDark = median(allMetrics.map((m) => m.darkClipRatio));
  const medBright = median(allMetrics.map((m) => m.brightClipRatio));

  let status: ClipQualityReport["status"] = "ok";
  let reason = "Sufficient sharp, well-exposed frames available.";

  if (passingIndices.length === 0) {
    const exposureFailures = allMetrics.filter((m) =>
      m.rejectionReasons.some((r) => r.startsWith("underexposed") || r.startsWith("glare_overexposed") || r.startsWith("low_contrast")),
    ).length;
    const blurFailures = allMetrics.filter((m) =>
      m.rejectionReasons.some((r) => r.startsWith("blur")),
    ).length;

    if (exposureFailures >= blurFailures && exposureFailures > 0) {
      status = "unusable_exposure";
      reason = `All ${allMetrics.length} sampled frames failed exposure/glare check (median luma=${medLuma.toFixed(1)}, dark=${(medDark * 100).toFixed(0)}%, bright=${(medBright * 100).toFixed(0)}%).`;
    } else {
      status = "unusable_blur";
      reason = `All ${allMetrics.length} sampled frames failed sharpness check (median Laplacian variance=${medSharp.toFixed(1)} < ${QUALITY_THRESHOLDS.minSharpnessLaplacianVar}).`;
    }
  }

  // Pick up to maxKeyframes temporally balanced best frames (preferring passing frames, falling back to sharpest for diagnostics)
  const pool = passingIndices.length > 0 ? passingIndices : allMetrics.map((m) => m.index);
  const chosenIndices: number[] = [];
  const buckets = Math.min(maxKeyframes, pool.length);
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor((b * pool.length) / buckets);
    const end = Math.max(start + 1, Math.floor(((b + 1) * pool.length) / buckets));
    let bestIdx = pool[start];
    let bestSharp = allMetrics[bestIdx].sharpnessLaplacianVar;
    for (let p = start + 1; p < end; p++) {
      const idx = pool[p];
      if (allMetrics[idx].sharpnessLaplacianVar > bestSharp) {
        bestSharp = allMetrics[idx].sharpnessLaplacianVar;
        bestIdx = idx;
      }
    }
    chosenIndices.push(bestIdx);
  }

  const selectedFrames: ExtractedFrame[] = [];
  for (const idx of chosenIndices) {
    const m = allMetrics[idx];
    const jpegPath = path.join(outDir, `${prefix}_f${String(idx).padStart(3, "0")}.jpg`);
    await exportSingleKeyframeJpeg(videoPath, m.timestampSec, jpegPath);
    const lowRes = downsampleRgb(
      rawFrames[idx],
      QUALITY_THRESHOLDS.scoreWidth,
      QUALITY_THRESHOLDS.scoreHeight,
      QUALITY_THRESHOLDS.matchWidth,
      QUALITY_THRESHOLDS.matchHeight,
    );
    selectedFrames.push({
      metrics: m,
      imagePath: jpegPath,
      rgbLowRes: lowRes,
      lowResWidth: QUALITY_THRESHOLDS.matchWidth,
      lowResHeight: QUALITY_THRESHOLDS.matchHeight,
    });
  }

  return {
    durationSec,
    sampledFrameCount: allMetrics.length,
    passingFrameCount: passingIndices.length,
    status,
    reason,
    medianSharpness: Number(medSharp.toFixed(2)),
    medianMeanLuma: Number(medLuma.toFixed(2)),
    medianDarkClipRatio: Number(medDark.toFixed(4)),
    medianBrightClipRatio: Number(medBright.toFixed(4)),
    selectedFrames,
  };
}
