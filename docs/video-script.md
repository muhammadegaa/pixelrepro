# PixelRepro — <3-Minute YouTube Demo Script (Target: 2m 35s)

*Required by Nebius AI Builder Hackathon: public YouTube/Vimeo video **under 3 minutes**, with clear audio demonstrating the project working end-to-end and explaining how **Nebius Token Factory** + **NVIDIA Nemotron 3.5 Super VL** are used.*

---

### [0:00 – 0:20] The Pain (Hook in 10 Seconds)
- **Visual:** Show a quick raw customer `.mp4` clip of TodoMVC where clicking "Clear completed" deletes the *active* task — zero error popup, DevTools Console completely empty.
- **Voiceover:**
  > "Every bug-reproduction tool — Jam, Sentry, Replay — requires a browser extension or SDK installed *before* the bug happens. In real life, bugs arrive as a plain MP4 from a customer or GitHub issue with zero logs and zero repro steps. Meet **PixelRepro**: drop any raw bug video, and get a verified Playwright reproduction test, root cause, and auto-verified fix — powered by **NVIDIA Nemotron 3.5 Super VL** and **Nemotron 3.5 Lightning** on **Nebius Token Factory**."

### [0:20 – 1:15] Live End-to-End Demo on 11-File Open-Source TodoMVC
- **Visual:** Open PixelRepro Workbench (`Workbench` view). Select **"TodoMVC: 'Clear completed' deletes active tasks"** (11-file MIT `tastejs/todomvc` repo). Click **Run Live on Nebius** (or show real-time SSE streaming progress finishing in ~20s, then hit **Play All Synced**!).
- **Voiceover:**
  > "Here’s a real 11-file open-source TodoMVC repo. There are zero extensions and zero console errors — just a 55-kilobyte raw MP4. When I click **Run Live on Nebius**, PixelRepro scrubs audio and metadata, extracts a high-resolution final frame for tiny UI text, inspects the live Chromium DOM, and sends the native `video_url` plus all 11 source files into **NVIDIA Nemotron 3.5 Super VL** on **Nebius Token Factory**."
  > *(SSE finishes → 3-Panel Proof Theater appears → click **Play All Synced**!)*
  > "Watch all three videos synced: on the left is the raw customer recording; in the middle, headless Chromium automatically replays the exact clicks and reproduces the **RED** failure, triaged by **NVIDIA Nemotron 3.5 Lightning**; on the right, PixelRepro applies its minimal patch to `controller.js`, re-runs the exact same test, and verifies **GREEN**."

### [1:15 – 1:45] Code Diff, Playwright Test, GitHub Export & Honest Abstention
- **Visual:** Click through the 4 inspector tabs (`Patch & Root Cause` showing `controller.js` `{ completed: false }` → `{ completed: true }`, `Playwright Test .py`, `Execution Trace`, `GitHub Issue`). Then click **MetricVault: Auth-Gated Login Wall Control** on the left rail (or show **+ New Video** modal with the public GitHub repo URL field!).
- **Voiceover:**
  > "Below the theater, engineers get the exact minimal diff in `controller.js`, a copy-paste runnable Playwright test, the live `Nemotron 3.5 Lightning` triage trace, and one-click GitHub Issue export. You can also drop your own video and any public GitHub repo URL. And if a video requires a private login or has no bug, PixelRepro abstains cleanly as `needs_credentials` or `no_bug_observed` instead of hallucinating."

### [1:45 – 2:20] Hard Proof: Blind Benchmark & Final-Frame Ablation
- **Visual:** Click the **`Benchmarks 100%`** top tab showing the KPI cards and blind held-out comparison table.
- **Voiceover:**
  > "We didn’t stop at one demo. On 12 real headless Chromium cases — including a SHA-256 locked blind held-out split — PixelRepro hit **100% verified RED-to-GREEN bug reproduction** versus **50%** for a fair single-shot prompt to the same model, and **87.5% auto-patch verification** versus **25%**. On 11-file open-source TodoMVC, fusing a crisp final PNG frame alongside `video_url` lifted accuracy from 50% to **100%**, catching even a tiny 14-pixel footer counter bug."

### [2:20 – 2:35] Close
- **Visual:** Return to the 3-panel Proof Theater with live URL & GitHub MIT repo badge visible.
- **Voiceover:**
  > "PixelRepro is 100% open source under MIT, runs natively on **Nebius Token Factory** with **NVIDIA Nemotron 3.5 Super VL and Lightning**, and is live to try right now. Thanks for watching."
