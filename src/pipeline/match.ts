/**
 * Stage 2 — Lighting-Invariant, Shift-Tolerant Cross-Video Area Matcher (src/pipeline/match.ts)
 *
 * Matches corresponding room areas between move-in and move-out keyframes:
 * - Uses normalized Sobel gradient vector alignment (`gx`, `gy`) PLUS spatial cell-grid
 *   edge-energy correlation (8x5 blocks) so two different rooms with a shared wall/floor horizon
 *   cannot falsely match, while lighting/shadow changes and camera angle shifts still match cleanly.
 * - Searches translation shifts (dx, dy) across +/-15% framing offset.
 * - Explicitly detects non-overlapping rooms/walls (`overlapStatus: "unmatched_area"`).
 */

import type { ExtractedFrame, MatchedFramePair } from "./types.ts";

export const MATCH_THRESHOLDS = {
  maxShiftX: 12, // +/- 15% of 80px width
  maxShiftY: 6,  // +/- 13% of 45px height
  scales: [0.88, 1.0, 1.12] as const, // Tolerates slight zoom / step-back on real handheld phone video
  minCombinedMatchScore: 0.45,
} as const;

interface StructuralMaps {
  width: number;
  height: number;
  luma: Float32Array;
  gradMag: Float32Array;
  gradDirX: Float32Array;
  gradDirY: Float32Array;
}

function buildStructuralMaps(rgb: Uint8Array, width: number, height: number): StructuralMaps {
  const n = width * height;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    luma[i] = 0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2];
  }

  const gradMag = new Float32Array(n);
  const gradDirX = new Float32Array(n);
  const gradDirY = new Float32Array(n);

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const gx =
        -luma[(y - 1) * width + (x - 1)] +
        luma[(y - 1) * width + (x + 1)] -
        2 * luma[y * width + (x - 1)] +
        2 * luma[y * width + (x + 1)] -
        luma[(y + 1) * width + (x - 1)] +
        luma[(y + 1) * width + (x + 1)];
      const gy =
        -luma[(y - 1) * width + (x - 1)] -
        2 * luma[(y - 1) * width + x] -
        luma[(y - 1) * width + (x + 1)] +
        luma[(y + 1) * width + (x - 1)] +
        2 * luma[(y + 1) * width + x] +
        luma[(y + 1) * width + (x + 1)];
      gradMag[idx] = Math.hypot(gx, gy);
      gradDirX[idx] = gx;
      gradDirY[idx] = gy;
    }
  }

  return { width, height, luma, gradMag, gradDirX, gradDirY };
}

