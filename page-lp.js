// Local purchase (D4, D8, D22): the warehouse records what the Site Engineer bought locally.
// Adds to this warehouse's stock; every LP is notified to the IM Head and charged to a project.
import { sb, state, esc, $, $$, qty, money, toast, errText, canEdit, today, fmtDate, when, projectName, projectOptions, exportXlsx, searchTerm, printForm } from "./lib.js";
import { linesEditor } from "./lines.js";

let view = { q: "", from: "", to: "" };

export async function render(el, [id] = []) {
  if (id === "new") return form(el);
  if (id) return detail(el, id);
  const w = state.warehouse;
  el.innerHTML = `
    <div class="page-head"><div><h1>Local purchase</h1>
      <p>Items the Site Engineer bought locally for <b>${esc(w.code)}</b>. Each one adds to this warehouse's stock and is notified to the IM Head.</p></div>
      <div class="actions" style="margin:0">${canEdit() ? `<a class="btn btn-primary" href="#/lp/new">Record local purchase</a>` : ""}</div></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="LP no., supplier, OR / SI no., purchased by" value="${esc(view.q)}"></label>
        <label>From<input id="from" type="date" value="${esc(view.from)}"></label>
        <label>To<input id="to" type="date" value="${esc(view.to)}"></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div id="stats" class="stats"></div>
      <div id="list"><p class="muted">Loading…</p></div>
    </section>`;
  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; load(); }, 300); });
  $("#from").onchange = (e) => { view.from = e.target.value; load(); };
  $("#to").onchange = (e) => { view.to = e.target.value; load(); };
  $("#exp").onclick = async () => {
    const data = await query();
    exportXlsx(`local-purchases-${w.code}.xlsx`, "Local purchases", data.map((d) => ({ "LP no.": d.doc_no, Date: d.doc_date, Supplier: d.supplier,
      "OR / SI no.": d.si_no, "Purchased by": d.purchased_by, Project: projectName(d.project_id), Amount: total(d) })));
  };
  await load();
}
const total = (d) => (d.document_lines || []).reduce((a, l) => a + Number(l.amount), 0);

