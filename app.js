// App start-up: sign-in → (change password) → Warehouse Code → main screens.
import { sb, state, loginEmail, esc, $, $$, toast, errText, ROLES, isAdmin, canSeeAudit, canEdit, dialog, when, isMainWh } from "./lib.js";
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
import * as returns from "./page-returns.js";
import * as damaged from "./page-damaged.js";

const LOGO = "logo.png";
const WH_KEY = "bbims-last-warehouse";
const ACT_KEY = "bbims-last-activity";
const IDLE_MS = 30 * 60 * 1000; // signed out after 30 minutes without activity
const app = $("#app");

// Every screen. `show` decides who sees each one.
const PAGES = [
  { id: "dashboard", label: "Dashboard", mod: dashboard, show: () => true },
  { id: "po", label: "Purchase Orders (PO)", mod: po, show: () => true },
  { id: "rrnew", label: "Receive delivery", mod: { render: (el) => receiving.render(el, ["new"]) }, show: canEdit },
  { id: "receiving", label: "Receiving reports", mod: receiving, show: () => true },
  { id: "special", label: "Special PO", mod: special, show: () => true },
  // project sites and plants only (the two Central Warehouses, Construction and Maintenance, don't use these)
  { id: "sitercv", label: "Receive from Central", mod: sitercv, show: () => !isMainWh() },
  { id: "lp", label: "Local purchase", mod: lp, show: () => !isMainWh() },
  { id: "discrepancies", label: "Receiving discrepancies", mod: disc, show: () => !isMainWh() },
  { id: "returns", label: "Return / Backload", mod: returns, show: () => !isMainWh() },
  { id: "rsnew", label: "Encode requisition", mod: { render: (el) => rs.render(el, ["new"]) }, show: canEdit },
  { id: "rsmon", label: "RS monitoring", mod: { render: (el) => rs.render(el, ["monitor"]) }, show: () => true },
  { id: "rstrace", label: "Item tracing", mod: { render: (el) => rs.render(el, ["trace"]) }, show: () => true },
  { id: "rs", label: "Requisition Slips (RS)", mod: rs, show: () => true },
  { id: "issue", label: "Issue items", mod: issue, show: () => true },
  { id: "slips", label: "Withdrawal slips", mod: { render: (el) => issue.renderSlips(el) }, show: () => true },
  { id: "adjustments", label: "Adjustments", mod: adjustments, show: () => true },
  { id: "damaged", label: "Damaged items", mod: damaged, show: () => true },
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
// Sidebar as in the CW app: one entry per section; a section's other screens show under it while you are in it.
const NAV = [
  { key: "dashboard", label: "Dashboard", icon: "dashboard", pages: ["dashboard"] },
  { group: "Transactions" },
  { key: "receiving", label: "Receiving", icon: "receiving", pages: ["rrnew", "receiving", "sitercv", "lp", "discrepancies", "returns"] },
  { key: "requisitions", label: "Requisitions", icon: "requisitions", pages: ["rsnew", "rsmon", "rstrace"] },
  { key: "issuance", label: "Issuance", icon: "issuance", pages: ["issue", "slips"] },
  { key: "purchaseorders", label: "Purchase Orders", icon: "purchaseorders", pages: ["po", "special"] },
  { key: "adjustments", label: "Adjustments", icon: "adjustments", pages: ["adjustments", "damaged"] },
  { key: "dailycount", label: "Daily Count", icon: "dailycount", pages: ["dailycount"] },
  { group: "Records" },
  { key: "reports", label: "Reports", icon: "reports", pages: ["reports"] },
  { key: "items", label: "Items", icon: "items", pages: ["stock", "items", "master", "requests"] },
  { key: "opening", label: "Beginning Balance", icon: "opening", pages: ["opening"] },
  { key: "archive", label: "Archive", icon: "archive", pages: ["archive"] },
  { group: "Admin" },
  { key: "users", label: "Users", icon: "users", pages: ["users", "audit"] },
  { key: "settings", label: "Settings", icon: "settings", pages: ["settings", "numbering", "warehouses", "projects"] },
];
// icons of the CW app
const ICONS = {
  dashboard: '<path d="M4 13h6V4H4zm10 7h6V11h-6zM4 20h6v-4H4zm10-11h6V4h-6z"/>',
  receiving: '<path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M12 11v10M3 7l9 4 9-4"/>',
  requisitions: '<path d="M7 3h8l4 4v14H7z"/><path d="M15 3v4h4"/><path d="M10 12h6M10 16h6M10 8h2"/>',
  issuance: '<path d="M3 17h11V6H3zM14 10h4l3 3v4h-7z"/><circle cx="7" cy="18" r="1.8"/><circle cx="17.5" cy="18" r="1.8"/>',
  purchaseorders: '<path d="M3 7h13l5 5v5h-3"/><path d="M3 7v10h3"/><circle cx="8" cy="18" r="2"/><circle cx="17" cy="18" r="2"/><path d="M10 18h5"/>',
  adjustments: '<path d="M5 4v16M12 4v16M19 4v16"/><path d="M3 9h4M10 15h4M17 7h4"/>',
  dailycount: '<path d="M8 4h8v3H8z"/><path d="M6 6H5v14h14V6h-1"/><path d="M9 12l2 2 4-4M9 17h6"/>',
  reports: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h7M9 9h3"/>',
  items: '<path d="M3 4h18v5H3zM3 10h18v5H3zM3 16h18v4H3z"/><path d="M7 6.5h2M7 12.5h2M7 18h2"/>',
  opening: '<path d="M4 20h16"/><path d="M6 20V9l6-5 6 5v11"/><path d="M10 20v-6h4v6"/><path d="M12 4V2"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.3-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 010 6.8M18 14.7c2 .7 3.2 2.5 3.5 5.3"/>',
  archive: '<path d="M3 4h18v4H3z"/><path d="M5 8v12h14V8"/><path d="M10 12h4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
};
const ico = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true" class="ico">${ICONS[n]}</svg>`;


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
      <div class="side-head"><span class="side-logo"><img src="${LOGO}" alt="Big Ben"><b class="side-name">IM BIG BEN</b><small class="side-sub">Inventory Management System</small></span></div>
      <nav id="nav"></nav>
      <div class="side-user">
        <span class="who">${esc(p.full_name)}</span>
        <span class="role">${esc(p.position || ROLES[p.role].label)}</span>
        <span class="role role-level">${esc(ROLES[p.role].label)} access</span>
        <span class="side-links"><button type="button" class="link" id="chPw">Change password</button><button type="button" class="link" id="signOut">Sign out</button></span>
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
  const [h0, h1] = location.hash.replace(/^#\/?/, "").split("/");
  // which sidebar entry a screen belongs to: an opened slip -> Withdrawal slips, a new one -> Issue items, etc.
  const h2 = location.hash.split("/")[3];
  const cur = h0 === "issue" ? (h1 && h1 !== "new" ? "slips" : "issue")
    : h0 === "receiving" ? (h1 === "new" ? "rrnew" : "receiving")
    : h0 === "rs" ? (h1 === "new" || h2 === "edit" ? "rsnew" : h1 === "trace" ? "rstrace" : "rsmon")
    : h0 || "dashboard";
  let pending = 0;
  if (isAdmin()) {
    const { count } = await sb.from("items").select("id", { count: "exact", head: true }).eq("status", "pending");
    pending = count || 0;
  }
  // slips waiting for this person's approval, and slips on the way to this warehouse
  const r = state.profile?.role, wid = state.warehouse?.id;
  const appr = r === "admin" || r === "approver";
  const waiting = (types) => appr ? sb.from("documents").select("id", { count: "exact", head: true }).eq("warehouse_id", wid).eq("status", "for_approval").in("doc_type", types) : { count: 0 };
  const [ap, tr, ret, dsp] = await Promise.all([
    waiting(["WS", "MDR", "TS"]),
    sb.from("documents").select("id", { count: "exact", head: true }).eq("to_warehouse_id", wid).eq("status", "in_transit"),
    waiting(["RET"]), waiting(["DSP"]),
  ]);
  const badges = { requests: pending, slips: ap.count || 0, sitercv: tr.count || 0, returns: ret.count || 0, damaged: dsp.count || 0 };
  const seen = (id) => byId(id)?.show();
  const badge = (n) => (n ? `<span class="badge">${n}</span>` : "");
  let html = "", group = "";
  for (const e of NAV) {
    if (e.group) { group = e.group; continue; }
    const pages = e.pages.filter(seen);
    if (!pages.length) continue;
    if (group) { html += `<div class="nav-group">${esc(group)}</div>`; group = ""; }
    const here = pages.includes(cur);
    const sum = pages.reduce((a, id) => a + (badges[id] || 0), 0);
    html += `<a href="#/${pages[0]}" data-sec="${e.key}" ${here ? 'aria-current="page"' : ""}>${ico(e.icon)}<span class="lbl">${esc(e.label)}</span>${here && pages.length > 1 ? "" : badge(sum)}</a>`;
    if (here && pages.length > 1)
      html += pages.map((id) => `<a href="#/${id}" class="nav-sub" ${id === cur ? 'aria-current="page"' : ""}><span class="lbl">${esc(byId(id).label)}</span>${badge(badges[id])}</a>`).join("");
  }
  nav.innerHTML = html;
}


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
  $("#side")?.classList.remove("open");
  await refreshNav();
  if (seq !== routeSeq) return;
  // Each page draws into its own box. If the user moves on before a slow page finishes,
  // that page keeps drawing into a box that is no longer on screen.
  const el = document.createElement("div");
  el.innerHTML = `<p class="muted">Loading…</p>`;
  $("#page").replaceChildren(el);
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
