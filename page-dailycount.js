// Daily count (the CW app's Daily Physical Count, D54): count the items that moved on a day, one category at a time.
// A daily count only records; variances go to admins / auditors, who turn a line into an Add / Deduct adjustment.
import { sb, state, esc, $, $$, qty, toast, errText, role, today, fmtDate, fetchAll, exportXlsx, printForm, dialog, monthRange } from "./lib.js";
import { load as loadStock } from "./page-stock.js";
import { varCell } from "./page-adjustments.js";

const canAdj = () => ["admin", "auditor"].includes(role());
const canCount = () => ["admin", "auditor", "staff", "warehouseman"].includes(role());
const catOrder = (c) => ({ "Office Supplies": 0, Construction: 1, Maintenance: 2 }[c] ?? 9);
const sign = (v) => (Number(v) > 0 ? "+" : "") + qty(v);
const tabs = (cur) => `<nav class="tabs">${[["today", "Count today", canCount()], ["saved", "Saved counts", true]].filter((x) => x[2])
  .map(([k, l]) => `<a href="#/dailycount/${k}" class="${cur === k ? "on" : ""}">${l}</a>`).join("")}</nav>`;

export async function render(el, [tab] = []) {
  if (!tab || (tab === "today" && !canCount())) tab = canCount() ? "today" : "saved";
  el.innerHTML = `<div class="page-head"><div><h1>Daily count</h1><p>Count the items that moved on a day in <b>${esc(state.warehouse.code)}</b>, one category at a time.
    Saving records the count only. Variances go to an admin or auditor, who can turn them into adjustments.</p></div></div>${tabs(tab)}<div id="pane"><p class="muted">Loading…</p></div>`;
  return tab === "today" ? countDay($("#pane", el)) : saved($("#pane", el));
}

