# PROGRESS — PixelRepro

*Updated: 26 Dec 2026 (DepositProof safely archived on branch `archive/depositproof`)*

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
- **Real 11-File Third-Party OSS Validation (`tastejs/todomvc`, MIT License):**
  - `oss_01_todomvc_clear_completed`: Read all **11 source files**, localized `controller.js`, reproduced **RED** + patched **GREEN** + recorded **both RED & GREEN replay MP4s** in **16.8s**.
  - `oss_02_todomvc_active_counter`: Honestly logged miss (tiny 14px gray footer text missed at low video-token resolution).
- **Live Interactive Web App (`src/server/index.ts`, `src/web/*`, `Dockerfile`):**
  - Built and visually verified in real Chromium (`http://127.0.0.1:3000`, zero console/network errors): 7 one-click presets + raw video upload, real-time SSE stage progress, **3-Panel Synchronized Video Proof Theater (Raw Customer MP4 | Live RED Repro MP4 | Live GREEN Patched MP4)**, minimal code diff viewer, runnable Playwright script, Lightning triage log, and 1-click `.py` / GitHub Issue `.md` / HTML exports.
  - `npm run test:unit`: **6/6 tests pass** (including multi-file repo collector and `runpy` slow-mo replay MP4 recorder).

## Next Milestones (Path to \$20,000 by 8 Mar 2027)
1. **High-Res End-Frame Fusion:** Attach a crisp final PNG frame alongside `video_url` to catch small-font bugs like `oss_02` (14px counters) and expand real OSS test cases.
2. **Public Deployment on Nebius AI Cloud:** Deploy the `Dockerfile` on Nebius AI Cloud (once Builder Program credits arrive) so judges have an instant public URL kept live through **9 Apr 2027**.
3. **Demo Video & Devpost Package:** Record a tight <3-minute YouTube demo showing raw bug video → live 3-panel RED→GREEN proof theater on 11-file TodoMVC, plus Nebius product feedback and submission.
