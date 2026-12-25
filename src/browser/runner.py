#!/usr/bin/env python3
"""
PixelRepro Headless Chromium Runner (src/browser/runner.py)

Subcommands:
  inspect <url> <out_dir>
      Extracts live interactive DOM selectors, headings, auth/login-wall signals, and initial.png.
  execute <script.py> <url> [timeout_sec]
      Runs a generated Playwright reproduction script safely and emits structured JSON outcome.
  patch-verify <source_path> <patch_json_path> <script.py> <work_dir> [timeout_sec]
      Copies source_path into work_dir, applies minimal search/replace patch, and re-runs script.py.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

INSPECT_JS = """
() => {
  const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
    .map(el => (el.innerText || '').trim())
    .filter(Boolean)
    .slice(0, 12);

  const hasPasswordInput = !!document.querySelector('input[type="password"]');
  const bodyText = (document.body?.innerText || '').toLowerCase();
  const looksLikeLoginWall = hasPasswordInput && /sign in|log in|login|password|authenticate/.test(bodyText);

  const interactive = Array.from(
    document.querySelectorAll('button, a, input, select, textarea, [role="button"], [role="tab"]')
  ).slice(0, 80).map(el => {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    const visible = style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    const id = el.id || '';
    const testId = el.getAttribute('data-testid') || '';
    const name = el.getAttribute('name') || '';
    const text = (el.innerText || el.value || '').trim().slice(0, 80);
    let selectorHint = el.tagName.toLowerCase();
    if (testId) selectorHint = `[data-testid="${testId}"]`;
    else if (id) selectorHint = `#${id}`;
    else if (name) selectorHint = `${el.tagName.toLowerCase()}[name="${name}"]`;
    else if (text) selectorHint = `${el.tagName.toLowerCase()}:has-text("${text.replace(/"/g, '\\"')}")`;
    return {
      tag: el.tagName.toLowerCase(),
      id,
      name,
      testId,
      type: el.getAttribute('type') || '',
      role: el.getAttribute('role') || '',
      text,
      placeholder: el.getAttribute('placeholder') || '',
      visible,
      selectorHint,
    };
  });

  return {
    title: document.title || '',
    hasPasswordInput,
    looksLikeLoginWall,
    visibleHeadings: headings,
    interactiveElements: interactive,
  };
}
"""


def cmd_inspect(url: str, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    screenshot_path = out_dir / "initial.png"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1024, "height": 640})
        page = context.new_page()
        page.goto(url, wait_until="networkidle", timeout=15000)
        page.wait_for_timeout(300)
        info = page.evaluate(INSPECT_JS)
        page.screenshot(path=str(screenshot_path), full_page=False)
        context.close()
        browser.close()

    info["url"] = url
    info["initialScreenshotPath"] = str(screenshot_path)
    print(json.dumps(info))


def run_playwright_script(script_path: Path, target_url: str, timeout_sec: int) -> dict:
    t0 = time.monotonic()
    try:
        proc = subprocess.run(
            [sys.executable, str(script_path), target_url],
            capture_output=True,
            text=True,
            timeout=timeout_sec,
        )
        return {
            "exitCode": proc.returncode,
            "durationMs": int((time.monotonic() - t0) * 1000),
            "stdout": proc.stdout[-4000:],
            "stderr": proc.stderr[-4000:],
            "timedOut": False,
        }
    except subprocess.TimeoutExpired as exc:
        return {
            "exitCode": 124,
            "durationMs": int((time.monotonic() - t0) * 1000),
            "stdout": (exc.stdout or "")[-2000:] if isinstance(exc.stdout, str) else "",
            "stderr": f"Script timed out after {timeout_sec}s",
            "timedOut": True,
        }


def cmd_execute(script_path: Path, target_url: str, timeout_sec: int) -> None:
    res = run_playwright_script(script_path, target_url, timeout_sec)
    print(json.dumps(res))


def cmd_patch_verify(source_path: Path, patch_json_path: Path, script_path: Path, work_dir: Path, timeout_sec: int) -> None:
    work_dir.mkdir(parents=True, exist_ok=True)
    patch = json.loads(patch_json_path.read_text(encoding="utf-8"))
    search = str(patch.get("search", ""))
    replace = str(patch.get("replace", ""))

    if not search or search == replace:
        print(json.dumps({"patchApplied": False, "applyError": "Empty or no-op patch search/replace.", "verifiedRedToGreen": False}))
        return

    src_text = source_path.read_text(encoding="utf-8")
    if search not in src_text:
        print(json.dumps({"patchApplied": False, "applyError": "Patch search snippet did not match source file verbatim.", "verifiedRedToGreen": False}))
        return

    patched_text = src_text.replace(search, replace, 1)
    patched_file = work_dir / source_path.name
    # Copy sibling assets if source resides in an app directory with relative assets (only small non-html assets if any)
    patched_file.write_text(patched_text, encoding="utf-8")

    fixed_run = run_playwright_script(script_path, patched_file.as_uri(), timeout_sec)
    print(json.dumps({
        "patchApplied": True,
        "fixedRun": fixed_run,
        "verifiedRedToGreen": fixed_run["exitCode"] == 0,
    }))


def main() -> None:
    if len(sys.argv) < 3:
        print("Usage: runner.py <inspect|execute|patch-verify> ...", file=sys.stderr)
        sys.exit(1)
    cmd = sys.argv[1]
    if cmd == "inspect":
        cmd_inspect(sys.argv[2], Path(sys.argv[3]))
    elif cmd == "execute":
        timeout_sec = int(sys.argv[4]) if len(sys.argv) > 4 else 25
        cmd_execute(Path(sys.argv[2]), sys.argv[3], timeout_sec)
    elif cmd == "patch-verify":
        timeout_sec = int(sys.argv[6]) if len(sys.argv) > 6 else 25
        cmd_patch_verify(Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]), Path(sys.argv[5]), timeout_sec)
    else:
        print(f"Unknown command: {cmd}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
