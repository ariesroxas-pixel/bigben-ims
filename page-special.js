// Special PO (the CW app's Purchase orders section, D56): Special PO items are held in the warehouse, not stocked,
// until released to the project / business unit on an MDR or TS.
// Tabs: Receive PO delivery (Receiving form, Special PO type) · Release (MDR / TS) · PO monitoring · MDR / TS monitoring.
import { sb, state, esc, $, $$, qty, money, toast, errText, canEdit, today, fmtDate, fetchAll, exportXlsx, exportSheets, printForm,
  projectName, projectOptions, catName, searchTerm, signBlock, monthRange } from "./lib.js";
import { issuePill } from "./page-issue.js";

const ST_PILL = { "Pending release": "pill-warn", "Partially released": "pill-gold", Released: "pill-ok", Rejected: "pill-bad", Voided: "pill-bad" };
const stPill = (s) => `<span class="pill ${ST_PILL[s] || ""}">${esc(s)}</span>`;
const tabs = (cur) => `<nav class="tabs">${[["receive", "Receive PO delivery", canEdit()], ["release", "Release (MDR / TS)", canEdit()], ["monitor", "PO monitoring", true], ["releases", "MDR / TS monitoring", true]]
  .filter((x) => x[2]).map(([k, l]) => `<a href="${k === "receive" ? "#/receiving/new/special" : "#/special/" + k}" class="${cur === k ? "on" : ""}">${l}</a>`).join("")}</nav>`;
const bus = () => state.settings.businessUnits || ["BUILDERS", "CONSTRUCTION"];
const daysAgo = (n) => { const d = new Date(Date.now() + 8 * 3600e3 - n * 864e5); return d.toISOString().slice(0, 10); };

// items for a list of rows with item_id
async function withItems(rows) {
  const ids = [...new Set(rows.map((r) => r.item_id))];
  const items = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data } = await sb.from("items").select("id,code,description,uom,category_id").in("id", ids.slice(i, i + 150));
    items.push(...(data || []));
  }
  const m = new Map(items.map((x) => [x.id, x]));
  rows.forEach((r) => (r.items = m.get(r.item_id) || { code: "?", description: "", uom: "" }));
  return rows;
}

export async function render(el, [tab, id] = []) {
  tab = tab || (canEdit() ? "release" : "monitor");
  if (tab === "release" && !canEdit()) tab = "monitor";
  el.innerHTML = `<div class="page-head"><div><h1>Special PO</h1><p>Special PO items are <b>not stock</b>: they wait in <b>${esc(state.warehouse.code)}</b> after delivery
    until they are released to the project / business unit on an MDR or TS (in part or in full). Each MDR / TS is approved by the IM Head before release.</p></div></div>
    ${tabs(tab)}<div id="pane"><p class="muted">Loading…</p></div>`;
  const pane = $("#pane", el);
  if (tab === "release") return release(pane, id);
  if (tab === "releases") return releases(pane);
  return monitor(pane);
}

