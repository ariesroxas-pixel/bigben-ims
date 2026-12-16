// Reports (the Central Warehouse app's Reports, D53): Material utilization (MUR), Daily MUR (consumed), Stock status,
// Receiving register, Issuance register, Per business unit / project site. Filters, print forms and Excel as in the CW app.
import { sb, state, esc, $, $$, qty, money, errText, today, fmtDate, fetchAll, monthRange, catName, projectName,
  printForm, exportSheets, signBlock, STOCK_STATUS, stockPill } from "./lib.js";
import { load as loadStock } from "./page-stock.js";

const TABS = { mur: "Material utilization", dmur: "Daily MUR (consumed)", status: "Stock status", receiving: "Receiving register",
  issuance: "Issuance register", projects: "Per business unit / project site" };
const DONE = ["posted", "in_transit", "received"];
const IN = ["RR", "LP"], OUT = ["WS", "MDR"];
const [m0, m1] = monthRange(today().slice(0, 7));
let rp = { tab: "mur", from: m0, to: m1, cat: "", moving: false, dmurFirst: true };
let last = null;

const S = () => state.settings;
const D = (d) => fmtDate(d);
const dd = (d) => { const x = new Date(d + "T00:00:00"); return `${String(x.getDate()).padStart(2, "0")}-${x.toLocaleString("en-US", { month: "short" })}-${String(x.getFullYear()).slice(2)}`; };
function periodCovered(a, b) {
  const A = new Date(a + "T00:00:00"), B = new Date(b + "T00:00:00"), M = (x) => x.toLocaleString("en-US", { month: "long" }).toUpperCase();
  if (a === b) return `${M(A)} ${A.getDate()} ${A.getFullYear()}`;
  if (A.getMonth() === B.getMonth() && A.getFullYear() === B.getFullYear()) return `${M(A)} ${A.getDate()}-${B.getDate()} ${A.getFullYear()}`;
  return `${M(A)} ${A.getDate()} ${A.getFullYear()} - ${M(B)} ${B.getDate()} ${B.getFullYear()}`;
}
const splitCode = (c) => { const i = String(c || "").indexOf("Rev"); return i > 0 ? [c.slice(0, i).trim(), c.slice(i).trim()] : [c || "", ""]; };

