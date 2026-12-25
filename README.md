# DepositProof

Renter-first move-in vs move-out room video comparison powered by **NVIDIA Nemotron 3.5 Super VL** on **Nebius Token Factory**.

> **Evidence, not legal advice.** DepositProof surfaces timestamped side-by-side visual findings (`new`, `already_there`, `cleaning`, or `cant_tell`) for a renter to review and export. It never issues legal verdicts or deduction valuations.

## Status (Core Pipeline Validated Live — Ready for Web UI)
- **Proven live on Nebius Token Factory (`nvidia/Nemotron-3.5-Super-VL`):** Passed **every locked pass mark** on both `dev` (n=20) and locked blind `heldout` (n=20, SHA-256 locked, zero tuning) synthetic suites — **0.0% false new-damage rate** vs **18.8%** for a plain prompt to the same model.
- **Proven locally:** Stage 0 privacy scrubbing + phone `.MOV`/4K/rotation normalization + SHA-256 chain-of-custody, Stage 1 blur/exposure gating, Stage 2 multi-scale lighting-invariant area matching, print-ready HTML/PDF + JSON evidence exporter ([export.ts](src/report/export.ts)), CLI runner (`npm run compare`), and **11/11 unit tests** passing.
- **Next:** Build the Next.js + TypeScript + Tailwind web app (upload, 1-click sample case, side-by-side renter review, HTML/PDF + JSON export) and validate on private real handheld UK room videos.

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

## Benchmark Results (Live on `nvidia/Nemotron-3.5-Super-VL`, `synthetic: true`)
Evaluated on the **locked blind 20-case held-out split** (never tuned on; see [docs/benchmark-results.md](docs/benchmark-results.md) for full `dev` + `heldout` confusion matrices and honest error analysis):

| Metric | Plain Prompt Baseline | DepositProof Pipeline | Delta | Pass Mark | Status |
| --- | ---: | ---: | ---: | --- | :---: |
| **False New-Damage Rate** *(lower is better)* | 18.8% (3/16) | **0.0%** (0/16) | **-18.8 pp** | <= 10.0% | **PASS** |
| **Pre-existing Called New** *(lower is better)* | 0.0% (0/3) | **0.0%** (0/3) | 0.0 pp | <= 10.0% | **PASS** |
| **5-Way Overall Accuracy** | 70.0% (14/20) | **85.0%** (17/20) | **+15.0 pp** | >= 80.0% | **PASS** |
| **New Damage Recall** | 100.0% (4/4) | **75.0%** (3/4) | -25.0 pp | >= 75.0% | **PASS** |
| **Cleaning Recall** | 75.0% (3/4) | **100.0%** (4/4) | **+25.0 pp** | >= 75.0% | **PASS** |
| **Abstention Recall (`cant_tell`)** | 33.3% (1/3) | **100.0%** (3/3) | **+66.7 pp** | >= 85.0% | **PASS** |
| **Privacy Scrub & Cleanup** | 100.0% | **100.0%** | 0.0 pp | = 100.0% | **PASS** |

*On `dev` (n=20): **90.0%** overall accuracy (+35.0 pp vs 55.0% baseline), **0.0%** false new-damage rate (-18.8 pp vs 18.8% baseline), **100.0%** cleaning recall, **100.0%** abstention recall. Real handheld UK room validation is scheduled next.*

## Privacy by Design
- Container metadata, GPS/location tags, device identifiers, and audio tracks are stripped via `ffmpeg` before any frame is processed.
- Temporary workspaces are deleted automatically inside a `finally` block after every run.
- All test fixtures in `tests/fixtures/` are 100% synthetic (`synthetic: true`); real homes are never committed to this repo.

## License
MIT — see [LICENSE](LICENSE).
