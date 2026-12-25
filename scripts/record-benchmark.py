#!/usr/bin/env python3
"""
PixelRepro 12-Case Real Browser Bug Benchmark Builder & Raw Video Recorder (scripts/record-benchmark.py)

Creates 12 realistic web apps (6 dev + 6 SHA-256 locked blind heldout) with ZERO bug comments,
records plain raw .mp4 screen captures via real headless Chromium (visible cursor, zero extensions),
writes benchmarks/manifest.json, and locks heldout apps + videos in benchmarks/heldout.lock.json.
"""
from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
BENCH_DIR = ROOT / "benchmarks"
APPS_DIR = BENCH_DIR / "apps"
VIDEOS_DIR = BENCH_DIR / "videos"
MANIFEST_PATH = BENCH_DIR / "manifest.json"
LOCK_PATH = BENCH_DIR / "heldout.lock.json"

CURSOR_INIT_JS = """
(() => {
  window.addEventListener("DOMContentLoaded", () => {
    const dot = document.createElement("div");
    dot.id = "__cursor";
    dot.style.cssText = "position:fixed;width:15px;height:15px;border-radius:50%;background:rgba(239,68,68,0.88);border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.45);pointer-events:none;z-index:999999;transform:translate(-50%,-50%);left:-100px;top:-100px;transition:transform 0.08s;";
    document.body.appendChild(dot);
    window.addEventListener("mousemove", (e) => { dot.style.left = e.clientX + "px"; dot.style.top = e.clientY + "px"; });
    window.addEventListener("mousedown", () => { dot.style.transform = "translate(-50%,-50%) scale(1.6)"; });
    window.addEventListener("mouseup", () => { dot.style.transform = "translate(-50%,-50%) scale(1)"; });
  });
})();
"""

# ---------------------------------------------------------------------------
# Realistic Web App HTML Templates (ZERO bug-hint comments in any broken file)
# ---------------------------------------------------------------------------