export async function render(el, [tab] = []) {
  if (TABS[tab]) rp.tab = tab;
  const w = state.warehouse;
  const cats = state.categories.filter((c) => !w.item_categories?.length || w.item_categories.includes(c.id)).map((c) => c.name);
  el.innerHTML = `
    <div class="page-head"><div><h1>Reports</h1><p>Reports of <b>${esc(w.code)}</b>. Generate, then print or export to Excel.</p></div></div>
    <nav class="tabs">${Object.entries(TABS).map(([k, l]) => `<a href="#/reports/${k}" class="${rp.tab === k ? "on" : ""}">${esc(l)}</a>`).join("")}</nav>
    <section class="panel">
      <form class="toolbar" id="rf">
        <label>From *<input name="from" type="date" required value="${rp.from}"></label>
        <label>To *<input name="to" type="date" required value="${rp.to}"></label>
        <label>Category<select name="cat"><option value="">All categories</option>${cats.map((c) => `<option ${rp.cat === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
        <label class="chk" style="align-self:end"><input type="checkbox" name="moving" ${rp.moving ? "checked" : ""}> Only items with movement</label>
        <span class="grow"></span>
        <button class="btn btn-primary">Generate</button><button type="button" class="btn" id="pr">Print</button><button type="button" class="btn" id="ex">Export to Excel</button>
      </form>
      <div class="stats" id="summary" style="grid-template-columns:repeat(4,minmax(0,1fr))"></div>
      <div id="out" class="table-wrap tall"><p class="muted">Loading…</p></div>
    </section>`;
  const f = $("#rf", el);
  if (rp.tab === "dmur" && rp.dmurFirst) { rp.dmurFirst = false; rp.from = rp.to = today(); f.from.value = f.to.value = today(); }
  const go = async () => {
    rp = { ...rp, from: f.from.value, to: f.to.value, cat: f.cat.value, moving: f.moving.checked };
    const out = $("#out", el);
    if (rp.from > rp.to) { out.innerHTML = `<p class="note note-bad">The From date must be on or before the To date.</p>`; return; }
    last = null; out.innerHTML = `<p class="muted">Loading…</p>`; $("#summary", el).innerHTML = "";
    try { last = await BUILD[rp.tab](); } catch (e) { out.innerHTML = `<p class="note note-bad">${esc(errText(e))}</p>`; return; }
    if (!el.isConnected) return;
    $("#summary", el).innerHTML = last.tiles.map(([l, v]) => `<div class="stat"><span>${esc(l)}</span><b style="font-size:24px">${v}</b></div>`).join("");
    out.innerHTML = last.html;
  };
  f.addEventListener("submit", (e) => { e.preventDefault(); go(); });
  f.cat.onchange = go; f.moving.onchange = go;
  $("#pr", el).onclick = () => last && last.print();
  $("#ex", el).onclick = () => last && last.excel();
  go();
}

// ---------- shared data ----------
const catOk = (c) => !rp.cat || c === rp.cat;
async function stockData() {
  const w = state.warehouse;
  const [items, beg, mv] = await Promise.all([
    loadStock(w),
    sb.rpc("stock_as_of", { p_wh: w.id, p_date: rp.from }).then((r) => { if (r.error) throw r.error; return r.data; }),
    fetchAll(() => sb.from("move_detail").select("id,doc_date,doc_type,doc_no,item_id,qty,unit_cost,amount,party,ref_type,ref_no,remarks")
      .eq("warehouse_id", w.id).gte("doc_date", rp.from).lte("doc_date", rp.to).order("doc_date").order("id"))]);
  const begs = new Map(beg.map((b) => [b.item_id, b]));
  const merged = [];
  for (const m of mv) {
    const l = merged[merged.length - 1];
    if (l && l.doc_no === m.doc_no && l.item_id === m.item_id && Math.sign(l.qty) === Math.sign(Number(m.qty))) { l.qty += Number(m.qty); l.amount += Number(m.amount); }
    else merged.push({ ...m, qty: Number(m.qty), amount: Number(m.amount) });
  }
  const byItem = new Map();
  merged.forEach((m) => { if (!byItem.has(m.item_id)) byItem.set(m.item_id, []); byItem.get(m.item_id).push(m); });
  return items.filter((i) => catOk(i.category)).map((i) => {
    const b = begs.get(i.id), rows = byItem.get(i.id) || [];
    const begQ = Number(b?.qty || 0), begV = Number(b?.value || 0);
    return { ...i, begQ, begV, rows, endQ: begQ + rows.reduce((a, r) => a + r.qty, 0), endV: begV + rows.reduce((a, r) => a + r.amount, 0) };
  });
}
async function slips(type) {
  const w = state.warehouse;
  const docs = await fetchAll(() => sb.from("documents").select(`id,doc_no,doc_date,posted_at,status,supplier,dr_no,si_no,requestor,approver,received_by,released_by,delivered_by,
      inspected_by,plate_no,remarks,ref_type,ref_no,issued_to,project_id,to_wh:warehouses!documents_to_warehouse_id_fkey(code),requisitions(rs_no),purchase_orders(po_no),
      document_lines(qty,qty_delivered,receive_status,unit_cost,amount,remarks,item_id,sort,items(code,description,uom,category_id))`)
    .eq("warehouse_id", w.id).eq("doc_type", type).in("status", DONE).gte("doc_date", rp.from).lte("doc_date", rp.to).order("doc_date").order("doc_no"));
  const lines = [];
  docs.forEach((d) => (d.document_lines || []).sort((a, b) => a.sort - b.sort).forEach((l) => {
    const cat = catName(l.items?.category_id) || "Uncategorized";
    if (catOk(cat)) lines.push({ d, l, cat, dest: d.to_wh?.code || d.issued_to || "" });
  }));
  return { docs, lines };
}
const head = (title) => [[S().company || ""], [S().address || ""], [title], [rp.cat || "All categories"], [`Period covered: ${D(rp.from)} to ${D(rp.to)}`], [`Site location: ${state.warehouse.name}`], []];
const foot = () => [[], [`Prepared by: ${S().preparedBy || ""} (${S().preparedTitle || ""})`, "", "", `Checked by: ${S().checkedBy || ""} (${S().checkedTitle || ""})`, "", "", `Noted by: ${S().notedBy || ""} (${S().notedTitle || ""})`]];
const fileName = (k) => `${k === "mur" ? "MUR" : TABS[k].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "")}_${rp.from}_to_${rp.to}.xlsx`;
function genericPrint(title, table) {
  const w = state.warehouse;
  printForm(title, `<div class="pc"><span>${esc(rp.cat || "All categories")}</span><span>Period covered: ${D(rp.from)} to ${D(rp.to)}</span><span>Site location: ${esc(w.name)}</span></div>
    <div class="small">${table}</div>${signBlock()}`, { landscape: true });
}
const tableOnly = (html) => html.replace(/class="tall"/g, "");

// ---------- MUR ----------
const BUILD = {};
BUILD.mur = async () => {
  let data = await stockData();
  if (rp.moving) data = data.filter((i) => i.rows.length);
  const party = (r) => (r.doc_type === "OB" ? "Opening balance" : r.doc_type === "ADJ" ? `Adjustment: ${r.party || r.remarks || ""}` : r.party || "");
  const remark = (r) => (r.qty > 0 ? [r.party && r.doc_type === "RR" ? r.party : "", r.doc_no].filter(Boolean).join(" · ") : [r.doc_no, r.ref_no ? `${r.ref_type || "RS"}# ${r.ref_no}` : ""].filter(Boolean).join(" · "));
  let G = { inQ: 0, inA: 0, outQ: 0, outA: 0, begV: 0, endV: 0 };
  const body = [], xl = [];
  for (const i of data) {
    let bal = i.begQ;
    const t = { inQ: 0, inA: 0, outQ: 0, outA: 0 };
    body.push(`<tr class="grp"><td class="code">${esc(i.code)}</td><td>${esc(i.description)}</td><td>${esc(i.uom)}</td><td class="n">${qty(i.begQ)}</td><td colspan="10"></td><td class="n">${qty(i.begQ)}</td><td></td></tr>`);
    xl.push([i.code, i.description, i.uom, i.begQ, "", "", "", "", "", "", "", "", "", "", i.begQ, ""]);
    for (const r of i.rows) {
      bal += r.qty;
      const c = Math.abs(r.amount / (r.qty || 1));
      if (r.qty > 0) { t.inQ += r.qty; t.inA += r.amount; } else { t.outQ -= r.qty; t.outA -= r.amount; }
      const rc = r.qty > 0 ? [qty(r.qty), esc(party(r)), dd(r.doc_date), money(c), money(r.amount)] : ["", "", "", "", ""];
      const is = r.qty < 0 ? [qty(-r.qty), esc(party(r)), dd(r.doc_date), money(c), money(-r.amount)] : ["", "", "", "", ""];
      body.push(`<tr><td class="code muted">${esc(i.code)}</td><td></td><td></td><td></td>${rc.map((x, k) => `<td class="${k === 0 || k > 2 ? "n" : ""}">${x}</td>`).join("")}
        ${is.map((x, k) => `<td class="${k === 0 || k > 2 ? "n" : ""}">${x}</td>`).join("")}<td class="n">${qty(bal)}</td><td>${esc(remark(r))}</td></tr>`);
      xl.push([i.code, "", "", "", r.qty > 0 ? r.qty : "", r.qty > 0 ? party(r) : "", r.qty > 0 ? r.doc_date : "", r.qty > 0 ? c : "", r.qty > 0 ? r.amount : "",
        r.qty < 0 ? -r.qty : "", r.qty < 0 ? party(r) : "", r.qty < 0 ? r.doc_date : "", r.qty < 0 ? c : "", r.qty < 0 ? -r.amount : "", bal, remark(r)]);
    }
    body.push(`<tr class="sub"><td>Total ${esc(i.code)}</td><td>${esc(i.description)}</td><td></td><td class="n">${qty(i.begQ)}</td><td class="n">${qty(t.inQ)}</td><td colspan="3"></td><td class="n">${money(t.inA)}</td>
      <td class="n">${qty(t.outQ)}</td><td colspan="3"></td><td class="n">${money(t.outA)}</td><td class="n"><b>${qty(i.endQ)}</b></td><td></td></tr>`);
    xl.push([`Total ${i.code}`, i.description, "", i.begQ, t.inQ, "", "", "", t.inA, t.outQ, "", "", "", t.outA, i.endQ, ""]);
    G.inQ += t.inQ; G.inA += t.inA; G.outQ += t.outQ; G.outA += t.outA; G.begV += i.begV; G.endV += i.endV;
  }
  const html = data.length ? `<table class="mur"><thead><tr><th rowspan="2">Code</th><th rowspan="2">Description</th><th rowspan="2">U/M</th><th rowspan="2" class="n">Beg. bal</th>
      <th colspan="5" class="c">Received</th><th colspan="5" class="c">Issued</th><th rowspan="2" class="n">End. bal</th><th rowspan="2">Remarks</th></tr>
      <tr><th class="n">Qty</th><th>From</th><th>Date</th><th class="n">Cost</th><th class="n">Total cost</th><th class="n">Qty</th><th>To</th><th>Date</th><th class="n">Cost</th><th class="n">Total cost</th></tr></thead>
    <tbody>${body.join("")}</tbody><tfoot><tr><td colspan="4"><b>Grand total</b></td><td class="n">${qty(G.inQ)}</td><td colspan="3"></td><td class="n"><b>${money(G.inA)}</b></td>
      <td class="n">${qty(G.outQ)}</td><td colspan="3"></td><td class="n"><b>${money(G.outA)}</b></td><td colspan="2"><b>Ending value ₱${money(G.endV)}</b></td></tr></tfoot></table>`
    : `<p class="empty">No items for these filters.</p>`;
  return { html, tiles: [["Beginning value", "₱" + money(G.begV)], ["Received", "₱" + money(G.inA)], ["Issued", "₱" + money(G.outA)], ["Ending value", "₱" + money(G.endV)]],
    print: () => genericPrint(`Material Utilization Report  ${S().formCode || ""}`, tableOnly(html)),
    excel: () => exportSheets(fileName("mur"), [{ name: "Material utilization", rows: [...head(`MATERIAL UTILIZATION REPORT  ${S().formCode || ""}`),
      ["Code", "Description", "U/M", "Beg.Bal", "Rcv Qty", "From", "Date", "Cost", "Total Cost", "Iss Qty", "To", "Date", "Cost", "Total Cost", "End. Bal", "Remarks"],
      ...xl, [], ["Grand total", "", "", "", G.inQ, "", "", "", G.inA, G.outQ, "", "", "", G.outA, `Ending value ${money(G.endV)}`], ...foot()] }]) };
};