// ---------- Count today ----------
let dc = { date: today(), cat: "", all: false, counts: {}, remarks: {} };
async function countDay(pane) {
  const w = state.warehouse;
  const [items, moves] = await Promise.all([loadStock(w),
    fetchAll(() => sb.from("stock_moves").select("item_id,qty,doc_type").eq("warehouse_id", w.id).eq("doc_date", dc.date).neq("doc_type", "OB"))]);
  const mv = new Map();
  for (const m of moves) { const x = mv.get(m.item_id) || { in: 0, out: 0 }; if (m.qty > 0) x.in += Number(m.qty); else x.out -= Number(m.qty); mv.set(m.item_id, x); }
  const cats = [...new Set(items.map((i) => i.category).filter(Boolean))].sort((a, b) => catOrder(a) - catOrder(b) || a.localeCompare(b));
  if (!cats.includes(dc.cat)) dc.cat = cats.find((c) => items.some((i) => i.category === c && mv.has(i.id))) || cats[0] || "";
  const nMoved = (c) => items.filter((i) => i.category === c && mv.has(i.id)).length;
  const draw = () => {
    const list = items.filter((i) => i.category === dc.cat && (dc.all || mv.has(i.id))).sort((a, b) => (a.location || "~").localeCompare(b.location || "~") || a.code.localeCompare(b.code));
    const val = (i) => dc.counts[i.id];
    const entered = () => list.filter((i) => val(i) !== undefined && val(i) !== "");
    const vars = () => entered().filter((i) => Number(val(i)) !== i.qty);
    const sum = () => { const e = entered().length, v = vars().length;
      $("#sum", pane).innerHTML = `${dc.all ? `All ${esc(dc.cat)} items` : `Items that moved on <b>${fmtDate(dc.date)}</b> · ${esc(dc.cat)}`}: <b>${list.length}</b> · counted <b>${e}</b> · ${v ? `<b style="color:var(--bad)">${v} with a variance</b>` : "no variance"}`; };
    pane.innerHTML = `<section class="panel">
      <div class="toolbar"><label>Count date<input type="date" id="dt" max="${today()}" value="${dc.date}"></label>
        <div class="grow"><div class="muted" style="font-size:12px;margin-bottom:4px">Category</div><div class="seg">${cats.map((c) => `<button class="btn ${c === dc.cat ? "btn-primary" : ""}" data-cat="${esc(c)}">${esc(c)} <small>(${nMoved(c)})</small></button>`).join(" ")}</div></div>
        <label class="chk"><input type="checkbox" id="all" ${dc.all ? "checked" : ""}> All items in the category</label>
        <button class="btn" id="pr">Print</button><button class="btn" id="ex">Export to Excel</button></div>
      <p id="sum"></p>
      ${list.length ? `<div class="table-wrap tall"><table><thead><tr><th>#</th><th>Code</th><th>Description</th><th>U/M</th><th>Location</th><th class="n">In today</th><th class="n">Out today</th>
        <th class="n">System qty</th><th style="width:120px">Actual</th><th class="n">Variance</th><th>Remarks</th></tr></thead>
        <tbody>${list.map((i, k) => { const m = mv.get(i.id) || { in: 0, out: 0 }; const a = val(i); const v = a === undefined || a === "" ? null : Number(a) - i.qty;
          return `<tr><td>${k + 1}</td><td class="code">${esc(i.code)}</td><td>${esc(i.description)}</td><td>${esc(i.uom)}</td><td>${esc(i.location)}</td>
          <td class="n">${m.in ? qty(m.in) : ""}</td><td class="n">${m.out ? qty(m.out) : ""}</td><td class="n">${qty(i.qty)}</td>
          <td><input type="number" min="0" step="any" data-id="${i.id}" value="${a ?? ""}"></td>
          ${varCell(v)}
          <td><input data-rm="${i.id}" value="${esc(dc.remarks[i.id] || "")}" placeholder="Optional"></td></tr>`; }).join("")}</tbody></table></div>
        <div class="actions"><button class="btn btn-primary" id="go">Save count</button></div>`
      : `<p class="empty">No ${esc(dc.cat)} item moved on ${fmtDate(dc.date)}. Tick "All items in the category" to count anyway.</p>`}</section>`;
    $("#dt", pane).onchange = (e) => { if (e.target.value) { dc.date = e.target.value; dc.counts = {}; dc.remarks = {}; countDay(pane); } };
    $$("[data-cat]", pane).forEach((b) => (b.onclick = () => { dc.cat = b.dataset.cat; draw(); }));
    $("#all", pane).onchange = (e) => { dc.all = e.target.checked; draw(); };
    sum();
    $$("input[data-id]", pane).forEach((inp) => (inp.oninput = () => {
      dc.counts[inp.dataset.id] = inp.value;
      const i = list.find((x) => x.id === inp.dataset.id);
      inp.closest("tr").querySelector("td.var").outerHTML = varCell(inp.value === "" ? null : Number(inp.value) - i.qty);
      sum();
    }));
    $$("input[data-rm]", pane).forEach((inp) => (inp.onchange = () => { dc.remarks[inp.dataset.rm] = inp.value; }));
    $("#ex", pane).onclick = () => exportXlsx(`daily-count-${w.code}-${dc.date}-${dc.cat}.xlsx`, "Daily count", list.map((i, k) => { const m = mv.get(i.id) || {};
      return { "#": k + 1, Code: i.code, Description: i.description, "U/M": i.uom, Location: i.location, "In today": m.in || "", "Out today": m.out || "", "System qty": i.qty,
        Actual: val(i) ?? "", Variance: val(i) ? Number(val(i)) - i.qty : "", Remarks: dc.remarks[i.id] || "" }; }));
    $("#pr", pane).onclick = () => printForm("Daily Physical Count", `<p><b>${esc(dc.cat)}</b> · Count date: ${fmtDate(dc.date)} · Warehouse: ${esc(w.code)} ${esc(w.name)}</p>
      <table class="small"><thead><tr><th>#</th><th>Code</th><th>Item description</th><th>U/M</th><th>Location</th><th class="n">In</th><th class="n">Out</th><th class="n">System</th><th>Actual</th><th>Variance</th><th>Remarks</th></tr></thead>
      <tbody>${list.map((i, k) => { const m = mv.get(i.id) || {}; const a = val(i);
        return `<tr><td>${k + 1}</td><td>${esc(i.code)}</td><td>${esc(i.description)}</td><td>${esc(i.uom)}</td><td>${esc(i.location)}</td><td class="n">${m.in ? qty(m.in) : ""}</td><td class="n">${m.out ? qty(m.out) : ""}</td>
        <td class="n">${qty(i.qty)}</td><td>${a ?? ""}</td><td>${a ? sign(Number(a) - i.qty) : ""}</td><td>${esc(dc.remarks[i.id] || "")}</td></tr>`; }).join("")}</tbody></table>
      <div class="sign"><div>Counted by<br><b>${esc(state.profile?.full_name || "")}</b></div><div>Verified by</div><div>Noted by<br><b>${esc(state.settings.notedBy || "")}</b></div></div>`);
    const go = $("#go", pane);
    if (go) go.onclick = async () => {
      const ent = entered(), nv = vars().length;
      if (!ent.length) return toast("Enter at least one actual count.", "bad");
      go.disabled = true;
      const catId = state.categories.find((c) => c.name === dc.cat)?.id;
      const { error } = await sb.rpc("save_daily_count", { p: { warehouse_id: w.id, count_date: dc.date, category_id: catId,
        lines: ent.map((i) => ({ item_id: i.id, actual: Number(val(i)), remarks: dc.remarks[i.id] || "" })) } });
      go.disabled = false;
      if (error) return toast(errText(error), "bad");
      toast(nv ? `Count saved. ${nv} variance(s) sent for review.` : "Count saved. No variance.");
      dc.counts = {}; dc.remarks = {}; location.hash = "#/dailycount/saved";
    };
  };
  draw();
}

