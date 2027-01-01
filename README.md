# PixelRepro

**Live Demo:** https://pixelrepro-420859177196.us-central1.run.app  
**Docker Image:** `ghcr.io/muhammadegaa/pixelrepro:latest`

Drop a **raw screen recording** of a web bug — get a **verified, runnable Playwright reproduction test**, exact **root cause**, and an **auto-verified RED → GREEN patch**. Zero browser extensions. Zero SDKs. Zero console logs required.

Powered by **NVIDIA Nemotron 3.5 Super VL** (native `video_url` + GUI/code 1M-context reasoning) and **NVIDIA Nemotron 3.5 Lightning** (fast self-healing execution triage) on **Nebius Token Factory**.

## Why PixelRepro
Existing bug-reproduction tools (Jam.dev, Sentry Session Replay, TraceBug, Replay.io) only work if a browser extension or production SDK was installed *before* the bug occurred. PixelRepro works on plain `.mp4`/`.mov`/`.webm` recordings dropped by customers in support tickets, Slack threads, or GitHub issues.

## Key Capabilities
- **Unified 3-Video Proof Theater:** Synchronized master timeline scrubber (`0.5x`/`1x`/`1.5x`) comparing Raw Video, Chromium Repro (`RED`), and Patched Verify (`GREEN`) with clickable step-to-video seeking.
- **Instant Visual Frame Diff:** Side-by-side and interactive Split Curtain final-frame screenshots so engineers spot the visual fix in 1 second without pressing Play.
- **Glass-Box 5-Stage Agent Stepper:** Real-time per-stage timers, expandable tool traces, and instant **Stop/Cancel** aborting in-flight Nebius & Chromium runs.
- **Human-in-the-Loop Recovery & Free Re-verify:** Edit the generated Playwright `.py` test or code patch inline and click **Re-verify in Chromium** (0 LLM calls), or steer `needs_credentials` / `no_bug_observed` runs with a hint.
- **Public GitHub Repo Support:** Paste any public `github.com/<owner>/<repo>` URL for multi-file 1M-context fault localization and isolated RED → GREEN patch verification.

## Architecture
```mermaid
flowchart LR
  A["Raw Bug Video (.mp4/.mov)\n+ App URL & Source"] --> B["Stage 0: Video Normalize\n& Audio/GPS Scrub (ffmpeg)"]
  B --> C["Stage 1: Native Video Watch\nNebius Token Factory\nnvidia/Nemotron-3.5-Super-VL"]
  A --> D["Stage 2: Live DOM Grounding\nHeadless Chromium Inspection"]
  C --> E["Stage 3: Synthesis\nRoot Cause + Playwright Test\n+ Minimal Patch (or Abstain)"]
  D --> E
  E --> F["Stage 4: Live Chromium Execution\n& Self-Healing Repair Loop\n(Nemotron 3.5 Lightning + Super VL)"]
  F -->|"Selector/Test Error"| F
  F -->|"Real Bug Reproduced (RED)"| G["Stage 5: Auto-Patch Verify\nRe-run Test on Patched App (GREEN)"]
  G --> H["Verified Evidence Pack\n(Replay Video + Test + Patch + MD/HTML)"]
```

## Verified Live Benchmark (`nvidia/Nemotron-3.5-Super-VL` + `nvidia/Nemotron-3_5-Lightning`)
Evaluated on **12 real headless Chromium browser cases** (`6 dev` + `6 SHA-256 locked blind heldout`, zero extensions/SDKs, zero console errors, zero `// BUG:` hints; full breakdown in [docs/benchmark-results.md](docs/benchmark-results.md)):

| Split | Metric | Single-Shot Baseline | **PixelRepro Agent** | Lift |
| --- | --- | ---: | ---: | ---: |
| **Blind `heldout` (n=6)** | Verified Bug Reproduction (`RED` → `GREEN`) | 75.0% (3/4) | **100.0% (4/4)** | **+25.0 pp** |
| **Blind `heldout` (n=6)** | Auto-Patch Verification (`RED` → `GREEN`) | 50.0% (2/4) | **75.0% (3/4)** | **+25.0 pp** |
| **Blind `heldout` (n=6)** | Control Abstention (`no_bug` + `login`) | 100.0% (2/2) | **100.0% (2/2)** | 0.0 pp |
| **Combined (n=12)** | Verified Bug Reproduction (`RED` → `GREEN`) | 50.0% (4/8) | **100.0% (8/8)** | **+50.0 pp** |
| **Combined (n=12)** | Auto-Patch Verification (`RED` → `GREEN`) | 25.0% (2/8) | **87.5% (7/8)** | **+62.5 pp** |
| **11-File MIT TodoMVC OSS (n=2)** | Multi-File `RED` → `GREEN` (Final-Frame Fusion) | 50.0% (`video_url` only) | **100.0% (2/2)** | **+50.0 pp** |

## Quickstart
Requirements: Node.js 24+, Python 3.10+ with `playwright` (Chromium), FFmpeg/FFprobe.

```bash
cp .env.example .env
# Add NEBIUS_API_KEY to .env (never commit .env)

npm run dev                # Launch live web UI at http://127.0.0.1:3000 (3-panel video proof theater)
npm run test:unit          # Verify heldout lock, video normalizer, DOM inspector, replay MP4 wrapper, export
npm run nebius:smoke       # Verify live Nemotron 3.5 Super VL & Lightning endpoints
npm run eval:dev           # Run PixelRepro vs single-shot baseline on 6-case dev split
npm run eval:heldout       # Run locked 6-case blind held-out benchmark
npm run eval:oss           # Run live multi-file test on 11-file MIT tastejs/todomvc repos
```

### Deploy via Docker (Nebius AI Cloud / any container host)
```bash
docker build -t pixelrepro .
docker run -p 3000:3000 -e NEBIUS_API_KEY=... pixelrepro
```

## License
MIT — see [LICENSE](LICENSE).
