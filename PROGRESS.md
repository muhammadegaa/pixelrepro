# PROGRESS — DepositProof

*Updated: 24 Dec 2026*

## Done
- **Verified external facts (`docs/research-notes.md`):**
  - Re-checked `nebiusaibuilderhackathon.devpost.com` — deadline (11 Mar 2027 12:00pm PT), cash prizes ($20k/$15k/$10k + $5k Best Use of NVIDIA for Nemotron 3.5 Super VL), 4 equal criteria, and submission requirements match the brief.
  - Checked all 8 named competitors (SnapHome, RapidEye, FairDeposit, Twice, WAPAS, LeaseGuard, SnapLease, Handback): **none does all three** differentiators; none publishes false-new-damage accuracy + `can't tell` abstention.
  - Confirmed Nemotron 3.5 Super VL model ID (`nvidia/Nemotron-3.5-Super-VL`) and documented video limits (MP4 <= 2 min, <= 1 FPS / ~128 frames @ 1080p or <= 2 FPS / ~256 frames @ <= 720p, 1M context, no audio). Live `/v1/models` check scripted in `scripts/check-nebius.ts`.
  - Corroborated UK England & Wales deposit stats via TDS Statistical Briefing 2024/25 (`https://www.tenancydepositscheme.com/statistical-briefing-2025/`): 46,950 adjudications, £1,175 average deposit, cleaning #1 (54%). Flagged to open PDF directly before quoting in final Devpost copy.
- **Step 1 (`PLAN.md`):** Wrote 1-page plan with locked pass marks before running any tests. (Noted `docs/problem-map.md`, `STRATEGY.md`, `TASKS.md` were absent from this workspace.)
- **Step 2 (`scripts/generate-fixtures.py`, `eval/score.ts`):** Built 40 synthetic MP4 room-walkthrough pairs (`20 dev` + `20 heldout`, all `synthetic: true`, zero external downloads, held-out locked via SHA-256 `44574049...59d632`) and full 5-class + baseline-comparison scoring script.
- **Step 3 (`src/pipeline/*`, `src/report/export.ts`):** Built Stage 0 privacy scrubber + original-file SHA-256 chain-of-custody (`privacy.ts`), Stage 1 clear frame & blur/exposure gate with adaptive keyframe scaling (`frames.ts`), Stage 2 multi-scale (`0.88x/1.0x/1.12x`) lighting-invariant spatial cell-grid matcher (`match.ts`), Stage 3 chronological multi-pair + native `video_url` Nemotron 3.5 Super VL comparison (`compare.ts`), Stage 4 5-hypothesis adversarial disprove pass (`verify.ts`), end-to-end orchestrator (`orchestrator.ts`), plain-prompt baseline (`baseline.ts`), case-insensitive Nebius model-ID resolution (`nebius-client.ts`), and print-ready HTML/PDF + JSON evidence exporter (`src/report/export.ts`).
- **Repo hygiene & docs:** Initialized local git repo, `.gitignore` excluding `.env` and uploads, `.env.example`, MIT `LICENSE`, starter `README.md`.

## Proven (Real Executed Evidence)
- `npm run test:unit`: **11/11 tests pass** (manifest & held-out SHA-256 lock, scorer math, JSON extractor, missing-key guard, Stage 0–2 privacy + local gates, case-insensitive model ID resolution, long-walkthrough frame scaling & chronological pair selection, inline scrubbed frames + SHA-256 custody + XSS-safe HTML/JSON export, native `video_url` payload builder + size fallback, and real 1080p rotated `.MOV` + audio + GPS phone normalization).
- `npm run compare` (`scripts/compare-cli.ts`): End-to-end CLI room comparison + printable HTML/PDF & JSON evidence pack exporter verified offline (`--offline` mode).
- **Live Nebius `/v1/models` verified (24 Dec 2026):** `npm run nebius:smoke` authenticated successfully against `https://api.tokenfactory.nebius.com/v1/` (17 models returned) and confirmed **exact match** for `nvidia/Nemotron-3.5-Super-VL` (plus `nvidia/Nemotron-3_5-Lightning`). Completion call returned `402 credit_balance_exhausted` (awaiting Builder Program promo credits or small Billing top-up).
- `npm run eval:offline` (`20 dev` real synthetic MP4 pairs; `heldout` untouched):
  - **Local quality & matching gate accuracy:** **20/20 (100.0%)** — sharp/lighting/angle pairs scored `0.499–0.982` (`pass`), blurry clip scored sharpness `3.3` (`blur -> cant_tell`), dark clip scored luma `19.1` (`exposure -> cant_tell`), unmatched room scored `0.315` (`unmatched -> cant_tell`).
  - **Privacy scrub & temp cleanup:** **20/20 (100.0%)** — injected GPS/device tags stripped `6 -> 0` on both GPS-tagged dev clips; audio stripped; temp directories deleted.

## Failed / Fixed During Step 3
- Initial glare threshold (`Y > 240`, >45%) false-triggered on bright white kitchen tiles (`dev_09`). Fixed to true highlight saturation (`Y >= 252`, >65%); `dev_09` now passes cleanly.
- Initial global luma/edge matcher scored `0.854` on unmatched rooms (`dev_20`) because both rooms shared a bright-top/dark-bottom horizon. Upgraded to 8x5 directional cell-wise gradient alignment; `dev_20` dropped to `0.315` while hardest true angle+shadow match (`dev_06`) held at `0.499`.

## Unproven (Blocked on Nebius Credit Balance)
- Real Stage 3 + Stage 4 accuracy, False New-Damage Rate, cleaning vs damage separation, and improvement over the single plain-prompt baseline on `dev` and blind `heldout` (key authenticates and `nvidia/Nemotron-3.5-Super-VL` is live, awaiting Builder credits or small Billing top-up to clear `402 credit_balance_exhausted`).
- Transfer from synthetic scenes to real handheld UK rental room footage (scheduled Feb 2027).

## Skeptical Judge Scores (1–10)
- **Technological Implementation:** `5/10` — Real local CV/privacy gates + two-pass disprove architecture coded and locally tested, but 0 live Nebius API runs and no UI yet.
- **Quality of the Idea:** `7/10` — Clear, proven market gap across all 8 competitors (renter-first + cleaning + calibrated `can't tell` + open false-positive metrics).
- **Potential Impact:** `6/10` — Real UK deposit pain point and strong privacy guarantees; needs real-room validation and direct TDS PDF check.
- **Presentation & Documentation:** `6/10` *(lifted from 4/10 by adding MIT `LICENSE`, `README.md`, and architecture diagram)* — Still missing live benchmark numbers, working UI screenshots, and <3 min YouTube video.

## Next (Immediate Once `NEBIUS_API_KEY` Lands in `.env`)
1. Run `npm run nebius:smoke` to confirm exact live `nvidia/Nemotron-3.5-Super-VL` (or lowercase slug) endpoint availability and completion sanity.
2. Run `npm run eval:live` (`dev` split: pipeline vs plain prompt baseline; optionally `npm run eval:dev:quick` first for a 3-case check); tune prompts at most twice on `dev` only if needed.
3. Run `npm run eval:heldout` once on the locked 20-case blind set and check against locked `PLAN.md` pass marks before starting Step 5 (Next.js UI).