// ---------- Daily MUR (consumed): withdrawal slip lines by category ----------
function dmurForm(title, groups, cols, rowFn, emptyText) {
  const [code, rev] = splitCode(S().formCode);
  const s = S();
  const sig = `<div class="sign"><div><br><b>${esc((s.preparedBy || "").toUpperCase())}</b><br><small>${esc((s.preparedTitle || "Warehouseman").toUpperCase())}</small></div>
    <div><br><b>${esc((s.checkedBy || "").toUpperCase())}</b><br><small>${esc((s.checkedTitle || "In-Charge").toUpperCase())}</small></div>
    <div><br><b>${esc((s.notedBy || "").toUpperCase())}</b><br><small>${esc((s.notedTitle || "IM Head").toUpperCase())}</small></div></div>`;
  const pages = (groups.length ? groups : [[rp.cat || "ALL CATEGORIES", []]]).map(([cat, ls], k, all) => `<div class="${k < all.length - 1 ? "pb" : ""}">
    <div class="frm"><img src="${new URL("logo.png", location.href)}" alt=""><h1>${esc(title)} (${esc(String(cat).toUpperCase())})</h1><div class="code">${esc(code)}<br>${esc(rev)}</div></div>
    <div class="pc"><span>Period Covered : ${esc(periodCovered(rp.from, rp.to))}</span><span>Site Location : ${esc(s.siteLocation || "")}</span></div>
    <table class="small"><thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${ls.length ? ls.map(rowFn).join("") : `<tr><td colspan="${cols.length}">${emptyText}</td></tr>`}</tbody></table>${sig}</div>`).join("");
  printForm(title, pages, { landscape: true, bare: true });
}
const byCat = (lines) => { const g = new Map(); lines.forEach((x) => { if (!g.has(x.cat)) g.set(x.cat, []); g.get(x.cat).push(x); }); return [...g].sort((a, b) => a[0].localeCompare(b[0])); };
const wsRemarks = (x) => [x.d.doc_no, x.d.ref_no ? `${x.d.ref_type || "RS"}#${x.d.ref_no}` : "", x.d.plate_no, x.l.remarks || x.d.remarks].filter(Boolean).join(" ");
BUILD.dmur = async () => {
  const { docs, lines } = await slips("WS");
  const groups = byCat(lines), total = lines.reduce((a, x) => a + Number(x.l.amount), 0);
  const row = (x) => `<tr><td class="code">${esc(x.l.items?.code)}</td><td>${esc(x.l.items?.description)}</td><td>${esc(x.l.items?.uom)}</td><td class="n">${qty(x.l.qty)}</td>
    <td>${esc(x.dest)}</td><td>${dd(x.d.doc_date)}</td><td class="n">${money(x.l.unit_cost)}</td><td class="n">${money(x.l.amount)}</td><td>${esc(wsRemarks(x))}</td></tr>`;
  const cols = ["Code", "Description", "U/M", "Qty", "Location", "Date", "Cost", "Total cost", "Remarks"];
  const html = lines.length ? `<table><thead><tr>${cols.map((c, k) => `<th class="${[3, 6, 7].includes(k) ? "n" : ""}">${c}</th>`).join("")}</tr></thead>
    <tbody>${groups.map(([c, ls]) => `<tr class="grp"><td colspan="9"><b>${esc(c)}</b> (${ls.length} lines, ₱${money(ls.reduce((a, x) => a + Number(x.l.amount), 0))})</td></tr>${ls.map(row).join("")}`).join("")}</tbody></table>`
    : `<p class="empty">No items were withdrawn in this period.</p>`;
  return { html, tiles: [["Categories", groups.length], ["Withdrawal slips", new Set(lines.map((x) => x.d.doc_no)).size], ["Lines", lines.length], ["Consumed value", "₱" + money(total)]],
    print: () => dmurForm("MATERIAL UTILIZATION REPORT", groups, ["CODE", "Description", "U/M", "QTY", "LOCATION", "DATE", "COST", "TOTAL COST", "REMARKS"],
      (x) => `<tr><td>${esc(x.l.items?.code)}</td><td>${esc(x.l.items?.description)}</td><td>${esc(x.l.items?.uom)}</td><td class="n">${qty(x.l.qty)}</td><td>${esc(x.dest)}</td>
        <td>${dd(x.d.doc_date)}</td><td class="n">${money(x.l.unit_cost)}</td><td class="n">${money(x.l.amount)}</td><td>${esc(wsRemarks(x))}</td></tr>`, "No items were withdrawn in this period."),
    excel: () => { const [code, rev] = splitCode(S().formCode);
      exportSheets(fileName("dmur"), [{ name: "Daily MUR", rows: [[S().company || ""], [`MATERIAL UTILIZATION REPORT (${(rp.cat || "ALL CATEGORIES").toUpperCase()})  ${code}  ${rev}`],
        [`Period Covered: ${periodCovered(rp.from, rp.to)}`], [`Site Location: ${S().siteLocation || ""}`], [],
        ["Category", "Code", "Description", "U/M", "Qty", "Location", "Date", "Cost", "Total Cost", "Remarks"],
        ...lines.map((x) => [x.cat, x.l.items?.code, x.l.items?.description, x.l.items?.uom, Number(x.l.qty), x.dest, x.d.doc_date, Number(x.l.unit_cost), Number(x.l.amount), wsRemarks(x)]), ...foot()] }]); } };
};

