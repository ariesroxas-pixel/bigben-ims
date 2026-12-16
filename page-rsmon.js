// RS monitoring (status of every RS, per project) and Find RS (one RS with each item and its status) (D50).
import { sb, state, esc, $, $$, qty, money, errText, today, fmtDate, statusPill, projectName, projectOptions, exportXlsx, searchTerm, fetchAll, activeItems } from "./lib.js";
import { moveType } from "./lines.js";

// The sidebar now carries Encode requisition / RS monitoring / Item tracing (CW layout), so no tab strip.
export const rsTabs = () => "";
const rsTabsOld = (cur) => `<nav class="tabs">
  <a href="#/rs" class="${cur === "list" ? "on" : ""}">RS list</a>
  <a href="#/rs/monitor" class="${cur === "monitor" ? "on" : ""}">Monitoring</a>
  <a href="#/rs/find" class="${cur === "find" ? "on" : ""}">Find RS</a>
  <a href="#/rs/trace" class="${cur === "trace" ? "on" : ""}">Item tracing</a></nav>`;

const SLIP = { for_approval: "for approval", approved: "approved, to release", in_transit: "in transit", posted: "released", received: "received" };
const isOpen = (r) => r.status === "pending" || r.status === "partial";
const overdue = (r) => isOpen(r) && r.date_needed && r.date_needed < today();
const pct = (a, b) => (Number(b) > 0 ? Math.round((Number(a) / Number(b)) * 100) : 0);
const bar = (p) => `<div class="bar" title="${p}% served"><i style="width:${Math.min(p, 100)}%"></i></div><small class="muted">${p}%</small>`;
const days = (d) => Math.max(0, Math.round((new Date(today()) - new Date(d)) / 86400000));

let mon = { project: "", from: "", to: "", status: "", pick: null };