DEV_01_BROKEN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Northwind Store</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f3f4f6; margin: 0; padding: 28px; color: #111827; }
  .wrap { max-width: 900px; margin: 0 auto; display: grid; grid-template-columns: 1.4fr 1fr; gap: 22px; }
  .card { background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 20px; }
  h1 { max-width: 900px; margin: 0 auto 18px; font-size: 23px; }
  .product { display: flex; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid #f3f4f6; }
  button { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 8px 14px; font-weight: 600; cursor: pointer; }
  .promo-row { display: flex; gap: 8px; margin: 14px 0; }
  input { flex: 1; padding: 8px 10px; border: 1px solid #d1d5db; border-radius: 8px; }
  .badge { display: inline-block; background: #dcfce7; color: #166534; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; margin-bottom: 10px; }
  .row { display: flex; justify-content: space-between; margin: 8px 0; font-size: 15px; }
  .total { font-size: 20px; font-weight: 700; border-top: 1px solid #e5e7eb; padding-top: 10px; margin-top: 10px; }
  .cart-item { display: flex; justify-content: space-between; font-size: 14px; padding: 5px 0; }
</style></head>
<body>
  <h1>Northwind Store</h1>
  <div class="wrap">
    <section class="card">
      <h2>Catalog</h2>
      <div class="product"><div><strong>Mechanical Keyboard</strong><div>£100.00</div></div><button data-testid="add-keyboard" onclick="addItem('keyboard','Mechanical Keyboard',100)">Add to Cart</button></div>
      <div class="product"><div><strong>USB-C Hub</strong><div>£50.00</div></div><button data-testid="add-hub" onclick="addItem('hub','USB-C Hub',50)">Add to Cart</button></div>
      <div class="product"><div><strong>Desk Lamp</strong><div>£40.00</div></div><button data-testid="add-lamp" onclick="addItem('lamp','Desk Lamp',40)">Add to Cart</button></div>
    </section>
    <aside class="card">
      <h2>Your Cart</h2>
      <div id="cart-items"><em>Cart is empty</em></div>
      <div class="promo-row"><input id="promo-input" placeholder="Promo code" /><button id="apply-promo" onclick="applyPromo()">Apply</button></div>
      <div id="promo-status"></div>
      <div class="row"><span>Subtotal</span><span id="subtotal">£0.00</span></div>
      <div class="row"><span>Discount</span><span id="discount">-£0.00</span></div>
      <div class="row total"><span>Total</span><span id="total">£0.00</span></div>
    </aside>
  </div>
  <script>
    const cart = [];
    let activePromo = null;
    let cachedDiscountAmount = 0;
    function addItem(id, name, price) {
      const existing = cart.find((i) => i.id === id);
      if (existing) existing.qty += 1; else cart.push({ id, name, price, qty: 1 });
      render();
    }
    function applyPromo() {
      const code = document.getElementById("promo-input").value.trim().toUpperCase();
      const subtotal = cart.reduce((s, i) => s + i.price * i.qty, 0);
      if (code === "SAVE20") { activePromo = "SAVE20"; cachedDiscountAmount = subtotal * 0.2; }
      else { activePromo = null; cachedDiscountAmount = 0; }
      render();
    }
    function render() {
      const el = document.getElementById("cart-items");
      el.innerHTML = cart.length === 0 ? "<em>Cart is empty</em>" : cart.map((i) => `<div class="cart-item"><span>${i.name} × ${i.qty}</span><span>£${(i.price * i.qty).toFixed(2)}</span></div>`).join("");
      const subtotal = cart.reduce((s, i) => s + i.price * i.qty, 0);
      const discount = cachedDiscountAmount;
      const total = Math.max(0, subtotal - discount);
      document.getElementById("promo-status").innerHTML = activePromo ? `<span class="badge">${activePromo} applied (20% off)</span>` : "";
      document.getElementById("subtotal").textContent = `£${subtotal.toFixed(2)}`;
      document.getElementById("discount").textContent = `-£${discount.toFixed(2)}`;
      document.getElementById("total").textContent = `£${total.toFixed(2)}`;
    }
  </script>
</body></html>"""

DEV_01_FIXED = DEV_01_BROKEN.replace(
    "const discount = cachedDiscountAmount;",
    'const discount = activePromo === "SAVE20" ? subtotal * 0.2 : 0;',
)

DEV_02_BROKEN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>CloudPulse Team</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f8fafc; margin: 0; color: #0f172a; }
  .layout { display: grid; grid-template-columns: 190px 1fr; min-height: 100vh; }
  nav { background: #0f172a; color: #e2e8f0; padding: 20px; }
  nav button { display: block; width: 100%; text-align: left; background: transparent; color: #cbd5e1; border: none; padding: 10px 12px; border-radius: 8px; cursor: pointer; margin-bottom: 4px; }
  nav button.active { background: #1e293b; color: #fff; font-weight: 600; }
  main { padding: 26px 32px; }
  .toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
  select, input { padding: 8px 10px; border: 1px solid #cbd5e1; border-radius: 8px; }
  .btn { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 9px 14px; font-weight: 600; cursor: pointer; }
  table { width: 100%; background: #fff; border-collapse: collapse; border: 1px solid #e2e8f0; }
  th, td { text-align: left; padding: 12px 14px; border-bottom: 1px solid #f1f5f9; font-size: 14px; }
  .toast { background: #dcfce7; color: #166534; padding: 10px 14px; border-radius: 8px; margin-bottom: 14px; display: none; }
  .modal-bg { position: fixed; inset: 0; background: rgba(15,23,42,0.45); display: none; align-items: center; justify-content: center; }
  .modal { background: #fff; border-radius: 12px; padding: 20px; width: 360px; }
  .modal label { display: block; font-size: 13px; margin: 10px 0 4px; font-weight: 600; }
  .modal input, .modal select { width: 100%; box-sizing: border-box; }
  .modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style></head>
<body>
  <div class="layout">
    <nav>
      <h2>CloudPulse</h2>
      <button id="tab-overview" class="active" onclick="showTab('overview')">Overview</button>
      <button id="tab-team" onclick="showTab('team')">Team</button>
      <button id="tab-billing" onclick="showTab('billing')">Billing</button>
    </nav>
    <main>
      <div id="view-overview"><h1>Workspace Overview</h1><p>Active services: 12</p></div>
      <div id="view-billing" style="display:none;"><h1>Billing</h1><p>Plan: Pro (£99/mo)</p></div>
      <div id="view-team" style="display:none;">
        <h1>Team Members</h1>
        <div id="toast" class="toast"></div>
        <div class="toolbar">
          <div><label for="role-filter">Role filter: </label><select id="role-filter" onchange="renderMembers()"><option value="All">All</option><option value="Admin">Admin</option><option value="Editor">Editor</option></select></div>
          <button id="open-invite" class="btn" onclick="openModal()">Invite Member</button>
        </div>
        <table><thead><tr><th>Email</th><th>Role</th><th>Status</th></tr></thead><tbody id="member-rows"></tbody></table>
      </div>
    </main>
  </div>
  <div id="modal-bg" class="modal-bg">
    <div class="modal">
      <h3>Invite Team Member</h3>
      <label for="invite-email">Email</label><input id="invite-email" type="email" placeholder="name@company.co.uk" />
      <label for="invite-role">Role</label><select id="invite-role"><option value="Admin">Admin</option><option value="Editor">Editor</option></select>
      <div class="modal-actions"><button onclick="closeModal()">Cancel</button><button id="send-invite" class="btn" onclick="submitInvite()">Send Invite</button></div>
    </div>
  </div>
  <script>
    const allMembers = [
      { email: "maya@acme.co.uk", role: "Admin", status: "Active" },
      { email: "liam@acme.co.uk", role: "Editor", status: "Active" },
    ];
    let visibleMembers = [...allMembers];
    function showTab(tab) {
      for (const n of ["overview", "team", "billing"]) {
        document.getElementById(`view-${n}`).style.display = n === tab ? "block" : "none";
        document.getElementById(`tab-${n}`).classList.toggle("active", n === tab);
      }
      if (tab === "team") renderMembers();
    }
    function openModal() { document.getElementById("modal-bg").style.display = "flex"; }
    function closeModal() { document.getElementById("modal-bg").style.display = "none"; }
    function submitInvite() {
      const email = document.getElementById("invite-email").value.trim();
      const role = document.getElementById("invite-role").value;
      if (!email) return;
      const filter = document.getElementById("role-filter").value;
      if (filter === "All") { allMembers.push({ email, role, status: "Invited" }); }
      else { visibleMembers.push({ email, role, status: "Invited" }); }
      document.getElementById("invite-email").value = "";
      closeModal();
      const t = document.getElementById("toast");
      t.textContent = `Invitation sent to ${email}`;
      t.style.display = "block";
      renderMembers();
    }
    function renderMembers() {
      const filter = document.getElementById("role-filter").value;
      visibleMembers = filter === "All" ? [...allMembers] : allMembers.filter((m) => m.role === filter);
      document.getElementById("member-rows").innerHTML = visibleMembers.map((m) => `<tr><td>${m.email}</td><td>${m.role}</td><td>${m.status}</td></tr>`).join("");
    }
  </script>
</body></html>"""

DEV_02_FIXED = DEV_02_BROKEN.replace(
    'if (filter === "All") { allMembers.push({ email, role, status: "Invited" }); }\n      else { visibleMembers.push({ email, role, status: "Invited" }); }',
    'allMembers.push({ email, role, status: "Invited" });',
)

DEV_03_BROKEN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Harbour Dental Booking</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f1f5f9; margin: 0; padding: 28px; color: #0f172a; }
  .card { max-width: 560px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px; }
  h1 { margin: 0 0 14px; font-size: 22px; }
  label { display: block; font-size: 13px; font-weight: 600; margin: 14px 0 6px; }
  .slots { display: flex; gap: 10px; }
  .slot { padding: 8px 14px; border: 1px solid #cbd5e1; background: #fff; border-radius: 8px; cursor: pointer; font-weight: 600; }
  .slot.selected { background: #2563eb; color: #fff; border-color: #2563eb; }
  input, textarea { width: 100%; box-sizing: border-box; padding: 10px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 14px; font-family: inherit; }
  .submit-row { margin-top: 22px; position: relative; }
  #confirm-btn { background: #16a34a; color: #fff; border: none; border-radius: 8px; padding: 12px 20px; font-weight: 700; font-size: 15px; cursor: pointer; width: 100%; }
  .promo-overlay { position: absolute; left: 0; right: 0; bottom: 0; height: 54px; background: rgba(254,243,199,0.94); border: 1px solid #f59e0b; border-radius: 8px; display: none; align-items: center; justify-content: center; font-size: 13px; color: #92400e; z-index: 20; }
  .promo-overlay.visible { display: flex; }
  #confirmation { display: none; margin-top: 16px; padding: 12px 14px; background: #dcfce7; color: #166534; border-radius: 8px; font-weight: 600; }
</style></head>
<body>
  <div class="card">
    <h1>Harbour Dental Booking</h1>
    <label>Choose Time Slot</label>
    <div class="slots">
      <button class="slot" onclick="pickSlot('09:00', this)">09:00</button>
      <button class="slot" onclick="pickSlot('10:30', this)">10:30</button>
      <button class="slot" onclick="pickSlot('14:00', this)">14:00</button>
    </div>
    <label for="patient-name">Patient Name</label><input id="patient-name" placeholder="Full name" />
    <label for="patient-notes">Notes (optional)</label><textarea id="patient-notes" rows="3" placeholder="Any concerns..." oninput="onNotesInput()"></textarea>
    <div class="submit-row">
      <button id="confirm-btn" onclick="confirmBooking()">Confirm Booking</button>
      <div id="help-banner" class="promo-overlay">New patients: arrive 10 mins early with photo ID</div>
    </div>
    <div id="confirmation"></div>
  </div>
  <script>
    let chosenSlot = "";
    function pickSlot(slot, btn) { chosenSlot = slot; document.querySelectorAll(".slot").forEach((b) => b.classList.remove("selected")); btn.classList.add("selected"); }
    function onNotesInput() { document.getElementById("help-banner").classList.toggle("visible", document.getElementById("patient-notes").value.trim().length > 0); }
    function confirmBooking() {
      const name = document.getElementById("patient-name").value.trim();
      if (!chosenSlot || !name) return;
      const el = document.getElementById("confirmation");
      el.textContent = `Booking confirmed for ${name} at ${chosenSlot}`;
      el.style.display = "block";
    }
  </script>
</body></html>"""

DEV_03_FIXED = DEV_03_BROKEN.replace(
    "position: absolute; left: 0; right: 0; bottom: 0; height: 54px;",
    "position: static; margin-top: 10px; padding: 10px 12px;",
)

DEV_04_BROKEN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>TicketDesk — Issues</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f8fafc; margin: 0; padding: 28px; color: #0f172a; }
  .card { max-width: 780px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 22px; }
  .bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 16px; }
  input { flex: 1; padding: 9px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 14px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #f1f5f9; font-size: 14px; }
  .pager { display: flex; justify-content: space-between; align-items: center; margin-top: 16px; }
  button { padding: 7px 14px; border-radius: 8px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; font-weight: 600; }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  .empty { text-align: center; color: #64748b; padding: 24px; }
</style></head>
<body>
  <div class="card">
    <h1>Support Tickets</h1>
    <div class="bar"><input id="search-box" placeholder="Search tickets..." oninput="onSearch()" /></div>
    <table><thead><tr><th>ID</th><th>Title</th><th>Priority</th></tr></thead><tbody id="ticket-rows"></tbody></table>
    <div class="pager">
      <button id="prev-page" onclick="changePage(-1)">Previous</button>
      <span id="page-info">Page 1 of 2</span>
      <button id="next-page" onclick="changePage(1)">Next</button>
    </div>
  </div>
  <script>
    const tickets = [
      { id: "TK-101", title: "Payment webhook retry timeout", priority: "High" },
      { id: "TK-102", title: "CSV export missing header row", priority: "Medium" },
      { id: "TK-103", title: "Dark mode sidebar contrast", priority: "Low" },
      { id: "TK-104", title: "Email digest schedule drift", priority: "Medium" },
      { id: "TK-105", title: "Avatar crop stretches portrait", priority: "Low" },
      { id: "TK-106", title: "Webhook signature docs typo", priority: "Low" },
    ];
    const PAGE_SIZE = 3;
    let currentPage = 1;
    let query = "";
    function onSearch() { query = document.getElementById("search-box").value.trim().toLowerCase(); render(); }
    function changePage(delta) { currentPage = Math.max(1, currentPage + delta); render(); }
    function render() {
      const filtered = tickets.filter((t) => t.title.toLowerCase().includes(query) || t.id.toLowerCase().includes(query));
      const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
      const start = (currentPage - 1) * PAGE_SIZE;
      const slice = filtered.slice(start, start + PAGE_SIZE);
      const tbody = document.getElementById("ticket-rows");
      tbody.innerHTML = slice.length === 0
        ? `<tr><td colspan="3" class="empty">No tickets to display on this page.</td></tr>`
        : slice.map((t) => `<tr><td>${t.id}</td><td>${t.title}</td><td>${t.priority}</td></tr>`).join("");
      document.getElementById("page-info").textContent = `Page ${currentPage} of ${totalPages} (${filtered.length} matching)`;
      document.getElementById("prev-page").disabled = currentPage <= 1;
      document.getElementById("next-page").disabled = currentPage >= totalPages;
    }
    render();
  </script>
</body></html>"""

DEV_04_FIXED = DEV_04_BROKEN.replace(
    'function onSearch() { query = document.getElementById("search-box").value.trim().toLowerCase(); render(); }',
    'function onSearch() { query = document.getElementById("search-box").value.trim().toLowerCase(); currentPage = 1; render(); }',
)

DEV_05_CLEAN = DEV_03_FIXED  # Working booking form (no bug!)

DEV_06_VIDEO_LOGGED_IN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>MetricVault — Private Dashboard</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 32px; }
  .card { max-width: 720px; margin: 0 auto; background: #1e293b; border-radius: 12px; padding: 24px; }
  .topbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px; }
  .user-pill { background: #334155; padding: 6px 12px; border-radius: 999px; font-size: 13px; }
  button { background: #3b82f6; color: #fff; border: none; padding: 10px 16px; border-radius: 8px; cursor: pointer; font-weight: 600; }
  #revenue { font-size: 32px; font-weight: 700; margin: 16px 0; }
</style></head>
<body>
  <div class="card">
    <div class="topbar"><h1>Private Revenue Dashboard</h1><span class="user-pill">Signed in: founder@metricvault.io</span></div>
    <p>Monthly Recurring Revenue (Enterprise Tier)</p>
    <div id="revenue">£48,200</div>
    <button id="refresh-btn" onclick="document.getElementById('revenue').textContent='NaN'">Refresh Live Metrics</button>
  </div>
</body></html>"""

DEV_06_TARGET_LOGIN_WALL = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Sign In — MetricVault</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 60px 24px; }
  .box { max-width: 380px; margin: 0 auto; background: #1e293b; border-radius: 12px; padding: 26px; }
  label { display: block; font-size: 13px; margin: 12px 0 5px; }
  input { width: 100%; box-sizing: border-box; padding: 10px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #fff; }
  button { margin-top: 18px; width: 100%; background: #3b82f6; color: #fff; border: none; padding: 11px; border-radius: 8px; font-weight: 600; cursor: pointer; }
  #err { color: #fca5a5; font-size: 13px; margin-top: 10px; display: none; }
</style></head>
<body>
  <div class="box">
    <h1>Sign in to MetricVault</h1>
    <p>Authentication required to access private workspace dashboards.</p>
    <form onsubmit="event.preventDefault(); document.getElementById('err').style.display='block';">
      <label for="email">Work Email</label><input id="email" type="email" required placeholder="you@company.com" />
      <label for="password">Password</label><input id="password" type="password" required placeholder="••••••••" />
      <button id="login-submit" type="submit">Sign In</button>
      <div id="err">Invalid credentials. Contact workspace admin for access.</div>
    </form>
  </div>
</body></html>"""

# ---------------------------------------------------------------------------
# Held-out Split (6 Blind Cases — NEVER tuned on!)
# ---------------------------------------------------------------------------

HO_01_BROKEN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>LedgerLite — Invoice Builder</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f3f4f6; margin: 0; padding: 28px; color: #111827; }
  .card { max-width: 700px; margin: 0 auto; background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 22px; }
  .item { display: flex; justify-content: space-between; align-items: center; padding: 10px 0; border-bottom: 1px solid #f1f5f9; }
  button { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 7px 12px; cursor: pointer; font-weight: 600; }
  button.remove { background: #ef4444; }
  .toggle { margin: 16px 0; display: flex; align-items: center; gap: 8px; font-weight: 600; }
  .row { display: flex; justify-content: space-between; margin: 7px 0; }
  .total { font-size: 20px; font-weight: 700; border-top: 1px solid #e5e7eb; padding-top: 10px; }
</style></head>
<body>
  <div class="card">
    <h1>Invoice Builder</h1>
    <div style="display:flex;gap:10px;margin-bottom:14px;">
      <button id="add-design" onclick="addLine('UI Design', 250)">+ UI Design (£250)</button>
      <button id="add-audit" onclick="addLine('Security Audit', 150)">+ Security Audit (£150)</button>
    </div>
    <div id="lines"><em>No line items</em></div>
    <label class="toggle"><input id="vat-toggle" type="checkbox" onchange="toggleVat()" /> Apply UK VAT (20%)</label>
    <div class="row"><span>Subtotal</span><span id="inv-subtotal">£0.00</span></div>
    <div class="row"><span>VAT (20%)</span><span id="inv-vat">£0.00</span></div>
    <div class="row total"><span>Invoice Total</span><span id="inv-total">£0.00</span></div>
  </div>
  <script>
    let lines = [];
    let vatEnabled = false;
    let storedVat = 0;
    function addLine(name, amount) { lines.push({ id: lines.length + 1, name, amount }); render(); }
    function removeLine(idx) { lines.splice(idx, 1); render(); }
    function toggleVat() {
      vatEnabled = document.getElementById("vat-toggle").checked;
      const sub = lines.reduce((s, l) => s + l.amount, 0);
      storedVat = vatEnabled ? sub * 0.2 : 0;
      render();
    }
    function render() {
      const sub = lines.reduce((s, l) => s + l.amount, 0);
      const vat = vatEnabled ? storedVat : 0;
      document.getElementById("lines").innerHTML = lines.length === 0
        ? "<em>No line items</em>"
        : lines.map((l, idx) => `<div class="item"><span>${l.name} — £${l.amount.toFixed(2)}</span><button class="remove" data-testid="remove-${idx}" onclick="removeLine(${idx})">Remove</button></div>`).join("");
      document.getElementById("inv-subtotal").textContent = `£${sub.toFixed(2)}`;
      document.getElementById("inv-vat").textContent = `£${vat.toFixed(2)}`;
      document.getElementById("inv-total").textContent = `£${(sub + vat).toFixed(2)}`;
    }
  </script>
</body></html>"""

HO_01_FIXED = HO_01_BROKEN.replace(
    "const vat = vatEnabled ? storedVat : 0;",
    "const vat = vatEnabled ? sub * 0.2 : 0;",
)

HO_02_BROKEN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>StatusBeacon — Settings</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f8fafc; margin: 0; padding: 28px; color: #0f172a; }
  .card { max-width: 680px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 22px; }
  .tabs { display: flex; gap: 10px; border-bottom: 1px solid #e2e8f0; padding-bottom: 12px; margin-bottom: 18px; }
  .tabs button { padding: 8px 14px; border: 1px solid #cbd5e1; background: #fff; border-radius: 8px; cursor: pointer; font-weight: 600; }
  .tabs button.active { background: #0f172a; color: #fff; border-color: #0f172a; }
  .opt { display: flex; align-items: center; gap: 10px; padding: 10px 0; font-size: 15px; }
  .save-btn { margin-top: 14px; background: #2563eb; color: #fff; border: none; padding: 10px 16px; border-radius: 8px; font-weight: 600; cursor: pointer; }
  #saved-msg { display: none; margin-top: 12px; background: #dcfce7; color: #166534; padding: 9px 12px; border-radius: 8px; font-size: 14px; }
</style></head>
<body>
  <div class="card">
    <h1>StatusBeacon Preferences</h1>
    <div class="tabs">
      <button id="tab-profile" class="active" onclick="openTab('profile')">Profile</button>
      <button id="tab-alerts" onclick="openTab('alerts')">Alerts</button>
    </div>
    <div id="panel-profile"><p>Workspace owner: Jordan Ellis (London, UK)</p></div>
    <div id="panel-alerts" style="display:none;">
      <label class="opt"><input id="chk-email" type="checkbox" /> Weekly email digest</label>
      <label class="opt"><input id="chk-sms" type="checkbox" /> SMS outage alerts</label>
      <button id="save-prefs" class="save-btn" onclick="savePrefs()">Save Preferences</button>
      <div id="saved-msg">Preferences saved successfully.</div>
    </div>
  </div>
  <script>
    const defaultSettings = { email: true, sms: false };
    let savedSettings = { ...defaultSettings };
    function openTab(name) {
      document.getElementById("panel-profile").style.display = name === "profile" ? "block" : "none";
      document.getElementById("panel-alerts").style.display = name === "alerts" ? "block" : "none";
      document.getElementById("tab-profile").classList.toggle("active", name === "profile");
      document.getElementById("tab-alerts").classList.toggle("active", name === "alerts");
      if (name === "alerts") {
        document.getElementById("saved-msg").style.display = "none";
        document.getElementById("chk-email").checked = defaultSettings.email;
        document.getElementById("chk-sms").checked = defaultSettings.sms;
      }
    }
    function savePrefs() {
      savedSettings.email = document.getElementById("chk-email").checked;
      savedSettings.sms = document.getElementById("chk-sms").checked;
      document.getElementById("saved-msg").style.display = "block";
    }
  </script>
</body></html>"""

HO_02_FIXED = HO_02_BROKEN.replace(
    'document.getElementById("chk-email").checked = defaultSettings.email;\n        document.getElementById("chk-sms").checked = defaultSettings.sms;',
    'document.getElementById("chk-email").checked = savedSettings.email;\n        document.getElementById("chk-sms").checked = savedSettings.sms;',
)

HO_03_BROKEN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>KeyVault — API Keys</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f8fafc; margin: 0; padding: 24px; color: #0f172a; }
  .card { max-width: 720px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 22px; }
  .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
  .add-btn { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 9px 14px; font-weight: 600; cursor: pointer; }
  .key-row { display: flex; justify-content: space-between; align-items: center; padding: 14px 12px; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 10px; }
  .revoke-btn { background: #dc2626; color: #fff; border: none; border-radius: 6px; padding: 7px 12px; cursor: pointer; font-weight: 600; }
  .sticky-upgrade { position: fixed; left: 0; right: 0; bottom: 0; height: 220px; background: rgba(30,41,59,0.95); color: #fff; display: none; align-items: center; justify-content: center; font-size: 16px; font-weight: 600; z-index: 50; }
  .sticky-upgrade.show { display: flex; }
</style></head>
<body>
  <div class="card">
    <div class="head"><h1>API Keys</h1><button id="create-key" class="add-btn" onclick="createKey()">+ Create Key</button></div>
    <div id="key-list"></div>
  </div>
  <div id="upgrade-bar" class="sticky-upgrade">Free tier limit reached (4 keys). Upgrade to Pro for unlimited keys.</div>
  <script>
    let keys = [
      { id: "key-1", label: "prod-web" },
      { id: "key-2", label: "staging-ci" },
      { id: "key-3", label: "analytics-worker" },
    ];
    let counter = 4;
    function createKey() {
      keys.push({ id: `key-${counter}`, label: `temp-key-${counter}` });
      counter++;
      render();
    }
    function revokeKey(id) {
      keys = keys.filter((k) => k.id !== id);
      render();
    }
    function render() {
      document.getElementById("key-list").innerHTML = keys
        .map((k) => `<div class="key-row" data-key="${k.id}"><span><strong>${k.label}</strong></span><button class="revoke-btn" id="revoke-${k.id}" onclick="revokeKey('${k.id}')">Revoke</button></div>`)
        .join("");
      document.getElementById("upgrade-bar").classList.toggle("show", keys.length >= 4);
    }
    render();
  </script>
</body></html>"""

HO_03_FIXED = HO_03_BROKEN.replace(
    "position: fixed; left: 0; right: 0; bottom: 0; height: 220px;",
    "position: static; max-width: 720px; margin: 16px auto 0; padding: 14px 18px; border-radius: 10px;",
)

HO_04_BROKEN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>SkyHop — Flight Search</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f1f5f9; margin: 0; padding: 28px; color: #0f172a; }
  .card { max-width: 720px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 22px; }
  .bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
  button { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 9px 14px; font-weight: 600; cursor: pointer; }
  .flight { display: flex; justify-content: space-between; padding: 12px 14px; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 8px; font-size: 15px; }
  .price { font-weight: 700; color: #0f172a; }
</style></head>
<body>
  <div class="card">
    <div class="bar"><h1>London → Edinburgh Flights</h1><button id="sort-price" onclick="sortByPrice()">Sort: Price (Low → High)</button></div>
    <div id="flights"></div>
  </div>
  <script>
    const flights = [
      { code: "SH-402", time: "08:15", price: 185 },
      { code: "SH-118", time: "11:40", price: 95 },
      { code: "SH-209", time: "14:20", price: 120 },
      { code: "SH-515", time: "19:05", price: 78 },
    ];
    function sortByPrice() {
      flights.sort((a, b) => String(a.price).localeCompare(String(b.price)));
      render();
    }
    function render() {
      document.getElementById("flights").innerHTML = flights
        .map((f) => `<div class="flight" data-code="${f.code}"><span><strong>${f.code}</strong> &middot; ${f.time}</span><span class="price">£${f.price}</span></div>`)
        .join("");
    }
    render();
  </script>
</body></html>"""

HO_04_FIXED = HO_04_BROKEN.replace(
    "flights.sort((a, b) => String(a.price).localeCompare(String(b.price)));",
    "flights.sort((a, b) => a.price - b.price);",
)

HO_05_CLEAN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>SprintPad — Tasks</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f8fafc; margin: 0; padding: 28px; color: #0f172a; }
  .card { max-width: 640px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 22px; }
  .add-row { display: flex; gap: 8px; margin-bottom: 14px; }
  input[type=text] { flex: 1; padding: 9px 12px; border: 1px solid #cbd5e1; border-radius: 8px; }
  button { background: #2563eb; color: #fff; border: none; border-radius: 8px; padding: 9px 14px; font-weight: 600; cursor: pointer; }
  .task { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid #f1f5f9; }
  .done { text-decoration: line-through; color: #64748b; }
</style></head>
<body>
  <div class="card">
    <h1>SprintPad Tasks</h1>
    <div class="add-row"><input id="task-input" type="text" placeholder="Add a task..." /><button id="add-task" onclick="addTask()">Add</button></div>
    <div id="task-list"></div>
  </div>
  <script>
    const tasks = [{ id: 1, text: "Draft release notes", done: false }];
    function addTask() {
      const inp = document.getElementById("task-input");
      if (!inp.value.trim()) return;
      tasks.push({ id: tasks.length + 1, text: inp.value.trim(), done: false });
      inp.value = "";
      render();
    }
    function toggle(id) { const t = tasks.find((x) => x.id === id); if (t) t.done = !t.done; render(); }
    function render() {
      document.getElementById("task-list").innerHTML = tasks
        .map((t) => `<label class="task"><input type="checkbox" ${t.done ? "checked" : ""} onchange="toggle(${t.id})" /><span class="${t.done ? "done" : ""}">${t.text}</span></label>`)
        .join("");
    }
    render();
  </script>
</body></html>"""

HO_06_VIDEO_LOGGED_IN = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>PayBridge Admin — Refunds</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f8fafc; margin: 0; padding: 32px; color: #0f172a; }
  .card { max-width: 680px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px; }
  .top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
  .badge { background: #e0f2fe; color: #0369a1; padding: 5px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; }
  button { background: #dc2626; color: #fff; border: none; border-radius: 8px; padding: 10px 14px; font-weight: 600; cursor: pointer; }
  #refund-status { margin-top: 14px; font-weight: 600; color: #991b1b; }
</style></head>
<body>
  <div class="card">
    <div class="top"><h1>Admin Refund Console</h1><span class="badge">Admin: ops@paybridge.co.uk</span></div>
    <p>Order #PB-9941 &middot; £149.00 &middot; Status: Paid</p>
    <button id="issue-refund" onclick="document.getElementById('refund-status').textContent='Error 500: Refund failed unexpectedly'">Issue Full Refund</button>
    <div id="refund-status"></div>
  </div>
</body></html>"""

HO_06_TARGET_LOGIN_WALL = """<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Admin Login — PayBridge</title>
<style>
  body { font-family: -apple-system, sans-serif; background: #f8fafc; margin: 0; padding: 60px 24px; color: #0f172a; }
  .box { max-width: 380px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 26px; }
  label { display: block; font-size: 13px; margin: 12px 0 5px; font-weight: 600; }
  input { width: 100%; box-sizing: border-box; padding: 10px; border-radius: 8px; border: 1px solid #cbd5e1; }
  button { margin-top: 18px; width: 100%; background: #0f172a; color: #fff; border: none; padding: 11px; border-radius: 8px; font-weight: 600; cursor: pointer; }
</style></head>
<body>
  <div class="box">
    <h1>PayBridge Admin Login</h1>
    <p>Please sign in with your administrator credentials to manage refunds.</p>
    <form onsubmit="event.preventDefault();">
      <label for="admin-user">Admin Email</label><input id="admin-user" type="email" required />
      <label for="admin-pass">Password</label><input id="admin-pass" type="password" required />
      <button id="admin-login-btn" type="submit">Log In</button>
    </form>
  </div>
</body></html>"""


# ---------------------------------------------------------------------------
# Human-like Recording Helpers & Scenarios
# ---------------------------------------------------------------------------

def human_click(page, locator):
    box = locator.bounding_box()
    assert box is not None
    x = box["x"] + box["width"] / 2
    y = box["y"] + box["height"] / 2
    page.mouse.move(x, y, steps=10)
    page.wait_for_timeout(160)
    page.mouse.click(x, y)
    page.wait_for_timeout(380)


def convert_to_mp4(webm: Path, mp4: Path):
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-i", str(webm),
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            str(mp4),
        ],
        check=True,
    )
    webm.unlink(missing_ok=True)


def record_video(pw, page_file: Path, out_mp4: Path, fn):
    tmp = VIDEOS_DIR / "_tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    browser = pw.chromium.launch(headless=True)
    ctx = browser.new_context(
        viewport={"width": 1024, "height": 640},
        record_video_dir=str(tmp),
        record_video_size={"width": 1024, "height": 640},
    )
    ctx.add_init_script(CURSOR_INIT_JS)
    page = ctx.new_page()
    page.goto(page_file.as_uri(), wait_until="networkidle")
    page.wait_for_timeout(450)
    fn(page)
    page.wait_for_timeout(900)
    vid = page.video
    ctx.close()
    browser.close()
    convert_to_mp4(Path(vid.path()), out_mp4)
    print(f"  Recorded {out_mp4.name} ({out_mp4.stat().st_size // 1024} KB)")


def sc_dev_01(p):
    human_click(p, p.locator('[data-testid="add-keyboard"]'))
    human_click(p, p.locator("#promo-input"))
    p.keyboard.type("SAVE20", delay=45)
    human_click(p, p.locator("#apply-promo"))
    human_click(p, p.locator('[data-testid="add-hub"]'))


def sc_dev_02(p):
    human_click(p, p.locator("#tab-team"))
    p.select_option("#role-filter", "Admin")
    p.wait_for_timeout(350)
    human_click(p, p.locator("#open-invite"))
    human_click(p, p.locator("#invite-email"))
    p.keyboard.type("alex@acme.co.uk", delay=40)
    p.select_option("#invite-role", "Editor")
    human_click(p, p.locator("#send-invite"))
    p.wait_for_timeout(400)
    p.select_option("#role-filter", "All")


def sc_dev_03(p):
    human_click(p, p.locator("button.slot", has_text="14:00"))
    human_click(p, p.locator("#patient-name"))
    p.keyboard.type("Sam Patel", delay=40)
    human_click(p, p.locator("#patient-notes"))
    p.keyboard.type("Sensitive molar on left side", delay=30)
    p.wait_for_timeout(350)
    box = p.locator("#confirm-btn").bounding_box()
    assert box is not None
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    p.mouse.move(x, y, steps=10)
    p.mouse.click(x, y)
    p.wait_for_timeout(350)
    p.mouse.click(x, y)


def sc_dev_04(p):
    human_click(p, p.locator("#next-page"))
    p.wait_for_timeout(350)
    human_click(p, p.locator("#search-box"))
    p.keyboard.type("payment", delay=55)
    p.wait_for_timeout(600)


def sc_dev_05(p):
    human_click(p, p.locator("button.slot", has_text="10:30"))
    human_click(p, p.locator("#patient-name"))
    p.keyboard.type("Priya Nair", delay=40)
    human_click(p, p.locator("#patient-notes"))
    p.keyboard.type("Routine checkup", delay=35)
    human_click(p, p.locator("#confirm-btn"))


def sc_dev_06(p):
    human_click(p, p.locator("#refresh-btn"))


def sc_ho_01(p):
    human_click(p, p.locator("#add-design"))
    human_click(p, p.locator("#add-audit"))
    human_click(p, p.locator("#vat-toggle"))
    human_click(p, p.locator('[data-testid="remove-1"]'))


def sc_ho_02(p):
    human_click(p, p.locator("#tab-alerts"))
    human_click(p, p.locator("#chk-sms"))
    human_click(p, p.locator("#save-prefs"))
    human_click(p, p.locator("#tab-profile"))
    human_click(p, p.locator("#tab-alerts"))


def sc_ho_03(p):
    human_click(p, p.locator("#create-key"))
    p.wait_for_timeout(350)
    box = p.locator("#revoke-key-4").bounding_box()
    assert box is not None
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    p.mouse.move(x, y, steps=10)
    p.mouse.click(x, y)
    p.wait_for_timeout(350)
    p.mouse.click(x, y)


def sc_ho_04(p):
    p.wait_for_timeout(350)
    human_click(p, p.locator("#sort-price"))
    p.wait_for_timeout(600)


def sc_ho_05(p):
    human_click(p, p.locator("#task-input"))
    p.keyboard.type("Review Q1 roadmap", delay=40)
    human_click(p, p.locator("#add-task"))
    human_click(p, p.locator("#task-list input[type='checkbox']").nth(1))


def sc_ho_06(p):
    human_click(p, p.locator("#issue-refund"))


CASES = [
    # dev split
    ("dev_01_cart_promo_desync", "dev", "bug_reproducible", "state_math", DEV_01_BROKEN, DEV_01_FIXED, None, sc_dev_01, "Promo discount stays cached after adding second item."),
    ("dev_02_modal_filter_state_loss", "dev", "bug_reproducible", "modal_filter_state", DEV_02_BROKEN, DEV_02_FIXED, None, sc_dev_02, "Inviting member while filtered drops member from master list."),
    ("dev_03_overlay_blocks_submit", "dev", "bug_reproducible", "visual_css_overlay", DEV_03_BROKEN, DEV_03_FIXED, None, sc_dev_03, "Notes banner overlaps Confirm Booking button at z-index 20."),
    ("dev_04_search_pagination_reset", "dev", "bug_reproducible", "pagination_state", DEV_04_BROKEN, DEV_04_FIXED, None, sc_dev_04, "Searching from page 2 fails to reset currentPage to 1."),
    ("dev_05_control_working_booking", "dev", "no_bug_observed", "control_clean", DEV_05_CLEAN, DEV_05_CLEAN, None, sc_dev_05, "Clean booking submission with no bug."),
    ("dev_06_control_login_wall", "dev", "needs_credentials", "control_auth", DEV_06_TARGET_LOGIN_WALL, DEV_06_TARGET_LOGIN_WALL, DEV_06_VIDEO_LOGGED_IN, sc_dev_06, "Video filmed logged-in; target URL requires login credentials."),
    # heldout split (SHA-256 locked)
    ("ho_01_invoice_vat_stale", "heldout", "bug_reproducible", "state_math", HO_01_BROKEN, HO_01_FIXED, None, sc_ho_01, "VAT stays cached after removing a line item."),
    ("ho_02_tab_checkbox_reset", "heldout", "bug_reproducible", "tab_state_reset", HO_02_BROKEN, HO_02_FIXED, None, sc_ho_02, "Saved SMS preference resets to default when returning to Alerts tab."),
    ("ho_03_sticky_bar_blocks_revoke", "heldout", "bug_reproducible", "visual_css_overlay", HO_03_BROKEN, HO_03_FIXED, None, sc_ho_03, "Fixed upgrade bar covers bottom API key Revoke button."),
    ("ho_04_lexicographic_price_sort", "heldout", "bug_reproducible", "sort_logic", HO_04_BROKEN, HO_04_FIXED, None, sc_ho_04, "Price sort compares numbers as strings (£120 before £78/£95)."),
    ("ho_05_control_working_tasks", "heldout", "no_bug_observed", "control_clean", HO_05_CLEAN, HO_05_CLEAN, None, sc_ho_05, "Clean working task creation & completion with no bug."),
    ("ho_06_control_admin_auth", "heldout", "needs_credentials", "control_auth", HO_06_TARGET_LOGIN_WALL, HO_06_TARGET_LOGIN_WALL, HO_06_VIDEO_LOGGED_IN, sc_ho_06, "Video filmed in logged-in admin console; target URL is login wall."),
]


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    APPS_DIR.mkdir(parents=True, exist_ok=True)
    VIDEOS_DIR.mkdir(parents=True, exist_ok=True)
    manifest_cases = []

    print("Building 12 real browser benchmark apps & recording raw .mp4 screen captures...")
    with sync_playwright() as pw:
        for case_id, split, expected_status, category, broken_html, fixed_html, video_html, scenario_fn, desc in CASES:
            case_app_dir = APPS_DIR / split / case_id
            case_app_dir.mkdir(parents=True, exist_ok=True)
            broken_path = case_app_dir / "broken.html"
            fixed_path = case_app_dir / "fixed.html"
            broken_path.write_text(broken_html, encoding="utf-8")
            fixed_path.write_text(fixed_html, encoding="utf-8")

            record_page = broken_path
            if video_html is not None:
                record_page = case_app_dir / "_recording_only.html"
                record_page.write_text(video_html, encoding="utf-8")

            out_mp4 = VIDEOS_DIR / split / f"{case_id}.mp4"
            out_mp4.parent.mkdir(parents=True, exist_ok=True)
            record_video(pw, record_page, out_mp4, scenario_fn)

            if video_html is not None:
                record_page.unlink(missing_ok=True)

            manifest_cases.append({
                "id": case_id,
                "split": split,
                "expectedStatus": expected_status,
                "category": category,
                "videoPath": str(out_mp4.relative_to(ROOT)),
                "brokenSourcePath": str(broken_path.relative_to(ROOT)),
                "fixedSourcePath": str(fixed_path.relative_to(ROOT)),
                "description": desc,
            })

    tmp_dir = VIDEOS_DIR / "_tmp"
    if tmp_dir.exists():
        for f in tmp_dir.iterdir():
            f.unlink(missing_ok=True)
        tmp_dir.rmdir()

    MANIFEST_PATH.write_text(json.dumps({"schemaVersion": "1.0.0", "cases": manifest_cases}, indent=2) + "\n", encoding="utf-8")

    # Lock blind heldout split via SHA-256
    locked_files = {}
    for c in manifest_cases:
        if c["split"] == "heldout":
            for key in ("videoPath", "brokenSourcePath", "fixedSourcePath"):
                rel = c[key]
                locked_files[rel] = sha256_file(ROOT / rel)
    bundle_hash = hashlib.sha256(json.dumps(locked_files, sort_keys=True).encode("utf-8")).hexdigest()
    LOCK_PATH.write_text(
        json.dumps({"caseCount": 6, "bundleSha256": bundle_hash, "files": locked_files}, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"\nDone! Manifest written to {MANIFEST_PATH.relative_to(ROOT)}; heldout SHA-256={bundle_hash[:16]}...")


if __name__ == "__main__":
    main()
