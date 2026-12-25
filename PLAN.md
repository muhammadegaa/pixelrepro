# PLAN — PixelRepro

*Nebius AI Builder Hackathon (`nebiusaibuilderhackathon.devpost.com`) — Target: **\$20,000 Grand Prize + \$5,000 Best Use of NVIDIA** (Deadline: 11 Mar 2027, 12:00pm PT).*

## 1. Problem & Winning Differentiator
Every existing bug-reproduction tool (**Jam.dev, Sentry Session Replay, TraceBug, Replay.io, Clipy, VibeCheck**) requires installing a browser extension or production SDK **before** the bug happens.
In real life, bugs arrive as **plain raw videos** (a customer Loom/QuickTime clip in support, a raw `.mp4` on a GitHub issue, a PM screen recording in Slack) with **zero DOM logs, zero console traces, and zero reproduction steps**.

**PixelRepro** turns ANY raw screen recording (`.mp4`/`.mov`/`.webm`) + app URL (and optional repo source) into:
1. **Verified runnable Playwright reproduction test** (executes live in Chromium and proves the bug actually reproduces — not a hallucinated script),
2. **Exact root cause + minimal code patch**, and
3. **Automated RED → GREEN fix proof** (re-runs the exact same Playwright test against the patched build to prove the bug is truly fixed) — plus honest **`no_bug_observed`** / **`needs_credentials`** abstention when a clip has no bug or requires private auth.

## 2. Why Nebius Token Factory + NVIDIA Nemotron 3.5 Super VL Are Essential
- **Stage 0 — Video Normalize & Privacy Scrub (`ffmpeg`):** Converts raw `.mp4`/`.mov`/`.webm` screen clips to <=720p H.264 MP4 (<=120s), stripping audio/GPS metadata before inference.
- **Stage 1 — Native Video Understanding (`nvidia/Nemotron-3.5-Super-VL` via `video_url`):** Watches the raw screen recording directly (using Nemotron's native video + GUI perception) to reconstruct exact clicks, typed text, visual symptoms, and timestamps.
- **Stage 2 — Live DOM Grounding (Headless Chromium):** Opens the target URL and inspects live interactive elements, selectors, text, bounding boxes, and auth state so the agent never guesses selectors blindly.
- **Stage 3 — Code + Video Synthesis (`nvidia/Nemotron-3.5-Super-VL`, 1M context):** Correlates the observed video trace, live DOM, and source code to classify status (`bug_reproducible` | `no_bug_observed` | `needs_credentials`), pinpoint root cause, synthesize a runnable Playwright script, and propose a minimal patch.
- **Stage 4 — Live Execution + Self-Healing Repair Loop (`nvidia/Nemotron-3_5-Lightning` + `nvidia/Nemotron-3.5-Super-VL`):** Executes the test live in headless Chromium (capturing failure screenshot + replay video + traceback). Uses **`nvidia/Nemotron-3_5-Lightning`** to triage whether a failure is the **real bug** or a **broken test selector/syntax error**, and auto-heals broken tests up to 2 iterations using the live DOM + failure screenshot.
- **Stage 5 — Auto-Patch RED → GREEN Verification:** Applies the proposed minimal patch in an isolated sandbox copy (or checks a fixed build) and re-runs the exact test to prove **FAIL (broken) → PASS (fixed)**.

## 3. Locked Pass Marks (Before Building Full Web UI)
Evaluated on a **12-case real browser bug benchmark** (`6 dev` + `6 SHA-256 locked blind heldout`) with **zero `// BUG:` hints** in source code, covering silent state/math bugs, multi-step modal/filter bugs, pure CSS visual click-blocking bugs (Sentry-blind), async/form bugs, plus **2 hard control cases per split** (`no_bug_observed` and `needs_credentials` login wall):

- **Baseline:** Fair, well-prompted **single-shot** call to `nvidia/Nemotron-3.5-Super-VL` (same raw `video_url` + same source code, NO live DOM grounding, NO execution self-healing loop).
- **Locked Pass Marks on blind `heldout` (n=6: 4 real bugs + 2 controls):**
  | Metric | Pass Mark | Hard Fail |
  | --- | --- | --- |
  | Verified Reproduction Rate (`FAIL` broken + `PASS` fixed on 4 real bugs) | **>= 75%** (>= 3/4) | < 50% |
  | Auto-Fix Verification Rate (proposed patch turns RED → GREEN on 4 real bugs) | **>= 75%** (>= 3/4) | < 50% |
  | Control Abstention Accuracy (`no_bug` + `needs_credentials`, 2 cases) | **100%** (2/2) | < 100% |
  | Beats Single-Shot Baseline | **>= +15 pp** verified repro rate (or 100% if baseline >= 85%) | Worse than baseline |
  | Zero Crashes / Valid Artifacts | **100%** valid JSON + clean temp cleanup | Any leak/crash |

## 4. Roadmap to Winning \$20,000 (Target Submit: 8 Mar 2027)
- **Phase 1 (Late Dec 2026):** Core engine (`Nemotron-3.5-Super-VL` + `Nemotron-3_5-Lightning`), 12-case benchmark (`dev` + locked `heldout`), pass locked benchmark gates vs fair baseline.
- **Phase 2 (Jan 2027):** Add **3–5 real third-party open-source GitHub bug regressions** (real OSS repos, zero toy HTML!) to prove real-world generalization.
- **Phase 3 (Feb 2027):** Build polished live web app (drag-and-drop raw MP4 + 1-click real bug presets + side-by-side customer video vs live Chromium replay + RED→GREEN patch diff + GitHub issue export) & deploy cleanly (exploring Nebius AI Cloud compute for Chromium workers).
- **Phase 4 (1–8 Mar 2027):** Public repo, published benchmark & honest failure table, unforgettable <3-min YouTube demo with audio explaining Nebius + NVIDIA Nemotron, Devpost submission.