function scoreShift(
  a: StructuralMaps,
  b: StructuralMaps,
  dx: number,
  dy: number,
): { edgeCosineSim: number; lumaZncc: number; combined: number } {
  const w = a.width;
  const h = a.height;
  const xStart = Math.max(1, 1 - dx);
  const xEnd = Math.min(w - 1, w - 1 - dx);
  const yStart = Math.max(1, 1 - dy);
  const yEnd = Math.min(h - 1, h - 1 - dy);

  const ovW = xEnd - xStart;
  const ovH = yEnd - yStart;
  if (ovW < 24 || ovH < 16) {
    return { edgeCosineSim: 0, lumaZncc: 0, combined: 0 };
  }

  // 1) Separate vertical-edge (gx) and horizontal-edge (gy) cosine similarities:
  //    Different rooms often share a horizontal wall/floor line (gy), but differ sharply on vertical fixtures/grout (gx)!
  let dotGx = 0;
  let normGxA = 0;
  let normGxB = 0;
  let dotGy = 0;
  let normGyA = 0;
  let normGyB = 0;

  let sumA = 0;
  let sumB = 0;
  let count = 0;

  for (let y = yStart; y < yEnd; y++) {
    const rowA = y * w;
    const rowB = (y + dy) * w;
    for (let x = xStart; x < xEnd; x++) {
      const ia = rowA + x;
      const ib = rowB + x + dx;
      sumA += a.luma[ia];
      sumB += b.luma[ib];
      count++;

      const gxa = a.gradDirX[ia];
      const gxb = b.gradDirX[ib];
      dotGx += gxa * gxb;
      normGxA += gxa * gxa;
      normGxB += gxb * gxb;

      const gya = a.gradDirY[ia];
      const gyb = b.gradDirY[ib];
      dotGy += gya * gyb;
      normGyA += gya * gya;
      normGyB += gyb * gyb;
    }
  }

  const gxSim = normGxA > 1e-6 && normGxB > 1e-6 ? Math.max(0, dotGx / Math.sqrt(normGxA * normGxB)) : 0;
  const gySim = normGyA > 1e-6 && normGyB > 1e-6 ? Math.max(0, dotGy / Math.sqrt(normGyA * normGyB)) : 0;
  // Geometric-like balance penalizes when horizontal horizon matches (gy high) but vertical landmarks don't (gx ~0)
  const edgeCosineSim = Math.sqrt(gxSim * gySim);

  // 2) Spatial 8x5 cell-wise directional gradient cosine similarity:
  //    Each spatial cell must match in local edge direction & presence, so a single shared
  //    horizontal wall/floor boundary cannot make two different rooms appear matched.
  const cols = 8;
  const rows = 5;
  let cellSimSum = 0;
  let activeCells = 0;

  for (let r = 0; r < rows; r++) {
    const cy0 = yStart + Math.floor((r * ovH) / rows);
    const cy1 = yStart + Math.floor(((r + 1) * ovH) / rows);
    for (let c = 0; c < cols; c++) {
      const cx0 = xStart + Math.floor((c * ovW) / cols);
      const cx1 = xStart + Math.floor(((c + 1) * ovW) / cols);
      let cDot = 0;
      let cNormA = 0;
      let cNormB = 0;
      for (let y = cy0; y < cy1; y++) {
        const rowA = y * w;
        const rowB = (y + dy) * w;
        for (let x = cx0; x < cx1; x++) {
          const ia = rowA + x;
          const ib = rowB + x + dx;
          cDot += a.gradDirX[ia] * b.gradDirX[ib] + a.gradDirY[ia] * b.gradDirY[ib];
          cNormA += a.gradDirX[ia] * a.gradDirX[ia] + a.gradDirY[ia] * a.gradDirY[ia];
          cNormB += b.gradDirX[ib] * b.gradDirX[ib] + b.gradDirY[ib] * b.gradDirY[ib];
        }
      }
      // Include every cell where EITHER image has meaningful edges (so smooth wall vs tiled wall scores 0!)
      const maxEnergy = Math.max(cNormA, cNormB);
      if (maxEnergy > 1500) {
        activeCells++;
        if (cNormA > 1e-6 && cNormB > 1e-6) {
          const cos = Math.max(0, cDot / Math.sqrt(cNormA * cNormB));
          // Also account for edge-strength balance so faint noise vs bold tile grout doesn't score high
          const strengthBalance = Math.sqrt(Math.min(cNormA, cNormB) / maxEnergy);
          cellSimSum += cos * (0.5 + 0.5 * strengthBalance);
        }
      }
    }
  }
  const cellDirSim = activeCells > 0 ? cellSimSum / activeCells : 0;

  // 3) Global zero-mean luma correlation (logged for diagnostics, not weighted heavily due to bright-wall/dark-floor confound)
  const meanA = sumA / count;
  const meanB = sumB / count;
  let covLuma = 0;
  let varA = 0;
  let varB = 0;
  for (let y = yStart; y < yEnd; y++) {
    const rowA = y * w;
    const rowB = (y + dy) * w;
    for (let x = xStart; x < xEnd; x++) {
      const da = a.luma[rowA + x] - meanA;
      const db = b.luma[rowB + x + dx] - meanB;
      covLuma += da * db;
      varA += da * da;
      varB += db * db;
    }
  }
  const lumaZncc = varA > 1e-6 && varB > 1e-6 ? Math.max(0, covLuma / Math.sqrt(varA * varB)) : 0;

  // Combined score relies purely on lighting-invariant global + cell-wise structural edge alignment
  const combined = 0.50 * edgeCosineSim + 0.50 * cellDirSim;
  return { edgeCosineSim, lumaZncc, combined };
}

