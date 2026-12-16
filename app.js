// App start-up: sign-in → (change password) → Warehouse Code → main screens.
import { sb, state, loginEmail, esc, $, $$, toast, errText, ROLES, isAdmin, canSeeAudit, canEdit, dialog, when } from "./lib.js";
import * as dashboard from "./page-dashboard.js";
import * as items from "./page-items.js";
import * as requests from "./page-requests.js";
import * as warehouses from "./page-warehouses.js";
import * as users from "./page-users.js";
import * as audit from "./page-audit.js";
import * as stock from "./page-stock.js";
import * as rs from "./page-rs.js";
import * as po from "./page-po.js";
import * as receiving from "./page-receiving.js";
import * as opening from "./page-opening.js";
import * as numbering from "./page-numbering.js";
import * as projects from "./page-projects.js";
import * as master from "./page-master.js";
import * as issue from "./page-issue.js";
import * as sitercv from "./page-sitercv.js";
import * as disc from "./page-disc.js";
import * as lp from "./page-lp.js";
import * as settingsPage from "./page-settings.js";
import * as reports from "./page-reports.js";
import * as adjustments from "./page-adjustments.js";
import * as dailycount from "./page-dailycount.js";
import * as special from "./page-special.js";
import * as archive from "./page-archive.js";

const LOGO = "logo.png";
const WH_KEY = "bbims-last-warehouse";
const ACT_KEY = "bbims-last-activity";
const IDLE_MS = 30 * 60 * 1000; // signed out after 30 minutes without activity
const app = $("#app");

// Every screen. `show` decides who sees each one.
const PAGES = [
  { id: "dashboard", label: "Dashboard", mod: dashboard, show: () => true },
  { id: "po", label: "Purchase Orders (PO)", mod: po, show: () => true },
  { id: "receiving", label: "Receiving (RR)", mod: receiving, show: () => true },
  { id: "special", label: "Special PO", mod: special, show: () => true },
  { id: "sitercv", label: "Receive from Central", mod: sitercv, show: () => true },
  { id: "lp", label: "Local purchase", mod: lp, show: () => true },
  { id: "discrepancies", label: "Receiving discrepancies", mod: disc, show: () => true },
  { id: "rs", label: "Requisition Slips (RS)", mod: rs, show: () => true },
  { id: "issue", label: "Issuing (WS / MDR / TS)", mod: issue, show: () => true },
  { id: "adjustments", label: "Adjustments", mod: adjustments, show: () => true },
  { id: "dailycount", label: "Daily count", mod: dailycount, show: () => true },
  { id: "stock", label: "Stock on Hand", mod: stock, show: () => true },
  { id: "reports", label: "Reports", mod: reports, show: () => true },
  { id: "items", label: "Item list", mod: items, show: () => true },
  { id: "master", label: "Master list", mod: master, show: () => state.profile?.role !== "warehouseman" },
  { id: "requests", label: "Item requests", mod: requests, show: () => canEdit() || isAdmin() },
  { id: "projects", label: "Projects", mod: projects, show: isAdmin },
  { id: "warehouses", label: "Warehouses", mod: warehouses, show: isAdmin },
  { id: "users", label: "Users", mod: users, show: isAdmin },
  { id: "audit", label: "Audit Log", mod: audit, show: canSeeAudit },
  { id: "settings", label: "Company & reports", mod: settingsPage, show: isAdmin },
  { id: "numbering", label: "Numbering", mod: numbering, show: isAdmin },
  { id: "opening", label: "Opening balances", mod: opening, show: isAdmin },
  { id: "archive", label: "Archive", mod: archive, show: () => true },
];
const byId = (id) => PAGES.find((x) => x.id === id);
// Initial Setup: one sidebar entry; its screens share a tab strip.
const SETUP = ["settings", "numbering", "opening"];

