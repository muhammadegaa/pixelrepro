const $ = (id) => document.getElementById(id);

let presets = [];
let selectedPreset = null;
let currentRunData = null;
let lastCustomUploadPayload = null;

// Glass-Box Stepper + Abort State
const STEP_ORDER = ["normalize", "video_synthesis", "chromium_exec", "triage", "patch_verify"];
let activeAbortController = null;
let runStartedAt = 0;
let activeStageKey = null;
let stageStartTimes = {};
let stageDurations = {};
let progressEventCount = 0;
let timerIntervalId = null;

// Unified Master Timeline State
let playbackSpeed = 1;
let masterPlaying = false;
let isScrubbing = false;
let rafId = null;

// Inline Editor State
let editingPatch = false;

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function fmtSec(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0.0s";
  return `${sec.toFixed(1)}s`;
}

function dotClass(preset) {
  if (preset.id.startsWith("oss_")) return "status-dot dot-violet";
  if (preset.badge.includes("CSS")) return "status-dot dot-amber";
  if (preset.expectedStatus !== "bug_reproducible") return "status-dot dot-emerald";
  return "status-dot dot-rose";
}

function extractConciseError(stderr) {
  if (!stderr) return "";
  const lines = String(stderr)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^Call log:?$/i.test(l) && !/^- navigating to/i.test(l) && !/^~+\^+/.test(l));
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^(AssertionError|TimeoutError|playwright\._impl\._errors\.[A-Za-z]+|Error|Exception):?/i.test(lines[i])) {
      return lines[i].replace(/^playwright\._impl\._errors\./, "");
    }
  }
  return lines[lines.length - 1] || "";
}

/* ============================================================
   VIEW & TAB NAVIGATION
   ============================================================ */
function switchTopView(view) {
  const isBench = view === "benchmarks";
  $("view-workbench").classList.toggle("hidden", isBench);
  $("view-benchmarks").classList.toggle("hidden", !isBench);
  $("nav-workbench").classList.toggle("active", !isBench);
  $("nav-benchmarks").classList.toggle("active", isBench);
  $("nav-workbench").setAttribute("aria-selected", String(!isBench));
  $("nav-benchmarks").setAttribute("aria-selected", String(isBench));
}

function switchInspectorTab(tabName) {
  document.querySelectorAll(".insp-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  for (const name of ["diff", "test", "trace", "issue"]) {
    $(`insp-${name}`).classList.toggle("hidden", name !== tabName);
  }
}

function switchTheaterMode(mode) {
  const isFrames = mode === "frames";
  $("theater-videos-wrap").classList.toggle("hidden", isFrames);
  $("theater-frames-wrap").classList.toggle("hidden", !isFrames);
  $("btn-mode-videos").classList.toggle("active", !isFrames);
  $("btn-mode-frames").classList.toggle("active", isFrames);
  $("btn-mode-videos").setAttribute("aria-selected", String(!isFrames));
  $("btn-mode-frames").setAttribute("aria-selected", String(isFrames));
  if (isFrames) pauseAllVideos();
}

function switchFrameDiffLayout(layout) {
  const isSlider = layout === "slider";
  $("frame-side-by-side").classList.toggle("hidden", isSlider);
  $("frame-curtain-wrap").classList.toggle("hidden", !isSlider);
  $("btn-diff-side").classList.toggle("active", !isSlider);
  $("btn-diff-slider").classList.toggle("active", isSlider);
}

function updateCurtainPosition(pct) {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 50));
  $("curtain-overlay").style.clipPath = `inset(0 ${100 - clamped}% 0 0)`;
  $("curtain-handle").style.left = `${clamped}%`;
}

/* ============================================================
   GLASS-BOX 5-STAGE AGENT STEPPER + LIVE TIMERS + CANCEL
   ============================================================ */
function mapStageToStepper(stage) {
  if (stage === "normalize" || stage === "dom_inspect") return "normalize";
  if (stage === "video_synthesis") return "video_synthesis";
  if (stage === "chromium_exec") return "chromium_exec";
  if (stage === "triage" || stage === "self_heal") return "triage";
  if (stage === "patch_verify") return "patch_verify";
  return null;
}

function renderStepperClocks() {
  const now = performance.now();
  $("progress-total-clock").textContent = fmtSec((now - runStartedAt) / 1000);
  if (activeStageKey && stageStartTimes[activeStageKey]) {
    const elapsed = (now - stageStartTimes[activeStageKey]) / 1000;
    const el = document.querySelector(`[data-step-time="${activeStageKey}"]`);
    if (el) el.textContent = fmtSec(elapsed);
  }
}

