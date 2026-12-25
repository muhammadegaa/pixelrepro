# PROGRESS — DepositProof

*Updated: 25 Dec 2026*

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
- **Live Nebius Benchmark (`nvidia/Nemotron-3.5-Super-VL`, 25 Dec 2026 — see `docs/benchmark-results.md`):**
  - **Locked Blind `heldout` (n=20, ALL GATES PASSED):** **0.0% False New-Damage Rate** (vs 18.8% plain baseline, **-18.8 pp**), **85.0% 5-way accuracy** (vs 70.0%, **+15.0 pp**), **100.0% cleaning recall** (vs 75.0%), **100.0% `cant_tell` abstention** (vs 33.3%), **75.0% new damage recall**, **0.0% pre-existing called new**, **100.0% privacy scrub/cleanup**.
  - **`dev` (n=20, ALL GATES PASSED):** **0.0% False New-Damage Rate** (vs 18.8% baseline), **90.0% 5-way accuracy** (vs 55.0%, **+35.0 pp**), **100.0% cleaning recall** (vs 25.0%), **100.0% `cant_tell` abstention** (vs 33.3%).
  - **Nebius Token Factory operational findings captured:** `nvidia/Nemotron-3.5-Super-VL` uses internal `reasoning_tokens` (solved via `max_tokens >= 2048–4096` + `response_format: { type: "json_object" }`), and native `video_url` enforces max 1 video per prompt (`BadRequestError: At most 1 video(s) may be provided in one prompt`).
- `npm run eval:offline` (`20 dev` real synthetic MP4 pairs; `heldout` untouched):
  - **Local quality & matching gate accuracy:** **20/20 (100.0%)** — sharp/lighting/angle pairs scored `0.499–0.982` (`pass`), blurry clip scored sharpness `3.3` (`blur -> cant_tell`), dark clip scored luma `19.1` (`exposure -> cant_tell`), unmatched room scored `0.315` (`unmatched -> cant_tell`).
  - **Privacy scrub & temp cleanup:** **20/20 (100.0%)** — injected GPS/device tags stripped `6 -> 0` on both GPS-tagged dev clips; audio stripped; temp directories deleted.

## Failed / Fixed During Step 3
- Initial glare threshold (`Y > 240`, >45%) false-triggered on bright white kitchen tiles (`dev_09`). Fixed to true highlight saturation (`Y >= 252`, >65%); `dev_09` now passes cleanly.
- Initial global luma/edge matcher scored `0.854` on unmatched rooms (`dev_20`) because both rooms shared a bright-top/dark-bottom horizon. Upgraded to 8x5 directional cell-wise gradient alignment; `dev_20` dropped to `0.315` while hardest true angle+shadow match (`dev_06`) held at `0.499`.

## Unproven (Next Milestones)
- Transfer from synthetic scenes (`synthetic: true`) to real handheld UK rental room phone footage (private local testing next).
- Live deployed web app UX (Next.js + TypeScript + Tailwind) + <3 min YouTube demo video.

## Skeptical Judge Scores (1–10)
- **Technological Implementation:** `7.5/10` *(up from 5/10)* — Real live Nebius Token Factory + Nemotron 3.5 Super VL benchmark beats plain baseline by -18.8 pp FNDR and +15–35 pp accuracy across 40 synthetic cases, with real phone normalization, SHA-256 custody, and structured JSON hardening. Needs live web UI + real handheld footage test to hit `9/10`.
- **Quality of the Idea:** `8/10` — Clear market gap + real executed proof preventing 3/16 false new-damage accusations on blind held-out footage.
- **Potential Impact:** `7/10` — Global renter applicability with UK TDS/DPS custody proof; needs real-room validation + 5–10 renter beta testers + direct TDS PDF verification.
- **Presentation & Documentation:** `7/10` — Published blind benchmark + confusion matrices + architecture + MIT license; still needs deployed live web app, screenshots, and <3 min YouTube demo.

## Next (Step 5 Unlocked — Locked Held-Out Pass Marks Cleared!)
1. Build the **Next.js + TypeScript + Tailwind web app** (upload two clips or load 1-click sample case -> live privacy scrub & stage progress -> side-by-side findings with timestamps & skeptic audit -> renter confirm/edit/dismiss -> 1-click HTML/PDF & JSON evidence pack export).
2. Test on private real handheld phone clips (never committed to git) and publish honest Real + Synthetic error table.
3. Deploy live for judges, record <3 min YouTube demo with audio explaining Nebius + NVIDIA Nemotron 3.5 Super VL, and submit by 8 Mar 2027.
