#!/usr/bin/env python3
"""
PixelRepro Headless Chromium Runner (src/browser/runner.py)

Subcommands:
  inspect <url> <out_dir>
      Extracts live interactive DOM selectors, headings, auth/login-wall signals, and initial.png.
  execute <script.py> <url> [timeout_sec] [replay_mp4_out]
      Runs a generated Playwright script safely (optionally recording a clean replay .mp4 of Chromium!).
  patch-verify <source_path_or_dir> <patch_json_path> <script.py> <work_dir> <entry_rel_path> [timeout_sec] [replay_mp4_out]
      Copies single file or full multi-file repo dir into work_dir, applies minimal search/replace
      patch to patch.fileName, and re-runs script.py (optionally recording GREEN fixed replay .mp4!).
"""
from __future__ import annotations

import functools
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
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

# Lightweight wrapper executed instead of shadowing sitecustomize.py (which Homebrew macOS relies on for site-packages).
REPLAY_WRAPPER_PY = """
import os
import runpy
import sys
from playwright.sync_api import Browser, BrowserType

_video_dir = os.environ.get("PIXELREPRO_RECORD_DIR")
_container_chrome = sys.platform.startswith("linux") or os.environ.get("PIXELREPRO_CONTAINER") == "1"

if _video_dir or _container_chrome:
    _orig_launch = BrowserType.launch
    def _patched_launch(self, *args, **kwargs):
        if _video_dir:
            kwargs.setdefault("slow_mo", 180)
        if _container_chrome:
            extra = list(kwargs.get("args") or [])
            for flag in ("--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"):
                if flag not in extra:
                    extra.append(flag)
            kwargs["args"] = extra
        return _orig_launch(self, *args, **kwargs)
    BrowserType.launch = _patched_launch

if _video_dir:
    _orig_new_context = Browser.new_context
    def _patched_new_context(self, *args, **kwargs):
        kwargs.setdefault("viewport", {"width": 1024, "height": 640})
        kwargs["record_video_dir"] = _video_dir
        kwargs["record_video_size"] = {"width": 1024, "height": 640}
        return _orig_new_context(self, *args, **kwargs)
    Browser.new_context = _patched_new_context

    _orig_new_page = Browser.new_page
    def _patched_new_page(self, *args, **kwargs):
        kwargs.setdefault("viewport", {"width": 1024, "height": 640})
        kwargs["record_video_dir"] = _video_dir
        kwargs["record_video_size"] = {"width": 1024, "height": 640}
        return _orig_new_page(self, *args, **kwargs)
    Browser.new_page = _patched_new_page

    _orig_close = Browser.close
    def _patched_close(self, *args, **kwargs):
        for ctx in list(self.contexts):
            try:
                ctx.close()
            except Exception:
                pass
        return _orig_close(self, *args, **kwargs)
    Browser.close = _patched_close

_target_script = sys.argv[1]
sys.argv = [_target_script] + sys.argv[2:]
runpy.run_path(_target_script, run_name="__main__")
"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def start_local_static_server(directory: Path):
    handler = functools.partial(QuietHandler, directory=str(directory))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return server, port


def convert_webm_to_mp4(webm_dir: Path, mp4_out: Path) -> str | None:
    webms = [p for p in sorted(webm_dir.glob("*.webm"), key=lambda p: p.stat().st_size, reverse=True) if p.stat().st_size > 200]
    if not webms:
        return None
    mp4_out.parent.mkdir(parents=True, exist_ok=True)
    try:
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error",
                "-i", str(webms[0]),
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
                "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                str(mp4_out),
            ],
            check=True,
        )
        return str(mp4_out)
    except subprocess.CalledProcessError:
        return None


def cmd_inspect(url: str, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    screenshot_path = out_dir / "initial.png"
    launch_args = ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] if sys.platform.startswith("linux") else []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=launch_args)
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


def run_playwright_script(
    script_path: Path,
    target_url: str,
    timeout_sec: int,
    replay_mp4_out: Path | None = None,
) -> dict:
    t0 = time.monotonic()
    env = os.environ.copy()
    rec_tmp: Path | None = None

    cmd = [sys.executable, str(script_path), target_url]
    use_wrapper = replay_mp4_out is not None or sys.platform.startswith("linux") or os.environ.get("PIXELREPRO_CONTAINER") == "1"
    if use_wrapper:
        rec_tmp = Path(tempfile.mkdtemp(prefix="pr-replay-"))
        wrapper_path = rec_tmp / "run_with_video.py"
        wrapper_path.write_text(REPLAY_WRAPPER_PY, encoding="utf-8")
        if replay_mp4_out is not None:
            vid_dir = rec_tmp / "vid"
            vid_dir.mkdir(parents=True, exist_ok=True)
            env["PIXELREPRO_RECORD_DIR"] = str(vid_dir)
        cmd = [sys.executable, str(wrapper_path), str(script_path), target_url]

    try:
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=timeout_sec,
                env=env,
            )
            result = {
                "exitCode": proc.returncode,
                "durationMs": int((time.monotonic() - t0) * 1000),
                "stdout": proc.stdout[-4000:],
                "stderr": proc.stderr[-4000:],
                "timedOut": False,
            }
        except subprocess.TimeoutExpired as exc:
            result = {
                "exitCode": 124,
                "durationMs": int((time.monotonic() - t0) * 1000),
                "stdout": (exc.stdout or "")[-2000:] if isinstance(exc.stdout, str) else "",
                "stderr": f"Script timed out after {timeout_sec}s",
                "timedOut": True,
            }

        if replay_mp4_out is not None and rec_tmp is not None:
            saved = convert_webm_to_mp4(rec_tmp / "vid", replay_mp4_out)
            if saved:
                result["replayVideoPath"] = saved

        return result
    finally:
        if rec_tmp is not None:
            shutil.rmtree(rec_tmp, ignore_errors=True)


def cmd_execute(script_path: Path, target_url: str, timeout_sec: int, replay_mp4_out: Path | None) -> None:
    res = run_playwright_script(script_path, target_url, timeout_sec, replay_mp4_out)
    print(json.dumps(res))


def cmd_patch_verify(
    source_path_or_dir: Path,
    patch_json_path: Path,
    script_path: Path,
    work_dir: Path,
    entry_rel_path: str,
    timeout_sec: int,
    replay_mp4_out: Path | None,
) -> None:
    work_dir.mkdir(parents=True, exist_ok=True)
    patch = json.loads(patch_json_path.read_text(encoding="utf-8"))
    search = str(patch.get("search", ""))
    replace = str(patch.get("replace", ""))
    file_name = str(patch.get("fileName", "")).strip()

    if not search or search == replace:
        print(json.dumps({"patchApplied": False, "applyError": "Empty or no-op patch search/replace.", "verifiedRedToGreen": False}))
        return

    server = None
    try:
        if source_path_or_dir.is_dir():
            repo_copy = work_dir / "repo"
            if repo_copy.exists():
                shutil.rmtree(repo_copy)
            shutil.copytree(source_path_or_dir, repo_copy)

            # Resolve target file inside repo copy (exact relative path or basename fallback)
            target_file: Path | None = None
            if file_name:
                cand = (repo_copy / file_name).resolve()
                if str(cand).startswith(str(repo_copy.resolve())) and cand.is_file():
                    target_file = cand
                else:
                    matches = [p for p in repo_copy.rglob(Path(file_name).name) if p.is_file()]
                    if len(matches) == 1:
                        target_file = matches[0]
            if target_file is None:
                # Search all text files for the verbatim search snippet
                for p in repo_copy.rglob("*"):
                    if p.is_file() and p.suffix.lower() in {".html", ".js", ".mjs", ".ts", ".tsx", ".jsx", ".css", ".json"}:
                        if search in p.read_text(encoding="utf-8", errors="ignore"):
                            target_file = p
                            break

            if target_file is None:
                print(json.dumps({"patchApplied": False, "applyError": f"Target file '{file_name}' not found in repo.", "verifiedRedToGreen": False}))
                return

            src_text = target_file.read_text(encoding="utf-8")
            if search not in src_text:
                print(json.dumps({"patchApplied": False, "applyError": f"Patch search snippet did not match {target_file.name} verbatim.", "verifiedRedToGreen": False}))
                return
            target_file.write_text(src_text.replace(search, replace, 1), encoding="utf-8")

            entry_file = (repo_copy / entry_rel_path) if entry_rel_path else (repo_copy / "index.html")
            # Try HTTP local server first (needed for ES modules / fetch in multi-file repos); fall back to file:// if sandbox blocks ports
            used_local_http = False
            try:
                server, port = start_local_static_server(repo_copy)
                rel_url = entry_file.relative_to(repo_copy).as_posix()
                target_url = f"http://127.0.0.1:{port}/{rel_url}"
                used_local_http = True
            except OSError:
                target_url = entry_file.as_uri()
        else:
            src_text = source_path_or_dir.read_text(encoding="utf-8")
            if search not in src_text:
                print(json.dumps({"patchApplied": False, "applyError": "Patch search snippet did not match source file verbatim.", "verifiedRedToGreen": False}))
                return
            patched_file = work_dir / source_path_or_dir.name
            patched_file.write_text(src_text.replace(search, replace, 1), encoding="utf-8")
            target_url = patched_file.as_uri()
            used_local_http = False

        fixed_run = run_playwright_script(script_path, target_url, timeout_sec, replay_mp4_out)
        if (
            used_local_http
            and fixed_run["exitCode"] != 0
            and ("ERR_ACCESS_DENIED" in fixed_run.get("stderr", "") or "ERR_CONNECTION_REFUSED" in fixed_run.get("stderr", ""))
        ):
            # Sandboxed environments may allow socket bind but block Chromium loopback navigation; fall back to file://
            entry_file = (repo_copy / entry_rel_path) if entry_rel_path else (repo_copy / "index.html")
            fixed_run = run_playwright_script(script_path, entry_file.as_uri(), timeout_sec, replay_mp4_out)
        print(json.dumps({
            "patchApplied": True,
            "fixedRun": fixed_run,
            "verifiedRedToGreen": fixed_run["exitCode"] == 0,
        }))
    finally:
        if server is not None:
            server.shutdown()


def main() -> None:
    if len(sys.argv) < 3:
        print("Usage: runner.py <inspect|execute|patch-verify> ...", file=sys.stderr)
        sys.exit(1)
    cmd = sys.argv[1]
    if cmd == "inspect":
        cmd_inspect(sys.argv[2], Path(sys.argv[3]))
    elif cmd == "execute":
        timeout_sec = int(sys.argv[4]) if len(sys.argv) > 4 else 25
        replay_out = Path(sys.argv[5]) if len(sys.argv) > 5 and sys.argv[5] else None
        cmd_execute(Path(sys.argv[2]), sys.argv[3], timeout_sec, replay_out)
    elif cmd == "patch-verify":
        entry_rel = sys.argv[6] if len(sys.argv) > 6 else ""
        timeout_sec = int(sys.argv[7]) if len(sys.argv) > 7 else 25
        replay_out = Path(sys.argv[8]) if len(sys.argv) > 8 and sys.argv[8] else None
        cmd_patch_verify(Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]), Path(sys.argv[5]), entry_rel, timeout_sec, replay_out)
    else:
        print(f"Unknown command: {cmd}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