function advanceStepper(rawStage) {
  const now = performance.now();
  if (rawStage === "done") {
    for (const key of STEP_ORDER) {
      const node = document.querySelector(`.step-node[data-step="${key}"]`);
      if (node && node.classList.contains("active")) {
        node.classList.remove("active");
        node.classList.add("done");
        if (stageStartTimes[key] && !stageDurations[key]) {
          stageDurations[key] = (now - stageStartTimes[key]) / 1000;
          const el = document.querySelector(`[data-step-time="${key}"]`);
          if (el) el.textContent = fmtSec(stageDurations[key]);
        }
      }
    }
    activeStageKey = null;
    return;
  }

  const key = mapStageToStepper(rawStage);
  if (!key) return;
  const targetIdx = STEP_ORDER.indexOf(key);

  if (activeStageKey && activeStageKey !== key && stageStartTimes[activeStageKey]) {
    stageDurations[activeStageKey] = (now - stageStartTimes[activeStageKey]) / 1000;
    const prevTimeEl = document.querySelector(`[data-step-time="${activeStageKey}"]`);
    if (prevTimeEl) prevTimeEl.textContent = fmtSec(stageDurations[activeStageKey]);
  }

  STEP_ORDER.forEach((stepKey, idx) => {
    const node = document.querySelector(`.step-node[data-step="${stepKey}"]`);
    if (!node) return;
    node.classList.remove("active", "done");
    if (idx < targetIdx) {
      node.classList.add("done");
      if (!stageDurations[stepKey]) {
        const el = document.querySelector(`[data-step-time="${stepKey}"]`);
        if (el && el.textContent === "--") el.textContent = "ok";
      }
    } else if (idx === targetIdx) {
      node.classList.add("active");
      if (!stageStartTimes[stepKey]) stageStartTimes[stepKey] = now;
    }
  });
  activeStageKey = key;
}

function setRunningUi(running, title = "Executing pipeline on Nebius Token Factory...") {
  $("btn-run-preset").disabled = running;
  $("btn-run-upload").disabled = running;
  $("btn-steer-rerun").disabled = running;
  $("progress-panel").classList.toggle("hidden", !running);

  if (running) {
    $("progress-title").textContent = title;
    $("progress-active-msg").textContent = "Connecting to Nebius Token Factory...";
    $("progress-log").innerHTML = "";
    $("progress-event-count").textContent = "0";
    $("progress-drawer").open = false;
    $("error-banner").classList.add("hidden");
    $("info-banner").classList.add("hidden");

    runStartedAt = performance.now();
    activeStageKey = null;
    stageStartTimes = {};
    stageDurations = {};
    progressEventCount = 0;

    for (const key of STEP_ORDER) {
      const node = document.querySelector(`.step-node[data-step="${key}"]`);
      if (node) node.classList.remove("active", "done");
      const timeEl = document.querySelector(`[data-step-time="${key}"]`);
      if (timeEl) timeEl.textContent = "--";
    }
    advanceStepper("normalize");

    clearInterval(timerIntervalId);
    timerIntervalId = setInterval(renderStepperClocks, 100);
  } else {
    clearInterval(timerIntervalId);
    timerIntervalId = null;
    activeAbortController = null;
  }
}

function appendProgress(stage, message, detail) {
  advanceStepper(stage);
  progressEventCount++;
  $("progress-event-count").textContent = String(progressEventCount);
  $("progress-active-msg").textContent = message;

  const elapsed = fmtSec((performance.now() - runStartedAt) / 1000);
  const li = document.createElement("li");
  li.innerHTML = `<span class="mono-subtle">[${elapsed}]</span> <strong>${esc(stage)}</strong> &mdash; ${esc(message)}${
    detail ? `<span class="progress-detail-line">${esc(detail)}</span>` : ""
  }`;
  $("progress-log").appendChild(li);
}

async function consumeSsePost(url, payload) {
  const controller = new AbortController();
  activeAbortController = controller;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: controller.signal,
  });
  if (!res.ok || !res.body) {
    let errText = `Server returned HTTP ${res.status}`;
    try {
      const j = await res.json();
      if (j.error) errText = j.error;
    } catch {}
    throw new Error(errText);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const chunk = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      let evName = "message";
      let evData = "";
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) evName = line.slice(6).trim();
        if (line.startsWith("data:")) evData += line.slice(5).trim();
      }
      if (!evData) continue;
      const parsed = JSON.parse(evData);
      if (evName === "progress") appendProgress(parsed.stage, parsed.message, parsed.detail);
      else if (evName === "result") renderRunResult(parsed);
      else if (evName === "cancelled") {
        $("info-banner").textContent = parsed.message || "Run stopped by user.";
        $("info-banner").classList.remove("hidden");
      } else if (evName === "error") {
        throw new Error(parsed.error || "Pipeline error");
      }
    }
  }
}

/* ============================================================
   UNIFIED MASTER TIMELINE & PROPORTIONAL SYNC
   ============================================================ */
function getActiveVideos() {
  return ["vid-raw", "vid-broken", "vid-fixed"]
    .map((id) => $(id))
    .filter((v) => v && !v.classList.contains("hidden") && v.getAttribute("src"));
}

function getMasterReferenceVideo() {
  const vids = getActiveVideos();
  if (!vids.length) return null;
  let best = vids[0];
  for (const v of vids) {
    if (Number.isFinite(v.duration) && v.duration > (best.duration || 0)) {
      best = v;
    }
  }
  return best;
}

function updatePlayButtonVisual(playing) {
  masterPlaying = playing;
  $("icon-play").classList.toggle("hidden", playing);
  $("icon-pause").classList.toggle("hidden", !playing);
  $("label-master-play").textContent = playing ? "Pause" : "Play Synced";
}

