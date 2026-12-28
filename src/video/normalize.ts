/**
 * Stage 0 — Raw Screen Video Normalizer & Privacy Scrubber (src/video/normalize.ts)
 *
 * Accepts any raw .mp4/.mov/.webm screen recording:
 * - Strips audio tracks (prevents private voice/calls leaking to APIs) & container/GPS metadata.
 * - Normalizes oversized/HEVC/rotated clips to <= 720p H.264 MP4 (<= 120s) for Nemotron 3.5 Super VL video_url.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { NormalizedVideoInfo } from "../types.ts";

const execFileAsync = promisify(execFile);

interface RawProbe {
  durationSec: number;
  width: number;
  height: number;
  codec: string;
  hasAudio: boolean;
  rotationDeg: number;
  hasMetadataTags: boolean;
}

export async function probeVideo(videoPath: string): Promise<RawProbe> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "quiet",
    "-print_format", "json",
    "-show_format",
    "-show_streams",
    videoPath,
  ]);
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; tags?: Record<string, string> };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      tags?: Record<string, string>;
      side_data_list?: Array<{ rotation?: number | string }>;
    }>;
  };
  const streams = parsed.streams ?? [];
  const vs = streams.find((s) => s.codec_type === "video");
  if (!vs) throw new Error(`No video stream found in ${videoPath}`);

  const tagRot = Number(vs.tags?.rotate ?? 0);
  const sideRot = Number(vs.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0);
  const rotationDeg = Number.isFinite(sideRot) && sideRot !== 0 ? sideRot : Number.isFinite(tagRot) ? tagRot : 0;

  const formatTags = Object.keys(parsed.format?.tags ?? {}).filter(
    (k) => !/^(major_brand|minor_version|compatible_brands|encoder)$/i.test(k),
  );

  return {
    durationSec: Number(parsed.format?.duration ?? 0),
    width: Number(vs.width ?? 0),
    height: Number(vs.height ?? 0),
    codec: String(vs.codec_name ?? "unknown"),
    hasAudio: streams.some((s) => s.codec_type === "audio"),
    rotationDeg,
    hasMetadataTags: formatTags.length > 0,
  };
}

export function createTempWorkDir(prefix = "pixelrepro-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cleanupTempWorkDir(dir: string): boolean {
  if (!dir) return true;
  fs.rmSync(dir, { recursive: true, force: true });
  return !fs.existsSync(dir);
}

export async function extractFinalFramePng(videoPath: string, durationSec: number, outPngPath: string): Promise<string | undefined> {
  const seekSec = Math.max(0, Number((Math.max(0.1, durationSec) - 0.25).toFixed(2)));
  try {
    await execFileAsync("ffmpeg", [
      "-y", "-v", "error",
      "-ss", String(seekSec),
      "-i", videoPath,
      "-frames:v", "1",
      outPngPath,
    ]);
    if (fs.existsSync(outPngPath) && fs.statSync(outPngPath).size > 200) {
      return outPngPath;
    }
  } catch {
    // Fallback to -sseof if duration seek landed right past EOF
  }
  try {
    await execFileAsync("ffmpeg", [
      "-y", "-v", "error",
      "-sseof", "-0.2",
      "-i", videoPath,
      "-frames:v", "1",
      outPngPath,
    ]);
    if (fs.existsSync(outPngPath) && fs.statSync(outPngPath).size > 200) {
      return outPngPath;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function extractReplayEndFramePng(videoPath: string, outPngPath: string): Promise<string | undefined> {
  if (!fs.existsSync(videoPath)) return undefined;
  fs.mkdirSync(path.dirname(outPngPath), { recursive: true });
  try {
    await execFileAsync("ffmpeg", [
      "-y", "-v", "error",
      "-sseof", "-0.08",
      "-i", videoPath,
      "-frames:v", "1",
      outPngPath,
    ]);
    if (fs.existsSync(outPngPath) && fs.statSync(outPngPath).size > 200) {
      return outPngPath;
    }
  } catch {
    // Fallback to duration probe
  }
  try {
    const info = await probeVideo(videoPath);
    return await extractFinalFramePng(videoPath, info.durationSec, outPngPath);
  } catch {
    return undefined;
  }
}

export async function normalizeBugVideo(inputPath: string, runDir: string): Promise<NormalizedVideoInfo & { finalFramePath?: string }> {
  const before = await probeVideo(inputPath);
  const outputPath = path.join(runDir, "normalized_bug.mp4");

  const needsTranscode =
    before.codec !== "h264" ||
    Math.max(before.width, before.height) > 1280 ||
    Math.min(before.width, before.height) > 720 ||
    before.durationSec > 120 ||
    Math.abs(before.rotationDeg) % 360 !== 0 ||
    fs.statSync(inputPath).size > 8 * 1024 * 1024;

  let transcoded = needsTranscode;
  const runTranscode = async () => {
    await execFileAsync("ffmpeg", [
      "-y", "-v", "error",
      "-i", inputPath,
      "-t", "120",
      "-map", "0:v:0",
      "-an", "-sn", "-dn",
      "-map_metadata", "-1",
      "-map_chapters", "-1",
      "-vf", "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart",
      "-fflags", "+bitexact", "-flags:v", "+bitexact",
      outputPath,
    ]);
  };

  if (needsTranscode) {
    await runTranscode();
  } else {
    try {
      await execFileAsync("ffmpeg", [
        "-y", "-v", "error",
        "-i", inputPath,
        "-map", "0:v:0",
        "-an", "-sn", "-dn",
        "-map_metadata", "-1",
        "-map_chapters", "-1",
        "-fflags", "+bitexact", "-flags:v", "+bitexact",
        "-c:v", "copy",
        outputPath,
      ]);
    } catch {
      transcoded = true;
      await runTranscode();
    }
  }

  const after = await probeVideo(outputPath);
  const finalFramePath = await extractFinalFramePng(
    outputPath,
    after.durationSec,
    path.join(runDir, "final_frame.png"),
  );
  return {
    originalPath: inputPath,
    normalizedPath: outputPath,
    finalFramePath,
    durationSec: Number(after.durationSec.toFixed(2)),
    width: after.width,
    height: after.height,
    sizeBytes: fs.statSync(outputPath).size,
    audioStripped: !after.hasAudio,
    metadataStripped: !after.hasMetadataTags,
    transcoded,
  };
}
