#!/usr/bin/env python3
"""
Creates 2 real multi-file open-source regression cases from MIT-licensed tastejs/todomvc (11 files each)
and records raw .mp4 screen captures via headless Chromium (visible cursor, zero extensions).
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SRC_TODOMVC = Path("/tmp/todomvc-oss/examples/javascript-es5/dist")
SRC_LICENSE = Path("/tmp/todomvc-oss/license.md")
OSS_DIR = ROOT / "benchmarks" / "oss"
VIDEOS_DIR = ROOT / "benchmarks" / "videos" / "oss"

CURSOR_INIT_JS = """
(() => {
  window.addEventListener("DOMContentLoaded", () => {
    const dot = document.createElement("div");
    dot.style.cssText = "position:fixed;width:15px;height:15px;border-radius:50%;background:rgba(239,68,68,0.88);border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.45);pointer-events:none;z-index:999999;transform:translate(-50%,-50%);left:-100px;top:-100px;transition:transform 0.08s;";
    document.body.appendChild(dot);
    window.addEventListener("mousemove", (e) => { dot.style.left = e.clientX + "px"; dot.style.top = e.clientY + "px"; });
    window.addEventListener("mousedown", () => { dot.style.transform = "translate(-50%,-50%) scale(1.6)"; });
    window.addEventListener("mouseup", () => { dot.style.transform = "translate(-50%,-50%) scale(1)"; });
  });
})();
"""


def human_click(page, locator):
    box = locator.bounding_box()
    assert box is not None
    x = box["x"] + box["width"] / 2
    y = box["y"] + box["height"] / 2
    page.mouse.move(x, y, steps=10)
    page.wait_for_timeout(150)
    page.mouse.click(x, y)
    page.wait_for_timeout(350)


def convert_to_mp4(webm: Path, mp4: Path):
    mp4.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-i", str(webm),
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            str(mp4),
        ],
        check=True,
    )
    webm.unlink(missing_ok=True)


def record_case(pw, index_html: Path, out_mp4: Path, scenario_fn):
    tmp = VIDEOS_DIR / "_tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    browser = pw.chromium.launch(headless=True)
    ctx = browser.new_context(
        viewport={"width": 1024, "height": 640},
        record_video_dir=str(tmp),
        record_video_size={"width": 1024, "height": 640},
    )
    ctx.add_init_script(CURSOR_INIT_JS)
    page = ctx.new_page()
    page.goto(index_html.as_uri(), wait_until="networkidle")
    page.wait_for_timeout(450)
    scenario_fn(page)
    page.wait_for_timeout(900)
    vid = page.video
    ctx.close()
    browser.close()
    convert_to_mp4(Path(vid.path()), out_mp4)
    print(f"  Recorded {out_mp4.name} ({out_mp4.stat().st_size // 1024} KB)")


def copy_base(dest: Path):
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(SRC_TODOMVC, dest)
    if SRC_LICENSE.exists():
        shutil.copy2(SRC_LICENSE, dest / "UPSTREAM_MIT_LICENSE.md")


def sc_clear_completed(page):
    human_click(page, page.locator(".new-todo"))
    page.keyboard.type("Buy milk", delay=45)
    page.keyboard.press("Enter")
    page.wait_for_timeout(300)
    page.keyboard.type("Ship hackathon demo", delay=40)
    page.keyboard.press("Enter")
    page.wait_for_timeout(350)
    human_click(page, page.locator(".todo-list li").nth(0).locator(".toggle"))
    page.wait_for_timeout(400)
    human_click(page, page.locator(".clear-completed"))
    page.wait_for_timeout(700)


def sc_active_counter(page):
    human_click(page, page.locator(".new-todo"))
    page.keyboard.type("Write tests", delay=45)
    page.keyboard.press("Enter")
    page.wait_for_timeout(350)
    page.keyboard.type("Record demo", delay=45)
    page.keyboard.press("Enter")
    page.wait_for_timeout(450)
    human_click(page, page.locator(".todo-list li").nth(0).locator(".toggle"))
    page.wait_for_timeout(500)
    human_click(page, page.locator(".todo-list li").nth(1).locator(".toggle"))
    page.wait_for_timeout(900)


def main():
    OSS_DIR.mkdir(parents=True, exist_ok=True)
    VIDEOS_DIR.mkdir(parents=True, exist_ok=True)

    # Case 1: Clear completed removes active items instead of completed items (controller.js)
    c1 = OSS_DIR / "oss_01_todomvc_clear_completed"
    copy_base(c1)
    ctrl1 = c1 / "controller.js"
    txt1 = ctrl1.read_text(encoding="utf-8")
    target1 = (
        "    Controller.prototype.removeCompletedItems = function () {\n"
        "        var self = this;\n"
        "        self.model.read({ completed: true }, function (data) {"
    )
    repl1 = (
        "    Controller.prototype.removeCompletedItems = function () {\n"
        "        var self = this;\n"
        "        self.model.read({ completed: false }, function (data) {"
    )
    assert target1 in txt1, "removeCompletedItems snippet not found"
    ctrl1.write_text(txt1.replace(target1, repl1, 1), encoding="utf-8")

    # Case 2: Footer active-item counter shows total count instead of active count (controller.js)
    c2 = OSS_DIR / "oss_02_todomvc_active_counter"
    copy_base(c2)
    ctrl2 = c2 / "controller.js"
    txt2 = ctrl2.read_text(encoding="utf-8")
    assert 'self.view.render("updateElementCount", todos.active);' in txt2
    ctrl2.write_text(txt2.replace('self.view.render("updateElementCount", todos.active);', 'self.view.render("updateElementCount", todos.total);', 1), encoding="utf-8")

    with sync_playwright() as pw:
        record_case(pw, c1 / "index.html", VIDEOS_DIR / "oss_01_todomvc_clear_completed.mp4", sc_clear_completed)
        record_case(pw, c2 / "index.html", VIDEOS_DIR / "oss_02_todomvc_active_counter.mp4", sc_active_counter)

    tmp = VIDEOS_DIR / "_tmp"
    if tmp.exists():
        shutil.rmtree(tmp, ignore_errors=True)

    oss_manifest = {
        "upstream": "https://github.com/tastejs/todomvc (MIT License, examples/javascript-es5)",
        "cases": [
            {
                "id": "oss_01_todomvc_clear_completed",
                "repoDir": "benchmarks/oss/oss_01_todomvc_clear_completed",
                "entryRelPath": "index.html",
                "videoPath": "benchmarks/videos/oss/oss_01_todomvc_clear_completed.mp4",
                "bugFile": "controller.js",
                "description": "Clicking 'Clear completed' in TodoMVC removes active items instead of completed items.",
            },
            {
                "id": "oss_02_todomvc_active_counter",
                "repoDir": "benchmarks/oss/oss_02_todomvc_active_counter",
                "entryRelPath": "index.html",
                "videoPath": "benchmarks/videos/oss/oss_02_todomvc_active_counter.mp4",
                "bugFile": "controller.js",
                "description": "Completing a todo in TodoMVC fails to decrement the 'items left' footer counter.",
            },
        ],
    }
    (OSS_DIR / "manifest.json").write_text(json.dumps(oss_manifest, indent=2) + "\n", encoding="utf-8")
    print("Created 2 real multi-file TodoMVC OSS cases (11 source files each) + raw MP4 recordings.")


if __name__ == "__main__":
    main()
