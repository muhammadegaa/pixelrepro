/**
 * Stage 0 — Privacy Scrub & Ephemeral Upload Lifecycle (src/pipeline/privacy.ts)
 *
 * - Strips ALL container/EXIF/QuickTime GPS/location/device tags via ffmpeg.
 * - Drops audio tracks (prevents private voice/names leaking to APIs; Nemotron VL is video/image+text only).
 * - Verifies post-scrub ffprobe output has zero location/device metadata.
 * - Guarantees ephemeral temp run directory cleanup.
 */

import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PrivacyAudit, VideoProbeInfo } from "./types.ts";

const execFileAsync = promisify(execFile);

const SENSITIVE_TAG_PATTERNS = [
  /location/i,
  /gps/i,
  /latitude/i,
  /longitude/i,
  /iso6709/i,
  /make/i,
  /model/i,
  /serial/i,
  /creation_time/i,
  /author/i,
  /artist/i,
  /comment/i,
  /com\.apple\.quicktime/i,
];

export async function probeVideo(videoPath: string): Promise<VideoProbeInfo> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "quiet",
    "-print_format",
    "json",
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
  const videoStream = streams.find((s) => s.codec_type === "video");
  if (!videoStream) {
    throw new Error(`No video stream found in ${videoPath}`);
  }

  const hasAudio = streams.some((s) => s.codec_type === "audio");
  const combinedTags: Record<string, string> = {};

  if (parsed.format?.tags) {
    for (const [k, v] of Object.entries(parsed.format.tags)) {
      combinedTags[`format:${k}`] = String(v);
    }
  }
  for (const [idx, s] of streams.entries()) {
    if (s.tags) {
      for (const [k, v] of Object.entries(s.tags)) {
        combinedTags[`stream${idx}:${k}`] = String(v);
      }
    }
  }

  const tagRot = Number(videoStream.tags?.rotate ?? 0);
  const sideRot = Number(
    videoStream.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0,
  );
  const rotationDeg = Number.isFinite(sideRot) && sideRot !== 0 ? sideRot : Number.isFinite(tagRot) ? tagRot : 0;

  return {
    durationSec: Number(parsed.format?.duration ?? 0),
    width: Number(videoStream.width ?? 0),
    height: Number(videoStream.height ?? 0),
    codec: String(videoStream.codec_name ?? "unknown"),
    rotationDeg,
    hasAudio,
    tags: combinedTags,
  };
}

export function findSensitiveTags(tags: Record<string, string>): string[] {
  const hits: string[] = [];
  for (const [key, val] of Object.entries(tags)) {
    const rawKey = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key;
    if (SENSITIVE_TAG_PATTERNS.some((re) => re.test(rawKey)) || /[+-]\d{2}\.\d{3,}[+-]\d{2,3}\.\d{3,}/.test(val)) {
      hits.push(key);
    }
  }
  return hits;
}

export function createEphemeralRunDir(prefix = "depositproof-run-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cleanupRunDir(runDir: string): boolean {
  if (!runDir) return true;
  fs.rmSync(runDir, { recursive: true, force: true });
  return !fs.existsSync(runDir);
}

export function needsPhoneNormalization(probe: VideoProbeInfo): boolean {
  const maxDim = Math.max(probe.width, probe.height);
  const minDim = Math.min(probe.width, probe.height);
  const isRotated = Math.abs(probe.rotationDeg ?? 0) % 360 !== 0;
  return (
    probe.codec !== "h264" ||
    maxDim > 1280 ||
    minDim > 720 ||
    probe.durationSec > 120 ||
    isRotated
  );
}

async function runNormalizedPrivacyTranscode(inputPath: string, outputPath: string): Promise<void> {
  await execFileAsync("ffmpeg", [
    "-y",
    "-i",
    inputPath,
    "-t",
    "120",
    "-map",
    "0:v:0",
    "-an",
    "-sn",
    "-dn",
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-vf",
    "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "24",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-fflags",
    "+bitexact",
    "-flags:v",
    "+bitexact",
    outputPath,
  ]);
}

