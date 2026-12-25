# PROGRESS — PixelRepro

*Updated: 25 Dec 2026 (DepositProof safely archived on branch `archive/depositproof`)*

## Done & Proven Live
- **Core Dual-Model Agent Engine (`src/*`):**
  - `src/nebius/client.ts`: Nebius Token Factory client using **`nvidia/Nemotron-3.5-Super-VL`** (native `video_url` + 1M context synthesis/healing) + **`nvidia/Nemotron-3_5-Lightning`** (fast execution triage), structured JSON mode, automatic `max_tokens` expansion on length truncation, and automatic `enable_thinking: false` reasoning-loop fallback.
  - `src/video/normalize.ts`: Audio/GPS-scrubbed `ffmpeg` normalizer (<=720p H.264, <=120s).
  - `src/browser/runner.py`: Headless Chromium live DOM inspector (with login-wall detection), sandboxed Playwright executor, and isolated auto-patch RED→GREEN verifier.
  - `src/agent/pipeline.ts` + `src/agent/baseline.ts`: 5-stage PixelRepro agent (unified `video_url` + Live DOM + source synthesis, live Chromium execution, `Lightning` triage, self-healing + differential RED→GREEN healing) vs fair strong single-shot baseline.
  - `src/report/export.ts` + `scripts/repro-cli.ts`: Printable HTML/PDF, GitHub Issue Markdown, JSON, and runnable `.py` export.
- **12-Case Real Browser Bug Benchmark (`6 dev` + `6 SHA-256 locked blind heldout`):**
  - `npm run test:unit`: **5/5 tests pass** (heldout SHA-256 lock intact, video normalizer, live DOM inspector & login-wall detection, scorer gates, XSS-safe export).
  - **Live `dev` (n=6, ALL GATES PASSED):** **100.0% (4/4)** verified reproduction vs 25.0% baseline (**+75 pp**); **100.0% (4/4)** auto-patch RED→GREEN vs 0.0% baseline (**+100 pp**); **100.0% (2/2)** control abstention.
  - **Live Blind `heldout` (n=6, ALL GATES PASSED):** **100.0% (4/4)** verified reproduction vs 75.0% baseline (**+25 pp**); **75.0% (3/4)** auto-patch RED→GREEN vs 50.0% baseline (**+25 pp**); **100.0% (2/2)** control abstention.
  - **Combined (12 cases):** **100.0% (8/8)** verified bug reproduction vs **50.0% (4/8)** single-shot baseline (**+50 pp**); **87.5% (7/8)** auto-patch RED→GREEN vs **25.0% (2/8)** baseline (**+62.5 pp**).

## Unproven / Next Milestones (Path to \$20,000)
1. **Real Third-Party Open-Source Regressions (Phase 2):** Validate PixelRepro on 3–5 real multi-file open-source web apps (e.g., real GitHub issues / known OSS frontend bugs) so judges see generalization on third-party codebases.
2. **Polished Live Web App (Phase 3):** Build the interactive web UI (drop raw MP4 or click 1-click real bug presets → watch live Chromium replay side-by-side with customer video → inspect RED→GREEN test & diff → export GitHub Issue / HTML pack) and deploy live (plus explore Nebius AI Cloud compute for Chromium workers once Builder credits clear).
3. **Final Polish & Submission (by 8 Mar 2027):** <3-minute YouTube demo showing raw customer MP4 → live browser reproducing bug → auto-patch turning RED→GREEN, public repo + Nebius feedback.