// Sidebar layout (groups, menus with sub-items, plain links).
const NAV = [
  { id: "dashboard", icon: "dashboard" },
  { group: "Transactions" },
  { menu: "receiving", label: "Receiving", icon: "truck", items: ["po", "receiving", "special", "sitercv", "lp", "discrepancies"] },
  { menu: "production", label: "Production Use", icon: "drop", items: ["rs", "issue"] },
  { menu: "stockctl", label: "Stock Control", icon: "clip", items: ["adjustments", "dailycount"] },
  { group: "Records" },
  { id: "stock", icon: "box" },
  { id: "reports", icon: "chart" },
  { menu: "master", label: "Master Data", icon: "db", items: ["items", "master", "requests", "projects", "warehouses"] },
  { id: "archive", label: "Archive", icon: "archive", only: () => !isAdmin() },
  { group: "Admin" },
  { id: "users", icon: "users" },
  { id: "audit", icon: "history" },
  { id: "settings", label: "Initial Setup", icon: "gear", also: SETUP },
  { id: "archive", label: "Archive Old Data", icon: "archive", only: isAdmin },
];
const ICONS = {
  dashboard: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  truck: '<path d="M2.5 6.5h11v9h-11z"/><path d="M13.5 9.5h4l3 3v3h-7"/><circle cx="6.5" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
  drop: '<path d="M12 3.2s6 6.4 6 10.8a6 6 0 01-12 0c0-4.4 6-10.8 6-10.8z"/>',
  clip: '<rect x="5" y="4.5" width="14" height="16.5" rx="2"/><path d="M9 4.5V3h6v1.5"/><path d="M9 13l2 2 4-4"/>',
  box: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  chart: '<path d="M4 4v16h16"/><path d="M8.5 16v-4M12.5 16V8M16.5 16v-6"/>',
  db: '<ellipse cx="12" cy="5.5" rx="7" ry="2.5"/><path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13"/><path d="M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 010 6.8M18 14.7c2 .7 3.2 2.5 3.5 5.3"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 102.6-6.1"/><path d="M3.5 4v4h4"/><path d="M12 7.5V12l3 2"/>',
  gear: '<path d="M12.22 2h-.44a2 2 0 00-2 2v.18a2 2 0 01-1 1.73l-.43.25a2 2 0 01-2 0l-.15-.08a2 2 0 00-2.73.73l-.22.38a2 2 0 00.73 2.73l.15.1a2 2 0 011 1.72v.51a2 2 0 01-1 1.74l-.15.09a2 2 0 00-.73 2.73l.22.38a2 2 0 002.73.73l.15-.08a2 2 0 012 0l.43.25a2 2 0 011 1.73V20a2 2 0 002 2h.44a2 2 0 002-2v-.18a2 2 0 011-1.73l.43-.25a2 2 0 012 0l.15.08a2 2 0 002.73-.73l.22-.39a2 2 0 00-.73-2.73l-.15-.08a2 2 0 01-1-1.74v-.5a2 2 0 011-1.74l.15-.09a2 2 0 00.73-2.73l-.22-.38a2 2 0 00-2.73-.73l-.15.08a2 2 0 01-2 0l-.43-.25a2 2 0 01-1-1.73V4a2 2 0 00-2-2z"/><circle cx="12" cy="12" r="3"/>',
  archive: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
  key: '<circle cx="7.5" cy="15.5" r="3.5"/><path d="M10 13l8.5-8.5M15.5 7.5l2 2M13.5 9.5l2 2"/>',
  out: '<path d="M10 4H5v16h5"/><path d="M15 8l4 4-4 4M19 12H9.5"/>',
};
const ico = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true" class="ico">${ICONS[n]}</svg>`;
const MENU_KEY = "bbims-open-menus";
const openMenus = () => { try { return JSON.parse(localStorage.getItem(MENU_KEY) || "[]"); } catch (e) { return []; } };


// Dark / light mode button (top bar, and the screens before the app, as in the CW app). The choice is kept on the device.
function themeButton(tb) {
  if (!tb) return;
  const draw = () => { tb.textContent = document.documentElement.dataset.theme === "dark" ? "Light mode" : "Dark mode"; };
  tb.onclick = () => {
    const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem("bb-theme", t); } catch (e) {}
    draw();
  };
  draw();
}
// Called after each screen before the app is drawn: puts the theme button in its corner.
function centerTheme() {
  const c = $("main.center");
  if (!c || c.querySelector("#themeBtn")) return;
  c.insertAdjacentHTML("afterbegin", `<button class="btn btn-sm" id="themeBtn" type="button"></button>`);
  themeButton($("#themeBtn", c));
}

