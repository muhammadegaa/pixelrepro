/**
 * Public Deployment Security Guardrails (src/server/security.ts)
 *
 * - Validates user-supplied target URLs against SSRF (blocks file://, localhost, metadata IPs, private RFC1918 ranges).
 * - Enforces lightweight per-IP hourly rate limits and concurrent live-run caps so public demo deployments
 *   stay responsive for judges without exposing Nebius API credits to bot abuse.
 */

const PRIVATE_IPV4_PATTERNS = [
  /^127\./,
  /^10\./,
  /^0\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

export function validatePublicTargetUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid target URL. Expected a public http:// or https:// URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only public http:// or https:// target URLs are allowed.");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host === "::1" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80") ||
    PRIVATE_IPV4_PATTERNS.some((re) => re.test(host))
  ) {
    throw new Error("Private, localhost, or metadata network URLs are blocked for security.");
  }
  return parsed.href;
}

const DISALLOWED_SCRIPT_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(?:import|from)\s+(?:subprocess|shutil|socket|urllib|requests|http|ftplib|ctypes|multiprocessing|pty|fcntl)\b/, label: "network/system module import" },
  { re: /\bos\.(?:system|popen|exec|spawn|remove|unlink|rmdir|environ)\b/, label: "os shell/env access" },
  { re: /\b(?:__import__|eval|exec|compile|open)\s*\(/, label: "dynamic eval/file open call" },
  { re: /\bpathlib\b|\bPath\s*\(/, label: "filesystem Path access" },
];

export function validateEditablePlaywrightScript(script: string): string {
  const trimmed = String(script ?? "").trim();
  if (!trimmed) throw new Error("Playwright script cannot be empty.");
  if (trimmed.length > 24_000) throw new Error("Playwright script exceeds 24 KB safety limit.");
  if (!trimmed.includes("sync_playwright")) {
    throw new Error("Playwright script must use playwright.sync_api.sync_playwright.");
  }
  for (const rule of DISALLOWED_SCRIPT_PATTERNS) {
    if (rule.re.test(trimmed)) {
      throw new Error(`Blocked unsafe statement in edited script (${rule.label}). Only Playwright browser assertions are allowed.`);
    }
  }
  return trimmed;
}

export class RunRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private activeRuns = 0;
  private readonly maxPerWindow: number;
  private readonly windowMs: number;
  private readonly maxConcurrent: number;

  constructor(opts?: { maxPerWindow?: number; windowMs?: number; maxConcurrent?: number }) {
    this.maxPerWindow = opts?.maxPerWindow ?? Number(process.env.PIXELREPRO_MAX_RUNS_PER_HOUR ?? 15);
    this.windowMs = opts?.windowMs ?? 60 * 60 * 1000;
    this.maxConcurrent = opts?.maxConcurrent ?? Number(process.env.PIXELREPRO_MAX_CONCURRENT ?? 2);
  }

  acquire(clientIp: string): { ok: true; release: () => void } | { ok: false; status: number; error: string } {
    if (this.activeRuns >= this.maxConcurrent) {
      return {
        ok: false,
        status: 429,
        error: `Server is currently executing ${this.activeRuns} live Nebius runs. Please retry in ~15 seconds.`,
      };
    }

    const now = Date.now();
    const recent = (this.hits.get(clientIp) ?? []).filter((ts) => now - ts < this.windowMs);
    if (recent.length >= this.maxPerWindow) {
      return {
        ok: false,
        status: 429,
        error: `Rate limit reached (${this.maxPerWindow} live runs/hour per IP). Cached verified OSS proofs remain unlimited.`,
      };
    }

    recent.push(now);
    this.hits.set(clientIp, recent);
    this.activeRuns++;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (!released) {
          released = true;
          this.activeRuns = Math.max(0, this.activeRuns - 1);
        }
      },
    };
  }
}