async function query() {
  let q = sb.from("documents").select("id,doc_no,doc_date,supplier,si_no,purchased_by,project_id,document_lines(amount)")
    .eq("warehouse_id", state.warehouse.id).eq("doc_type", "LP").is("archived_at", null).order("doc_date", { ascending: false }).order("created_at", { ascending: false }).limit(500);
  if (view.from) q = q.gte("doc_date", view.from);
  if (view.to) q = q.lte("doc_date", view.to);
  const s = searchTerm(view.q);
  if (s) q = q.or(`doc_no.ilike.%${s}%,supplier.ilike.%${s}%,si_no.ilike.%${s}%,purchased_by.ilike.%${s}%`);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

async function load() {
  const box = $("#list");
  let data;
  try { data = await query(); } catch (e) { box.innerHTML = `<p class="note note-bad">${esc(errText(e))}</p>`; return; }
  if (!$("#list")) return;
  const sum = data.reduce((a, d) => a + total(d), 0);
  $("#stats").innerHTML = `<div class="stat"><b>${data.length}</b><span>Local purchases</span></div><div class="stat"><b>₱${money(sum)}</b><span>Total amount</span></div>`;
  if (!data.length) { box.innerHTML = `<p class="empty">No local purchases yet.</p>`; return; }
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>LP no.</th><th>Date</th><th>Supplier</th><th>OR / SI no.</th><th>Purchased by</th><th>Project</th><th class="n">Amount</th></tr></thead>
    <tbody>${data.map((d) => `<tr class="clickable" data-id="${d.id}"><td class="code">${esc(d.doc_no)}</td><td>${fmtDate(d.doc_date)}</td><td>${esc(d.supplier || "")}</td>
      <td>${esc(d.si_no || "")}</td><td>${esc(d.purchased_by || "")}</td><td>${esc(projectName(d.project_id))}</td><td class="n">${money(total(d))}</td></tr>`).join("")}</tbody></table></div>`;
  $$("tr[data-id]", box).forEach((tr) => (tr.onclick = () => (location.hash = "#/lp/" + tr.dataset.id)));
}

async function form(el) {
  if (!canEdit()) { el.innerHTML = `<p class="note note-bad">You can't record local purchases.</p>`; return; }
  const w = state.warehouse;
  const { data: next } = await sb.rpc("peek_doc_no", { p_wh: w.id, p_type: "LP" });
  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/lp">← Local purchase</a></p><h1>Record local purchase</h1>
      <p>The purchase is posted to <b>${esc(w.code)}</b>'s stock when you save, and the IM Head is notified.</p></div>
      <div style="text-align:right"><small class="muted">LP no. (assigned on save)</small><div class="rrno">${esc(next || "")}</div></div></div>
    <section class="panel">
      <form id="f" autocomplete="off">
        <div class="grid4">
          <label>Date purchased *<input name="doc_date" type="date" required value="${today()}"></label>
          <label>OR / SI no. *<input name="si_no" required></label>
          <label class="span2">Supplier *<input name="supplier" required></label>
          <label>Purchased by (Site Engineer) *<input name="purchased_by" required></label>
          <label>Charged to project<select name="project_id">${projectOptions(null)}</select></label>
          <label class="span2">Remarks<input name="remarks"></label>
        </div>
        <div id="lines" style="margin-top:12px"></div>
        <p class="muted" style="font-size:13px">Item not in the list? It must be in the master list first (Item list → Request a new item, or Upload item list).</p>
        <p class="note note-bad hidden" id="err"></p>
        <div class="actions"><a class="btn" href="#/lp">Cancel</a><button class="btn btn-primary">Save local purchase</button></div>
      </form>
    </section>`;
  const ed = linesEditor({ cost: true, remarks: true, catalog: true });
  $("#lines", el).appendChild(ed.el);
  const f = $("#f", el);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#err", el);
    err.classList.add("hidden");
    let ls;
    try { ls = await ed.get(); } catch (x) { err.textContent = x.message; return err.classList.remove("hidden"); }
    const btn = f.querySelector(".btn-primary"); btn.disabled = true;
    const { data, error } = await sb.rpc("save_lp", { p: { warehouse_id: w.id, doc_date: f.doc_date.value, supplier: f.supplier.value, si_no: f.si_no.value,
      purchased_by: f.purchased_by.value, project_id: f.project_id.value || null, remarks: f.remarks.value, lines: ls } });
    btn.disabled = false;
    if (error) { err.textContent = errText(error); return err.classList.remove("hidden"); }
    toast("Local purchase saved. The items were added to stock and the IM Head was notified.");
    location.hash = "#/lp/" + data;
  });
}

async function detail(el, id) {
  const [{ data: d, error }, { data: lines }] = await Promise.all([
    sb.from("documents").select("*,wh:warehouses!documents_warehouse_id_fkey(code,name),poster:profiles!documents_posted_by_fkey(full_name)").eq("id", id).maybeSingle(),
    sb.from("document_lines").select("qty,unit_cost,amount,remarks,items(code,description,uom)").eq("doc_id", id).order("sort"),
  ]);
  if (error || !d) { el.innerHTML = `<p class="note note-bad">${esc(error ? errText(error) : "Not found.")}</p>`; return; }
  const tot = lines.reduce((a, l) => a + Number(l.amount), 0);
  el.innerHTML = `
    <div class="page-head"><div><p><a href="#/lp">← Local purchase</a></p><h1>Local purchase ${esc(d.doc_no)}</h1></div>
      <div class="actions" style="margin:0"><button class="btn btn-primary" id="print">Print</button></div></div>
    <section class="panel">
      <div class="detail">
        <div><small>Date purchased</small><b>${fmtDate(d.doc_date)}</b></div><div><small>Supplier</small><b>${esc(d.supplier)}</b></div>
        <div><small>OR / SI no.</small><b>${esc(d.si_no)}</b></div><div><small>Purchased by</small><b>${esc(d.purchased_by)}</b></div>
        <div><small>Project</small><b>${esc(projectName(d.project_id) || "—")}</b></div><div><small>Recorded</small><b>${esc(d.poster?.full_name || "")} · ${when(d.posted_at)}</b></div>
        ${d.remarks ? `<div><small>Remarks</small><b>${esc(d.remarks)}</b></div>` : ""}
      </div>
      <div class="table-wrap"><table><thead><tr><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Amount</th><th>Remarks</th></tr></thead>
        <tbody>${lines.map((l) => `<tr><td class="code">${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td><td class="n">${qty(l.qty)}</td>
          <td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td><td>${esc(l.remarks || "")}</td></tr>`).join("")}</tbody>
        <tfoot><tr><td colspan="5" class="n"><b>Total</b></td><td class="n"><b>${money(tot)}</b></td><td></td></tr></tfoot></table></div>
    </section>`;
  $("#print").onclick = () => printForm("Local Purchase " + d.doc_no, `
    <div class="meta"><div><b>LP no.:</b> ${esc(d.doc_no)}</div><div><b>Date:</b> ${fmtDate(d.doc_date)}</div><div><b>Warehouse:</b> ${esc(d.wh.code)}</div>
      <div><b>Supplier:</b> ${esc(d.supplier)}</div><div><b>OR / SI no.:</b> ${esc(d.si_no)}</div><div><b>Project:</b> ${esc(projectName(d.project_id))}</div></div>
    <table><thead><tr><th>#</th><th>Code</th><th>Description</th><th>U/M</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Amount</th></tr></thead>
      <tbody>${lines.map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.items.code)}</td><td>${esc(l.items.description)}</td><td>${esc(l.items.uom)}</td><td class="n">${qty(l.qty)}</td>
        <td class="n">${money(l.unit_cost)}</td><td class="n">${money(l.amount)}</td></tr>`).join("")}</tbody>
      <tfoot><tr><td colspan="6" class="n"><b>Total</b></td><td class="n"><b>${money(tot)}</b></td></tr></tfoot></table>
    ${d.remarks ? `<p><b>Remarks:</b> ${esc(d.remarks)}</p>` : ""}
    <div class="sign"><div>Purchased by<br>${esc(d.purchased_by)}</div><div>Received / recorded by<br>${esc(d.poster?.full_name || "")}</div><div>Noted by (IM Head)<br>&nbsp;</div></div>`);
}