// ---------- Stock status ----------
BUILD.status = async () => {
  let data = await stockData();
  if (rp.moving) data = data.filter((i) => i.rows.length);
  const rows = data.map((i) => {
    const sum = (f) => i.rows.filter(f).reduce((a, r) => a + r.qty, 0);
    const delivered = sum((r) => IN.includes(r.doc_type) || (r.doc_type === "TS" && r.qty > 0));
    const issued = -sum((r) => OUT.includes(r.doc_type) || (r.doc_type === "TS" && r.qty < 0));
    const adjusted = sum((r) => r.doc_type === "ADJ" || r.doc_type === "OB" || ["RET", "DMG", "DSP"].includes(r.doc_type));
    const n = new Set(i.rows.filter((r) => r.qty < 0 && !["ADJ", "DMG"].includes(r.doc_type)).map((r) => r.doc_no)).size;
    const st = i.endQ <= 0 ? "out" : i.rop > 0 && i.endQ <= i.rop ? "buy" : "ok";
    const sug = i.rop > 0 && i.endQ <= i.rop ? Math.max(1, i.reorder_qty > 0 ? i.reorder_qty : Math.ceil(2 * i.rop - i.endQ)) : 0;
    return { i, delivered, issued, adjusted, st, sug, move: n >= 3 ? "Fast moving" : n >= 1 ? "Slow moving" : "Non moving" };
  });
  const cols = ["Code", "Description", "U/M", "Beginning", "New delivery", "Issued", "Adjusted", "Ending", "Minimum", "Reorder point", "Status", "Movement", "Suggested order", "Value", "Location"];
  const html = rows.length ? `<table><thead><tr>${cols.map((c, k) => `<th class="${(k >= 3 && k <= 9) || k === 12 || k === 13 ? "n" : ""}">${c}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr><td class="code">${esc(r.i.code)}</td><td>${esc(r.i.description)}</td><td>${esc(r.i.uom)}</td><td class="n">${qty(r.i.begQ)}</td>
      <td class="n">${r.delivered ? qty(r.delivered) : ""}</td><td class="n">${r.issued ? qty(r.issued) : ""}</td><td class="n">${r.adjusted ? qty(r.adjusted) : ""}</td>
      <td class="n"><b>${qty(r.i.endQ)}</b></td><td class="n">${r.i.min ? qty(r.i.min) : ""}</td><td class="n">${r.i.rop ? qty(r.i.rop) : ""}</td><td>${stockPill(r.st)}</td>
      <td>${r.move}</td><td class="n">${r.sug ? qty(r.sug) : ""}</td><td class="n">${money(r.i.endV)}</td><td>${esc(r.i.location)}</td></tr>`).join("")}</tbody></table>`
    : `<p class="empty">No items for these filters.</p>`;
  return { html, tiles: [["Items", rows.length], ["Need to purchase", rows.filter((r) => r.sug > 0).length], ["Out of stock", rows.filter((r) => r.st === "out").length], ["Non moving", rows.filter((r) => r.move === "Non moving").length]],
    print: () => genericPrint("Stock status", html),
    excel: () => exportSheets(fileName("status"), [{ name: "Stock status", rows: [...head("STOCK STATUS"), cols,
      ...rows.map((r) => [r.i.code, r.i.description, r.i.uom, r.i.begQ, r.delivered, r.issued, r.adjusted, r.i.endQ, r.i.min, r.i.rop, STOCK_STATUS[r.st][0], r.move, r.sug || "", r.i.endV, r.i.location]), ...foot()] }]) };
};

