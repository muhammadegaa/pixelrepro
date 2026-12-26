const $ = (id) => document.getElementById(id);

let presets = [];
let selectedPreset = null;
let currentRunData = null;

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function dotClass(preset) {
  if (preset.id.startsWith("oss_")) return "status-dot dot-violet";
  if (preset.badge.includes("CSS")) return "status-dot dot-amber";
  if (preset.expectedStatus !== "bug_reproducible") return "status-dot dot-emerald";
  return "status-dot dot-rose";
}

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

function selectPreset(preset) {
  selectedPreset = preset;
  switchTopView("workbench");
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
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}`);
  if (!res.ok) return;
  renderRunResult(await res.json());
}

function setRunningUi(running, title = "Executing pipeline on Nebius Token Factory...") {
  $("btn-run-preset").disabled = running;
  $("btn-run-upload").disabled = running;
  $("progress-panel").classList.toggle("hidden", !running);
  if (running) {
    $("progress-title").textContent = title;
    $("progress-log").innerHTML = "";
    $("error-banner").classList.add("hidden");
  }
}

function appendProgress(stage, message) {
  const li = document.createElement("li");
  li.innerHTML = `<strong>${esc(stage)}</strong> &mdash; ${esc(message)}`;
  $("progress-log").appendChild(li);
}

async function consumeSsePost(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok || !res.body) throw new Error(`Server returned HTTP ${res.status}`);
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
      if (evName === "progress") appendProgress(parsed.stage, parsed.message);
      else if (evName === "result") renderRunResult(parsed);
      else if (evName === "error") throw new Error(parsed.error || "Pipeline error");
    }
  }
}

function renderRunResult(data) {
  currentRunData = data;
  const r = data.report;

  $("preview-only").classList.add("hidden");
  $("result-area").classList.remove("hidden");
  $("btn-load-cached").classList.add("hidden");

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
  $("res-status-reason").textContent = r.statusReason || "";

  const fileCount = r.artifacts?.sourceFilesRead?.length ?? 0;
  $("m-files").textContent = fileCount ? String(fileCount) : "0";
  $("m-time").textContent = `${(r.latencyMs / 1000).toFixed(1)}s`;
  $("m-tokens").textContent = `${(r.tokenUsage?.totalTokens ?? 0).toLocaleString()} tok`;

  // 3-panel videos
  $("vid-raw").src = data.videos.rawUrl;

  if (data.videos.brokenReplayUrl) {
    $("vid-broken").src = data.videos.brokenReplayUrl;
    $("vid-broken").classList.remove("hidden");
    $("vid-broken-empty").classList.add("hidden");
    $("tag-broken-state").className = "pane-tag tag-rose";
    $("tag-broken-state").textContent = r.reproductionVerifiedOnBroken ? "RED · Verified" : "Run Captured";
  } else {
    $("vid-broken").removeAttribute("src");
    $("vid-broken").classList.add("hidden");
    $("vid-broken-empty").classList.remove("hidden");
    $("tag-broken-state").className = "pane-tag tag-neutral";
    $("tag-broken-state").textContent = "Abstained";
  }

  if (data.videos.fixedReplayUrl) {
    $("vid-fixed").src = data.videos.fixedReplayUrl;
    $("vid-fixed").classList.remove("hidden");
    $("vid-fixed-empty").classList.add("hidden");
    $("tag-fixed-state").className = "pane-tag tag-emerald";
    $("tag-fixed-state").textContent = r.patchVerification?.verifiedRedToGreen ? "GREEN · Verified" : "Patched Run";
  } else {
    $("vid-fixed").removeAttribute("src");
    $("vid-fixed").classList.add("hidden");
    $("vid-fixed-empty").classList.remove("hidden");
    $("tag-fixed-state").className = "pane-tag tag-neutral";
    $("tag-fixed-state").textContent = "N/A";
  }

  // Diff & root cause
  if (r.proposedPatch?.search) {
    $("patch-file-pill").textContent = r.proposedPatch.fileName || "source";
    $("patch-status-tag").textContent = r.patchVerification?.verifiedRedToGreen
      ? "Applied cleanly · GREEN"
      : "Proposed minimal diff";
    $("patch-explanation").textContent = r.proposedPatch.explanation || "";
    const delLines = r.proposedPatch.search.split("\n").map((l) => `<span class="diff-del">- ${esc(l)}</span>`).join("");
    const addLines = r.proposedPatch.replace.split("\n").map((l) => `<span class="diff-add">+ ${esc(l)}</span>`).join("");
    $("patch-diff").innerHTML = delLines + addLines;
  } else {
    $("patch-file-pill").textContent = "no patch";
    $("patch-status-tag").textContent = "";
    $("patch-explanation").textContent = "No code patch needed for this verdict.";
    $("patch-diff").textContent = "// No patch proposed";
  }

  $("res-root-cause").textContent = r.rootCause || r.statusReason || "No defect identified.";
  $("res-steps").innerHTML =
    (r.observedSteps || []).map((s) => `<li>${esc(s)}</li>`).join("") || "<li>No steps extracted.</li>";

  // Playwright script + exports + issue markdown
  $("res-script").textContent = r.playwrightScript || "# No test script generated for this control/abstained verdict.";
  $("res-markdown").textContent = data.markdown || "";
  $("dl-script").href = data.exports.scriptUrl;
  $("dl-md").href = data.exports.markdownUrl;
  $("dl-html").href = data.exports.htmlUrl;

  // Execution trace
  const history = r.selfHealHistory || [];
  $("tab-trace-count").textContent = String(history.length);
  $("res-heal-rows").innerHTML = history.length
    ? history
        .map(
          (h) => `<tr>
            <td class="mono">#${h.attempt}${h.healed ? " (healed)" : ""}</td>
            <td class="mono">rc=${h.execution.exitCode} &middot; ${h.execution.durationMs}ms</td>
            <td><code>${esc(h.triageVerdict)}</code></td>
            <td>${esc(h.triageReason)}</td>
          </tr>`,
        )
        .join("")
    : `<tr><td colspan="4" class="mono-subtle">No Chromium run required — clean abstention.</td></tr>`;

  switchInspectorTab("diff");
}

// Navigation & Tabs
$("nav-workbench").addEventListener("click", () => switchTopView("workbench"));
$("nav-benchmarks").addEventListener("click", () => switchTopView("benchmarks"));
document.querySelectorAll(".insp-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchInspectorTab(btn.dataset.tab));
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

// Actions
$("btn-load-cached").addEventListener("click", () => {
  if (selectedPreset?.cachedRunId) loadCachedRun(selectedPreset.cachedRunId);
});

$("btn-run-preset").addEventListener("click", async () => {
  if (!selectedPreset) return;
  setRunningUi(true, `Running "${selectedPreset.title}" live on Nebius...`);
  try {
    await consumeSsePost("/api/run/preset", { presetId: selectedPreset.id });
  } catch (err) {
    $("error-banner").textContent = err instanceof Error ? err.message : String(err);
    $("error-banner").classList.remove("hidden");
  } finally {
    setRunningUi(false);
  }
});

$("btn-run-upload").addEventListener("click", async () => {
  const file = $("upload-video").files?.[0];
  if (!file) {
    alert("Please choose a raw .mp4/.mov/.webm video file first.");
    return;
  }
  toggleModal(false);
  switchTopView("workbench");
  setRunningUi(true, `Analyzing ${file.name} live on Nebius...`);
  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("Failed reading video file."));
      reader.readAsDataURL(file);
    });
    const dot = file.name.lastIndexOf(".");
    const ext = dot >= 0 ? file.name.slice(dot) : ".mp4";
    await consumeSsePost("/api/run/upload", {
      title: $("upload-title").value || file.name,
      videoBase64: base64,
      videoExt: ext,
      targetUrl: $("upload-url").value,
      githubUrl: $("upload-github").value,
      sourceCode: $("upload-source").value,
      sourceFileName: "app.html",
    });
  } catch (err) {
    $("error-banner").textContent = err instanceof Error ? err.message : String(err);
    $("error-banner").classList.remove("hidden");
  } finally {
    setRunningUi(false);
  }
});

$("btn-sync-play").addEventListener("click", () => {
  for (const id of ["vid-raw", "vid-broken", "vid-fixed"]) {
    const v = $(id);
    if (v && !v.classList.contains("hidden") && v.src) {
      v.currentTime = 0;
      v.play().catch(() => {});
    }
  }
});

$("btn-copy-script").addEventListener("click", async () => {
  if (!currentRunData?.report?.playwrightScript) return;
  await navigator.clipboard.writeText(currentRunData.report.playwrightScript);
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