export async function scrubVideoMetadata(
  inputPath: string,
  outputPath: string,
): Promise<{
  beforeProbe: VideoProbeInfo;
  afterProbe: VideoProbeInfo;
  sensitiveBefore: string[];
  sensitiveAfter: string[];
  transcodedForNormalization: boolean;
}> {
  const beforeProbe = await probeVideo(inputPath);
  const sensitiveBefore = findSensitiveTags(beforeProbe.tags);

  let transcodedForNormalization = needsPhoneNormalization(beforeProbe);
  if (transcodedForNormalization) {
    await runNormalizedPrivacyTranscode(inputPath, outputPath);
  } else {
    try {
      await execFileAsync("ffmpeg", [
        "-y",
        "-i",
        inputPath,
        "-map",
        "0:v:0",
        "-an",
        "-sn",
        "-dn",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-fflags",
        "+bitexact",
        "-flags:v",
        "+bitexact",
        "-c:v",
        "copy",
        outputPath,
      ]);
    } catch {
      transcodedForNormalization = true;
      await runNormalizedPrivacyTranscode(inputPath, outputPath);
    }
  }

  const afterProbe = await probeVideo(outputPath);
  const sensitiveAfter = findSensitiveTags(afterProbe.tags);

  if (sensitiveAfter.length > 0) {
    throw new Error(`Privacy scrub failed — residual sensitive tags detected: ${sensitiveAfter.join(", ")}`);
  }

  return { beforeProbe, afterProbe, sensitiveBefore, sensitiveAfter, transcodedForNormalization };
}

export function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function extractRecordedAt(tags: Record<string, string>): string | null {
  for (const [key, val] of Object.entries(tags)) {
    const rawKey = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key;
    if (/^creation_time$/i.test(rawKey) && val.trim()) {
      return val.trim();
    }
  }
  return null;
}

export async function scrubVideoPair(
  moveInPath: string,
  moveOutPath: string,
  runDir: string,
): Promise<{
  cleanMoveInPath: string;
  cleanMoveOutPath: string;
  moveInProbe: VideoProbeInfo;
  moveOutProbe: VideoProbeInfo;
  privacyAudit: PrivacyAudit;
}> {
  const cleanMoveInPath = path.join(runDir, "clean_move_in.mp4");
  const cleanMoveOutPath = path.join(runDir, "clean_move_out.mp4");

  const moveInSha256 = sha256File(moveInPath);
  const moveOutSha256 = sha256File(moveOutPath);

  const [resIn, resOut] = await Promise.all([
    scrubVideoMetadata(moveInPath, cleanMoveInPath),
    scrubVideoMetadata(moveOutPath, cleanMoveOutPath),
  ]);

  return {
    cleanMoveInPath,
    cleanMoveOutPath,
    moveInProbe: resIn.afterProbe,
    moveOutProbe: resOut.afterProbe,
    privacyAudit: {
      metadataStripped: resIn.sensitiveAfter.length === 0 && resOut.sensitiveAfter.length === 0,
      audioStripped: !resIn.afterProbe.hasAudio && !resOut.afterProbe.hasAudio,
      locationTagsBefore: [
        ...resIn.sensitiveBefore.map((t) => `move_in:${t}`),
        ...resOut.sensitiveBefore.map((t) => `move_out:${t}`),
      ],
      locationTagsAfter: [
        ...resIn.sensitiveAfter.map((t) => `move_in:${t}`),
        ...resOut.sensitiveAfter.map((t) => `move_out:${t}`),
      ],
      uploadsDeleted: false, // set true after cleanupRunDir() in orchestrator finally block
      chainOfCustody: {
        moveInSha256,
        moveOutSha256,
        moveInRecordedAt: extractRecordedAt(resIn.beforeProbe.tags),
        moveOutRecordedAt: extractRecordedAt(resOut.beforeProbe.tags),
      },
    },
  };
}
