# Devpost Submission Package — PixelRepro

*Ready-to-paste copy for the **Nebius AI Builder Hackathon** (`nebiusaibuilderhackathon.devpost.com`) — eligible for **Grand Prize (\$20,000)** and **Best Use of NVIDIA (\$5,000)**.*

---

## Project Title
**PixelRepro**

## Links
- **Live HTTPS Demo:** https://pixelrepro-420859177196.us-central1.run.app
- **Public MIT GitHub Repository:** https://github.com/muhammadegaa/pixelrepro
- **Pre-built Container Image (GHCR):** `ghcr.io/muhammadegaa/pixelrepro:latest`

## Tagline (<= 200 chars)
Drop a plain screen recording of a web bug — get a verified Playwright reproduction test, root cause, and auto-verified RED → GREEN patch. Zero browser extensions. Zero SDKs. Powered by NVIDIA Nemotron 3.5 on Nebius Token Factory.

---

## Inspiration
Every existing bug-reproduction tool — **Jam.dev, Sentry Session Replay, TraceBug, Replay.io, Clipy** — shares one fatal requirement: a browser extension or production SDK must already be installed *before* the bug happens.

In reality, software teams receive bugs as **plain raw videos**: a customer attaches a QuickTime or Loom clip to a support ticket (*"checkout stopped working"*), a contributor drops a raw `.mp4` on a GitHub issue with zero steps, or a PM posts a clip in Slack. Engineers still spend hours replaying the video, guessing exact clicks and inputs, writing a reproduction test, and confirming a fix — especially for **silent state bugs and CSS overlay glitches that throw zero JavaScript console errors**, leaving Sentry completely blind.

We built **PixelRepro** to close that gap using **NVIDIA Nemotron 3.5 Super VL**'s native video + GUI + 1M-context code reasoning paired with **NVIDIA Nemotron 3.5 Lightning** on **Nebius Token Factory**.

---

## What It Does
Give PixelRepro **any raw `.mp4`/`.mov`/`.webm` screen recording** + an app URL or public **GitHub repository URL**, and it autonomously executes a 5-stage verified debugging loop:

1. **Stage 0 — Video Normalization & Privacy Scrub (`ffmpeg`):** Strips audio tracks (protecting private voice/calls) and GPS/container metadata, normalizes to <=720p H.264, and extracts a **full-resolution final-frame PNG** for small-font UI clarity.
2. **Stage 1–2 — Unified Native Video + Live DOM + 1M-Context Repo Analysis (`nvidia/Nemotron-3.5-Super-VL`):** Opens the live app in headless Chromium to ground real interactive selectors and detect login walls, then feeds the raw `video_url`, high-res final frame, live DOM snapshot, and full multi-file repository source directly into **NVIDIA Nemotron 3.5 Super VL** on Nebius Token Factory.
3. **Honest Abstention:** If the video shows a normal working workflow (`no_bug_observed`) or requires authentication against a live login wall (`needs_credentials`), PixelRepro abstains cleanly instead of hallucinating fake tests or credentials.
4. **Stage 3–4 — Live Chromium Execution + Dual-Model Self-Healing Loop (`nvidia/Nemotron-3_5-Lightning` + `Super-VL`):** Executes the generated Playwright script in real headless Chromium (recording a slow-motion **RED** reproduction `.mp4`). **`nvidia/Nemotron-3_5-Lightning`** rapidly triages execution tracebacks to separate real bug reproductions from broken test selectors and triggers targeted self-healing.
5. **Stage 5 — Differential `RED → GREEN` Auto-Patch Verification:** Applies the proposed minimal search-and-replace diff to an isolated copy of the repository, re-runs the exact same Playwright test, and records the **GREEN** fixed replay `.mp4`. If the test fails on both broken and patched builds, PixelRepro automatically detects its own flawed assertion/patch and runs a differential self-heal.

The **PixelRepro Workbench** displays all three synchronized videos side-by-side (**01 Raw Video | 02 Chromium Repro RED | 03 Patched Verify GREEN**) alongside a 4-tab IDE inspector (`Patch & Root Cause`, `Playwright Test .py`, `Execution Trace`, `GitHub Issue`) and 1-click exports.

---

## Verified Live Benchmarks (Zero Mocked Numbers)
We locked a **12-case real headless Chromium benchmark** (`6 dev` + `6 SHA-256 locked blind held-out`, zero extensions, zero console errors, zero bug hints in source) comparing PixelRepro against a **fair, strong single-shot prompt** to the exact same `nvidia/Nemotron-3.5-Super-VL` model — plus **2 real 11-file MIT open-source `tastejs/todomvc` repositories**:

| Benchmark | Metric | Fair Single-Shot Baseline | **PixelRepro Agent** | Lift |
| --- | --- | ---: | ---: | ---: |
| **Blind `heldout` (n=6)** | Verified Bug Reproduction (`RED` → `GREEN`) | 75.0% (3/4) | **100.0% (4/4)** | **+25.0 pp** |
| **Blind `heldout` (n=6)** | Auto-Patch Verification (`RED` → `GREEN`) | 50.0% (2/4) | **75.0% (3/4)** | **+25.0 pp** |
| **Blind `heldout` (n=6)** | Control Abstention (`no_bug` + `login`) | 100.0% (2/2) | **100.0% (2/2)** | 0.0 pp |
| **Combined 12-Case Suite** | Verified Bug Reproduction (`RED` → `GREEN`) | 50.0% (4/8) | **100.0% (8/8)** | **+50.0 pp** |
| **Combined 12-Case Suite** | Auto-Patch Verification (`RED` → `GREEN`) | 25.0% (2/8) | **87.5% (7/8)** | **+62.5 pp** |
| **11-File MIT TodoMVC OSS (n=2)** | Multi-File `RED → GREEN` (End-Frame Fusion Ablation) | 50.0% (`video_url` only) | **100.0% (2/2)** | **+50.0 pp** |

### Key Engineering Discovery — High-Res End-Frame Fusion Ablation
On real 11-file `tastejs/todomvc`, `video_url` alone (~1,083 video tokens across 8 seconds) solved `clear_completed` in 16.8s but missed a tiny 14px gray footer counter bug (`2 items left`). Fusing one full-resolution PNG of the final video frame alongside `video_url` inside Nemotron 3.5 Super VL's 1M context immediately lifted 11-file OSS `RED → GREEN` accuracy from **50% → 100%** (20.1s on the counter bug, localizing `controller.js` out of 11 modules).

---

## How We Built It & How We Use Nebius + NVIDIA
- **Direct Runtime Nebius Token Factory Integration (`https://api.tokenfactory.nebius.com/v1/`):**
  - **`nvidia/Nemotron-3.5-Super-VL`** handles multimodal native `video_url` + high-res final-frame PNG + 1M-context multi-file repository synthesis and differential test/patch healing.
  - **`nvidia/Nemotron-3_5-Lightning`** handles ultra-fast execution traceback triage inside the live Chromium repair loop.
- **Zero-Bloat Stack:** Node.js 24 TypeScript backend (SSE real-time streaming, SSRF guardrails, per-IP rate limiting), Python Playwright headless Chromium runner (`runpy` slow-mo replay video recorder), FFmpeg video normalizer, and a custom Linear/Vercel-inspired obsidian developer workbench.

---

## Challenges & Honest Limitations
- **Reasoning token truncation:** Deep visual + multi-file code reasoning occasionally exhausted `max_tokens` inside `reasoning_content`, leaving `message.content` empty. We built automatic length-retry + `chat_template_kwargs: { enable_thinking: false }` recovery in `src/nebius/client.ts`.
- **Single-video API ceiling:** Testing dual-video prompts returned `BadRequestError: At most 1 video(s) may be provided in one prompt`; designing around 1 native `video_url` + high-res anchor frames gave faster, sharper results.
- **Current scope limits:** Private login-gated apps require test credentials (handled honestly via `needs_credentials` abstention), and our auto-patch verifier currently targets client-side/static multi-file web repos (`ho_03` CSS overlay reproduced RED→GREEN cleanly but missed 1 of 8 auto-patches).

---

## Nebius Product Feedback (Required Hackathon Deliverable)
1. **What worked great:** `nvidia/Nemotron-3.5-Super-VL` on Nebius Token Factory delivered remarkably fast native `video_url` inference (~6–12s for 10s MP4s, ~1,100–1,300 video tokens) alongside crisp OCR of unseen typed text directly from raw pixels. Pairing `Super-VL` with `nvidia/Nemotron-3_5-Lightning` on the exact same OpenAI-compatible endpoint made dual-model agent routing trivial.
2. **Concrete developer friction we hit & would love improved:**
   - **Reasoning-token budget visibility:** When `Nemotron-3.5-Super-VL` hits `finish_reason: "length"` inside `reasoning_content`, `message.content` returns empty even with `response_format: { type: "json_object" }`. Supporting a `max_reasoning_tokens` cap (so output JSON is never starved by thinking tokens) would prevent developers from needing custom `enable_thinking: false` fallback retries.
   - **Small-UI-text video resolution control:** Exposing an optional video FPS/resolution hint on `video_url` (or documenting the exact frame downsampling budget) would help GUI/video agents read small 12–14px UI text without needing manual final-frame PNG fusion.
   - **Multi-video prompt limit:** Returning a clearer doc note around the 1-`video_url`-per-prompt limit (`400 BadRequestError`) would save teams building before/after video comparison apps upfront debugging time.
