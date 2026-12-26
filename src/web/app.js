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

function badgeClass(preset) {
  if (preset.id.startsWith("oss_")) return "tag tag-oss";
  if (preset.badge.includes("CSS")) return "tag tag-css";
  if (preset.expectedStatus !== "bug_reproducible") return "tag tag-control";
  return "tag";
}

function selectPreset(preset) {
  selectedPreset = preset;
  document.querySelectorAll(".preset-item").forEach((el) => {
    el.classList.toggle("active", el.dataset.id === preset.id);
  });
  $("selected-banner").classList.remove("hidden");
  $("sel-badge").className = badgeClass(preset);
  $("sel-badge").textContent = `${preset.badge} · ${preset.repoType}`;
  $("sel-title").textContent = preset.title;
  $("sel-desc").textContent = preset.description;

  const cachedBtn = $("btn-load-cached");
  if (preset.cachedRunId) {
    cachedBtn.classList.remove("hidden");
  } else {
    cachedBtn.classList.add("hidden");
  }

  $("preview-video").src = preset.rawVideoUrl;
  $("preview-only").classList.remove("hidden");
  $("result-area").classList.add("hidden");
  $("error-banner").classList.add("hidden");
}

async function loadPresets() {
  const res = await fetch("/api/presets");
  const data = await res.json();
  presets = data.presets || [];
  const list = $("preset-list");
  list.innerHTML = "";
  for (const p of presets) {
    const btn = document.createElement("button");
    btn.className = "preset-item";
    btn.dataset.id = p.id;
    btn.innerHTML = `
      <div class="preset-top">
        <span class="${badgeClass(p)}">${esc(p.badge)}</span>
        <span class="subtle">${p.cachedRunId ? "Cached + Live" : "Live"}</span>
      </div>
      <span class="preset-title">${esc(p.title)}</span>
      <div class="preset-meta">${esc(p.category)}</div>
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
  const data = await res.json();
  renderRunResult(data);
}

function setRunningUi(running, title = "Running PixelRepro Pipeline on Nebius Token Factory...") {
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
  li.innerHTML = `<strong>[${esc(stage)}]</strong> ${esc(message)}`;
  $("progress-log").appendChild(li);
}

async function consumeSsePost(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok || !res.body) {
    throw new Error(`Server returned HTTP ${res.status}`);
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
      if (evName === "progress") {
        appendProgress(parsed.stage, parsed.message);
      } else if (evName === "result") {
        renderRunResult(parsed);
      } else if (evName === "error") {
        throw new Error(parsed.error || "Unknown pipeline error");
      }
    }
  }
}

function renderRunResult(data) {
  currentRunData = data;
  const r = data.report;

  $("preview-only").classList.add("hidden");
  $("result-area").classList.remove("hidden");

  const pill = $("res-status-pill");
  if (r.status === "bug_reproducible" && r.patchVerification?.verifiedRedToGreen) {
    pill.className = "verdict-pill pill-green";
    pill.textContent = "VERIFIED RED → GREEN";
  } else if (r.status === "bug_reproducible" && r.reproductionVerifiedOnBroken) {
    pill.className = "verdict-pill pill-red";
    pill.textContent = "BUG REPRODUCED (RED)";
  } else if (r.status === "needs_credentials") {
    pill.className = "verdict-pill pill-amber";
    pill.textContent = "NEEDS CREDENTIALS";
  } else {
    pill.className = "verdict-pill pill-green";
    pill.textContent = "NO BUG OBSERVED";
  }

  $("res-summary").textContent = r.bugSummary || data.title;
  $("res-status-reason").textContent = r.statusReason || "";

  $("m-broken").textContent = r.reproductionVerifiedOnBroken ? "RED (Repro)" : r.status === "bug_reproducible" ? "Not Repro" : "Abstained";
  $("m-fixed").textContent = r.patchVerification?.verifiedRedToGreen ? "GREEN (Fixed)" : "N/A";
  const fileCount = r.artifacts?.sourceFilesRead?.length ?? 0;
  $("m-files").textContent = fileCount ? `${fileCount} file(s)` : "URL only";
  $("m-time").textContent = `${(r.latencyMs / 1000).toFixed(1)}s`;
  $("m-tokens").textContent = `${(r.tokenUsage?.totalTokens ?? 0).toLocaleString()} tokens (${r.tokenUsage?.videoTokens ?? 0} video)`;

  // 3-panel synchronized videos
  $("vid-raw").src = data.videos.rawUrl;
  if (data.videos.brokenReplayUrl) {
    $("vid-broken").src = data.videos.brokenReplayUrl;
    $("vid-broken").classList.remove("hidden");
    $("vid-broken-empty").classList.add("hidden");
  } else {
    $("vid-broken").removeAttribute("src");
    $("vid-broken").classList.add("hidden");
    $("vid-broken-empty").classList.remove("hidden");
  }
  if (data.videos.fixedReplayUrl) {
    $("vid-fixed").src = data.videos.fixedReplayUrl;
    $("vid-fixed").classList.remove("hidden");
    $("vid-fixed-empty").classList.add("hidden");
  } else {
    $("vid-fixed").removeAttribute("src");
    $("vid-fixed").classList.add("hidden");
    $("vid-fixed-empty").classList.remove("hidden");
  }

  // Observed steps + root cause
  $("res-steps").innerHTML = (r.observedSteps || []).map((s) => `<li>${esc(s)}</li>`).join("") || "<li>No steps logged.</li>";
  if (r.rootCause) {
    $("res-root-cause").textContent = r.rootCause;
    $("res-root-cause-wrap").classList.remove("hidden");
  } else {
    $("res-root-cause-wrap").classList.add("hidden");
  }

  // Minimal code diff
  if (r.proposedPatch?.search) {
    $("patch-file-pill").textContent = r.proposedPatch.fileName || "source";
    $("patch-explanation").textContent = r.proposedPatch.explanation || "";
    const delLines = r.proposedPatch.search.split("\n").map((l) => `<span class="diff-del">- ${esc(l)}</span>`).join("");
    const addLines = r.proposedPatch.replace.split("\n").map((l) => `<span class="diff-add">+ ${esc(l)}</span>`).join("");
    $("patch-diff").innerHTML = delLines + addLines;
  } else {
    $("patch-file-pill").textContent = "none";
    $("patch-explanation").textContent = "No code patch needed for this verdict.";
    $("patch-diff").textContent = "(no patch proposed)";
  }

  // Playwright test + downloads
  $("res-script").textContent = r.playwrightScript || "# No test script generated for this control/abstained verdict.";
  $("dl-script").href = data.exports.scriptUrl;
  $("dl-md").href = data.exports.markdownUrl;
  $("dl-html").href = data.exports.htmlUrl;

  // Execution log
  const tbody = $("res-heal-rows");
  if (r.selfHealHistory?.length) {
    tbody.innerHTML = r.selfHealHistory
      .map(
        (h) => `<tr>
          <td>#${h.attempt}${h.healed ? " (healed)" : ""}</td>
          <td><code>rc=${h.execution.exitCode}</code> · ${h.execution.durationMs}ms</td>
          <td><code>${esc(h.triageVerdict)}</code></td>
          <td>${esc(h.triageReason)}</td>
        </tr>`,
      )
      .join("");
  } else {
    tbody.innerHTML = `<tr><td colspan="4" class="subtle">No Chromium reproduction executed (clean abstention / control case).</td></tr>`;
  }
}

$("tab-presets").addEventListener("click", () => {
  $("tab-presets").classList.add("active");
  $("tab-upload").classList.remove("active");
  $("pane-presets").classList.remove("hidden");
  $("pane-upload").classList.add("hidden");
});

$("tab-upload").addEventListener("click", () => {
  $("tab-upload").classList.add("active");
  $("tab-presets").classList.remove("active");
  $("pane-upload").classList.remove("hidden");
  $("pane-presets").classList.add("hidden");
});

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
    $("error-banner").textContent = "Please choose a raw .mp4/.mov/.webm video file first.";
    $("error-banner").classList.remove("hidden");
    return;
  }
  setRunningUi(true, `Uploading ${file.name} and running PixelRepro live on Nebius...`);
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
  $("btn-copy-script").textContent = "Copied!";
  setTimeout(() => { $("btn-copy-script").textContent = "Copy Test"; }, 1500);
});

loadPresets();