// ---------- Saved counts ----------
let sm = today().slice(0, 7);
const countStatus = (ls) => { const v = ls.filter((l) => Number(l.variance) !== 0); if (!v.length) return ["No variance", "pill-ok"];
  const open = v.filter((l) => !l.adj_id).length; return open ? [`${open} to review`, "pill-warn"] : ["Adjusted", "pill"]; };
async function saved(pane) {
  const [from, to] = monthRange(sm);
  const { data, error } = await sb.from("daily_counts").select("*,categories(name),profiles(full_name),daily_count_lines(*,items(code,description,uom),adjustments(adj_no,status))")
    .eq("warehouse_id", state.warehouse.id).is("archived_at", null).gte("count_date", from).lte("count_date", to).order("count_date", { ascending: false }).order("created_at", { ascending: false });
  if (error) { pane.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  pane.innerHTML = `<section class="panel"><div class="toolbar"><h2 class="grow" style="margin:0">Saved counts</h2><label>Month<input type="month" id="sm" value="${sm}"></label></div>
    ${data.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Category</th><th>Counted by</th><th class="n">Items</th><th class="n">Variances</th><th>Status</th><th></th></tr></thead>
    <tbody>${data.map((c) => { const [t, k] = countStatus(c.daily_count_lines); return `<tr><td>${fmtDate(c.count_date)}</td><td>${esc(c.categories?.name || "")}</td><td>${esc(c.profiles?.full_name || "")}</td>
      <td class="n">${c.daily_count_lines.length}</td><td class="n">${c.daily_count_lines.filter((l) => Number(l.variance) !== 0).length}</td><td><span class="pill ${k}">${t}</span></td>
      <td><button class="btn btn-sm" data-v="${c.id}">View</button></td></tr>`; }).join("")}</tbody></table></div>` : `<p class="empty">No daily counts this month.</p>`}</section>`;
  $("#sm", pane).onchange = (e) => { if (e.target.value) { sm = e.target.value; saved(pane); } };
  $$("[data-v]", pane).forEach((b) => (b.onclick = () => view(data.find((c) => c.id === b.dataset.v), pane)));
}
function view(c, pane) {
  const ls = [...c.daily_count_lines].sort((a, b) => (a.location || "~").localeCompare(b.location || "~") || a.items.code.localeCompare(b.items.code));
  const table = (forPrint) => `<table class="${forPrint ? "small" : ""}"><thead><tr><th>Code</th><th>Description</th><th>U/M</th><th>Location</th><th class="n">System</th><th class="n">Actual</th><th class="n">Variance</th><th>Remarks</th>${forPrint ? "" : "<th></th>"}</tr></thead>
    <tbody>${ls.map((l) => `<tr><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td><td>${esc(l.location || "")}</td>
      <td class="n">${qty(l.system_qty)}</td><td class="n">${qty(l.actual_qty)}</td><td class="n" style="color:${l.variance < 0 ? "var(--bad)" : l.variance > 0 ? "var(--ok)" : ""}">${Number(l.variance) ? sign(l.variance) : "0"}</td>
      <td>${esc(l.remarks || "")}</td>${forPrint ? "" : `<td>${l.adj_id ? `<span class="pill">${esc(l.adjustments?.adj_no || "")} ${esc(l.adjustments?.status || "")}</span>`
        : Number(l.variance) && canAdj() ? `<button class="btn btn-sm btn-primary" data-adj="${l.id}">Create adjustment</button>` : ""}</td>`}</tr>`).join("")}</tbody></table>`;
  const head = `<p><b>${esc(c.categories?.name || "")}</b> · Count date: ${fmtDate(c.count_date)} · Counted by ${esc(c.profiles?.full_name || "")} · ${esc(state.warehouse.code)}</p>`;
  const d = dialog(`<h2>Daily count</h2>${head}<div class="table-wrap">${table(false)}</div>
    <p class="muted">The adjustment uses the variance counted that day (Add or Deduct). ${role() === "auditor" ? "Your adjustments wait for an admin's approval." : ""}</p>
    <div class="actions"><button class="btn" data-close>Close</button><button class="btn btn-primary" id="vp">Print</button></div>`, { wide: true });
  $("#vp", d).onclick = () => printForm("Daily Physical Count", head + table(true) + `<div class="sign"><div>Counted by<br><b>${esc(c.profiles?.full_name || "")}</b></div><div>Verified by</div><div>Noted by<br><b>${esc(state.settings.notedBy || "")}</b></div></div>`);
  $$("[data-adj]", d).forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    const { data, error } = await sb.rpc("adjust_daily_line", { p_line: b.dataset.adj });
    if (error) { b.disabled = false; return toast(errText(error), "bad"); }
    toast(data.status === "approved" ? `${data.adj_no} applied. Stock updated.` : `${data.adj_no} submitted for approval.`);
    d.close(); saved(pane);
  }));
}