// ---------------------------------------------------------------- screens before the app
function signInScreen(msg = "") {
  app.innerHTML = `<main class="center"><section class="card">
    <img class="logo" src="${LOGO}" alt="Big Ben">
    <h1>Inventory Management System</h1>
    <p class="sub">Sign in with your username and password</p>
    <form id="fSignIn" autocomplete="on">
      <label>Username<input name="u" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label>Password<input name="p" type="password" autocomplete="current-password" required></label>
      ${msg ? `<p class="note note-bad">${esc(msg)}</p>` : ""}
      <button class="btn btn-primary">Sign in</button>
    </form></section></main>`; centerTheme();
  const f = $("#fSignIn");
  f.u.focus();
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = f.querySelector("button");
    btn.disabled = true; btn.textContent = "Signing in…";
    const { error } = await sb.auth.signInWithPassword({ email: loginEmail(f.u.value), password: f.p.value });
    if (error) return signInScreen(errText(error));
    touch(true);
    start();
  });
}

function changePasswordScreen() {
  app.innerHTML = `<main class="center"><section class="card">
    <img class="logo" src="${LOGO}" alt="Big Ben">
    <h1>Choose your own password</h1>
    <p class="sub">Hi ${esc(state.profile.full_name)}. You signed in with a temporary password. Pick a new one that only you know.</p>
    <form id="fPw">
      <label>New password<input name="a" type="password" minlength="8" autocomplete="new-password" required></label>
      <label>Type it again<input name="b" type="password" minlength="8" autocomplete="new-password" required></label>
      <p class="muted" style="margin:0;font-size:13px">At least 8 characters.</p>
      <p class="note note-bad hidden" id="pwErr"></p>
      <button class="btn btn-primary">Save password</button>
    </form>
    <button class="linkbtn" id="out">Sign out</button></section></main>`; centerTheme();
  $("#out").onclick = signOut;
  const f = $("#fPw");
  f.a.focus();
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#pwErr");
    if (f.a.value !== f.b.value) { err.textContent = "The two passwords are different."; return err.classList.remove("hidden"); }
    const { error } = await sb.auth.updateUser({ password: f.a.value });
    if (error) { err.textContent = errText(error); return err.classList.remove("hidden"); }
    await sb.rpc("password_changed");
    state.profile.must_change_password = false;
    toast("Password saved.");
    chooseWarehouse();
  });
}

// A user with only one warehouse goes straight in. Others type the code (last one is remembered).
async function chooseWarehouse() {
  const { data } = await sb.rpc("my_warehouses");
  state.warehouses = data || [];
  if (state.warehouses.length === 1) return openWarehouse(state.warehouses[0].code);
  warehouseScreen(state.warehouses.length ? "" : "You are not assigned to any warehouse yet. Ask the IM Head.");
}

function warehouseScreen(msg = "") {
  let last = "";
  try { last = localStorage.getItem(WH_KEY) || ""; } catch (e) {}
  const all = state.profile.all_warehouses;
  app.innerHTML = `<main class="center"><section class="card">
    <img class="logo" src="${LOGO}" alt="Big Ben">
    <h1>Enter warehouse code</h1>
    <p class="sub">Signed in as <b>${esc(state.profile.full_name)}</b>. Type the code of the warehouse you'll work in.</p>
    <form id="fWh">
      <label>Warehouse code<input name="c" class="code-input" value="${esc(last)}" maxlength="20" autocapitalize="characters" placeholder="e.g. BBC-CWCons" spellcheck="false" required></label>
      ${msg ? `<p class="note note-bad">${esc(msg)}</p>` : ""}
      <button class="btn btn-primary">Open warehouse</button>
    </form>
    <p class="muted" style="text-align:center;font-size:13px;margin:14px 0 0">${all || isAdmin() ? "You can open any warehouse." : "You can only open the warehouse(s) you are assigned to."}</p>
    <p style="text-align:center;margin:4px 0 0"><button class="linkbtn" id="out">Sign out</button></p></section></main>`; centerTheme();
  $("#out").onclick = signOut;
  const f = $("#fWh");
  f.c.focus(); f.c.select();
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    await openWarehouse(f.c.value);
  });
}