// ---------- Monitoring ------------------------------------------------------------
export async function monitor(el) {
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>RS monitoring</h1>
      <p>Status of every RS served by <b>${esc(w.code)}</b>, per project. Overdue = date needed has passed and the RS is not yet fully served.</p></div>
      <div class="actions" style="margin:0"><a class="btn" href="#/rs/find">Find RS</a></div></div>
    ${rsTabs("monitor")}
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Project<select id="pj">${projectOptions(mon.project, { blank: "All projects" })}</select></label>
        <label>RS date from<input id="from" type="date" value="${esc(mon.from)}"></label>
        <label>to<input id="to" type="date" value="${esc(mon.to)}"></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div id="stats" class="stats" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr))"></div>
      <h2>Per project</h2>
      <div id="proj"><p class="muted">Loading…</p></div>
    </section>
    <section class="panel">
      <div class="toolbar">
        <h2 class="grow" id="rsTitle" style="margin:0">RS</h2>
        <label>Status<select id="st"><option value="">All</option><option value="open">Not yet fully served</option><option value="pending">Pending</option>
          <option value="partial">Partially served</option><option value="served">Served</option><option value="overdue">Overdue</option><option value="cancelled">Cancelled</option></select></label>
      </div>
      <div id="rsl"></div>
    </section>`;
  $("#st", el).value = mon.status;
  let data = [];
  const load = async () => {
    let q = sb.from("rs_summary").select("*").eq("warehouse_id", w.id).is("archived_at", null).order("rs_date", { ascending: false }).order("rs_no", { ascending: false }).limit(5000);
    if (mon.project) q = q.eq("project_id", mon.project);
    if (mon.from) q = q.gte("rs_date", mon.from);
    if (mon.to) q = q.lte("rs_date", mon.to);
    const { data: d, error } = await q;
    if (!el.isConnected) return;
    if (error) { $("#proj", el).innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
    data = d || [];
    draw();
  };
  const pname = (r) => projectName(r.project_id) || "No project";
  const draw = () => {
    const c = (f) => data.filter(f).length;
    const tile = (n, label, st, cls = "") => `<a class="stat ${cls}" href="javascript:void 0" data-st="${st}"><b>${n}</b><span>${label}</span></a>`;
    $("#stats", el).innerHTML = tile(data.length, "RS", "") + tile(c((r) => r.status === "pending"), "Pending", "pending")
      + tile(c((r) => r.status === "partial"), "Partially served", "partial") + tile(c((r) => r.status === "served"), "Served", "served")
      + tile(c(overdue), "Overdue", "overdue", c(overdue) ? "stat-bad" : "") + tile(c((r) => r.status === "cancelled"), "Cancelled", "cancelled");
    $$("#stats a", el).forEach((a) => (a.onclick = () => { mon.status = a.dataset.st; mon.pick = null; $("#st", el).value = mon.status; list(); }));
    const groups = {};
    for (const r of data) (groups[pname(r)] ||= []).push(r);
    const rows = Object.entries(groups).map(([name, rs]) => {
      const live = rs.filter((r) => r.status !== "cancelled");
      const q = live.reduce((s, r) => s + Number(r.qty), 0), sv = live.reduce((s, r) => s + Number(r.served), 0);
      return { name, n: rs.length, pending: rs.filter((r) => r.status === "pending").length, partial: rs.filter((r) => r.status === "partial").length,
        served: rs.filter((r) => r.status === "served").length, cancelled: rs.filter((r) => r.status === "cancelled").length,
        overdue: rs.filter(overdue).length, p: pct(sv, q) };
    }).sort((a, b) => b.overdue - a.overdue || (b.pending + b.partial) - (a.pending + a.partial) || a.name.localeCompare(b.name));
    $("#proj", el).innerHTML = rows.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Project</th><th class="n">RS</th><th class="n">Pending</th><th class="n">Partially served</th><th class="n">Served</th><th class="n">Overdue</th><th class="n">Cancelled</th><th style="width:180px">Quantity served</th></tr></thead>
      <tbody>${rows.map((g) => `<tr class="clickable ${mon.pick === g.name ? "sel" : ""}" data-p="${esc(g.name)}"><td><b>${esc(g.name)}</b></td><td class="n">${g.n}</td>
        <td class="n">${g.pending || ""}</td><td class="n">${g.partial || ""}</td><td class="n">${g.served || ""}</td>
        <td class="n">${g.overdue ? `<span class="pill pill-bad">${g.overdue}</span>` : ""}</td><td class="n">${g.cancelled || ""}</td><td class="barcell">${bar(g.p)}</td></tr>`).join("")}</tbody></table></div>
      <p class="muted" style="margin-top:6px">Click a project to see its RS below.</p>` : `<p class="empty">No RS for these filters.</p>`;
    $$("#proj tr[data-p]", el).forEach((tr) => (tr.onclick = () => { mon.pick = mon.pick === tr.dataset.p ? null : tr.dataset.p; draw(); $("#rsTitle", el).scrollIntoView({ behavior: "smooth" }); }));
    list();
  };
  const filtered = () => data.filter((r) => (!mon.pick || pname(r) === mon.pick) && (
    !mon.status || (mon.status === "open" ? isOpen(r) : mon.status === "overdue" ? overdue(r) : r.status === mon.status)));
  const list = () => {
    const rs = filtered();
    $("#rsTitle", el).textContent = `RS${mon.pick ? " · " + mon.pick : ""} (${rs.length})`;
    $("#rsl", el).innerHTML = rs.length ? `<div class="table-wrap"><table>
      <thead><tr><th>RS#</th><th>RS date</th><th>Project</th><th>Deliver to</th><th>Date needed</th><th class="n">Days open</th><th class="n">Items</th><th class="n">Served</th><th style="width:140px"></th><th>Status</th></tr></thead>
      <tbody>${rs.map((r) => `<tr class="clickable" data-id="${r.id}"><td class="code">${esc(r.rs_no)}</td><td>${fmtDate(r.rs_date)}</td><td>${esc(projectName(r.project_id))}</td>
        <td>${esc(r.delivery_location || "")}</td><td>${fmtDate(r.date_needed)}${overdue(r) ? ` <span class="pill pill-bad">Overdue</span>` : ""}</td>
        <td class="n">${isOpen(r) ? days(r.rs_date) : ""}</td><td class="n">${r.lines}</td><td class="n">${qty(r.served)} / ${qty(r.qty)}</td>
        <td class="barcell">${r.status === "cancelled" ? "" : bar(pct(r.served, r.qty))}</td><td>${statusPill(r.status)}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="empty">No RS here.</p>`;
    $$("#rsl tr[data-id]", el).forEach((tr) => (tr.onclick = () => (location.hash = "#/rs/find/" + tr.dataset.id)));
  };
  $("#pj", el).onchange = (e) => { mon.project = e.target.value; mon.pick = null; load(); };
  $("#from", el).onchange = (e) => { mon.from = e.target.value; load(); };
  $("#to", el).onchange = (e) => { mon.to = e.target.value; load(); };
  $("#st", el).onchange = (e) => { mon.status = e.target.value; list(); };
  $("#exp", el).onclick = async () => {
    const ids = data.map((r) => r.id);
    const lines = await rsLines(ids);
    const byRs = Object.fromEntries(data.map((r) => [r.id, r]));
    exportXlsx(`rs-monitoring-${w.code}.xlsx`, "RS", data.map((r) => ({ "RS#": r.rs_no, "RS date": r.rs_date, Project: projectName(r.project_id),
      "Deliver to": r.delivery_location, "Date needed": r.date_needed, "Requested by": r.requested_by, Items: r.lines, "Qty requested": Number(r.qty),
      "Qty served": Number(r.served), "% served": pct(r.served, r.qty), Status: r.status, Overdue: overdue(r) ? "Yes" : "" })),
      { "RS items": lines.map((l) => { const r = byRs[l.rs_id]; return { "RS#": r?.rs_no, Project: projectName(r?.project_id), Code: l.items?.code,
        Description: l.items?.description, "U/M": l.items?.uom, Requested: Number(l.qty), Served: Number(l.qty_served), Balance: Math.max(0, l.qty - l.qty_served),
        "On slips": l.onSlips, "Slips": l.slips.map((s) => `${s.no} (${SLIP[s.status] || s.status})`).join(", "), "PO": l.pos.map((p) => p.no).join(", "), "Item status": l.state.text }; }) });
  };
  await load();
}

// Lines of one or more RS with their slips, POs and an item status.
async function rsLines(rsIds) {
  if (!rsIds.length) return [];
  const all = [];
  for (let i = 0; i < rsIds.length; i += 200) {
    const { data } = await sb.from("rs_lines").select("id,rs_id,qty,qty_served,remarks,sort,closed,close_note,items(id,code,description,uom)").in("rs_id", rsIds.slice(i, i + 200)).order("sort");
    all.push(...(data || []));
  }
  const lineIds = all.map((l) => l.id), slips = [], pos = [];
  for (let i = 0; i < lineIds.length; i += 200) {
    const part = lineIds.slice(i, i + 200);
    const [a, b] = await Promise.all([
      sb.from("document_lines").select("rs_line_id,qty,documents!inner(id,doc_no,doc_type,doc_date,status)").in("rs_line_id", part),
      sb.from("po_lines").select("rs_line_id,qty,qty_received,purchase_orders!inner(id,po_no,kind,is_cancelled)").in("rs_line_id", part)]);
    slips.push(...(a.data || [])); pos.push(...(b.data || []));
  }
  return all.map((l) => {
    const s = slips.filter((x) => x.rs_line_id === l.id && !["cancelled", "rejected", "voided"].includes(x.documents.status))
      .map((x) => ({ id: x.documents.id, no: x.documents.doc_no, type: x.documents.doc_type, date: x.documents.doc_date, status: x.documents.status, qty: Number(x.qty) }));
    const p = pos.filter((x) => x.rs_line_id === l.id && !x.purchase_orders.is_cancelled)
      .map((x) => ({ id: x.purchase_orders.id, no: x.purchase_orders.po_no, qty: Number(x.qty), rcv: Number(x.qty_received) }));
    const onSlips = s.filter((x) => x.status === "for_approval" || x.status === "approved").reduce((t, x) => t + x.qty, 0);
    return { ...l, slips: s, pos: p, onSlips, state: itemState(l, s, p, onSlips) };
  });
}

function itemState(l, slips, pos, onSlips) {
  const bal = Number(l.qty) - Number(l.qty_served);
  if (bal <= 0) return { text: "Served", cls: "pill-ok" };
  if (l.closed) return { text: "Closed" + (l.close_note ? ": " + l.close_note : ""), cls: "" };
  const parts = [];
  if (Number(l.qty_served) > 0) parts.push("Partially served");
  if (slips.some((x) => x.status === "approved")) parts.push("Approved, to release");
  else if (onSlips > 0) parts.push("On slip for approval");
  const ordered = pos.reduce((t, x) => t + x.qty - x.rcv, 0);
  if (ordered > 0) parts.push("On PO, not yet delivered");
  if (!parts.length) parts.push("Pending");
  return { text: parts.join(" · "), cls: parts[0] === "Pending" ? "" : "pill-warn" };
}

// ---------- Find RS ---------------------------------------------------------------
let findQ = "";
export async function findRs(el, rsId) {
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Find RS</h1>
      <p>Type an RS number, or an item code / description to find the RS that have it. Each item shows what was served, the slips and POs, and its status.</p></div></div>
    ${rsTabs("find")}
    <section class="panel">
      <div class="toolbar"><label class="grow">Find RS<input id="q" type="search" placeholder="RS#, or item code / description" value="${esc(rsId ? "" : findQ)}" autofocus></label></div>
      <div id="hits"></div>
    </section>
    <div id="one"></div>`;
  const hits = $("#hits", el), one = $("#one", el);
  const search = async () => {
    const s = searchTerm(findQ);
    one.innerHTML = "";
    if (!s) { hits.innerHTML = `<p class="muted">Results show here.</p>`; return; }
    hits.innerHTML = `<p class="muted">Searching…</p>`;
    const [a, b] = await Promise.all([
      sb.from("rs_summary").select("*").eq("warehouse_id", w.id).ilike("rs_no", `%${s}%`).order("rs_date", { ascending: false }).limit(50),
      sb.from("rs_lines").select("rs_id,items!inner(code,description),requisitions!inner(warehouse_id)").eq("requisitions.warehouse_id", w.id)
        .or(`code.ilike.%${s}%,description.ilike.%${s}%`, { referencedTable: "items" }).limit(300)]);
    if (!el.isConnected || searchTerm(findQ) !== s) return;
    let rs = a.data || [];
    const more = [...new Set((b.data || []).map((x) => x.rs_id))].filter((id) => !rs.some((r) => r.id === id));
    if (more.length) { const { data } = await sb.from("rs_summary").select("*").in("id", more.slice(0, 100)).order("rs_date", { ascending: false }); rs = rs.concat(data || []); }
    if (!el.isConnected || searchTerm(findQ) !== s) return;
    const exact = rs.filter((r) => r.rs_no.toUpperCase() === s.toUpperCase());
    if (exact.length === 1 && rs.length === 1) { hits.innerHTML = ""; return show(exact[0].id); }
    hits.innerHTML = rs.length ? `<p class="muted">${rs.length} RS found${more.length ? " (including RS with a matching item)" : ""}. Click one to see its items.</p>
      <div class="table-wrap"><table><thead><tr><th>RS#</th><th>RS date</th><th>Project</th><th>Deliver to</th><th class="n">Items</th><th class="n">Served</th><th>Status</th></tr></thead>
      <tbody>${rs.map((r) => `<tr class="clickable" data-id="${r.id}"><td class="code">${esc(r.rs_no)}</td><td>${fmtDate(r.rs_date)}</td><td>${esc(projectName(r.project_id))}</td>
        <td>${esc(r.delivery_location || "")}</td><td class="n">${r.lines}</td><td class="n">${qty(r.served)} / ${qty(r.qty)}</td><td>${statusPill(r.status)}${overdue(r) ? ` <span class="pill pill-bad">Overdue</span>` : ""}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="empty">No RS matches “${esc(s)}” in ${esc(w.code)}.</p>`;
    $$("tr[data-id]", hits).forEach((tr) => (tr.onclick = () => show(tr.dataset.id)));
  };
  const show = async (id) => {
    one.innerHTML = `<section class="panel"><p class="muted">Loading…</p></section>`;
    const [{ data: r }, lines] = await Promise.all([sb.from("rs_summary").select("*").eq("id", id).maybeSingle(), rsLines([id])]);
    if (!el.isConnected) return;
    if (!r) { one.innerHTML = `<p class="note note-bad">RS not found.</p>`; return; }
    const slipLink = (s) => `<a href="#/issue/${s.id}">${esc(s.no)}</a> <small class="muted">${qty(s.qty)} · ${esc(SLIP[s.status] || s.status)}</small>`;
    one.innerHTML = `<section class="panel" id="rscard">
      <div class="page-head" style="margin-bottom:10px"><div><h2 style="margin:0">RS ${esc(r.rs_no)} ${statusPill(r.status)}${overdue(r) ? ` <span class="pill pill-bad">Overdue</span>` : ""}</h2></div>
        <div class="actions" style="margin:0"><a class="btn" href="#/rs/${r.id}">Open RS</a></div></div>
      <div class="detail">
        <div><small>RS date</small><b>${fmtDate(r.rs_date)}</b></div><div><small>Project</small><b>${esc(projectName(r.project_id) || "—")}</b></div>
        <div><small>Deliver to</small><b>${esc(r.delivery_location || "—")}</b></div><div><small>Date needed</small><b>${fmtDate(r.date_needed) || "—"}</b></div>
        <div><small>Requested by</small><b>${esc(r.requested_by || "—")}</b></div><div><small>Encoded by</small><b>${esc(r.encoded_by || "—")}</b></div>
        <div><small>Served</small><b>${qty(r.served)} / ${qty(r.qty)} (${pct(r.served, r.qty)}%)</b></div><div><small>Purpose</small><b>${esc(r.purpose || "—")}</b></div>
      </div>
      <div class="table-wrap" style="margin-top:12px"><table>
        <thead><tr><th>Code</th><th>Description</th><th>U/M</th><th class="n">Requested</th><th class="n">Served</th><th class="n">Balance</th><th>WS / MDR / TS</th><th>PO</th><th>Item status</th></tr></thead>
        <tbody>${lines.map((l) => `<tr><td class="code">${esc(l.items?.code)}</td><td>${esc(l.items?.description)}${l.remarks ? `<br><small class="muted">${esc(l.remarks)}</small>` : ""}</td><td>${esc(l.items?.uom)}</td>
          <td class="n">${qty(l.qty)}</td><td class="n">${qty(l.qty_served)}</td><td class="n">${qty(Math.max(0, l.qty - l.qty_served))}</td>
          <td>${l.slips.map(slipLink).join("<br>") || `<span class="muted">—</span>`}</td>
          <td>${l.pos.map((p) => `<a href="#/po/${p.id}">${esc(p.no)}</a> <small class="muted">${qty(p.rcv)} / ${qty(p.qty)} delivered</small>`).join("<br>") || `<span class="muted">—</span>`}</td>
          <td><span class="pill ${l.state.cls}">${esc(l.state.text)}</span></td></tr>`).join("")}</tbody></table></div>
    </section>`;
  };
  let t;
  $("#q", el).addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { findQ = e.target.value; search(); }, 350); });
  if (rsId) show(rsId); else search();
}

// ---------- Item tracing ------------------------------------------------------------
// Everything that happened to one item in this warehouse (opening, receipts, withdrawals, transfers, adjustments)
// and every RS that asked for it, with the WS that served it (CW app: Requisitions → Item tracing).
let tr = { code: "", from: "", to: "" };
export async function trace(el, code) {
  const w = state.warehouse;
  if (code) tr.code = decodeURIComponent(code);
  el.innerHTML = `
    <div class="page-head"><div><h1>Item tracing</h1>
      <p>Pick an item to see everything that happened to it in <b>${esc(w.code)}</b>: beginning balance, deliveries, withdrawals, transfers and adjustments, and every requisition slip that asked for it.</p></div></div>
    ${rsTabs("trace")}
    <section class="panel">
      <form class="toolbar" id="trf" autocomplete="off">
        <label class="grow">Item *<input name="item" list="trItems" required placeholder="Code or description" value="${esc(tr.code)}"></label>
        <label>Date from<input name="from" type="date" value="${esc(tr.from)}"></label>
        <label>to<input name="to" type="date" value="${esc(tr.to)}"></label>
        <button class="btn btn-primary">Trace item</button><button type="button" class="btn" id="trx" disabled>Export to Excel</button>
      </form><datalist id="trItems"></datalist>
      <div id="trOut"><p class="muted">Results show here.</p></div>
    </section>`;
  const items = await fetchAll(() => activeItems("id,code,description,uom").order("code"));
  if (!el.isConnected) return;
  $("#trItems", el).innerHTML = items.map((i) => `<option value="${esc(i.code)}">${esc(i.code)}  ${esc(i.description)}</option>`).join("");
  const f = $("#trf", el), out = $("#trOut", el);
  let last = null;
  const run = async () => {
    const v = f.item.value.trim().split(/\s+/)[0].toUpperCase();
    const it = items.find((i) => i.code.toUpperCase() === v) || items.find((i) => i.description.toUpperCase() === f.item.value.trim().toUpperCase());
    tr = { code: it?.code || f.item.value.trim(), from: f.from.value, to: f.to.value };
    if (!it) { out.innerHTML = `<p class="note note-bad">${esc(f.item.value)} is not on the item list of ${esc(w.code)}.</p>`; return; }
    out.innerHTML = `<p class="muted">Loading…</p>`;
    const [mv, rl] = await Promise.all([
      fetchAll(() => sb.from("move_detail").select("id,doc_date,doc_type,doc_no,qty,unit_cost,amount,party,by_name,remarks").eq("item_id", it.id).eq("warehouse_id", w.id).order("doc_date").order("id")),
      fetchAll(() => sb.from("rs_lines").select("id,qty,qty_served,remarks,requisitions!inner(id,rs_no,rs_date,delivery_location,project_id,requested_by,is_cancelled,warehouse_id)")
        .eq("item_id", it.id).eq("requisitions.warehouse_id", w.id))]);
    const rows = [];
    for (const m of mv) {
      const l = rows[rows.length - 1];
      if (l && l.doc_no === m.doc_no && l.doc_type === m.doc_type && Math.sign(l.qty) === Math.sign(m.qty)) { l.qty += Number(m.qty); l.amount += Number(m.amount); }
      else rows.push({ ...m, qty: Number(m.qty), amount: Number(m.amount) });
    }
    let bal = 0; rows.forEach((r) => { bal += r.qty; r.bal = bal; });
    const inP = (d) => (!tr.from || d >= tr.from) && (!tr.to || d <= tr.to);
    const shown = rows.filter((r) => inP(r.doc_date)).reverse();
    const slips = rl.length ? await fetchAll(() => sb.from("document_lines").select("rs_line_id,qty,documents!inner(doc_no,doc_date,received_by,status)").in("rs_line_id", rl.map((x) => x.id))) : [];
    const rsRows = rl.filter((x) => inP(x.requisitions.rs_date)).map((x) => {
      const s = slips.filter((y) => y.rs_line_id === x.id && !["cancelled", "rejected", "voided"].includes(y.documents.status));
      const st = x.requisitions.is_cancelled ? "cancelled" : Number(x.qty_served) >= Number(x.qty) ? "served" : Number(x.qty_served) > 0 ? "partial" : "pending";
      return { ...x.requisitions, qty: Number(x.qty), served: Number(x.qty_served), st, ws: s.map((y) => ({ no: y.documents.doc_no, date: y.documents.doc_date, by: y.documents.received_by, status: y.documents.status })) };
    }).sort((a, b) => (a.rs_date < b.rs_date ? 1 : -1));
    const tin = shown.filter((r) => r.qty > 0).reduce((a, r) => a + r.qty, 0), tout = shown.filter((r) => r.qty < 0).reduce((a, r) => a - r.qty, 0);
    const per = tr.from || tr.to ? " (period)" : "";
    last = { it, shown, rsRows };
    $("#trx", el).disabled = false;
    out.innerHTML = `<div class="stats" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
        <div class="stat"><b style="font-size:18px">${esc(it.code)}</b><span>${esc(it.description)}</span></div>
        <div class="stat"><b>${qty(bal)}</b><span>On hand now (${esc(it.uom)})</span></div>
        <div class="stat"><b>${qty(tin)}</b><span>Total in${per}</span></div><div class="stat"><b>${qty(tout)}</b><span>Total out${per}</span></div></div>
      <h2>Movements (${shown.length}, newest first)</h2>
      ${shown.length ? `<div class="table-wrap" style="max-height:55vh"><table><thead><tr><th>Date</th><th>Type</th><th>Ref</th><th>From / to</th><th class="n">In</th><th class="n">Out</th><th class="n">Balance</th><th class="n">Unit cost</th><th>By</th><th>Remarks</th></tr></thead>
        <tbody>${shown.map((r) => `<tr><td>${fmtDate(r.doc_date)}</td><td>${esc(moveType(r))}</td><td>${esc(r.doc_no)}</td><td>${esc(r.party || "")}</td>
          <td class="n">${r.qty > 0 ? qty(r.qty) : ""}</td><td class="n">${r.qty < 0 ? qty(-r.qty) : ""}</td><td class="n"><b>${qty(r.bal)}</b></td>
          <td class="n">${money(Math.abs(r.amount / r.qty))}</td><td>${esc(r.by_name || "")}</td><td>${esc(r.remarks || "")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">No movements${per}.</p>`}
      <h2 style="margin-top:16px">Requisition slips (${rsRows.length})</h2>
      ${rsRows.length ? `<div class="table-wrap"><table><thead><tr><th>RS#</th><th>RS date</th><th>Project / delivery location</th><th>Requested by</th><th class="n">Qty</th><th class="n">Served</th><th>WS# (date, received by)</th><th>Status</th></tr></thead>
        <tbody>${rsRows.map((r) => `<tr class="clickable" data-rs="${r.id}"><td class="code">${esc(r.rs_no)}</td><td>${fmtDate(r.rs_date)}</td>
          <td>${esc([projectName(r.project_id), r.delivery_location].filter(Boolean).join(" · "))}</td><td>${esc(r.requested_by || "")}</td>
          <td class="n">${qty(r.qty)}</td><td class="n">${qty(r.served)}</td>
          <td>${r.ws.map((x) => `${esc(x.no)} (${fmtDate(x.date)}${x.by ? ", " + esc(x.by) : ""})`).join("<br>") || `<span class="muted">—</span>`}</td><td>${statusPill(r.st)}</td></tr>`).join("")}</tbody></table></div>`
        : `<p class="empty">No RS asked for this item${per}.</p>`}`;
    $$("tr[data-rs]", out).forEach((x) => (x.onclick = () => (location.hash = "#/rs/find/" + x.dataset.rs)));
  };
  f.addEventListener("submit", (e) => { e.preventDefault(); run(); });
  $("#trx", el).onclick = () => {
    if (!last) return;
    exportXlsx(`item-tracing_${last.it.code}.xlsx`, "Movements", last.shown.map((r) => ({ Date: r.doc_date, Type: moveType(r), Ref: r.doc_no, "From / to": r.party || "",
      In: r.qty > 0 ? r.qty : "", Out: r.qty < 0 ? -r.qty : "", Balance: r.bal, "Unit cost": Math.abs(r.amount / r.qty), By: r.by_name || "", Remarks: r.remarks || "" })),
      { Requisitions: last.rsRows.map((r) => ({ "RS#": r.rs_no, "RS date": r.rs_date, "Project / delivery location": [projectName(r.project_id), r.delivery_location].filter(Boolean).join(" · "),
        "Requested by": r.requested_by || "", Qty: r.qty, Served: r.served, "WS#": r.ws.map((x) => x.no).join(", "), "Date issued": r.ws.map((x) => x.date).join(", "),
        "Received by": r.ws.map((x) => x.by || "").join(", "), Status: r.st })) });
  };
  if (tr.code) run();
}