// ---------------------------------------------------------------- Release (MDR / TS)
async function release(pane, docId) {
  const w = state.warehouse;
  let d = null, mine = [];
  if (docId) {
    const [a, b] = await Promise.all([sb.from("documents").select("*").eq("id", docId).maybeSingle(),
      sb.from("document_lines").select("src_line_id,qty,remarks").eq("doc_id", docId)]);
    d = a.data; mine = b.data || [];
    if (!d || !d.special) { pane.innerHTML = `<p class="note note-bad">Release not found.</p>`; return; }
    if (!["for_approval", "rejected"].includes(d.status)) { pane.innerHTML = `<p class="note note-bad">${d.doc_type} ${esc(d.doc_no)} can't be edited any more.</p>`; return; }
  }
  const [rows, { data: whs }] = await Promise.all([
    fetchAll(() => sb.from("special_lines").select("*").eq("warehouse_id", w.id).not("doc_status", "in", "(cancelled,voided)").gt("balance", 0).order("doc_date").order("rr_no")),
    sb.from("warehouses").select("id,code,name").eq("is_active", true).neq("id", w.id).order("sort").order("code")]);
  await withItems(rows);
  const own = new Map(mine.map((l) => [l.src_line_id, l]));
  rows.forEach((r) => { r.avail = Number(r.balance) - Number(r.pending) + Number(own.get(r.id)?.qty || 0); });
  const list = rows.filter((r) => r.avail > 0 || own.has(r.id));
  const type = d?.doc_type || "MDR";
  pane.innerHTML = `<section class="panel"><form id="rf" autocomplete="off">
    <div class="page-head" style="margin-bottom:8px"><div><h2 style="margin:0">${d ? `Edit ${d.doc_type} ${esc(d.doc_no)}` : "Release (MDR / TS)"}</h2>
      <p class="muted">Tick the items going out on this MDR or Transfer Slip. Lower a quantity to release part of it; the rest stays for later.</p></div>
      <div style="text-align:right"><small class="muted"><span id="tLbl">${type}</span># ${d ? "" : "(assigned on save)"}</small><div class="rrno" id="rno">${esc(d?.doc_no || "")}</div></div></div>
    <div class="grid4">
      <label>Document<select name="doc_type" ${d ? "disabled" : ""}><option value="MDR">MDR (Material Delivery Receipt)</option><option value="TS">TS (Transfer Slip)</option></select></label>
      <label>Date issued *<input type="date" name="doc_date" required max="${today()}" value="${esc(d?.doc_date || today())}"></label>
      <label>Time<input type="time" name="doc_time" value="${esc((d?.doc_time || "").slice(0, 5))}"></label>
      <label>Issuing warehouse / From<input name="from_text" value="${esc(d?.from_text || `${w.code} · ${w.name}`)}"></label>
      <label class="span2">To: project warehouse <small class="muted">(receives it with the MDR# / TS#)</small><select name="to_warehouse_id"><option value="">— not a warehouse —</option>
        ${(whs || []).map((x) => `<option value="${x.id}" ${x.id === d?.to_warehouse_id ? "selected" : ""}>${esc(x.code)} · ${esc(x.name)}</option>`).join("")}</select></label>
      <label>Business unit *<select name="business_unit"><option value="">Select…</option>${bus().map((b) => `<option ${b === d?.business_unit ? "selected" : ""}>${esc(b)}</option>`).join("")}</select></label>
      <label>Project<select name="project_id">${projectOptions(d?.project_id)}</select></label>
      <label>Plate No.<input name="plate_no" placeholder="or walk in" value="${esc(d?.plate_no)}"></label>
      <label>RS#<input name="ref_no" value="${esc(d?.ref_no)}"></label>
      <label>Released / prepared by<input name="released_by" value="${esc(d?.released_by || state.profile.full_name)}"></label>
      <label>Delivered / transferred by<input name="delivered_by" value="${esc(d?.delivered_by)}"></label>
      <label>Approved by<input name="approved_name" value="${esc(d?.approved_name || state.settings.notedBy || "")}"></label>
      <label>Received by / issued to<input name="received_by" value="${esc(d?.received_by || d?.issued_to)}"></label>
      <label class="span2">Remarks<input name="remarks" value="${esc(d?.remarks)}"></label>
    </div>
    <div class="toolbar" style="margin-top:12px"><label class="grow">Find<input type="search" id="rq" placeholder="PO#, supplier, item, project"></label></div>
    ${list.length ? `<div class="table-wrap tall"><table id="rt"><thead><tr><th></th><th>Received</th><th>PO#</th><th>Supplier</th><th>Item</th><th>Unit</th><th>Project</th><th>Category</th>
      <th class="n">Accepted</th><th class="n">Released</th><th class="n">Available</th><th class="n" style="width:110px">Release now</th><th>Remarks / condition before transfer</th></tr></thead>
      <tbody>${list.map((r) => { const o = own.get(r.id); return `<tr data-id="${r.id}" data-proj="${r.project_id || ""}">
        <td><input type="checkbox" class="ck" ${o ? "checked" : ""}></td><td>${fmtDate(r.doc_date)}<br><small class="muted">${esc(r.rr_no)}</small></td>
        <td>${esc(r.po_no || "")}</td><td>${esc(r.supplier || "")}</td><td><b class="code">${esc(r.items.code)}</b> ${esc(r.items.description)}</td><td>${esc(r.items.uom)}</td>
        <td>${esc(projectName(r.project_id))}</td><td>${esc(catName(r.category_id))}</td><td class="n">${qty(r.qty_accepted)}</td><td class="n">${qty(r.qty_released)}</td>
        <td class="n">${qty(r.avail)}${Number(r.pending) - Number(o?.qty || 0) > 0 ? `<br><small class="muted">${qty(Number(r.pending) - Number(o?.qty || 0))} on other slips</small>` : ""}</td>
        <td><input class="q n" type="number" min="0" step="any" max="${r.avail}" value="${o ? Number(o.qty) : ""}" ${o ? "" : "disabled"}></td>
        <td><input class="rm" value="${esc(o?.remarks || "")}"></td></tr>`; }).join("")}</tbody></table></div>`
      : `<p class="empty">No Special PO items are waiting for release in ${esc(w.code)}. Receive a Special PO delivery first.</p>`}
    <p class="note note-bad hidden" id="err"></p>
    <div class="actions"><span class="muted" id="rsum"></span>${d ? `<a class="btn" href="#/issue/${d.id}">Cancel</a>` : ""}<button class="btn btn-primary" ${list.length ? "" : "disabled"}>${d ? "Save and send for approval" : "Save release (send for approval)"}</button></div>
  </form></section>
  ${d ? "" : `<section class="panel"><h2>Recent MDR / TS releases</h2><div id="recent"><p class="muted">Loading…</p></div></section>`}`;
  const f = $("#rf", pane);
  f.doc_type.value = type;
  const peek = async () => { if (d) return; $("#tLbl", pane).textContent = f.doc_type.value; const { data } = await sb.rpc("peek_doc_no", { p_wh: w.id, p_type: f.doc_type.value }); $("#rno", pane).textContent = data || ""; };
  f.doc_type.onchange = peek; peek();
  const sum = () => {
    const ck = $$("#rt tbody tr", pane).filter((tr) => tr.querySelector(".ck").checked);
    const val = ck.reduce((a, tr) => a + Number(tr.querySelector(".q").value || 0) * Number(rows.find((r) => r.id === tr.dataset.id).unit_cost || 0), 0);
    $("#rsum", pane).textContent = ck.length ? `${ck.length} item(s) ticked · ₱${money(val)}` : "";
  };
  $$("#rt tbody tr", pane).forEach((tr) => {
    const ck = tr.querySelector(".ck"), q = tr.querySelector(".q"), r = rows.find((x) => x.id === tr.dataset.id);
    ck.onchange = () => {
      q.disabled = !ck.checked;
      if (ck.checked && !q.value) q.value = r.avail;
      if (!ck.checked) q.value = "";
      if (ck.checked && !f.project_id.value && tr.dataset.proj) f.project_id.value = tr.dataset.proj;
      if (ck.checked && !f.business_unit.value && r.business_unit) f.business_unit.value = r.business_unit;
      sum();
    };
    q.oninput = sum;
  });
  sum();
  $("#rq", pane).oninput = (e) => { const s = e.target.value.trim().toLowerCase();
    $$("#rt tbody tr", pane).forEach((tr) => { tr.hidden = !!s && !tr.textContent.toLowerCase().includes(s) && !tr.querySelector(".ck").checked; }); };
  f.to_warehouse_id.onchange = () => { if (f.to_warehouse_id.value && !f.received_by.value) f.received_by.value = ""; };
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", pane); err.classList.add("hidden");
    const fail = (m) => { err.textContent = m; err.classList.remove("hidden"); };
    const lines = [];
    for (const tr of $$("#rt tbody tr", pane)) {
      if (!tr.querySelector(".ck").checked) continue;
      const r = rows.find((x) => x.id === tr.dataset.id), q = Number(tr.querySelector(".q").value || 0);
      if (q <= 0) return fail(`${r.items.code}: enter the quantity to release, or untick it.`);
      if (q > r.avail + 1e-9) return fail(`${r.items.code} (PO ${r.po_no}): only ${qty(r.avail)} ${r.items.uom} left to release.`);
      lines.push({ src_line_id: r.id, qty: q, remarks: tr.querySelector(".rm").value });
    }
    if (!lines.length) return fail("Tick at least one item and enter the quantity to release.");
    if (!f.business_unit.value) return fail("Pick the business unit it is released to.");
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("save_issue", { p: { id: d?.id || null, special: true, doc_type: f.doc_type.value, warehouse_id: w.id,
      doc_date: f.doc_date.value, doc_time: f.doc_time.value || null, from_text: f.from_text.value, to_warehouse_id: f.to_warehouse_id.value || null,
      business_unit: f.business_unit.value, project_id: f.project_id.value || null, issued_to: f.to_warehouse_id.value ? "" : f.received_by.value,
      ref_type: "RS", ref_no: f.ref_no.value, plate_no: f.plate_no.value, released_by: f.released_by.value, delivered_by: f.delivered_by.value,
      approved_name: f.approved_name.value, received_by: f.received_by.value, remarks: f.remarks.value, lines } });
    btn.disabled = false;
    if (error) return fail(errText(error));
    toast(`${f.doc_type.value} saved and sent to the IM Head for approval. The items go out when it is released.`);
    location.hash = "#/issue/" + data;
  });
  if (!d) recent($("#recent", pane));
}
async function recent(box) {
  const { data } = await sb.from("documents").select("id,doc_type,doc_no,doc_date,status,issued_to,business_unit,project_id,released_by,document_lines(id),to_wh:warehouses!documents_to_warehouse_id_fkey(code)")
    .eq("warehouse_id", state.warehouse.id).eq("special", true).in("doc_type", ["MDR", "TS"]).order("created_at", { ascending: false }).limit(10);
  if (!box.isConnected) return;
  box.innerHTML = data?.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Document</th><th>Issued to</th><th>Project / BU</th><th class="n">Items</th><th>By</th><th>Status</th></tr></thead>
    <tbody>${data.map((r) => `<tr class="clickable" data-id="${r.id}"><td>${fmtDate(r.doc_date)}</td><td><span class="muted">${r.doc_type}</span> <b class="code">${esc(r.doc_no)}</b></td>
      <td>${esc(r.to_wh?.code || r.issued_to || "")}</td><td>${esc([projectName(r.project_id), r.business_unit].filter(Boolean).join(" · "))}</td><td class="n">${r.document_lines.length}</td>
      <td>${esc(r.released_by || "")}</td><td>${issuePill(r.status)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">No releases yet.</p>`;
  $$("tr[data-id]", box).forEach((tr) => (tr.onclick = () => (location.hash = "#/issue/" + tr.dataset.id)));
}

// ---------------------------------------------------------------- PO monitoring (per delivery line)
let mv = { from: daysAgo(30), to: today(), status: "open", project: "", bu: "", cat: "", q: "" };
async function monitor(pane) {
  const w = state.warehouse;
  const cats = state.categories.filter((c) => !w.item_categories?.length || w.item_categories.includes(c.id));
  pane.innerHTML = `<section class="panel">
    <form class="toolbar" id="mf" onsubmit="return false">
      <label>Received from<input type="date" name="from" value="${mv.from}"></label><label>to<input type="date" name="to" value="${mv.to}"></label>
      <label>Status<select name="status"><option value="open">With balance</option><option value="">All</option>${Object.keys(ST_PILL).map((s) => `<option>${s}</option>`).join("")}</select></label>
      <label>Project<select name="project"><option value="">All projects</option>${state.projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>
      <label>Business unit<select name="bu"><option value="">${esc(bus().join(" + "))}</option>${bus().map((b) => `<option>${esc(b)}</option>`).join("")}</select></label>
      <label>Category<select name="cat"><option value="">All categories</option>${cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></label>
      <label class="grow">Find<input type="search" name="q" placeholder="PO#, DR#, supplier, item, MDR#/TS#" value="${esc(mv.q)}"></label>
    </form>
    <p class="muted">Deliveries with a balance always show, whatever their date.</p>
    <div class="stats" id="mk"></div>
    <div class="toolbar"><button class="btn" id="mlog">Print Receiving Log</button><button class="btn" id="mpr">Print monitoring</button><button class="btn" id="mx">Export to Excel</button></div>
    <div id="mo"><p class="muted">Loading…</p></div></section>`;
  const f = $("#mf", pane);
  for (const k of ["status", "project", "bu", "cat"]) f[k].value = mv[k];
  let data = [], seq = 0;
  const load = async () => {
    const my = ++seq;
    const sel = "*";
    const [open, dated] = await Promise.all([
      fetchAll(() => sb.from("special_lines").select(sel).eq("warehouse_id", w.id).gt("balance", 0).not("doc_status", "in", "(cancelled,voided)")),
      fetchAll(() => { let x = sb.from("special_lines").select(sel).eq("warehouse_id", w.id); if (mv.from) x = x.gte("doc_date", mv.from); if (mv.to) x = x.lte("doc_date", mv.to); return x; })]);
    const m = new Map([...open, ...dated].map((r) => [r.id, r]));
    const got = [...m.values()].sort((a, b) => b.doc_date.localeCompare(a.doc_date) || b.rr_no.localeCompare(a.rr_no));
    await withItems(got);
    // MDR / TS that released each line
    const ids = got.map((r) => r.id), rel = [];
    for (let i = 0; i < ids.length; i += 150) {
      const { data: x } = await sb.from("document_lines").select("src_line_id,qty,documents!inner(id,doc_type,doc_no,doc_date,status)").in("src_line_id", ids.slice(i, i + 150));
      rel.push(...(x || []));
    }
    got.forEach((r) => (r.rel = rel.filter((x) => x.src_line_id === r.id && !["cancelled", "rejected", "voided"].includes(x.documents.status))));
    if (my !== seq || !pane.isConnected) return;
    data = got;
    draw();
  };
  const shown = () => {
    const s = mv.q.trim().toLowerCase();
    return data.filter((r) => (mv.status === "open" ? r.balance > 0 && r.status !== "Voided" : !mv.status || r.status === mv.status)
      && (!mv.project || r.project_id === mv.project) && (!mv.bu || r.business_unit === mv.bu) && (!mv.cat || String(r.category_id) === mv.cat)
      && (!s || [r.po_no, r.dr_no, r.si_no, r.rr_no, r.supplier, r.items.code, r.items.description, projectName(r.project_id), ...r.rel.map((x) => `${x.documents.doc_type}# ${x.documents.doc_no}`)]
        .some((v) => (v || "").toLowerCase().includes(s))));
  };
  const relText = (r) => r.rel.map((x) => `${x.documents.doc_type}# ${x.documents.doc_no} (${qty(x.qty)}${["for_approval", "approved"].includes(x.documents.status) ? ", not yet released" : ""})`).join(", ");
  const draw = () => {
    const list = shown(), live = list.filter((r) => r.status !== "Voided");
    $("#mk", pane).innerHTML = [["PO deliveries", new Set(live.map((r) => r.doc_id)).size, "received in the dates, plus open ones"], ["Items waiting", live.filter((r) => r.balance > 0).length, "still in the warehouse"],
      ["Value received", "₱" + money(live.reduce((a, r) => a + Number(r.amount), 0)), "accepted qty × cost"],
      ["Value released", "₱" + money(live.reduce((a, r) => a + Number(r.qty_released) * Number(r.unit_cost), 0)), "by MDR / TS"]]
      .map(([k, v, s]) => `<div class="stat"><span>${k}</span><b>${v}</b><small class="muted">${s}</small></div>`).join("");
    $("#mo", pane).innerHTML = list.length ? `<div class="table-wrap tall"><table><thead><tr><th>Received</th><th>PO#</th><th>DR#</th><th>Supplier</th><th>Item</th><th>Unit</th><th>Project</th><th>BU</th><th>Category</th>
      <th class="n">Delivered</th><th class="n">Accepted</th><th class="n">Rejected</th><th class="n">Cost</th><th class="n">Total</th><th>MDR / TS</th><th class="n">Balance</th><th>Status</th></tr></thead>
      <tbody>${list.map((r) => `<tr><td>${fmtDate(r.doc_date)}<br><a class="muted" href="#/receiving/${r.doc_id}">${esc(r.rr_no)}</a></td><td>${esc(r.po_no || "")}</td><td>${esc(r.dr_no || r.si_no || "")}</td>
        <td>${esc(r.supplier || "")}</td><td><b class="code">${esc(r.items.code)}</b> ${esc(r.items.description)}</td><td>${esc(r.items.uom)}</td><td>${esc(projectName(r.project_id))}</td>
        <td>${esc(r.business_unit || "")}</td><td>${esc(catName(r.category_id))}</td><td class="n">${qty(r.qty_delivered ?? r.qty_accepted)}</td><td class="n">${qty(r.qty_accepted)}</td>
        <td class="n">${Number(r.qty_rejected) ? qty(r.qty_rejected) : ""}</td><td class="n">${money(r.unit_cost)}</td><td class="n">${money(r.amount)}</td>
        <td>${r.rel.map((x) => `<a href="#/issue/${x.documents.id}">${x.documents.doc_type}# ${esc(x.documents.doc_no)}</a> (${qty(x.qty)})`).join("<br>")}</td>
        <td class="n"><b>${qty(r.balance)}</b></td><td>${stPill(r.status)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">No Special PO deliveries match the filters.</p>`;
  };
  let t;
  f.addEventListener("change", (e) => { if (e.target.name === "q") return; mv[e.target.name] = e.target.value; if (["from", "to"].includes(e.target.name)) load(); else draw(); });
  f.q.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { mv.q = f.q.value; draw(); }, 250); });
  const HEAD = ["Date", "RR no.", "Unit", "Qty", "Item code", "Item description", "Supplier", "DR#", "PO#", "Plate #", "Received by", "Inspected by", "Accepted", "Rejected",
    "Partial acceptance", "Remarks", "Requested by", "RS approved", "RS#", "Cost", "Total", "Project", "Business unit", "Category", "MDR / TS", "Released", "Balance", "Status"];
  const row = (r) => [r.doc_date, r.rr_no, r.items.uom, Number(r.qty_delivered ?? r.qty_accepted), r.items.code, r.items.description, r.supplier || "", r.dr_no || r.si_no || "",
    r.po_no || "", r.plate_no || "", r.received_by || "", r.inspected_by || "", Number(r.qty_accepted), Number(r.qty_rejected), r.receive_status === "Partially Accepted" ? "Yes" : "",
    r.remarks || "", r.requestor || "", r.approver || "", r.rs_no || "", Number(r.unit_cost), Number(r.amount), projectName(r.project_id), r.business_unit || "", catName(r.category_id),
    relText(r), Number(r.qty_released), Number(r.balance), r.status];
  $("#mx", pane).onclick = () => { const list = shown(); if (!list.length) return toast("Nothing to export.", "bad");
    exportSheets(`po-monitoring-${w.code}-${today()}.xlsx`, [{ name: "PO monitoring", rows: [HEAD, ...list.map(row)], cols: [11, 16, 7, 7, 12, 36, 24, 14, 12, 10, 16, 16, 9, 9, 9, 20, 16, 16, 10, 10, 12, 22, 14, 14, 28, 9, 9, 16] }]); };
  $("#mpr", pane).onclick = () => { const list = shown(); if (!list.length) return toast("Nothing to print.", "bad");
    printForm("Special PO monitoring", `<p>${esc(w.code)} · Received ${mv.from ? fmtDate(mv.from) : "start"} to ${fmtDate(mv.to || today())} (plus deliveries with a balance)</p>
      <table class="small"><thead><tr><th>Received</th><th>PO#</th><th>Supplier</th><th>Item</th><th>Unit</th><th>Project</th><th>BU</th><th class="n">Accepted</th><th class="n">Cost</th><th class="n">Total</th><th>MDR / TS</th><th class="n">Balance</th><th>Status</th></tr></thead>
      <tbody>${list.map((r) => `<tr><td>${fmtDate(r.doc_date)}</td><td>${esc(r.po_no || "")}</td><td>${esc(r.supplier || "")}</td><td>${esc(r.items.code)} ${esc(r.items.description)}</td><td>${esc(r.items.uom)}</td>
        <td>${esc(projectName(r.project_id))}</td><td>${esc(r.business_unit || "")}</td><td class="n">${qty(r.qty_accepted)}</td><td class="n">${money(r.unit_cost)}</td><td class="n">${money(r.amount)}</td>
        <td>${esc(relText(r))}</td><td class="n">${qty(r.balance)}</td><td>${esc(r.status)}</td></tr>`).join("")}</tbody></table>${signBlock({ name: state.profile?.full_name })}`, { landscape: true });
  };
  $("#mlog", pane).onclick = () => {
    const list = data.filter((r) => r.status !== "Voided" && (!mv.from || r.doc_date >= mv.from) && (!mv.to || r.doc_date <= mv.to) && (!mv.cat || String(r.category_id) === mv.cat));
    if (!list.length) return toast("No PO deliveries were received in these dates.", "bad");
    const s = state.settings, cat = mv.cat ? catName(Number(mv.cat)) : "";
    printForm("Receiving Log", `<div class="frm"><img src="${new URL("logo.png", location.href)}" alt=""><h1>RECEIVING LOG${cat ? " (" + esc(cat.toUpperCase()) + ")" : ""}</h1>
      <div class="code">${esc(s.rrFormCode || "")}<br>${esc(s.rrFormRev || "")}</div></div>
      <div class="pc"><span>Period Covered: ${mv.from ? fmtDate(mv.from) : "start"} to ${fmtDate(mv.to || today())}</span><span>Site Location: ${esc(s.siteLocation || "")}</span></div>
      <table class="small"><thead><tr><th>Date</th><th>Unit</th><th class="n">Qty</th><th>Item description</th><th>Supplier</th><th>DR#</th><th>PO#</th><th>Plate #</th><th>Received by</th><th>Inspected by</th>
        <th class="n">Accepted</th><th class="n">Rejected</th><th>Remarks</th><th>Requested by</th><th>RS approved</th><th class="n">Cost</th><th class="n">Total</th></tr></thead>
      <tbody>${list.map((r) => `<tr><td>${fmtDate(r.doc_date)}</td><td>${esc(r.items.uom)}</td><td class="n">${qty(r.qty_delivered ?? r.qty_accepted)}</td><td>${esc(r.items.code)} ${esc(r.items.description)}</td>
        <td>${esc(r.supplier || "")}</td><td>${esc(r.dr_no || r.si_no || "")}</td><td>${esc(r.po_no || "")}</td><td>${esc(r.plate_no || "")}</td><td>${esc(r.received_by || "")}</td><td>${esc(r.inspected_by || "")}</td>
        <td class="n">${qty(r.qty_accepted)}</td><td class="n">${Number(r.qty_rejected) ? qty(r.qty_rejected) : ""}</td><td>${esc(r.remarks || "")}</td><td>${esc(r.requestor || "")}</td><td>${esc(r.approver || "")}</td>
        <td class="n">${money(r.unit_cost)}</td><td class="n">${money(r.amount)}</td></tr>`).join("")}</tbody></table>${signBlock({ name: state.profile?.full_name })}`, { landscape: true, bare: true });
  };
  await load();
}

