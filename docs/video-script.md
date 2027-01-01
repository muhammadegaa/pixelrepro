# PixelRepro — <3-Minute YouTube Demo Script (Target: 2m 35s)

*Required by Nebius AI Builder Hackathon: public YouTube/Vimeo video **under 3 minutes**, with clear audio demonstrating the project working end-to-end and explaining how **Nebius Token Factory** + **NVIDIA Nemotron 3.5 Super VL** are used.*

---

### [0:00 – 0:20] The Pain (Hook in 10 Seconds)
- **Visual:** Show a quick raw customer `.mp4` clip of TodoMVC where clicking "Clear completed" deletes the *active* task — zero error popup, DevTools Console completely empty.
- **Voiceover:**
  > "Every bug-reproduction tool — Jam, Sentry, Replay — requires a browser extension or SDK installed *before* the bug happens. In real life, bugs arrive as a plain MP4 from a customer or GitHub issue with zero logs and zero repro steps. Meet **PixelRepro**: drop any raw bug video, and get a verified Playwright reproduction test, root cause, and auto-verified fix — powered by **NVIDIA Nemotron 3.5 Super VL** and **Nemotron 3.5 Lightning** on **Nebius Token Factory**."

### [0:20 – 1:15] Live End-to-End Demo on 11-File Open-Source TodoMVC
- **Visual:** Open live demo https://pixelrepro-420859177196.us-central1.run.app (`Workbench` view). Select **"TodoMVC: 'Clear completed' deletes active tasks"** (11-file MIT `tastejs/todomvc` repo). Click **Run Live on Nebius** (show the live 5-stage glass-box stepper with per-stage timers & Stop button finishing in ~20s), scrub the **Unified Timeline** (`Play Synced` + `0.5x`), then toggle **Visual Diff → Split Curtain** to swipe Broken vs. Patched final frames!
- **Voiceover:**
  > "Here’s a real 11-file open-source TodoMVC repo. Zero extensions, zero console errors — just a 55-kilobyte raw MP4. When I click **Run Live on Nebius**, watch our 5-stage glass-box agent scrub audio and metadata, extract a crisp final frame, inspect the live Chromium DOM, and stream native `video_url` plus all 11 source files into **NVIDIA Nemotron 3.5 Super VL** on **Nebius Token Factory**."
  > *(Stepper completes → 3-Panel Proof Theater + Unified Timeline appear → click **Play Synced**, then swipe **Visual Diff → Split Curtain**!)*
  > "One master timeline syncs all three streams: on the left is the raw video; in the middle, headless Chromium replays the clicks and proves the **RED** assertion failure right underneath, triaged by **NVIDIA Nemotron 3.5 Lightning**; on the right, PixelRepro patches `controller.js` and proves **GREEN** — and with one click you can swipe the before-and-after final frame."

### [1:15 – 1:45] Code Diff, Free Re-verify, GitHub Export & Honest Abstention
- **Visual:** Click through `Patch & Visual Proof`, `Playwright Test .py` (mention editing & clicking **Re-verify in Chromium** for free with 0 LLM calls), `Execution Trace`, and `GitHub Issue`. Briefly show **+ New Video** modal with the public GitHub repo URL field.
- **Voiceover:**
  > "Engineers get the minimal diff in `controller.js`, an editable Playwright test they can re-verify directly in Chromium at zero LLM cost, full `Nemotron 3.5 Lightning` triage traces, and one-click GitHub Issue export. Drop any custom video and public GitHub repo — and if a clip hits a login wall or has no defect, PixelRepro abstains honestly as `needs_credentials` or `no_bug_observed` and lets you add a steering hint to re-run."

### [1:45 – 2:20] Hard Proof: Blind Benchmark & Final-Frame Ablation
- **Visual:** Click the **`Benchmarks 100%`** top tab showing the KPI cards and blind held-out comparison table.
- **Voiceover:**
  > "We didn’t stop at one demo. On 12 real headless Chromium cases — including a SHA-256 locked blind held-out split — PixelRepro hit **100% verified RED-to-GREEN bug reproduction** versus **50%** for a fair single-shot prompt to the same model, and **87.5% auto-patch verification** versus **25%**. On 11-file open-source TodoMVC, fusing a crisp final PNG frame alongside `video_url` lifted accuracy from 50% to **100%**, catching even a tiny 14-pixel footer counter bug."

### [2:20 – 2:35] Close
- **Visual:** Return to the 3-panel Proof Theater with live URL & GitHub MIT repo badge visible.
- **Voiceover:**
  > "PixelRepro is 100% open source under MIT, runs natively on **Nebius Token Factory** with **NVIDIA Nemotron 3.5 Super VL and Lightning**, and is live to try right now. Thanks for watching."
