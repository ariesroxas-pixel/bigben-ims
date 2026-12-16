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

const LOGO = "logo.png";
const WH_KEY = "bbims-last-warehouse";
const ACT_KEY = "bbims-last-activity";
const IDLE_MS = 30 * 60 * 1000; // signed out after 30 minutes without activity
const app = $("#app");

// Pages in the sidebar. `show` decides who sees each one.
const PAGES = [
  { id: "dashboard", label: "Dashboard", mod: dashboard, show: () => true },
  { group: "Stock" },
  { id: "stock", label: "Stock on hand", mod: stock, show: () => true },
  { id: "rs", label: "Requisition Slips (RS)", mod: rs, show: () => true },
  { id: "po", label: "Purchase Orders (PO)", mod: po, show: () => true },
  { id: "receiving", label: "Receiving", mod: receiving, show: () => true },
  { group: "Items" },
  { id: "items", label: "Item master", mod: items, show: () => true },
  { id: "requests", label: "Item requests", mod: requests, show: () => canEdit() || isAdmin() },
  { group: "Setup" },
  { id: "warehouses", label: "Warehouses", mod: warehouses, show: isAdmin },
  { id: "projects", label: "Projects", mod: projects, show: isAdmin },
  { id: "numbering", label: "Numbering", mod: numbering, show: isAdmin },
  { id: "opening", label: "Opening balances", mod: opening, show: isAdmin },
  { id: "users", label: "Users", mod: users, show: isAdmin },
  { id: "audit", label: "Audit log", mod: audit, show: canSeeAudit },
];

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
    </form></section></main>`;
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
    <button class="linkbtn" id="out">Sign out</button></section></main>`;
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
    <p style="text-align:center;margin:4px 0 0"><button class="linkbtn" id="out">Sign out</button></p></section></main>`;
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
      <div class="brand"><img src="${LOGO}" alt="Big Ben"><small>Inventory Management System</small></div>
      <nav id="nav"></nav>
    </aside>
    <div class="main">
      <header class="topbar">
        <button class="btn btn-sm menu-btn" id="menuBtn" aria-label="Open menu">Menu</button>
        <div class="wh-badge"><b>${esc(w.code)}</b><span>${esc(w.name)}</span></div>
        <button class="btn btn-sm" id="switchWh">Switch warehouse</button>
        <span class="spacer"></span>
        <button class="btn btn-sm bell" id="bell" title="Notifications">Notifications<span class="badge hidden" id="bellN"></span></button>
        <div class="who">${esc(p.full_name)}<small>${esc(p.position || ROLES[p.role].label)}</small></div>
        <button class="btn btn-sm" id="themeBtn"></button>
        <button class="btn btn-sm" id="signOut">Sign out</button>
      </header>
      <main class="page" id="page"></main>
    </div></div>`;
  $("#signOut").onclick = signOut;
  if ((state.warehouses || []).length === 1 && !p.all_warehouses && !isAdmin()) $("#switchWh").remove();
  else $("#switchWh").onclick = () => { state.warehouse = null; warehouseScreen(); };
  $("#menuBtn").onclick = () => $("#side").classList.toggle("open");
  const tb = $("#themeBtn");
  const drawTheme = () => { tb.textContent = document.documentElement.dataset.theme === "dark" ? "Light mode" : "Dark mode"; };
  tb.onclick = () => {
    const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem("bb-theme", t); } catch (e) {}
    drawTheme();
  };
  drawTheme();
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
  let html = "";
  for (const pg of PAGES) {
    if (pg.group) {
      if (PAGES.some((x) => !x.group && PAGES.indexOf(x) > PAGES.indexOf(pg) && x.show())) html += `<div class="group">${esc(pg.group)}</div>`;
      continue;
    }
    if (!pg.show()) continue;
    const badge = pg.id === "requests" && pending ? `<span class="badge">${pending}</span>` : "";
    html += `<a href="#/${pg.id}" ${pg.id === cur ? 'aria-current="page"' : ""}>${esc(pg.label)}${badge}</a>`;
  }
  html += `<div class="group">Coming next</div><div class="soon">WS · MDR · TS · Site receiving · Local purchase · Tools · Reports</div>`;
  nav.innerHTML = html;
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
  const [c, u, pj] = await Promise.all([
    sb.from("categories").select("*").order("sort"),
    sb.from("units").select("*").order("code"),
    sb.from("projects").select("*").order("name"),
  ]);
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
  app.innerHTML = `<main class="center"><section class="card"><h1>Setup needed</h1><p class="sub">Check <b>config.js</b> (Supabase URL and publishable key) and the internet connection.</p></section></main>`;
} else {
  start().catch((e) => signInScreen(errText(e)));
}