// ---------- Receiving register ----------
const rrRemarks = (x) => [x.d.doc_no, x.d.purchase_orders?.po_no ? `PO#${x.d.purchase_orders.po_no}` : "", x.d.dr_no || x.d.si_no ? `DR/SI#${x.d.dr_no || x.d.si_no}` : "",
  x.d.requisitions?.rs_no ? `RS#${x.d.requisitions.rs_no}` : "", x.l.remarks].filter(Boolean).join(" ");
BUILD.receiving = async () => {
  const { docs, lines } = await slips("RR");
  const rej = (x) => Math.max(0, Number(x.l.qty_delivered ?? x.l.qty) - Number(x.l.qty));
  const cols = ["RR no.", "Item description", "Date", "RS no.", "PO no.", "Supplier", "SI/DR", "Code", "U/M", "Delivered", "Status", "Accepted", "Rejected", "Unit price", "Total price", "Requestor", "Approver", "Received by"];
  const T = lines.reduce((a, x) => ({ del: a.del + Number(x.l.qty_delivered ?? x.l.qty), acc: a.acc + Number(x.l.qty), rej: a.rej + rej(x), tot: a.tot + Number(x.l.amount) }), { del: 0, acc: 0, rej: 0, tot: 0 });
  const html = lines.length ? `<table><thead><tr>${cols.map((c, k) => `<th class="${[9, 11, 12, 13, 14].includes(k) ? "n" : ""}">${c}</th>`).join("")}</tr></thead>
    <tbody>${lines.map((x) => `<tr><td class="code">${esc(x.d.doc_no)}</td><td>${esc(x.l.items?.description)}</td><td>${D(x.d.doc_date)}</td><td>${esc(x.d.requisitions?.rs_no || "")}</td>
      <td>${esc(x.d.purchase_orders?.po_no || "")}</td><td>${esc(x.d.supplier || "")}</td><td>${esc(x.d.dr_no || x.d.si_no || "")}</td><td>${esc(x.l.items?.code)}</td><td>${esc(x.l.items?.uom)}</td>
      <td class="n">${qty(x.l.qty_delivered ?? x.l.qty)}</td><td>${esc(x.l.receive_status || "Accepted")}</td><td class="n">${qty(x.l.qty)}</td><td class="n">${rej(x) ? qty(rej(x)) : ""}</td>
      <td class="n">${money(x.l.unit_cost)}</td><td class="n">${money(x.l.amount)}</td><td>${esc(x.d.requestor || "")}</td><td>${esc(x.d.approver || "")}</td><td>${esc(x.d.received_by || "")}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="9"><b>Total</b></td><td class="n">${qty(T.del)}</td><td></td><td class="n">${qty(T.acc)}</td><td class="n">${qty(T.rej)}</td><td></td><td class="n"><b>${money(T.tot)}</b></td><td colspan="3"></td></tr></tfoot></table>`
    : `<p class="empty">Nothing was received in this period.</p>`;
  const groups = byCat(lines.filter((x) => Number(x.l.qty) > 0));
  return { html, tiles: [["Deliveries", docs.length], ["Lines", lines.length], ["With rejections", docs.filter((d) => d.document_lines.some((l) => l.receive_status && l.receive_status !== "Accepted")).length], ["Accepted value", "₱" + money(T.tot)]],
    print: () => dmurForm("MATERIAL RECEIVING REPORT", groups, ["CODE", "Description", "U/M", "QTY", "SUPPLIER", "DATE", "COST", "TOTAL COST", "REMARKS"],
      (x) => `<tr><td>${esc(x.l.items?.code)}</td><td>${esc(x.l.items?.description)}</td><td>${esc(x.l.items?.uom)}</td><td class="n">${qty(x.l.qty)}</td><td>${esc(x.d.supplier || "")}</td>
        <td>${dd(x.d.doc_date)}</td><td class="n">${money(x.l.unit_cost)}</td><td class="n">${money(x.l.amount)}</td><td>${esc(rrRemarks(x))}</td></tr>`, "No items were received in this period."),
    excel: () => exportSheets(fileName("receiving"), [{ name: "Receiving register", rows: [...head("RECEIVING REGISTER"),
      ["RR No", "Date", "RS No", "PO No", "Supplier", "DR#", "Code", "Description", "U/M", "Delivered", "Status", "Accepted", "Rejected", "Unit Price", "Total Price", "Requestor", "Approver", "Received By", "Inspected By", "Plate #", "Remarks"],
      ...lines.map((x) => [x.d.doc_no, x.d.doc_date, x.d.requisitions?.rs_no || "", x.d.purchase_orders?.po_no || "", x.d.supplier || "", x.d.dr_no || x.d.si_no || "", x.l.items?.code, x.l.items?.description, x.l.items?.uom,
        Number(x.l.qty_delivered ?? x.l.qty), x.l.receive_status || "Accepted", Number(x.l.qty), rej(x), Number(x.l.unit_cost), Number(x.l.amount), x.d.requestor || "", x.d.approver || "", x.d.received_by || "", x.d.inspected_by || "", x.d.plate_no || "", x.l.remarks || x.d.remarks || ""]),
      [], ["Total", "", "", "", "", "", "", "", "", T.del, "", T.acc, T.rej, "", T.tot], ...foot()] }]) };
};

// ---------- Issuance register ----------
const hm = (ts) => (ts ? new Date(ts).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" }) : "");
BUILD.issuance = async () => {
  const { docs, lines } = await slips("WS");
  const w = state.warehouse, tot = lines.reduce((a, x) => a + Number(x.l.amount), 0), tq = lines.reduce((a, x) => a + Number(x.l.qty), 0);
  const cols = ["WS no.", "Item description", "Date", "Time", "Ref", "Issuing warehouse", "Receiving warehouse", "Business unit", "Code", "U/M", "Qty", "Unit cost", "Amount", "Plate no.", "Released by", "Delivered by", "Received by", "Remarks"];
  const html = lines.length ? `<table><thead><tr>${cols.map((c, k) => `<th class="${[10, 11, 12].includes(k) ? "n" : ""}">${c}</th>`).join("")}</tr></thead>
    <tbody>${lines.map((x) => `<tr><td class="code">${esc(x.d.doc_no)}</td><td>${esc(x.l.items?.description)}</td><td>${D(x.d.doc_date)}</td><td>${hm(x.d.posted_at)}</td>
      <td>${x.d.ref_no ? `${esc(x.d.ref_type || "RS")}# ${esc(x.d.ref_no)}` : ""}</td><td>${esc(w.code)}</td><td>${esc(x.dest)}</td><td>${x.d.project_id ? `<span class="pill">${esc(projectName(x.d.project_id))}</span>` : ""}</td>
      <td>${esc(x.l.items?.code)}</td><td>${esc(x.l.items?.uom)}</td><td class="n">${qty(x.l.qty)}</td><td class="n">${money(x.l.unit_cost)}</td><td class="n">${money(x.l.amount)}</td>
      <td>${esc(x.d.plate_no || "")}</td><td>${esc(x.d.released_by || "")}</td><td>${esc(x.d.delivered_by || "")}</td><td>${esc(x.d.received_by || "")}</td><td>${esc(x.l.remarks || x.d.remarks || "")}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="10"><b>Total (${docs.length} slips, ${lines.length} lines)</b></td><td class="n">${qty(tq)}</td><td></td><td class="n"><b>${money(tot)}</b></td><td colspan="5"></td></tr></tfoot></table>`
    : `<p class="empty">Nothing was issued in this period.</p>`;
  const groups = byCat(lines);
  return { html, tiles: [["Withdrawal slips", docs.length], ["Lines", lines.length], ["Destinations", new Set(lines.map((x) => x.dest)).size], ["Issued value", "₱" + money(tot)]],
    print: () => dmurForm("MATERIAL UTILIZATION REPORT", groups, ["CODE", "Description", "U/M", "QTY", "LOCATION", "DATE", "COST", "TOTAL COST", "REMARKS"],
      (x) => `<tr><td>${esc(x.l.items?.code)}</td><td>${esc(x.l.items?.description)}</td><td>${esc(x.l.items?.uom)}</td><td class="n">${qty(x.l.qty)}</td><td>${esc(x.dest)}</td>
        <td>${dd(x.d.doc_date)}</td><td class="n">${money(x.l.unit_cost)}</td><td class="n">${money(x.l.amount)}</td><td>${esc(wsRemarks(x))}</td></tr>`, "No items were withdrawn in this period."),
    excel: () => exportSheets(fileName("issuance"), [{ name: "Issuance register", rows: [...head("ISSUANCE REGISTER"),
      ["WS No", "Date", "Time", "Ref", "Issuing Warehouse", "Receiving Warehouse", "Business Unit", "Code", "Description", "U/M", "Qty", "Unit Cost", "Amount", "Plate No", "Released By", "Delivered By", "Received By", "Remarks"],
      ...lines.map((x) => [x.d.doc_no, x.d.doc_date, hm(x.d.posted_at), x.d.ref_no ? `${x.d.ref_type || "RS"}# ${x.d.ref_no}` : "", w.code, x.dest, projectName(x.d.project_id), x.l.items?.code, x.l.items?.description, x.l.items?.uom,
        Number(x.l.qty), Number(x.l.unit_cost), Number(x.l.amount), x.d.plate_no || "", x.d.released_by || "", x.d.delivered_by || "", x.d.received_by || "", x.l.remarks || x.d.remarks || ""]),
      [], ["Total", "", "", "", "", "", "", "", "", "", tq, "", tot], ...foot()] }]) };
};

