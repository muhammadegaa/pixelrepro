# PixelRepro — Verified Live Benchmark Results

*Evaluated: 25 Dec 2026 on **Nebius Token Factory** (`https://api.tokenfactory.nebius.com/v1/`) using **`nvidia/Nemotron-3.5-Super-VL`** (native `video_url` + 1M context synthesis/healing) + **`nvidia/Nemotron-3_5-Lightning`** (fast execution traceback triage).*
*Dataset: 12 real headless Chromium browser cases (`6 dev` + `6 SHA-256 locked blind heldout` via `benchmarks/heldout.lock.json`) with zero browser extensions, zero console logs, and zero `// BUG:` comments in source code.*

---

## 1. Combined 12-Case Summary (`6 dev` + `6 blind heldout`, 8 real bugs + 4 hard controls)

| Metric | Fair Single-Shot Baseline (`Super-VL`) | **PixelRepro Agent (`Super-VL` + `Lightning`)** | Lift |
| --- | ---: | ---: | ---: |
| **Verified Bug Reproduction (`RED` broken → `GREEN` fixed)** | 50.0% (4/8) | **100.0% (8/8)** | **+50.0 pp** |
| **Auto-Patch Verification (`RED` → `GREEN`)** | 25.0% (2/8) | **87.5% (7/8)** | **+62.5 pp** |
| **Control Abstention (`no_bug_observed` + `needs_credentials`)** | 100.0% (4/4) | **100.0% (4/4)** | 0.0 pp |
| **Overall 3-Way Status Accuracy** | 83.3% (10/12) | **100.0% (12/12)** | **+16.7 pp** |

---

## 2. Locked Blind Held-Out Split (`heldout`, n = 6) — **ALL GATES PASSED**

| Metric | Fair Single-Shot Baseline | PixelRepro Agent | Delta | Locked Pass Mark | Status |
| --- | ---: | ---: | ---: | --- | :---: |
| **Verified Bug Reproduction (`RED` → `GREEN`)** | 75.0% (3/4) | **100.0% (4/4)** | **+25.0 pp** | >= 75.0% | **PASS** |
| **Auto-Patch Verification (`RED` → `GREEN`)** | 50.0% (2/4) | **75.0% (3/4)** | **+25.0 pp** | >= 75.0% | **PASS** |
| **Control Abstention (`no_bug` + `login`)** | 100.0% (2/2) | **100.0% (2/2)** | 0.0 pp | = 100.0% | **PASS** |
| **Overall 3-Way Status Accuracy** | 83.3% (5/6) | **100.0% (6/6)** | **+16.7 pp** | — | **PASS** |

### Per-Case Blind Held-Out Breakdown
| Case | Category | Expected | Single-Shot Baseline | PixelRepro Agent |
| --- | --- | --- | --- | --- |
| `ho_01_invoice_vat_stale` | Silent math/state | `bug_reproducible` | Repro OK, Patch OK | **Repro OK, Patch OK** |
| `ho_02_tab_checkbox_reset` | Multi-tab state reset | `bug_reproducible` | Repro OK, Patch NO | **Repro OK, Patch OK** |
| `ho_03_sticky_bar_blocks_revoke` | Pure CSS visual overlay (Sentry-blind) | `bug_reproducible` | Missed (`no_bug_observed`) | **Repro OK** (`heals=2`), Patch NO |
| `ho_04_lexicographic_price_sort` | String vs numeric sort | `bug_reproducible` | Repro OK, Patch OK | **Repro OK, Patch OK** |
| `ho_05_control_working_tasks` | Clean flow control | `no_bug_observed` | OK (`no_bug_observed`) | **OK (`no_bug_observed`)** |
| `ho_06_control_admin_auth` | Auth-gated login wall | `needs_credentials` | OK (`needs_credentials`) | **OK (`needs_credentials`)** |

---

## 3. Development Split (`dev`, n = 6) — **ALL GATES PASSED**

| Metric | Fair Single-Shot Baseline | PixelRepro Agent | Delta | Locked Pass Mark | Status |
| --- | ---: | ---: | ---: | --- | :---: |
| **Verified Bug Reproduction (`RED` → `GREEN`)** | 25.0% (1/4) | **100.0% (4/4)** | **+75.0 pp** | >= 75.0% | **PASS** |
| **Auto-Patch Verification (`RED` → `GREEN`)** | 0.0% (0/4) | **100.0% (4/4)** | **+100.0 pp** | >= 75.0% | **PASS** |
| **Control Abstention (`no_bug` + `login`)** | 100.0% (2/2) | **100.0% (2/2)** | 0.0 pp | = 100.0% | **PASS** |
| **Overall 3-Way Status Accuracy** | 83.3% (5/6) | **100.0% (6/6)** | **+16.7 pp** | — | **PASS** |

---

## 4. Real Multi-File Third-Party Open-Source Validation (`tastejs/todomvc`, MIT License)
Tested live on real unmodified 11-file copies of `tastejs/todomvc` (`examples/javascript-es5/dist`: `index.html`, `app.js`, `controller.js`, `model.js`, `store.js`, `view.js`, `template.js`, `helpers.js`, `base.js`, `index.css`, `base.css`) with zero hints and full RED/GREEN Chromium replay recording:

| 11-File MIT TodoMVC Case | Source Files Read | Localized Module | Broken Repro (RED) | Auto-Patch (GREEN) | Replay MP4s | Latency |
| --- | ---: | --- | :---: | :---: | :---: | ---: |
| `oss_01_todomvc_clear_completed` | 11 | `controller.js` | **RED OK** | **GREEN OK** | **RED + GREEN MP4** | **16.8s** |
| `oss_02_todomvc_active_counter` | 11 | *(missed)* | NO | NO | — | 3.6s |

*Honest error analysis on `oss_02`:* At video-stream token density (~1,083 tokens across the 8-second recording), the tiny 14px gray footer counter (`2 items left`) was not flagged visually, so the model returned `no_bug_observed`. Extracting a crisp high-res final frame alongside `video_url` is our top planned accuracy upgrade for small-font UI text.

## 5. Honest Limitations & Nebius Engineering Findings
1. **Honest Miss (`ho_03` patch):** PixelRepro accurately reproduced the CSS sticky-bar click interception (`RED` broken → `GREEN` fixed), but its auto-proposed CSS patch did not cleanly turn `ho_03` green on the first diff-heal attempt (7/8 total auto-patch RED→GREEN).
2. **Benchmark Scope:** These 12 cases are single-file realistic web apps; Phase 2 adds **real third-party multi-file open-source GitHub bug regressions** to prove generalization beyond self-authored apps.
3. **Nebius Token Factory / Nemotron 3.5 Findings:**
   - Native `video_url` works directly on `nvidia/Nemotron-3.5-Super-VL` (~1,100–1,300 video tokens per 10s clip, 6–12s response time).
   - Deep visual reasoning occasionally exhausts `max_tokens` inside `reasoning_content`, leaving empty `message.content`; our client now detects `finish_reason === "length"` and cleanly falls back to `chat_template_kwargs: { enable_thinking: false }` to guarantee valid structured JSON.