async function openWarehouse(code) {
  const { data, error } = await sb.rpc("select_warehouse", { p_code: code });
  if (error) return warehouseScreen(errText(error));
  state.warehouse = data;
  try { localStorage.setItem(WH_KEY, data.code); } catch (e) {}
  shell();
}

async function signOut(msg = "") {
  await sb.auth.signOut();
  Object.assign(state, { user: null, profile: null, warehouse: null, warehouses: [] });
  try { localStorage.removeItem(ACT_KEY); } catch (e) {}
  signInScreen(typeof msg === "string" ? msg : "");
}

// ---------------------------------------------------------------- 30-minute idle sign-out
// Activity in any open tab counts (shared through localStorage).
let lastWrite = 0;
function touch(force) {
  const now = Date.now();
  if (!force && now - lastWrite < 15000) return;
  lastWrite = now;
  try { localStorage.setItem(ACT_KEY, String(now)); } catch (e) {}
}
function idleTooLong() {
  let t = 0;
  try { t = Number(localStorage.getItem(ACT_KEY) || 0); } catch (e) {}
  return t > 0 && Date.now() - t > IDLE_MS;
}
for (const ev of ["pointerdown", "keydown", "scroll", "touchstart", "mousemove"]) addEventListener(ev, () => state.user && touch(), { passive: true, capture: true });
setInterval(() => {
  if (state.user && idleTooLong()) signOut("You were signed out after 30 minutes without activity.");
}, 20000);

// ---------------------------------------------------------------- main layout
function shell() {
  const p = state.profile, w = state.warehouse;
  app.innerHTML = `<div class="shell">
    <aside class="side" id="side">
      <div class="brand"><img src="${LOGO}" alt="Big Ben"><small>IM Big Ben · Inventory</small></div>
      <nav id="nav"></nav>
      <div class="side-foot">
        <div class="me"><span class="avatar">${esc(initials(p.full_name))}</span><div><b>${esc(p.full_name)}</b><small>${esc(p.position || ROLES[p.role].label)}</small></div></div>
        <div class="me-actions"><button type="button" id="chPw">${ico("key")}Change password</button><button type="button" id="signOut">${ico("out")}Sign out</button></div>
      </div>
    </aside>
    <div class="main">
      <header class="topbar">
        <button class="btn btn-sm menu-btn" id="menuBtn" aria-label="Open menu">Menu</button>
        <div class="wh-badge"><b>${esc(w.code)}</b><span>${esc(w.name)}</span></div>
        <button class="btn btn-sm" id="switchWh">Switch warehouse</button>
        <span class="spacer"></span>
        <div class="clock" id="clock"><b id="clockTime"></b><small id="clockDate"></small></div>
        <button class="btn btn-sm bell" id="bell" title="Notifications">Notifications<span class="badge hidden" id="bellN"></span></button>
        <button class="btn btn-sm" id="themeBtn"></button>
      </header>
      <main class="page" id="page"></main>
    </div></div>`;
  $("#signOut").onclick = signOut;
  $("#chPw").onclick = changePasswordDialog;
  if ((state.warehouses || []).length === 1 && !p.all_warehouses && !isAdmin()) $("#switchWh").remove();
  else $("#switchWh").onclick = () => { state.warehouse = null; warehouseScreen(); };
  $("#menuBtn").onclick = () => $("#side").classList.toggle("open");
  const tick = () => { const t = $("#clockTime"); if (!t) return clearInterval(window.__clk); const d = new Date();
    t.textContent = d.toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true });
    $("#clockDate").textContent = d.toLocaleDateString("en-PH", { weekday: "long", month: "long", day: "numeric", year: "numeric" }); };
  clearInterval(window.__clk); tick(); window.__clk = setInterval(tick, 1000);
  themeButton($("#themeBtn"));
  $("#bell").onclick = openNotifications;
  bellCount();
  route();
}

// ---------------------------------------------------------------- notifications
async function bellCount() {
  const b = $("#bellN");
  if (!b || !state.user) return;
  const { count } = await sb.from("notifications").select("id", { count: "exact", head: true }).is("read_at", null);
  b.textContent = count > 99 ? "99+" : count || "";
  b.classList.toggle("hidden", !count);
}
setInterval(() => document.visibilityState === "visible" && bellCount(), 60000);