// ---------- Per business unit / project site ----------
BUILD.projects = async () => {
  const { lines } = await slips("WS");
  const g = new Map();
  for (const x of lines) {
    const name = projectName(x.d.project_id) || "(business unit not set)";
    if (!g.has(name)) g.set(name, { name, ws: new Set(), dest: new Set(), items: new Map(), value: 0 });
    const b = g.get(name); b.ws.add(x.d.doc_no); if (x.dest) b.dest.add(x.dest); b.value += Number(x.l.amount);
    const k = x.l.items?.code; const it = b.items.get(k) || { code: k, desc: x.l.items?.description, uom: x.l.items?.uom, qty: 0, value: 0 };
    it.qty += Number(x.l.qty); it.value += Number(x.l.amount); b.items.set(k, it);
  }
  const bus = [...g.values()].sort((a, b) => b.value - a.value), total = bus.reduce((a, b) => a + b.value, 0);
  const pct = (v) => (total ? ((v / total) * 100).toFixed(1) : "0.0") + "%";
  const html = bus.length ? `<table><thead><tr><th>Business unit / project site</th><th>Receiving warehouses / departments</th><th class="n">Withdrawal slips</th><th class="n">Items</th><th class="n">Total value</th><th class="n">Share</th></tr></thead>
    <tbody>${bus.map((b) => `<tr><td class="${b.name.startsWith("(") ? "muted" : ""}"><b>${esc(b.name)}</b></td><td>${esc([...b.dest].join(", "))}</td><td class="n">${b.ws.size}</td><td class="n">${b.items.size}</td><td class="n">${money(b.value)}</td><td class="n">${pct(b.value)}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="2"><b>Grand total (${bus.length} business units)</b></td><td class="n">${bus.reduce((a, b) => a + b.ws.size, 0)}</td><td></td><td class="n"><b>${money(total)}</b></td><td class="n">100%</td></tr></tfoot></table>
    <h3 style="margin:16px 0 6px">Detail</h3>
    <table><thead><tr><th>Code</th><th>Item</th><th>Unit</th><th class="n">Qty</th><th class="n">Value</th></tr></thead>
    <tbody>${bus.map((b) => `<tr class="grp"><td colspan="5"><b>${esc(b.name)}</b> · ${b.ws.size} withdrawal slips · ${esc([...b.dest].join(", "))}</td></tr>
      ${[...b.items.values()].sort((x, y) => y.value - x.value || x.desc.localeCompare(y.desc)).map((i) => `<tr><td class="code">${esc(i.code)}</td><td>${esc(i.desc)}</td><td>${esc(i.uom)}</td><td class="n">${qty(i.qty)}</td><td class="n">${money(i.value)}</td></tr>`).join("")}
      <tr class="sub"><td colspan="4">Total ${esc(b.name)}</td><td class="n">${money(b.value)}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="4"><b>Grand total</b></td><td class="n"><b>${money(total)}</b></td></tr></tfoot></table>`
    : `<p class="empty">Nothing was issued in this period.</p>`;
  return { html, tiles: [["Business units / sites", bus.length], ["Withdrawal slips", new Set(lines.map((x) => x.d.doc_no)).size], ["Biggest", esc(bus[0]?.name || "—")], ["Total value issued", "₱" + money(total)]],
    print: () => genericPrint("Per business unit / project site", html),
    excel: () => exportSheets(fileName("projects"), [{ name: "Per business unit", rows: [...head("PER BUSINESS UNIT / PROJECT SITE"),
      ["Business unit / project site", "Receiving warehouses / departments", "Withdrawal slips", "Items", "Total value", "Share %"],
      ...bus.map((b) => [b.name, [...b.dest].join(", "), b.ws.size, b.items.size, b.value, pct(b.value)]), ["Grand total", "", "", "", total, "100%"], [],
      ["Business unit / project site", "Code", "Item", "Unit", "Qty (pcs)", "Value"],
      ...bus.flatMap((b) => [...[...b.items.values()].map((i) => [b.name, i.code, i.desc, i.uom, i.qty, i.value]), [`Total ${b.name}`, "", "", "", "", b.value]]), ["Grand total", "", "", "", "", total], ...foot()] }]) };
};