function updatePaneClocksAndScrubber() {
  const map = [
    ["vid-raw", "time-raw"],
    ["vid-broken", "time-broken"],
    ["vid-fixed", "time-fixed"],
  ];
  for (const [vidId, clockId] of map) {
    const v = $(vidId);
    const c = $(clockId);
    if (!v || !c) continue;
    if (v.classList.contains("hidden") || !v.getAttribute("src")) {
      c.textContent = "--";
    } else if (Number.isFinite(v.duration) && v.duration > 0) {
      c.textContent = `${fmtSec(v.currentTime)} / ${fmtSec(v.duration)}`;
    } else {
      c.textContent = "0.0s";
    }
  }

  const ref = getMasterReferenceVideo();
  if (!ref || !Number.isFinite(ref.duration) || ref.duration <= 0) {
    $("master-clock").textContent = "0.0s / 0.0s";
    return;
  }
  const ratio = Math.max(0, Math.min(1, ref.currentTime / ref.duration));
  $("master-clock").textContent = `${fmtSec(ref.currentTime)} / ${fmtSec(ref.duration)}`;
  if (!isScrubbing) {
    $("master-scrubber").value = String(Math.round(ratio * 1000));
    $("scrubber-fill").style.width = `${(ratio * 100).toFixed(2)}%`;
  }
  highlightStepForRatio(ratio);
}

function tickTimelineLoop() {
  updatePaneClocksAndScrubber();
  const vids = getActiveVideos();
  const anyPlaying = vids.some((v) => !v.paused && !v.ended);
  if (anyPlaying) {
    rafId = requestAnimationFrame(tickTimelineLoop);
  } else {
    updatePlayButtonVisual(false);
    rafId = null;
  }
}

function playAllVideos() {
  const vids = getActiveVideos();
  if (!vids.length) return;
  const allEnded = vids.every((v) => v.ended || (Number.isFinite(v.duration) && v.currentTime >= v.duration - 0.05));
  for (const v of vids) {
    if (allEnded) v.currentTime = 0;
    v.playbackRate = playbackSpeed;
    v.play().catch(() => {});
  }
  updatePlayButtonVisual(true);
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(tickTimelineLoop);
}

function pauseAllVideos() {
  for (const v of getActiveVideos()) {
    v.pause();
  }
  updatePlayButtonVisual(false);
  cancelAnimationFrame(rafId);
  rafId = null;
  updatePaneClocksAndScrubber();
}

function toggleMasterPlay() {
  if (masterPlaying) pauseAllVideos();
  else playAllVideos();
}

function seekAllByRatio(ratio) {
  const clamped = Math.max(0, Math.min(1, ratio));
  for (const v of getActiveVideos()) {
    if (Number.isFinite(v.duration) && v.duration > 0) {
      v.currentTime = clamped * v.duration;
    }
  }
  $("master-scrubber").value = String(Math.round(clamped * 1000));
  $("scrubber-fill").style.width = `${(clamped * 100).toFixed(2)}%`;
  updatePaneClocksAndScrubber();
}

function setPlaybackSpeed(speed) {
  playbackSpeed = speed;
  for (const v of getActiveVideos()) {
    v.playbackRate = speed;
  }
  document.querySelectorAll(".speed-btn").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.speed) === speed);
  });
}

function highlightStepForRatio(ratio) {
  const stepBtns = document.querySelectorAll(".step-seek-btn");
  if (!stepBtns.length) return;
  const idx = Math.min(stepBtns.length - 1, Math.floor(ratio * stepBtns.length));
  stepBtns.forEach((b, i) => b.classList.toggle("active", i === idx && ratio > 0));
}

function renderScrubberTicks(count) {
  const holder = $("scrubber-ticks");
  holder.innerHTML = "";
  if (count <= 1) return;
  for (let i = 1; i < count; i++) {
    const tick = document.createElement("span");
    tick.className = "scrubber-tick";
    tick.style.left = `${(i / count) * 100}%`;
    holder.appendChild(tick);
  }
}

/* ============================================================
   PRESET SELECTION & LOADING
   ============================================================ */
function selectPreset(preset) {
  selectedPreset = preset;
  switchTopView("workbench");
  pauseAllVideos();
  document.querySelectorAll(".rail-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.id === preset.id);
  });

  $("sel-badge").textContent = preset.badge;
  $("sel-repo").textContent = preset.repoType;
  $("sel-title").textContent = preset.title;
  $("sel-desc").textContent = preset.description;

  const cachedBtn = $("btn-load-cached");
  cachedBtn.classList.toggle("hidden", !preset.cachedRunId);

  $("preview-video").src = preset.rawVideoUrl;
  $("preview-only").classList.remove("hidden");
  $("result-area").classList.add("hidden");
  $("error-banner").classList.add("hidden");
  $("info-banner").classList.add("hidden");
}

async function loadPresets() {
  const res = await fetch("/api/presets");
  const data = await res.json();
  presets = data.presets || [];
  $("preset-count").textContent = String(presets.length);
  const list = $("preset-list");
  list.innerHTML = "";

  for (const p of presets) {
    const btn = document.createElement("button");
    btn.className = "rail-item";
    btn.dataset.id = p.id;
    btn.innerHTML = `
      <div class="rail-item-top">
        <span class="${dotClass(p)}"></span>
        <span class="rail-item-title">${esc(p.title)}</span>
      </div>
      <div class="rail-item-sub">
        <span>${esc(p.category)}</span>
        ${p.cachedRunId ? `<span class="cached-dot">verified</span>` : ""}
      </div>
    `;
    btn.addEventListener("click", () => selectPreset(p));
    list.appendChild(btn);
  }

  if (presets.length > 0) {
    selectPreset(presets[0]);
    if (presets[0].cachedRunId) {
      await loadCachedRun(presets[0].cachedRunId);
    }
  }
}

