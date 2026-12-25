# DepositProof — Verified Live Benchmark Results

*Evaluated: 25 Dec 2026 on **Nebius Token Factory** (`https://api.tokenfactory.nebius.com/v1/`) using **`nvidia/Nemotron-3.5-Super-VL`** (exact live model match).*
*Dataset: 40 synthetic indoor room walkthrough MP4 pairs (`synthetic: true`; zero external datasets; blind `heldout` split SHA-256 locked via `tests/fixtures/heldout.lock.json` and never tuned on).*

---

## 1. Locked Blind Held-Out Split (`heldout`, n = 20) — **ALL GATES PASSED**

| Metric | Plain Prompt Baseline | DepositProof Pipeline | Delta | Locked Pass Mark | Status |
| --- | ---: | ---: | ---: | --- | :---: |
| **False New-Damage Rate** *(lower is better)* | **18.8%** (3/16) | **0.0%** (0/16) | **-18.8 pp** | <= 10.0% | **PASS** |
| **Pre-existing Called New** *(lower is better)* | 0.0% (0/3) | **0.0%** (0/3) | 0.0 pp | <= 10.0% | **PASS** |
| **5-Way Overall Accuracy** | 70.0% (14/20) | **85.0%** (17/20) | **+15.0 pp** | >= 80.0% | **PASS** |
| **New Damage Recall** | 100.0% (4/4) | **75.0%** (3/4) | -25.0 pp | >= 75.0% | **PASS** |
| **Cleaning Recall** | 75.0% (3/4) | **100.0%** (4/4) | **+25.0 pp** | >= 75.0% | **PASS** |
| **Abstention Recall (`cant_tell`)** | 33.3% (1/3) | **100.0%** (3/3) | **+66.7 pp** | >= 85.0% | **PASS** |
| **Privacy Scrub & Cleanup** | 100.0% | **100.0%** | 0.0 pp | = 100.0% | **PASS** |

### Held-Out Confusion Matrix (rows = expected, cols = predicted)
| Expected \ Predicted | `no_change` | `new` | `already_there` | `cleaning` | `cant_tell` |
| --- | ---: | ---: | ---: | ---: | ---: |
| `no_change` (6) | **6** | 0 | 0 | 0 | 0 |
| `new` (4) | 0 | **3** | 0 | 1 | 0 |
| `already_there` (3) | 2 | 0 | **1** | 0 | 0 |
| `cleaning` (4) | 0 | 0 | 0 | **4** | 0 |
| `cant_tell` (3) | 0 | 0 | 0 | 0 | **3** |

### Where the Plain Prompt Falsely Accused the Renter (and DepositProof Prevented It)
On the blind held-out set, a single plain prompt to the exact same `nvidia/Nemotron-3.5-Super-VL` model produced **3 false new-damage accusations (`18.8%`)**:
1. `ho_18_cant_tell_blur_kitchen` (severely blurred move-out clip) — plain prompt called **`new`**; DepositProof deterministically abstained **`cant_tell`**.
2. `ho_20_cant_tell_unmatched_rooms` (two different non-overlapping rooms) — plain prompt called **`new`**; DepositProof deterministically abstained **`cant_tell`**.
3. `ho_17_cleaning_limescale_tiles` (removable bathroom limescale/soap scum) — plain prompt called **`new`**; DepositProof classified **`cleaning`**.

### Honest Error Analysis (3 Held-Out Misses)
- `ho_10_new_living_skirting_dent` (`new` -> `cleaning`): Model saw the small brown mark on the white skirting board and conservatively treated it as removable debris rather than permanent dent damage (0 false new-damage, lower new-damage recall).
- `ho_11_old_worktop_burn` & `ho_12_old_skirting_dent_lighting` (`already_there` -> `no_change`): Model confirmed the two frames matched physically (protecting the renter from any `new` accusation: **0% pre-existing called new**), but logged `no_change` rather than explicitly flagging the pre-existing mark as `already_there`.

---

## 2. Development Split (`dev`, n = 20) — **ALL GATES PASSED**

| Metric | Plain Prompt Baseline | DepositProof Pipeline | Delta | Locked Pass Mark | Status |
| --- | ---: | ---: | ---: | --- | :---: |
| **False New-Damage Rate** *(lower is better)* | **18.8%** (3/16) | **0.0%** (0/16) | **-18.8 pp** | <= 10.0% | **PASS** |
| **Pre-existing Called New** *(lower is better)* | 0.0% (0/3) | **0.0%** (0/3) | 0.0 pp | <= 10.0% | **PASS** |
| **5-Way Overall Accuracy** | 55.0% (11/20) | **90.0%** (18/20) | **+35.0 pp** | >= 80.0% | **PASS** |
| **New Damage Recall** | 75.0% (3/4) | **75.0%** (3/4) | 0.0 pp | >= 75.0% | **PASS** |
| **Cleaning Recall** | 25.0% (1/4) | **100.0%** (4/4) | **+75.0 pp** | >= 75.0% | **PASS** |
| **Abstention Recall (`cant_tell`)** | 33.3% (1/3) | **100.0%** (3/3) | **+66.7 pp** | >= 85.0% | **PASS** |
| **Privacy Scrub & Cleanup** | 100.0% | **100.0%** | 0.0 pp | = 100.0% | **PASS** |

---

## 3. Live Nebius Token Factory Operational Findings (for Hackathon Feedback)
1. **Reasoning token budget:** `nvidia/Nemotron-3.5-Super-VL` emits internal `reasoning_tokens` (`reasoning_content`) before `message.content`; low `max_tokens` (e.g., 64–500) can return empty `content`. Setting `max_tokens >= 2048–4096` with `response_format: { type: "json_object" }` resolved empty/malformed JSON cleanly across all 40 live cases.
2. **Native `video_url` limit:** Sending two `video_url` objects in one prompt returns HTTP `400 BadRequestError: At most 1 video(s) may be provided in one prompt. (parameter=video)`. Our matched multi-frame `image_url` architecture avoids this limitation while enabling precise cross-video timestamp alignment and local blur/overlap gating.

## 4. Next Validation Milestone (Real Handheld Footage)
These scores are on **synthetic** MP4 room pairs (`synthetic: true`). Real handheld UK room walkthrough validation (private local clips, never pushed to git) is scheduled next alongside the web UI to publish an honest **Real Handheld + Synthetic** accuracy comparison.