function resampleRgbCentered(
  rgb: Uint8Array,
  width: number,
  height: number,
  scale: number,
): Uint8Array {
  if (Math.abs(scale - 1.0) < 1e-4) return rgb;
  const out = new Uint8Array(width * height * 3);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;

  for (let y = 0; y < height; y++) {
    const sy = cy + (y - cy) / scale;
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(height - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < width; x++) {
      const sx = cx + (x - cx) / scale;
      const x0 = Math.max(0, Math.min(width - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(width - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));

      const i00 = (y0 * width + x0) * 3;
      const i10 = (y0 * width + x1) * 3;
      const i01 = (y1 * width + x0) * 3;
      const i11 = (y1 * width + x1) * 3;
      const o = (y * width + x) * 3;

      for (let c = 0; c < 3; c++) {
        const top = rgb[i00 + c] * (1 - fx) + rgb[i10 + c] * fx;
        const bot = rgb[i01 + c] * (1 - fx) + rgb[i11 + c] * fx;
        out[o + c] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  }
  return out;
}

export function compareFramePair(
  frameIn: ExtractedFrame,
  frameOut: ExtractedFrame,
  pairId: string,
): MatchedFramePair {
  const mapA = buildStructuralMaps(frameIn.rgbLowRes, frameIn.lowResWidth, frameIn.lowResHeight);

  let bestDx = 0;
  let bestDy = 0;
  let best = { edgeCosineSim: -1, lumaZncc: -1, combined: -1 };
  let bestMapB: StructuralMaps | null = null;

  for (const scale of MATCH_THRESHOLDS.scales) {
    const scaledRgb = resampleRgbCentered(
      frameOut.rgbLowRes,
      frameOut.lowResWidth,
      frameOut.lowResHeight,
      scale,
    );
    const mapB = buildStructuralMaps(scaledRgb, frameOut.lowResWidth, frameOut.lowResHeight);

    for (let dy = -MATCH_THRESHOLDS.maxShiftY; dy <= MATCH_THRESHOLDS.maxShiftY; dy += 2) {
      for (let dx = -MATCH_THRESHOLDS.maxShiftX; dx <= MATCH_THRESHOLDS.maxShiftX; dx += 2) {
        const s = scoreShift(mapA, mapB, dx, dy);
        if (s.combined > best.combined) {
          best = s;
          bestDx = dx;
          bestDy = dy;
          bestMapB = mapB;
        }
      }
    }
  }

  const refDx = bestDx;
  const refDy = bestDy;
  const refineMapB =
    bestMapB ?? buildStructuralMaps(frameOut.rgbLowRes, frameOut.lowResWidth, frameOut.lowResHeight);

  for (
    let dy = Math.max(-MATCH_THRESHOLDS.maxShiftY, refDy - 1);
    dy <= Math.min(MATCH_THRESHOLDS.maxShiftY, refDy + 1);
    dy++
  ) {
    for (
      let dx = Math.max(-MATCH_THRESHOLDS.maxShiftX, refDx - 1);
      dx <= Math.min(MATCH_THRESHOLDS.maxShiftX, refDx + 1);
      dx++
    ) {
      const s = scoreShift(mapA, refineMapB, dx, dy);
      if (s.combined > best.combined) {
        best = s;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  return {
    pairId,
    moveInTimestampSec: frameIn.metrics.timestampSec,
    moveOutTimestampSec: frameOut.metrics.timestampSec,
    moveInImagePath: frameIn.imagePath,
    moveOutImagePath: frameOut.imagePath,
    edgeCosineSim: Number(best.edgeCosineSim.toFixed(4)),
    lumaZncc: Number(best.lumaZncc.toFixed(4)),
    combinedMatchScore: Number(best.combined.toFixed(4)),
    shiftXFrac: Number((bestDx / frameIn.lowResWidth).toFixed(4)),
    shiftYFrac: Number((bestDy / frameIn.lowResHeight).toFixed(4)),
    overlapStatus:
      best.combined >= MATCH_THRESHOLDS.minCombinedMatchScore ? "matched" : "unmatched_area",
  };
}

export function matchAreasAcrossVideos(
  moveInFrames: ExtractedFrame[],
  moveOutFrames: ExtractedFrame[],
): MatchedFramePair[] {
  if (moveInFrames.length === 0 || moveOutFrames.length === 0) return [];

  const pairs: MatchedFramePair[] = [];
  for (let j = 0; j < moveOutFrames.length; j++) {
    let bestPair: MatchedFramePair | null = null;
    for (let i = 0; i < moveInFrames.length; i++) {
      const candidate = compareFramePair(moveInFrames[i], moveOutFrames[j], `pair_${j + 1}`);
      if (!bestPair || candidate.combinedMatchScore > bestPair.combinedMatchScore) {
        bestPair = candidate;
      }
    }
    if (bestPair) pairs.push(bestPair);
  }

  pairs.sort((a, b) => b.combinedMatchScore - a.combinedMatchScore);
  return pairs;
}