async function openNotifications() {
  const d = dialog(`<h2>Notifications</h2><div id="nl"><p class="muted">Loading…</p></div>
    <div class="actions"><button class="btn" id="allRead">Mark all as read</button><button class="btn btn-primary" data-close>Close</button></div>`);
  const { data } = await sb.from("notifications").select("*").order("created_at", { ascending: false }).limit(50);
  const box = $("#nl", d);
  box.innerHTML = data?.length ? data.map((n) => `<a class="notif ${n.read_at ? "" : "unread"}" href="${esc(n.link || "#")}" data-id="${n.id}">
      <b>${esc(n.title)}</b>${n.body ? `<br>${esc(n.body)}` : ""}<small>${when(n.created_at)}</small></a>`).join("")
    : `<p class="empty">No notifications.</p>`;
  $$("a[data-id]", box).forEach((a) => a.addEventListener("click", async () => {
    await sb.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", a.dataset.id).is("read_at", null);
    d.close(); bellCount();
  }));
  $("#allRead", d).onclick = async () => {
    await sb.from("notifications").update({ read_at: new Date().toISOString() }).is("read_at", null);
    d.close(); bellCount();
  };
}

export async function refreshNav() {
  const nav = $("#nav");
  if (!nav) return;
  const cur = (location.hash.replace(/^#\/?/, "").split("/")[0]) || "dashboard";
  let pending = 0;
  if (isAdmin()) {
    const { count } = await sb.from("items").select("id", { count: "exact", head: true }).eq("status", "pending");
    pending = count || 0;
  }
  // slips waiting for this person's approval, and slips on the way to this warehouse
  const r = state.profile?.role, wid = state.warehouse?.id;
  const [ap, tr] = await Promise.all([
    r === "admin" || r === "approver" ? sb.from("documents").select("id", { count: "exact", head: true }).eq("warehouse_id", wid).eq("status", "for_approval") : { count: 0 },
    sb.from("documents").select("id", { count: "exact", head: true }).eq("to_warehouse_id", wid).eq("status", "in_transit"),
  ]);
  const badges = { requests: pending, issue: ap.count || 0, sitercv: tr.count || 0 };
  const opened = openMenus();
  const seen = (id) => byId(id)?.show();
  const badge = (n) => (n ? `<span class="badge">${n}</span>` : "");
  const link = (e) => {
    const pg = byId(e.id), on = e.id === cur || (e.also || []).includes(cur);
    const label = e.label || pg.label;
    return `<a href="#/${e.id}" ${on ? 'aria-current="page"' : ""}>${ico(e.icon)}<span class="lbl">${esc(label)}</span>${badge(badges[e.id])}</a>`;
  };
  let html = "", group = "";
  for (const e of NAV) {
    if (e.group) { group = e.group; continue; }
    const items = e.menu ? e.items.filter(seen) : [];
    if (e.menu ? !items.length : !seen(e.id) || (e.only && !e.only())) continue;
    if (group) { html += `<div class="group">${esc(group)}</div>`; group = ""; }
    if (!e.menu) { html += link(e); continue; }
    const here = items.includes(cur), open = here || opened.includes(e.menu);
    const sum = items.reduce((a, id) => a + (badges[id] || 0), 0);
    html += `<button type="button" class="menu ${here ? "here" : ""}" data-menu="${e.menu}" aria-expanded="${open}">${ico(e.icon)}<span class="lbl">${esc(e.label)}</span>${open ? "" : badge(sum)}<span class="chev">${ico("chev")}</span></button>
      <div class="sub" ${open ? "" : "hidden"}>${items.map((id) => `<a href="#/${id}" ${id === cur ? 'aria-current="page"' : ""}><span class="lbl">${esc(byId(id).label)}</span>${badge(badges[id])}</a>`).join("")}</div>`;
  }
  nav.innerHTML = html;
  $$("button[data-menu]", nav).forEach((b) => (b.onclick = () => {
    const open = b.getAttribute("aria-expanded") !== "true";
    b.setAttribute("aria-expanded", open);
    b.nextElementSibling.hidden = !open;
    const list = openMenus().filter((m) => m !== b.dataset.menu);
    if (open) list.push(b.dataset.menu);
    try { localStorage.setItem(MENU_KEY, JSON.stringify(list)); } catch (e) {}
    const bd = b.querySelector(".badge"); if (open && bd) bd.remove();
  }));
}

const initials = (n) => String(n || "?").trim().split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

// Change password from the sidebar.
function changePasswordDialog() {
  const d = dialog(`<h2>Change password</h2>
    <form id="cpw"><label>New password<input name="a" type="password" minlength="8" autocomplete="new-password" required></label>
      <label>Type it again<input name="b" type="password" minlength="8" autocomplete="new-password" required></label>
      <p class="muted" style="margin:0;font-size:13px">At least 8 characters.</p>
      <p class="note note-bad hidden" id="cpwErr"></p>
      <div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">Save password</button></div></form>`);
  const f = $("#cpw", d);
  f.a.focus();
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#cpwErr", d);
    if (f.a.value !== f.b.value) { err.textContent = "The two passwords are different."; return err.classList.remove("hidden"); }
    const { error } = await sb.auth.updateUser({ password: f.a.value });
    if (error) { err.textContent = errText(error); return err.classList.remove("hidden"); }
    d.close();
    toast("Password changed.");
  });
}