// ---------------------------------------------------------------- MDR / TS monitoring
let rv = { from: today().slice(0, 8) + "01", to: today(), doc: "", project: "", st: "active", q: "" };
async function releases(pane) {
  const w = state.warehouse;
  pane.innerHTML = `<section class="panel">
    <form class="toolbar" id="rmf" onsubmit="return false">
      <label>From<input type="date" name="from" value="${rv.from}"></label><label>to<input type="date" name="to" value="${rv.to}"></label>
      <label>Document<select name="doc"><option value="">MDR and TS</option><option>MDR</option><option>TS</option></select></label>
      <label>Project / BU<select name="project"><option value="">All</option></select></label>
      <label>Status<select name="st"><option value="active">Active</option><option value="released">Released</option><option value="waiting">For approval / to release</option><option value="cancelled">Cancelled / rejected / voided</option><option value="">All</option></select></label>
      <label class="grow">Find<input type="search" name="q" placeholder="MDR# / TS#, issued to, RS#, PO#, item" value="${esc(rv.q)}"></label>
      <button type="button" class="btn" id="rmx">Export to Excel</button>
    </form>
    <p class="muted">Type an MDR# or TS# to find it in any date.</p>
    <div class="stats" id="rmk"></div><div id="rmo"><p class="muted">Loading…</p></div></section>`;
  const f = $("#rmf", pane);
  f.doc.value = rv.doc; f.st.value = rv.st;
  let data = [], seq = 0;
  const sel = "id,doc_type,doc_no,doc_date,doc_time,status,issued_to,business_unit,project_id,ref_no,plate_no,released_by,received_by,remarks,to_wh:warehouses!documents_to_warehouse_id_fkey(code),document_lines(item_id,qty,amount,src_line_id,remarks)";
  const load = async () => {
    const my = ++seq;
    const num = /^\s*(mdr|ts)?\s*#?\s*([\w-]*\d[\w-]*)\s*$/i.exec(rv.q || "");
    const base = () => sb.from("documents").select(sel).eq("warehouse_id", w.id).eq("special", true).in("doc_type", ["MDR", "TS"]).is("archived_at", null);
    const [inDates, byNo] = await Promise.all([
      fetchAll(() => { let x = base(); if (rv.from) x = x.gte("doc_date", rv.from); if (rv.to) x = x.lte("doc_date", rv.to); return x.order("doc_date", { ascending: false }); }),
      num ? base().ilike("doc_no", `%${num[2]}%`).limit(50).then((r) => r.data || []) : Promise.resolve([])]);
    const m = new Map([...inDates, ...byNo].map((r) => [r.id, r]));
    const got = [...m.values()].sort((a, b) => b.doc_date.localeCompare(a.doc_date) || b.doc_no.localeCompare(a.doc_no));
    const lines = got.flatMap((d) => d.document_lines);
    await withItems(lines);
    const src = [...new Set(lines.map((l) => l.src_line_id).filter(Boolean))], po = new Map();
    for (let i = 0; i < src.length; i += 150) {
      const { data: x } = await sb.from("special_lines").select("id,po_no,supplier").in("id", src.slice(i, i + 150));
      (x || []).forEach((r) => po.set(r.id, r));
    }
    lines.forEach((l) => { l.po_no = po.get(l.src_line_id)?.po_no || ""; l.supplier = po.get(l.src_line_id)?.supplier || ""; });
    if (my !== seq || !pane.isConnected) return;
    data = got;
    const projs = [...new Set(data.map((d) => d.business_unit).filter(Boolean)), ...new Set(data.map((d) => projectName(d.project_id)).filter(Boolean))];
    const cur = rv.project;
    f.project.innerHTML = `<option value="">All</option>` + [...new Set(projs)].sort().map((p) => `<option ${p === cur ? "selected" : ""}>${esc(p)}</option>`).join("");
    draw();
  };
  const val = (d) => d.document_lines.reduce((a, l) => a + Number(l.amount || 0), 0);
  const shown = () => {
    const s = rv.q.trim().toLowerCase();
    return data.filter((d) => (!rv.doc || d.doc_type === rv.doc)
      && (!rv.project || d.business_unit === rv.project || projectName(d.project_id) === rv.project)
      && ({ active: !["cancelled", "rejected", "voided"].includes(d.status), released: ["posted", "in_transit", "received"].includes(d.status),
        waiting: ["for_approval", "approved"].includes(d.status), cancelled: ["cancelled", "rejected", "voided"].includes(d.status) }[rv.st] ?? true)
      && (!s || [`${d.doc_type}# ${d.doc_no}`, d.doc_no, d.issued_to, d.received_by, d.ref_no, d.business_unit, projectName(d.project_id), d.plate_no, d.remarks, d.to_wh?.code,
        ...d.document_lines.map((l) => `${l.po_no} ${l.items.code} ${l.items.description} ${l.supplier}`)].some((v) => (v || "").toLowerCase().includes(s.replace(/^(mdr|ts)\s*#?\s*/i, "")))));
  };
  const draw = () => {
    const list = shown(), live = list.filter((d) => !["cancelled", "rejected", "voided"].includes(d.status));
    $("#rmk", pane).innerHTML = [["MDR", live.filter((d) => d.doc_type === "MDR").length, "on these dates"], ["Transfer slips", live.filter((d) => d.doc_type === "TS").length, "on these dates"],
      ["Items", live.reduce((a, d) => a + d.document_lines.length, 0), "lines on these slips"], ["Value", "₱" + money(live.reduce((a, d) => a + val(d), 0)), "not cancelled"]]
      .map(([k, v, s]) => `<div class="stat"><span>${k}</span><b>${v}</b><small class="muted">${s}</small></div>`).join("");
    $("#rmo", pane).innerHTML = list.length ? `<div class="table-wrap tall"><table><thead><tr><th>Date</th><th>Document</th><th>Project / BU</th><th>Issued to</th><th>RS#</th><th>PO#</th><th>Items</th><th class="n">Value</th><th>Released by</th><th>Status</th><th></th></tr></thead>
      <tbody>${list.map((d) => `<tr><td>${fmtDate(d.doc_date)}</td><td><span class="muted">${d.doc_type}</span> <b class="code">${esc(d.doc_no)}</b></td>
        <td>${esc([projectName(d.project_id), d.business_unit].filter(Boolean).join(" · "))}</td><td>${esc(d.to_wh?.code || d.issued_to || d.received_by || "")}</td><td>${esc(d.ref_no || "")}</td>
        <td>${esc([...new Set(d.document_lines.map((l) => l.po_no).filter(Boolean))].join(", "))}</td>
        <td>${d.document_lines.map((l) => `${qty(l.qty)} ${esc(l.items.uom)} ${esc(l.items.code)}`).join("<br>")}</td><td class="n">${money(val(d))}</td><td>${esc(d.released_by || "")}</td>
        <td>${issuePill(d.status)}</td><td style="white-space:nowrap"><a class="btn btn-sm" href="#/issue/${d.id}">View</a>${canEdit() && ["for_approval", "rejected"].includes(d.status) ? ` <a class="btn btn-sm" href="#/special/release/${d.id}">Add items</a>` : ""}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="empty">No MDR / TS releases match the filters.</p>`;
  };
  let t;
  f.addEventListener("change", (e) => { if (e.target.name === "q") return; rv[e.target.name] = e.target.value; if (["from", "to"].includes(e.target.name)) load(); else draw(); });
  f.q.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { rv.q = f.q.value; load(); }, 300); });
  $("#rmx", pane).onclick = () => { const list = shown(); if (!list.length) return toast("Nothing to export.", "bad");
    exportXlsx(`mdr-ts-${w.code}-${today()}.xlsx`, "MDR TS", list.flatMap((d) => d.document_lines.map((l) => ({ Date: d.doc_date, Document: d.doc_type, "No.": d.doc_no,
      Status: d.status, "Project": projectName(d.project_id), "Business unit": d.business_unit || "", "Issued to": d.to_wh?.code || d.issued_to || d.received_by || "", "RS#": d.ref_no || "",
      "PO#": l.po_no, Supplier: l.supplier, Code: l.items.code, Description: l.items.description, "U/M": l.items.uom, Qty: Number(l.qty), Amount: Number(l.amount || 0),
      Remarks: l.remarks || "", "Plate #": d.plate_no || "", "Released by": d.released_by || "", "Received by": d.received_by || "" })))); };
  await load();
}
