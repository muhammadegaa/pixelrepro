# DepositProof

Renter-first move-in vs move-out room video comparison powered by **NVIDIA Nemotron 3.5 Super VL** on **Nebius Token Factory**.

> **Evidence, not legal advice.** DepositProof surfaces timestamped side-by-side visual findings (`new`, `already_there`, `cleaning`, or `cant_tell`) for a renter to review and export. It never issues legal verdicts or deduction valuations.

## Status (Early Build — Pre-API Key)
- **Proven locally:** Stage 0 privacy scrubbing (GPS/device/audio removal + temp file cleanup), Stage 1 blur/exposure frame gating with adaptive walkthrough scaling, Stage 2 lighting-invariant area matching (`20/20` on synthetic `dev` split), print-ready HTML/PDF + JSON evidence exporter (`src/report/export.ts`), locked 40-case synthetic test suite (`20 dev` / `20 heldout`), and scoring script (`9/9` unit tests passing).
- **Unproven (awaiting `NEBIUS_API_KEY`):** Live Nemotron 3.5 Super VL comparison and adversarial disprove benchmark vs single plain-prompt baseline.

## Architecture
```mermaid
flowchart LR
  A["Move-in & Move-out MP4s"] --> B["Stage 0: Privacy Scrub\n(strip GPS/metadata/audio)"]
  B --> C["Stage 1: Frame Quality Gate\n(Laplacian sharpness & exposure)"]
  C --> D["Stage 2: Area Matching\n(8x5 directional edge alignment)"]
  D -->|"Blur / Dark / Unmatched"| E["Deterministic 'cant_tell'\n(blocks hallucinations)"]
  D -->|"Clear & Matched Pairs"| F["Stage 3: Compare\nNebius Token Factory\nnvidia/Nemotron-3.5-Super-VL"]
  F --> G["Stage 4: Adversarial Disprove\n2nd Nemotron 3.5 Super VL pass\n(5 falsification checks)"]
  G --> H["Structured Evidence Report\n& Renter Review + Temp Cleanup"]
```

## Quickstart
Requirements: Node.js 24+, FFmpeg/FFprobe, Python 3.10+ (Pillow + NumPy only for regenerating synthetic test fixtures).

```bash
cp .env.example .env
# Add your NEBIUS_API_KEY in .env (never commit .env)

npm run test:unit          # Verify held-out lock, scorer math, Stage 0-2 gates, and report export
npm run eval:offline       # Run Stage 0-2 on all 20 synthetic dev MP4 pairs
npm run nebius:smoke       # Verify live Nemotron 3.5 Super VL model ID and 1-call completion
npm run eval:live          # Benchmark full pipeline vs plain prompt on dev split
npm run eval:heldout       # Final locked pass-mark check on blind 20-case held-out set
```

## Benchmark Results
*Pending live `NEBIUS_API_KEY` run — no mocked model metrics are published here. See [PLAN.md](PLAN.md) for locked pass marks and [PROGRESS.md](PROGRESS.md) for current offline test evidence.*

## Privacy by Design
- Container metadata, GPS/location tags, device identifiers, and audio tracks are stripped via `ffmpeg` before any frame is processed.
- Temporary workspaces are deleted automatically inside a `finally` block after every run.
- All test fixtures in `tests/fixtures/` are 100% synthetic (`synthetic: true`); real homes are never committed to this repo.

## License
MIT — see [LICENSE](LICENSE).
