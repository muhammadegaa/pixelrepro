# Verified External Research Notes (24 Dec 2026)

## 1. Hackathon Check (`https://nebiusaibuilderhackathon.devpost.com/`)
All brief requirements match Devpost:
- **Deadline:** 11 Mar 2027, 12:00pm PT (Judging: 12 Mar – 9 Apr 2027; Winners: ~27 Apr 2027).
- **Prizes:** $20,000 / $15,000 / $10,000 cash + **$5,000 Best Use of NVIDIA** (explicitly requires meaningful use of **NVIDIA Nemotron 3.5 Super VL**). Partner awards/credits also listed (Tavily, Composio); Nebius Builder Program provides $25 Token Factory + $25 AI Cloud starting credits.
- **Judging Criteria (4 equal, 25% each):** Technological Implementation, Presentation & Documentation, Potential Impact, Quality of the Idea.
- **Required Deliverables:** Runtime calls to Nebius Token Factory and/or Nebius AI Cloud; public repo with root OSI-approved `LICENSE` and `README`; working demo kept live through judging; public YouTube video <= 3 min with audio explaining how Nebius is used; text description; Nebius product feedback answers.
- **Eligibility:** UK residents eligible (age of majority).

## 2. Model Specs & Video Limits (`https://api.tokenfactory.nebius.com/v1/`)
- **Model ID:** `nvidia/Nemotron-3.5-Super-VL` (OpenAI-compatible `/v1/chat/completions`; verify exact live availability via `GET /v1/models` once `NEBIUS_API_KEY` arrives, as Nebius periodically updates serverless vs dedicated model availability).
- **Architecture:** 120B total / 12B active MoE hybrid + C-RADIO vision encoder; 1,048,576 (1M) token context window; text/image/video input, text output (no audio input).
- **Video Guidelines (NVIDIA model card / Nebius docs):** MP4 up to **2 minutes**, sampled at up to **1 FPS (~128 frames max) at 1080p** or **2 FPS (~256 frames max) at <= 720p**, passed via base64 `video_url` or paired frame `image_url` payloads within the 1M token context budget.
- **Published list pricing (check dashboard when approved):** ~$0.30 / 1M input tokens ($0.06 cached), ~$0.90 / 1M output tokens.

## 3. Competitor Matrix (3 Required Differentiators)
Differentiators: **(1) Renter's side**, **(2) Cleaning + damage**, **(3) Published accuracy (esp. false new-damage rate) + explicit "can't tell" abstention**.

| Competitor | URL / Source | (1) Renter-side | (2) Cleaning + Damage | (3) Published Accuracy + "Can't Tell" | Notes |
| --- | --- | :---: | :---: | :---: | --- |
| **SnapHome** | `https://snaphome.io` | Neutral / Landlord | Partial (general condition) | No (only legal disclaimer on errors/false positives) | Photo-paired move-in/out reports; no published benchmark. |
| **RapidEye** | `https://rapideyeinspections.com` | No (PM / STR hosts) | Yes | No (discusses precision/recall conceptually only) | Video/photo turnover checks for hosts/cleaners. |
| **FairDeposit** | `https://fairdeposit.co` | No (landlords / STR hosts) | Damage focus | No | Photo wear-and-tear vs damage for landlords. |
| **Twice** | `https://devpost.com/software/twicevision` | No (not rental) | No | No | Devpost "Twice" is retail occupancy CV (no deposit project found under exact name). |
| **WAPAS** | `https://devpost.com/software/wapas` | Yes | Damage focus | No | Move-in video + SHA-256 + WhatsApp landlord sign-off. |
| **LeaseGuard** | `https://devpost.com/software/leaseguard` | Yes | No (lease PDF text) | No | California lease-clause risk checker, not room inspection. |
| **SnapLease** | `https://devpost.com/software/snaplease` | Yes | Capture only | No | Move-in documentation + PDF; no AI move-in/out diff. |
| **Handback** | `https://devpost.com/software/handback` | Neutral / Return desk | Physical damage only | No | PayPal deposit hold + pickup/return item photo diff. |

**Result:** None of the eight does all three; none publishes a false-new-damage benchmark or calibrated abstention evaluation.

## 4. UK Deposit Statistics Verification
- **Primary Source:** Tenancy Deposit Scheme (TDS) Statistical Briefing 2024/25 — `https://www.tenancydepositscheme.com/statistical-briefing-2025/`
- **Corroborated figures (England & Wales, year to March 2025):**
  - `46,950` formal deposit adjudications across England & Wales (~1.00% of protected deposits) — note scope is **England & Wales**, not whole UK.
  - `£1,175` average protected tenancy deposit in England & Wales.
  - **Cleaning** is the #1 dispute cause, appearing in **54%** of TDS disputes (damage 49%, redecoration 31%).
- **Verification Caveat:** Confirmed via web search grounding snippets pointing to TDS and NRLA summaries; **do not quote verbatim in public README/Devpost until the actual TDS PDF is opened and cross-checked directly.**
- **UK Adjudication Evidence Checklist (TDS / DPS / MyDeposits):** Adjudicators never visit the property and rely purely on comparative before/after evidence, unedited original timestamps/file integrity (screenshots lose metadata), cleaning standard parity (returning to check-in cleanliness), and fair wear & tear vs permanent damage. DepositProof now hashes original MP4s (`SHA-256`) and preserves original `creation_time` locally in the exported evidence pack BEFORE stripping GPS/device/audio for Nebius inference.
- **Instant Nebius Token Factory Access:** Regular signup at `https://tokenfactory.nebius.com/` issues an API key immediately with starter trial credits (Builder Program promo codes from `https://dev.nebius.com/builders` can be applied afterward).
