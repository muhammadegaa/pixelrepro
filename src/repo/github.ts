/**
 * Safe Public GitHub Repository Loader (src/repo/github.ts)
 *
 * Parses and validates public https://github.com/<owner>/<repo> (plus optional /tree/<ref>/<subdir>)
 * URLs, shallow-clones into an ephemeral temp directory with strict timeouts, and locates the
 * entry HTML file so PixelRepro can diagnose & patch real multi-file public repositories.
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  cloneUrl: string;
  branch?: string;
  subpath?: string;
}

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

export function parseGitHubRepoUrl(rawUrl: string): ParsedGitHubRepo {
  const trimmed = rawUrl.trim();
  if (trimmed.includes("..")) {
    throw new Error("Path traversal ('..') is not allowed in GitHub URLs.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid GitHub URL. Expected https://github.com/<owner>/<repo>");
  }
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "github.com") {
    throw new Error("Only public https://github.com/<owner>/<repo> URLs are supported.");
  }

  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 2) {
    throw new Error("GitHub URL must include owner and repository name.");
  }
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, "");
  if (!SAFE_SEGMENT.test(owner) || !SAFE_SEGMENT.test(repo) || owner.startsWith("-") || repo.startsWith("-")) {
    throw new Error("Invalid GitHub owner or repository name.");
  }

  let branch: string | undefined;
  let subpath: string | undefined;
  if (parts[2] === "tree" && parts[3]) {
    if (!SAFE_SEGMENT.test(parts[3]) || parts[3].startsWith("-")) {
      throw new Error("Invalid GitHub branch name.");
    }
    branch = parts[3];
    if (parts.length > 4) {
      const subParts = parts.slice(4);
      if (subParts.some((s) => s === ".." || !SAFE_SEGMENT.test(s))) {
        throw new Error("Invalid subpath in GitHub URL.");
      }
      subpath = subParts.join("/");
    }
  }

  return {
    owner,
    repo,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    branch,
    subpath,
  };
}

export function detectEntryHtml(repoRoot: string): string {
  for (const candidate of ["index.html", "dist/index.html", "public/index.html", "src/index.html"]) {
    if (fs.existsSync(path.join(repoRoot, candidate))) {
      return candidate;
    }
  }
  // Shallow search for first .html file
  for (const entry of fs.readdirSync(repoRoot, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".html")) {
      return entry.name;
    }
  }
  return "";
}

export async function clonePublicGitHubRepo(
  githubUrl: string,
  destParentDir: string,
  explicitSubpath?: string,
): Promise<{
  parsed: ParsedGitHubRepo;
  repoDir: string;
  entryRelPath: string;
}> {
  const parsed = parseGitHubRepoUrl(githubUrl);
  const cloneDir = path.join(destParentDir, "github_repo");
  const args = ["clone", "--depth", "1", "--single-branch"];
  if (parsed.branch) {
    args.push("--branch", parsed.branch);
  }
  args.push("--", parsed.cloneUrl, cloneDir);

  await execFileAsync("git", args, {
    timeout: 25_000,
    maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });

  const sub = (explicitSubpath?.trim() || parsed.subpath || "").replace(/^\/+|\/+$/g, "");
  let repoDir = cloneDir;
  if (sub) {
    const resolved = path.resolve(cloneDir, sub);
    if (!resolved.startsWith(path.resolve(cloneDir)) || !fs.existsSync(resolved)) {
      throw new Error(`Subpath "${sub}" was not found inside ${parsed.owner}/${parsed.repo}.`);
    }
    repoDir = resolved;
  }

  const entryRelPath = detectEntryHtml(repoDir);
  return { parsed, repoDir, entryRelPath };
}