// Each navigation gets a number; a page that finishes loading after the user has moved on is ignored.
let routeSeq = 0;
async function route() {
  if (!state.warehouse || !$("#page")) return;
  const seq = ++routeSeq;
  const [id, ...rest] = location.hash.replace(/^#\/?/, "").split("/");
  const pg = PAGES.find((x) => x.id === (id || "dashboard") && x.show()) || PAGES[0];
  const tabs = SETUP.includes(pg.id) ? `<nav class="tabs setup-tabs">${SETUP.filter((x) => byId(x).show()).map((x) => `<a href="#/${x}" ${x === pg.id ? 'aria-current="page"' : ""}>${esc(byId(x).label)}</a>`).join("")}</nav>` : "";
  $("#side")?.classList.remove("open");
  await refreshNav();
  if (seq !== routeSeq) return;
  // Each page draws into its own box. If the user moves on before a slow page finishes,
  // that page keeps drawing into a box that is no longer on screen.
  const el = document.createElement("div");
  el.innerHTML = `<p class="muted">Loading…</p>`;
  if (tabs) { const t = document.createElement("div"); t.innerHTML = tabs; $("#page").replaceChildren(t, el); }
  else $("#page").replaceChildren(el);
  try {
    await pg.mod.render(el, rest);
  } catch (e) {
    if (seq !== routeSeq || !el.isConnected) return; // user already left this page
    console.error(e);
    el.innerHTML = `<p class="note note-bad">${esc(errText(e))}</p>`;
  }
}
addEventListener("hashchange", route);

// ---------------------------------------------------------------- start
async function loadLookups() {
  const [c, u, pj, st] = await Promise.all([
    sb.from("categories").select("*").order("sort"),
    sb.from("units").select("*").order("code"),
    sb.from("projects").select("*").order("name"),
    sb.from("app_settings").select("data").eq("id", 1).maybeSingle(),
  ]);
  state.settings = st.data?.data || {};
  state.categories = c.data || [];
  state.units = u.data || [];
  state.projects = pj.data || [];
}

async function start() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return signInScreen();
  if (idleTooLong()) return signOut("You were signed out after 30 minutes without activity.");
  state.user = session.user;
  touch(true);
  const { data: prof, error } = await sb.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
  if (error) return signInScreen(errText(error));
  if (!prof || !prof.is_active) {
    await sb.auth.signOut();
    return signInScreen("This account is not active. Ask the IM Head.");
  }
  state.profile = prof;
  await loadLookups();
  if (prof.must_change_password) return changePasswordScreen();
  chooseWarehouse();
}

if (!window.IMS_CONFIG?.url || !window.supabase) {
  app.innerHTML = `<main class="center"><section class="card"><h1>Setup needed</h1><p class="sub">Check <b>config.js</b> (Supabase URL and publishable key) and the internet connection.</p></section></main>`; centerTheme();
} else {
  start().catch((e) => signInScreen(errText(e)));
}