async function loadCachedRun(runId) {
  $("error-banner").classList.add("hidden");
  $("info-banner").classList.add("hidden");
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}`);
  if (!res.ok) return;
  renderRunResult(await res.json());
}

/* ============================================================
   RENDER VERIFIED RUN RESULT (ALL 4 UPGRADES INTEGRATED)
   ============================================================ */
function renderPatchDiffPreview(patch) {
  if (patch?.search) {
    $("patch-file-pill").textContent = patch.fileName || "source";
    const delLines = patch.search.split("\n").map((l) => `<span class="diff-del">- ${esc(l)}</span>`).join("");
    const addLines = (patch.replace || "").split("\n").map((l) => `<span class="diff-add">+ ${esc(l)}</span>`).join("");
    $("patch-diff").innerHTML = delLines + addLines;
  } else {
    $("patch-file-pill").textContent = "no patch";
    $("patch-diff").textContent = "// No patch proposed";
  }
}

function setPatchEditMode(open) {
  editingPatch = open;
  $("patch-diff").classList.toggle("hidden", open);
  $("patch-editor-box").classList.toggle("hidden", !open);
  $("btn-toggle-edit-patch").textContent = open ? "Preview Diff" : "Edit Patch";
  $("btn-reset-patch").classList.toggle("hidden", !open);
}

function renderRecoveryCard(data) {
  const r = data.report;
  const card = $("recovery-card");
  const badge = $("recovery-badge");
  const title = $("recovery-title");
  const desc = $("recovery-desc");
  const input = $("recovery-hint-input");

  if (r.status === "needs_credentials") {
    card.className = "recovery-card";
    badge.className = "pane-tag tag-amber";
    badge.textContent = "LOGIN WALL";
    title.textContent = "Blocked by Authentication — Guide the Agent";
    desc.textContent =
      "PixelRepro honestly abstained rather than inventing fake logins. Paste test credentials or an unauthenticated route hint below to steer a live re-run.";
    input.placeholder = "e.g. Sign in with qa@example.com / demo123, or open /guest-preview";
    input.value = data.userHint || "";
  } else if (r.status === "no_bug_observed") {
    card.className = "recovery-card mode-neutral";
    badge.className = "pane-tag tag-emerald";
    badge.textContent = "CLEAN CONTROL";
    title.textContent = "No Defect Observed — Think We Missed Something?";
    desc.textContent =
      "Nemotron observed a working flow with zero visible defect. Tell it the exact pixel detail or corner case to re-check.";
    input.placeholder = "e.g. Watch the footer counter after checking the first item";
    input.value = data.userHint || "";
  } else if (r.status === "bug_reproducible" && !r.patchVerification?.verifiedRedToGreen) {
    card.className = "recovery-card";
    badge.className = "pane-tag tag-rose";
    badge.textContent = "NEEDS REVIEW";
    title.textContent = "Partial Verification — Steer Agent or Edit & Re-verify Below (Free)";
    desc.textContent =
      "You can tweak the Playwright script or patch directly below and click 'Re-verify in Chromium' at zero LLM cost, or add a steering hint to re-run Nemotron.";
    input.placeholder = "e.g. Click 'All' tab before checking the final row count";
    input.value = data.userHint || "";
  } else {
    card.classList.add("hidden");
  }
}

function renderRunResult(data) {
  currentRunData = data;
  const r = data.report;
  pauseAllVideos();
  setPatchEditMode(false);
  switchTheaterMode("videos");
  $("reverify-banner").classList.add("hidden");

  $("preview-only").classList.add("hidden");
  $("result-area").classList.remove("hidden");
  $("btn-load-cached").classList.add("hidden");

  // Verdict badge
  const pill = $("res-status-pill");
  if (r.status === "bug_reproducible" && r.patchVerification?.verifiedRedToGreen) {
    pill.className = "verdict-badge v-green";
    pill.textContent = "VERIFIED RED → GREEN";
  } else if (r.status === "bug_reproducible" && r.reproductionVerifiedOnBroken) {
    pill.className = "verdict-badge v-red";
    pill.textContent = "REPRODUCED (RED)";
  } else if (r.status === "needs_credentials") {
    pill.className = "verdict-badge v-amber";
    pill.textContent = "NEEDS CREDENTIALS";
  } else {
    pill.className = "verdict-badge v-green";
    pill.textContent = "NO BUG OBSERVED";
  }

  $("res-summary").textContent = r.bugSummary || data.title;
  $("res-steered-chip").classList.toggle("hidden", !data.userHint);
  $("res-status-reason").textContent = r.statusReason || "";

  const fileCount = r.artifacts?.sourceFilesRead?.length ?? 0;
  $("m-files").textContent = fileCount ? String(fileCount) : "0";
  $("m-time").textContent = `${(r.latencyMs / 1000).toFixed(1)}s`;
  $("m-tokens").textContent = `${(r.tokenUsage?.totalTokens ?? 0).toLocaleString()} tok`;

  // Human-in-the-loop Recovery card
  renderRecoveryCard(data);

  // 3-panel videos + cache-bust query when re-verified
  const bust = `?v=${encodeURIComponent(data.runId)}`;
  $("vid-raw").src = data.videos.rawUrl;
  const vInfo = r.videoInfo || {};
  $("foot-raw-text").textContent =
    vInfo.width && vInfo.height
      ? `${vInfo.width}×${vInfo.height} · ${vInfo.durationSec ?? "?"}s · audio & GPS scrubbed`
      : "Raw screen recording · audio & GPS scrubbed";

  const history = r.selfHealHistory || [];
  const lastAttempt = history[history.length - 1];
  const brokenErr = extractConciseError(lastAttempt?.execution?.stderr);

  if (data.videos.brokenReplayUrl) {
    $("vid-broken").src = `${data.videos.brokenReplayUrl}${bust}`;
    $("vid-broken").classList.remove("hidden");
    $("vid-broken-empty").classList.add("hidden");
    $("tag-broken-state").className = r.reproductionVerifiedOnBroken ? "pane-tag tag-rose" : "pane-tag tag-amber";
    $("tag-broken-state").textContent = r.reproductionVerifiedOnBroken ? "RED · Verified" : "Run Captured";
    $("foot-broken").className = r.reproductionVerifiedOnBroken
      ? "pane-foot foot-rose foot-clickable"
      : "pane-foot foot-neutral foot-clickable";
    $("foot-broken-text").textContent =
      brokenErr || (lastAttempt?.execution?.exitCode === 0 ? "Exit 0 (test passed on broken app)" : "Replay captured");
  } else {
    $("vid-broken").removeAttribute("src");
    $("vid-broken").classList.add("hidden");
    $("vid-broken-empty").classList.remove("hidden");
    $("tag-broken-state").className = "pane-tag tag-neutral";
    $("tag-broken-state").textContent = "Abstained";
    $("foot-broken").className = "pane-foot foot-neutral foot-clickable";
    $("foot-broken-text").textContent = r.status === "needs_credentials" ? "Login wall detected — abstained" : "Clean flow — abstained";
  }

  if (data.videos.fixedReplayUrl) {
    $("vid-fixed").src = `${data.videos.fixedReplayUrl}${bust}`;
    $("vid-fixed").classList.remove("hidden");
    $("vid-fixed-empty").classList.add("hidden");
    const green = Boolean(r.patchVerification?.verifiedRedToGreen);
    $("tag-fixed-state").className = green ? "pane-tag tag-emerald" : "pane-tag tag-rose";
    $("tag-fixed-state").textContent = green ? "GREEN · Verified" : "Patch Failed";
    $("foot-fixed").className = green ? "pane-foot foot-emerald" : "pane-foot foot-rose";
    $("foot-fixed-label").textContent = green ? "PASS" : "ERR";
    const fixedRun = r.patchVerification?.fixedRun;
    const fixedStdout = (fixedRun?.stdout || "").trim().split("\n")[0];
    const fixedErr = extractConciseError(fixedRun?.stderr);
    $("foot-fixed-text").textContent = green
      ? `exit 0 · ${fixedRun ? `${(fixedRun.durationMs / 1000).toFixed(1)}s` : "pass"}${fixedStdout ? ` · ${fixedStdout}` : " · All assertions passed"}`
      : fixedErr || r.patchVerification?.applyError || "Patch verification failed";
  } else {
    $("vid-fixed").removeAttribute("src");
    $("vid-fixed").classList.add("hidden");
    $("vid-fixed-empty").classList.remove("hidden");
    $("tag-fixed-state").className = "pane-tag tag-neutral";
    $("tag-fixed-state").textContent = "N/A";
    $("foot-fixed").className = "pane-foot foot-neutral";
    $("foot-fixed-label").textContent = "N/A";
    $("foot-fixed-text").textContent = r.patchVerification?.applyError || "No code patch verification required";
  }

  // Instant Visual Before/After Final Frames (both Theater Mode B AND compact Tab 1 strip!)
  const hasBothFrames = Boolean(data.frames?.brokenFrameUrl && data.frames?.fixedFrameUrl);
  $("btn-mode-frames").disabled = !hasBothFrames;
  $("frame-diff-empty").classList.toggle("hidden", hasBothFrames);
  $("frame-side-by-side").classList.toggle("hidden", !hasBothFrames);
  $("frame-curtain-wrap").classList.add("hidden");
  $("mini-visual-diff").classList.toggle("hidden", !hasBothFrames);

  if (hasBothFrames) {
    const brokenImgUrl = `${data.frames.brokenFrameUrl}${bust}`;
    const fixedImgUrl = `${data.frames.fixedFrameUrl}${bust}`;
    $("img-frame-broken").src = brokenImgUrl;
    $("img-frame-fixed").src = fixedImgUrl;
    $("img-curtain-broken").src = brokenImgUrl;
    $("img-curtain-fixed").src = fixedImgUrl;
    $("img-mini-broken").src = brokenImgUrl;
    $("img-mini-fixed").src = fixedImgUrl;
    $("mini-broken-caption").textContent = brokenErr || "Broken final frame";
    $("mini-fixed-caption").textContent = r.patchVerification?.verifiedRedToGreen ? "All assertions passed (exit 0)" : "Patched final frame";
    switchFrameDiffLayout("side");
    $("curtain-range").value = "50";
    updateCurtainPosition(50);
  }

  // Patch & Inline Editor
  const patch = r.proposedPatch || null;
  renderPatchDiffPreview(patch);
  $("patch-status-tag").textContent = patch?.search
    ? r.patchVerification?.verifiedRedToGreen
      ? "Applied cleanly · GREEN"
      : r.patchVerification?.applyError
        ? `Apply failed: ${r.patchVerification.applyError}`
        : "Proposed minimal diff"
    : "";
  $("patch-explanation").textContent = patch?.explanation || "No code patch needed for this verdict.";
  $("edit-patch-file").value = patch?.fileName || "";
  $("edit-patch-search").value = patch?.search || "";
  $("edit-patch-replace").value = patch?.replace || "";

  const canReverifyTest = Boolean(data.canReverify?.test && r.playwrightScript);
  const canReverifyPatch = Boolean(data.canReverify?.patch && patch?.search);
  $("btn-toggle-edit-patch").classList.toggle("hidden", !canReverifyPatch);
  $("btn-reverify-patch").classList.toggle("hidden", !canReverifyPatch);
  $("btn-reverify-script").classList.toggle("hidden", !canReverifyTest);
  $("btn-reverify-global").classList.toggle("hidden", !canReverifyTest);

  // Root Cause + Clickable Step-to-Timeline List
  $("res-root-cause").textContent = r.rootCause || r.statusReason || "No defect identified.";
  const steps = r.observedSteps || [];
  renderScrubberTicks(steps.length);
  const stepsEl = $("res-steps");
  stepsEl.innerHTML = "";
  if (steps.length) {
    steps.forEach((stepText, idx) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "step-seek-btn";
      btn.innerHTML = `<span class="step-num">${String(idx + 1).padStart(2, "0")}</span><span>${esc(stepText)}</span>`;
      btn.addEventListener("click", () => {
        switchTheaterMode("videos");
        seekAllByRatio((idx + 0.5) / steps.length);
      });
      li.appendChild(btn);
      stepsEl.appendChild(li);
    });
  } else {
    stepsEl.innerHTML = `<li class="mono-subtle">No steps extracted.</li>`;
  }

  // Editable Playwright script + exports + issue markdown
  $("res-script-editor").value = r.playwrightScript || "# No test script generated for this control/abstained verdict.";
  $("script-dirty-pill").classList.add("hidden");
  $("btn-reset-script").classList.add("hidden");

  $("res-markdown").textContent = data.markdown || "";
  $("dl-script").href = data.exports.scriptUrl;
  $("dl-md").href = data.exports.markdownUrl;
  $("dl-html").href = data.exports.htmlUrl;

  // Execution trace
  $("tab-trace-count").textContent = String(history.length);
  $("res-heal-rows").innerHTML = history.length
    ? history
        .map((h) => {
          const stderrText = (h.execution?.stderr || "").trim();
          return `<tr>
            <td class="mono">#${h.attempt}${h.healed ? " (healed)" : ""}</td>
            <td class="mono">rc=${h.execution.exitCode} &middot; ${h.execution.durationMs}ms</td>
            <td><code>${esc(h.triageVerdict)}</code><div class="mono-subtle" style="margin-top:3px;">${esc(h.triageModel || "")}</div></td>
            <td>
              <div>${esc(h.triageReason)}</div>
              ${stderrText ? `<pre class="trace-stderr">${esc(stderrText.slice(-700))}</pre>` : ""}
            </td>
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="4" class="mono-subtle">No Chromium run required &mdash; clean abstention.</td></tr>`;

  // Reset timeline readout cleanly
  $("master-scrubber").value = "0";
  $("scrubber-fill").style.width = "0%";
  setPlaybackSpeed(playbackSpeed);
  setTimeout(updatePaneClocksAndScrubber, 120);

  switchInspectorTab("diff");
}

/* ============================================================
   HUMAN-IN-THE-LOOP FREE RE-VERIFY IN CHROMIUM
   ============================================================ */
async function runHumanReverify() {
  if (!currentRunData) return;
  const bar = $("reverify-banner");
  bar.className = "reverify-bar";
  bar.textContent = "Running your edited Playwright test & patch directly in headless Chromium (0 Nebius LLM calls)...";
  bar.classList.remove("hidden");

  const btns = [$("btn-reverify-global"), $("btn-reverify-script"), $("btn-reverify-patch")];
  btns.forEach((b) => { if (b) b.disabled = true; });

  try {
    const editedScript = $("res-script-editor").value;
    const basePatch = currentRunData.report.proposedPatch || null;
    const editedPatch = basePatch || $("edit-patch-search").value.trim()
      ? {
          fileName: $("edit-patch-file").value.trim() || basePatch?.fileName || "",
          search: $("edit-patch-search").value,
          replace: $("edit-patch-replace").value,
          explanation: basePatch?.explanation || "Human-edited minimal patch verified in Chromium.",
        }
      : null;

    const res = await fetch(`/api/runs/${encodeURIComponent(currentRunData.runId)}/reverify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        playwrightScript: editedScript,
        proposedPatch: editedPatch,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Re-verify failed (${res.status})`);

    renderRunResult(data);
    bar.className = "reverify-bar";
    const r = data.report;
    bar.textContent = r.patchVerification?.verifiedRedToGreen
      ? `Re-verified directly in Chromium (${(r.latencyMs / 1000).toFixed(1)}s, 0 LLM calls): RED → GREEN confirmed with fresh replay videos & frames!`
      : r.reproductionVerifiedOnBroken
        ? `Re-verified in Chromium (${(r.latencyMs / 1000).toFixed(1)}s, 0 LLM calls): RED reproduced on broken app (${r.patchVerification?.applyError || "patched app still failed"}).`
        : `Re-verified in Chromium (${(r.latencyMs / 1000).toFixed(1)}s, 0 LLM calls): Test exited 0 on broken app — tighten assertion to fail RED.`;
    bar.classList.remove("hidden");
  } catch (err) {
    bar.className = "reverify-bar is-error";
    bar.textContent = err instanceof Error ? err.message : String(err);
    bar.classList.remove("hidden");
  } finally {
    btns.forEach((b) => { if (b) b.disabled = false; });
  }
}

/* ============================================================
   PIPELINE TRIGGERS (PRESET, CUSTOM UPLOAD, STEERED RE-RUN, STOP)
   ============================================================ */
async function triggerPresetRun(userHint = "") {
  if (!selectedPreset) return;
  const label = userHint
    ? `Re-running "${selectedPreset.title}" with your steering hint...`
    : `Running "${selectedPreset.title}" live on Nebius...`;
  setRunningUi(true, label);
  try {
    await consumeSsePost("/api/run/preset", {
      presetId: selectedPreset.id,
      userHint: userHint || undefined,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      $("info-banner").textContent = "Run stopped by user — Nebius call & Chromium aborted cleanly.";
      $("info-banner").classList.remove("hidden");
    } else {
      $("error-banner").textContent = err instanceof Error ? err.message : String(err);
      $("error-banner").classList.remove("hidden");
    }
  } finally {
    setRunningUi(false);
  }
}

async function triggerCustomUploadRun(payload) {
  lastCustomUploadPayload = payload;
  switchTopView("workbench");
  setRunningUi(true, `Analyzing ${payload.title || "custom video"} live on Nebius...`);
  try {
    await consumeSsePost("/api/run/upload", payload);
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      $("info-banner").textContent = "Run stopped by user — Nebius call & Chromium aborted cleanly.";
      $("info-banner").classList.remove("hidden");
    } else {
      $("error-banner").textContent = err instanceof Error ? err.message : String(err);
      $("error-banner").classList.remove("hidden");
    }
  } finally {
    setRunningUi(false);
  }
}

/* ============================================================
   EVENT LISTENERS
   ============================================================ */
$("nav-workbench").addEventListener("click", () => switchTopView("workbench"));
$("nav-benchmarks").addEventListener("click", () => switchTopView("benchmarks"));
document.querySelectorAll(".insp-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchInspectorTab(btn.dataset.tab));
});

// Theater mode & frame diff controls
$("btn-mode-videos").addEventListener("click", () => switchTheaterMode("videos"));
$("btn-mode-frames").addEventListener("click", () => switchTheaterMode("frames"));
$("btn-diff-side").addEventListener("click", () => switchFrameDiffLayout("side"));
$("btn-diff-slider").addEventListener("click", () => switchFrameDiffLayout("slider"));
$("curtain-range").addEventListener("input", (e) => updateCurtainPosition(e.target.value));
$("btn-expand-visual-diff").addEventListener("click", () => {
  switchTheaterMode("frames");
  switchFrameDiffLayout("slider");
  $("theater-frames-wrap").scrollIntoView({ behavior: "smooth", block: "nearest" });
});

// Click RED error footer -> jump straight to Execution Trace tab
$("foot-broken").addEventListener("click", () => {
  switchInspectorTab("trace");
  $("insp-trace").scrollIntoView({ behavior: "smooth", block: "nearest" });
});

// Unified Master Timeline listeners
$("btn-master-play").addEventListener("click", toggleMasterPlay);
$("btn-master-restart").addEventListener("click", () => {
  seekAllByRatio(0);
  playAllVideos();
});
document.querySelectorAll(".speed-btn").forEach((btn) => {
  btn.addEventListener("click", () => setPlaybackSpeed(Number(btn.dataset.speed)));
});
document.querySelectorAll('[data-toggle-play="true"]').forEach((frame) => {
  frame.addEventListener("click", toggleMasterPlay);
});

const scrubber = $("master-scrubber");
scrubber.addEventListener("pointerdown", () => { isScrubbing = true; });
scrubber.addEventListener("pointerup", () => { isScrubbing = false; });
scrubber.addEventListener("input", () => {
  seekAllByRatio(Number(scrubber.value) / 1000);
});

for (const vidId of ["vid-raw", "vid-broken", "vid-fixed"]) {
  const v = $(vidId);
  v.addEventListener("loadedmetadata", updatePaneClocksAndScrubber);
  v.addEventListener("ended", updatePaneClocksAndScrubber);
}

// Spacebar toggles play/pause when not typing
document.addEventListener("keydown", (e) => {
  if (e.code !== "Space") return;
  const tag = (document.activeElement?.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "button") return;
  if ($("result-area").classList.contains("hidden") || !$("theater-frames-wrap").classList.contains("hidden")) return;
  e.preventDefault();
  toggleMasterPlay();
});

// Stop running agent cleanly
$("btn-stop-run").addEventListener("click", () => {
  if (activeAbortController) {
    activeAbortController.abort();
  }
});

// Steered re-run button in Recovery Card
$("btn-steer-rerun").addEventListener("click", async () => {
  const hint = $("recovery-hint-input").value.trim();
  if (!hint) {
    $("recovery-hint-input").focus();
    return;
  }
  if (currentRunData?.presetId) {
    const match = presets.find((p) => p.id === currentRunData.presetId);
    if (match) selectedPreset = match;
    await triggerPresetRun(hint);
  } else if (lastCustomUploadPayload) {
    await triggerCustomUploadRun({ ...lastCustomUploadPayload, userHint: hint });
  }
});

// Inline Patch & Script editing + Free Re-verify
$("btn-toggle-edit-patch").addEventListener("click", () => setPatchEditMode(!editingPatch));
$("btn-reset-patch").addEventListener("click", () => {
  const p = currentRunData?.report?.proposedPatch;
  $("edit-patch-file").value = p?.fileName || "";
  $("edit-patch-search").value = p?.search || "";
  $("edit-patch-replace").value = p?.replace || "";
  renderPatchDiffPreview(p);
});
$("btn-reverify-global").addEventListener("click", runHumanReverify);
$("btn-reverify-patch").addEventListener("click", runHumanReverify);
$("btn-reverify-script").addEventListener("click", runHumanReverify);

$("res-script-editor").addEventListener("input", () => {
  const orig = currentRunData?.report?.playwrightScript || "";
  const dirty = $("res-script-editor").value !== orig;
  $("script-dirty-pill").classList.toggle("hidden", !dirty);
  $("btn-reset-script").classList.toggle("hidden", !dirty);
});
$("btn-reset-script").addEventListener("click", () => {
  $("res-script-editor").value = currentRunData?.report?.playwrightScript || "";
  $("script-dirty-pill").classList.add("hidden");
  $("btn-reset-script").classList.add("hidden");
});

// Upload Modal
function toggleModal(open) {
  $("upload-modal").classList.toggle("hidden", !open);
}
$("btn-open-upload").addEventListener("click", () => toggleModal(true));
$("btn-close-upload").addEventListener("click", () => toggleModal(false));
$("btn-cancel-upload").addEventListener("click", () => toggleModal(false));
$("upload-modal").addEventListener("click", (e) => {
  if (e.target === $("upload-modal")) toggleModal(false);
});
$("upload-video").addEventListener("change", () => {
  const f = $("upload-video").files?.[0];
  if (f) $("dropzone-label").textContent = `${f.name} (${(f.size / 1024).toFixed(0)} KB)`;
});

const dz = $("dropzone");
dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
dz.addEventListener("drop", (e) => {
  e.preventDefault();
  dz.classList.remove("dragover");
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    const dt = new DataTransfer();
    dt.items.add(file);
    $("upload-video").files = dt.files;
    $("dropzone-label").textContent = `${file.name} (${(file.size / 1024).toFixed(0)} KB)`;
  }
});

// Main Preset & Upload Actions
$("btn-load-cached").addEventListener("click", () => {
  if (selectedPreset?.cachedRunId) loadCachedRun(selectedPreset.cachedRunId);
});
$("btn-run-preset").addEventListener("click", () => triggerPresetRun(""));

$("btn-run-upload").addEventListener("click", async () => {
  const file = $("upload-video").files?.[0];
  if (!file) {
    alert("Please choose a raw .mp4/.mov/.webm video file first.");
    return;
  }
  toggleModal(false);
  const base64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Failed reading video file."));
    reader.readAsDataURL(file);
  });
  const dot = file.name.lastIndexOf(".");
  const ext = dot >= 0 ? file.name.slice(dot) : ".mp4";
  await triggerCustomUploadRun({
    title: $("upload-title").value || file.name,
    videoBase64: base64,
    videoExt: ext,
    targetUrl: $("upload-url").value,
    githubUrl: $("upload-github").value,
    userHint: $("upload-hint").value,
    sourceCode: $("upload-source").value,
    sourceFileName: "app.html",
  });
});

// Copy helpers
$("btn-copy-script").addEventListener("click", async () => {
  const text = $("res-script-editor").value;
  if (!text) return;
  await navigator.clipboard.writeText(text);
  $("btn-copy-script").textContent = "Copied";
  setTimeout(() => { $("btn-copy-script").textContent = "Copy Script"; }, 1400);
});

$("btn-copy-md").addEventListener("click", async () => {
  if (!currentRunData?.markdown) return;
  await navigator.clipboard.writeText(currentRunData.markdown);
  $("btn-copy-md").textContent = "Copied";
  setTimeout(() => { $("btn-copy-md").textContent = "Copy Markdown"; }, 1400);
});

loadPresets();
