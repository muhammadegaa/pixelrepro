# PLAN — DepositProof (Working Title)

*Nebius AI Builder Hackathon (`nebiusaibuilderhackathon.devpost.com`) — Target submission: 8 Mar 2027 (deadline: 11 Mar 2027, 12:00pm PT).*
*Note: `docs/problem-map.md`, `STRATEGY.md`, and `TASKS.md` were absent from this workspace; this plan follows the project brief directly.*

## 1. Target User & Edge
- **User:** UK private renter who films each room at move-in and move-out and wants factual, timestamped evidence before deposit deductions or adjudication.
- **Positioning:** Evidence only, never legal verdicts or cost estimates.
- **Why we beat existing tools** (none of SnapHome, RapidEye, FairDeposit, Twice, WAPAS, LeaseGuard, SnapLease, Handback covers all three — see `docs/research-notes.md`):
  1. Built on the renter's side (minimises false accusations of new damage).
  2. Explicitly separates **cleaning** from permanent **new damage**.
  3. Publishes open benchmark accuracy (especially false new-damage rate) and abstains with **`can't tell`** when footage is blurry, dark, or unmatched.

## 2. Core Flow
1. **Upload & Privacy Scrub:** Renter uploads move-in + move-out room MP4s (or loads a built-in sample case). Server immediately strips all container/GPS/device metadata via `ffmpeg`, processes inside an ephemeral temp directory, and deletes raw uploads right after processing.
2. **Clear Frame Selection:** Extract timestamped frames; reject/flag motion blur, defocus, glare, and severe underexposure via Laplacian sharpness & luminance checks.
3. **Area Matching:** Pair corresponding views across both videos using lighting-invariant edge/structure descriptors with translation shift tolerance; explicitly flag non-overlapping/unmatched views.
4. **Compare (`nvidia/Nemotron-3.5-Super-VL` via Nebius Token Factory):** Compare matched frame pairs and emit candidate findings (`new`, `already_there`, `cleaning`, `cant_tell`, or `no_change`) with exact timestamps and regions.
5. **Adversarial Disprove Check (2nd `nvidia/Nemotron-3.5-Super-VL` call):** Actively try to falsify every candidate finding (already present at move-in? shadow/lighting? blur/angle? cleaning rather than permanent damage?) and log the audit trail.
6. **Renter Review & Export:** Side-by-side frames + timestamps; renter confirms, edits, or dismisses every finding, then exports a clean evidence report (HTML/PDF + JSON) carrying an explicit non-legal disclaimer.

## 3. Out of Scope
Accounts/login, payments, chatbots, legal rulings, repair/cleaning cost estimates, cloud video storage, landlord/portfolio management, and pushing real private homes to git.

## 4. Test Plan & Locked Pass Marks
- **Dataset (`synthetic: true`, zero external downloads):** 40 programmatically rendered indoor-room MP4 walkthrough pairs split into **20 dev** (tuning) and **20 held-out** (locked via SHA-256 manifest hash; never tuned on). Each 20-case split has: 6 `no_change` (2 clean, 2 lighting/shadow shifts, 2 angle/framing shifts), 4 `new` damage, 3 `already_there` pre-existing damage (including lighting/angle shifts), 4 `cleaning` (grease, limescale, muddy prints, grime/spill), and 3 `cant_tell` (severe motion blur, severe underexposure/glare, non-overlapping area).
- **Baseline:** Single plain prompt to `nvidia/Nemotron-3.5-Super-VL` on the same test pairs.
- **Locked Pass Marks (evaluated on the 20-case held-out set before building the UI):**
  | Metric | Pass Mark | Hard Fail |
  | --- | --- | --- |
  | False New-Damage Rate (16 non-`new` cases wrongly called `new`) | **<= 10%** (max 1/16) | > 15% |
  | Pre-existing Protection (`already_there` wrongly called `new`, 3 cases) | **<= 10%** (0/3) | > 20% |
  | 5-Way Overall Accuracy (`no_change`, `new`, `already_there`, `cleaning`, `cant_tell`) | **>= 80%** (>= 16/20) | < 70% |
  | New Damage Recall (4 cases) | **>= 75%** (>= 3/4) | < 70% |
  | Cleaning Recall (4 cases) | **>= 75%** (>= 3/4) | < 60% |
  | Abstention Recall on Unclear/Unmatched Footage (`cant_tell`, 3 cases) | **>= 85%** (3/3) | < 65% |
  | Beat Plain-Prompt Baseline | **>= 10 pp lower** False New-Damage Rate (or <= 6.25% abs) & >= Overall Accuracy | Worse than baseline |
  | Privacy Metadata Scrub & Cleanup | **100%** GPS/location tags stripped & temp uploads deleted | Any tag/file leak |
- **Stop Rule:** If the pipeline misses pass marks after two serious tuning iterations on `dev`, stop and report full metrics before writing UI code.

## 5. Schedule
- **Early Jan 2027:** Finish synthetic test set, scorer, and pipeline; verify live Nebius `/v1/models` ID + run dev/held-out benchmarks vs plain baseline when `NEBIUS_API_KEY` arrives.
- **End of Jan 2027:** Build Next.js + TypeScript + Tailwind UI (upload, side-by-side review, sample case, evidence export).
- **Feb 2027:** Test on real consented rooms (kept strictly private), publish honest real + synthetic error table.
- **1 Mar 2027:** Deployment, README, architecture diagram, published results, <3 min YouTube video (with audio explaining Nebius + Nemotron 3.5 Super VL), Devpost text & feedback.
- **8 Mar 2027:** Final submission (keep live demo running through judging: 12 Mar – 9 Apr 2027).
