// Archive (as in the CW app, D58): the admin archives records dated before a month (the last 3 months stay live);
// a backup file downloads; dates before it are locked. Everyone can search the archive.
import { sb, state, esc, $, qty, money, toast, errText, confirmBox, isAdmin, fmtDate, when, fetchAll, exportXlsx, searchTerm, projectName } from "./lib.js";

const KINDS = [
  { k: "RR", label: "Receiving reports (RR)", t: "doc", types: ["RR"], link: (d) => "#/receiving/" + d.id },
  { k: "ISS", label: "Issued slips (WS / MDR / TS)", t: "doc", types: ["WS", "MDR", "TS"], link: (d) => "#/issue/" + d.id },
  { k: "LP", label: "Local purchases", t: "doc", types: ["LP"], link: (d) => "#/lp/" + d.id },
  { k: "RS", label: "Requisition slips (RS)", t: "rs", link: (d) => "#/rs/" + d.id },
  { k: "PO", label: "Purchase orders (PO)", t: "po", link: (d) => "#/po/" + d.id },
  { k: "ADJ", label: "Adjustments", t: "adj" },
  { k: "DC", label: "Daily counts", t: "dc" },
  { k: "MV", label: "Stock movements (item)", t: "mv" },
];
const firstOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
// the latest month that can be archived: 3 months before this month
const latest = () => { const n = new Date(Date.now() + 8 * 3600e3); return firstOf(new Date(n.getUTCFullYear(), n.getUTCMonth() - 3, 1)); };
const cutoff = () => state.settings.archivedBefore || "";

let last = { kind: null, rows: [] };

export async function render(el) {
  const admin = isAdmin();
  const c = cutoff();
  const def = (c && c > latest() ? c : latest()).slice(0, 7);
  el.innerHTML = `
    <div class="page-head"><div><h1>${admin ? "Archive old data" : "Archive"}</h1>
      <p>Old records leave the working lists so they stay short and fast. Stock on hand, stock cards and reports still count them.</p></div></div>
    <section class="panel"><h2>Archive</h2><div id="arcState"><p class="muted">Loading…</p></div></section>
    ${admin ? `<section class="panel">
      <h2>Archive old records</h2>
      <p>Slips, RS, PO, adjustments and daily counts dated before the month you pick go to the archive, <b>for every warehouse</b>. The last 3 months always stay live.
        Slips still waiting for approval, release or receipt, pending adjustments, open RS, PO with items still to deliver and Special PO items still to release stay live.
        After this, <b>nobody can add, edit or void records dated before that month</b>. A backup file downloads when it finishes: keep it.</p>
      <div class="grid4"><label>Archive records before<input type="month" id="arcCut" value="${def}" max="${latest().slice(0, 7)}"></label></div>
      <div class="actions"><button class="btn btn-primary" id="arcGo">Archive</button></div>
      <p class="muted" id="arcProg" aria-live="polite"></p>
    </section>` : ""}
    <section class="panel">
      <h2>Search the archive</h2>
      <p class="muted">${esc(state.warehouse.code)} only. Open a record to see and print it.</p>
      <form id="arcQ" class="toolbar">
        <label>Record<select name="kind">${KINDS.map((x) => `<option value="${x.k}">${esc(x.label)}</option>`).join("")}</select></label>
        <label>From<input type="date" name="from"></label>
        <label>To<input type="date" name="to"></label>
        <label class="grow">Find <small class="muted">number, supplier, name or item code</small><input name="q" type="search" autocomplete="off"></label>
        <button class="btn btn-primary">Search</button>
        <button type="button" class="btn" id="arcX">Export to Excel</button>
      </form>
      <p class="muted" id="arcCount"></p>
      <div id="arcOut"></div>
    </section>`;
  drawState(el);
  $("#arcQ", el).addEventListener("submit", (e) => { e.preventDefault(); search(el, Object.fromEntries(new FormData(e.target))); });
  $("#arcX", el).onclick = () => exportRows();
  if (admin) $("#arcGo", el).onclick = () => runArchive(el);
}

async function drawState(el) {
  const { data: runs } = await sb.from("archive_runs").select("*").order("at", { ascending: false });
  const box = $("#arcState", el);
  if (!box) return;
  const c = cutoff();
  const total = (r) => Object.values(r.counts || {}).reduce((a, n) => a + Number(n || 0), 0);
  box.innerHTML = (c ? `<p>Records dated before <b>${fmtDate(c)}</b> are archived. They no longer show in the working lists; look them up below.
      New records, corrections and voids can't be dated before ${fmtDate(c)}.</p>` : `<p>Nothing is archived yet. Every record shows in the working lists.</p>`)
    + (runs?.length ? `<div class="table-wrap"><table><thead><tr><th>Archived on</th><th>Records before</th><th>By</th><th class="n">Slips</th><th class="n">RS</th><th class="n">PO</th><th class="n">Adjustments</th><th class="n">Daily counts</th><th class="n">Total</th></tr></thead>
      <tbody>${runs.map((r) => `<tr><td>${esc(when(r.at))}</td><td>${fmtDate(r.archived_before)}</td><td>${esc(r.by_name || "")}</td>
        <td class="n">${r.counts.documents ?? 0}</td><td class="n">${r.counts.requisitions ?? 0}</td><td class="n">${r.counts.purchase_orders ?? 0}</td>
        <td class="n">${r.counts.adjustments ?? 0}</td><td class="n">${r.counts.daily_counts ?? 0}</td><td class="n"><b>${total(r)}</b></td></tr>`).join("")}</tbody></table></div>` : "");
}

function download(name, obj) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 1)], { type: "application/json" }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

async function runArchive(el) {
  const m = $("#arcCut", el).value;
  if (!/^\d{4}-\d{2}$/.test(m)) return toast("Pick the month.", "bad");
  const d = m + "-01";
  if (d > latest()) return toast(`The last 3 months stay live. Pick ${fmtDate(latest())} or earlier.`, "bad");
  if (!(await confirmBox(`Archive records before ${fmtDate(d)}?`, `Slips, RS, PO, adjustments and daily counts of every warehouse dated before ${fmtDate(d)} go to the archive. Stock on hand does not change. After this, nobody can add, edit or void records dated before ${fmtDate(d)}, and this can't be undone from the app. A backup file downloads when it finishes.`, "Archive"))) return;
  const btn = $("#arcGo", el), prog = $("#arcProg", el);
  btn.disabled = true; prog.textContent = "Archiving…";
  const { data, error } = await sb.rpc("archive_records", { p_before: d });
  btn.disabled = false;
  if (error) { prog.textContent = "Stopped: " + errText(error); return toast(errText(error), "bad"); }
  download(`archive-before-${d}_backup.json`, data);
  state.settings.archivedBefore = d;
  const n = Object.values(data.counts).reduce((a, x) => a + Number(x), 0);
  prog.textContent = `Done. ${n} record${n === 1 ? "" : "s"} moved to the archive. The backup file was downloaded.`;
  toast("Archive finished.");
  drawState(el);
}

async function search(el, f) {
  const kind = KINDS.find((x) => x.k === f.kind);
  const out = $("#arcOut", el), cnt = $("#arcCount", el);
  out.innerHTML = `<p class="muted">Loading…</p>`; cnt.textContent = "";
  const w = state.warehouse.id;
  const s = (searchTerm(f.q) || "").toLowerCase();
  const has = (vals) => !s || vals.some((v) => String(v ?? "").toLowerCase().includes(s));
  const range = (x, col) => { if (f.from) x = x.gte(col, f.from); if (f.to) x = x.lte(col, f.to); return x; };
  let rows = [], head = [], cells;
  try {
    if (kind.t === "doc") {
      const data = await fetchAll(() => range(sb.from("documents").select("id,doc_type,doc_no,doc_date,status,supplier,dr_no,si_no,issued_to,business_unit,ref_no,received_by,released_by,project_id,to_wh:warehouses!documents_to_warehouse_id_fkey(code),document_lines(qty,amount,items(code,description,uom))")
        .eq("warehouse_id", w).in("doc_type", kind.types).not("archived_at", "is", null), "doc_date").order("doc_date", { ascending: false }));
      rows = data.filter((d) => has([d.doc_no, d.supplier, d.dr_no, d.si_no, d.issued_to, d.business_unit, d.ref_no, d.received_by, d.released_by, d.to_wh?.code,
        ...d.document_lines.map((l) => `${l.items.code} ${l.items.description}`)]));
      head = ["Number", "Date", kind.k === "ISS" ? "To" : "Supplier", "Items", "Amount", "Status"];
      cells = (d) => [`<a href="${kind.link(d)}">${esc(d.doc_type)} ${esc(d.doc_no)}</a>`, fmtDate(d.doc_date),
        esc(kind.k === "ISS" ? d.to_wh?.code || d.issued_to || d.business_unit || "" : d.supplier || ""),
        itemsCell(d.document_lines.map((l) => [l.items.code, l.items.description, l.qty, l.items.uom])),
        money(d.document_lines.reduce((a, l) => a + Number(l.amount || 0), 0)), esc(statusText(d.status))];
    } else if (kind.t === "rs") {
      const data = await fetchAll(() => range(sb.from("requisitions").select("id,rs_no,rs_date,delivery_location,project_id,requested_by,is_cancelled,cancel_reason,rs_lines(qty,qty_served,closed,items(code,description,uom))")
        .eq("warehouse_id", w).not("archived_at", "is", null), "rs_date").order("rs_date", { ascending: false }));
      rows = data.filter((d) => has([d.rs_no, d.delivery_location, d.requested_by, ...d.rs_lines.map((l) => `${l.items.code} ${l.items.description}`)]));
      head = ["RS#", "RS date", "Delivery location", "Requested by", "Items", "Status"];
      cells = (d) => [`<a href="${kind.link(d)}">${esc(d.rs_no)}</a>`, fmtDate(d.rs_date), esc(d.delivery_location || projectName(d.project_id)), esc(d.requested_by || ""),
        itemsCell(d.rs_lines.map((l) => [l.items.code, l.items.description, l.qty, l.items.uom])), d.is_cancelled ? "Cancelled" : "Served / closed"];
    } else if (kind.t === "po") {
      const data = await fetchAll(() => range(sb.from("purchase_orders").select("id,po_no,po_date,kind,supplier,is_cancelled,po_lines(qty,unit_cost,qty_received,items(code,description,uom))")
        .eq("warehouse_id", w).not("archived_at", "is", null), "po_date").order("po_date", { ascending: false }));
      rows = data.filter((d) => has([d.po_no, d.supplier, ...d.po_lines.map((l) => `${l.items.code} ${l.items.description}`)]));
      head = ["PO#", "PO date", "Supplier", "Items", "Amount", "Status"];
      cells = (d) => [`<a href="${kind.link(d)}">${esc(d.po_no)}</a>${d.kind === "special" ? ' <span class="pill">Special</span>' : ""}`, fmtDate(d.po_date), esc(d.supplier || ""),
        itemsCell(d.po_lines.map((l) => [l.items.code, l.items.description, l.qty, l.items.uom])),
        money(d.po_lines.reduce((a, l) => a + Number(l.qty) * Number(l.unit_cost), 0)), d.is_cancelled ? "Cancelled" : "Delivered"];
    } else if (kind.t === "adj") {
      const data = await fetchAll(() => range(sb.from("adjustments").select("id,adj_no,adj_date,mode,variance,unit_cost,amount,reason,remarks,status,items(code,description,uom)")
        .eq("warehouse_id", w).not("archived_at", "is", null), "adj_date").order("adj_date", { ascending: false }));
      rows = data.filter((d) => has([d.adj_no, d.reason, d.remarks, d.items?.code, d.items?.description]));
      head = ["ADJ#", "Date", "Item", "Variance", "Amount", "Reason", "Status"];
      cells = (d) => [esc(d.adj_no || ""), fmtDate(d.adj_date), `${esc(d.items?.code)} ${esc(d.items?.description)}`, `${Number(d.variance) > 0 ? "+" : ""}${qty(d.variance)} ${esc(d.items?.uom || "")}`,
        money(d.amount), esc(d.reason || ""), esc(d.status)];
    } else if (kind.t === "dc") {
      const data = await fetchAll(() => range(sb.from("daily_counts").select("id,count_date,categories(name),profiles(full_name),daily_count_lines(items(code,description))")
        .eq("warehouse_id", w).not("archived_at", "is", null), "count_date").order("count_date", { ascending: false }));
      rows = data.filter((d) => has([d.profiles?.full_name, d.categories?.name, ...(d.daily_count_lines || []).map((l) => `${l.items?.code} ${l.items?.description}`)]));
      head = ["Date", "Category", "Counted by", "Items counted"];
      cells = (d) => [fmtDate(d.count_date), esc(d.categories?.name || ""), esc(d.profiles?.full_name || ""), String((d.daily_count_lines || []).length)];
    } else {
      if (!s) { out.innerHTML = `<p class="note note-bad">Type the item code in Find to see its archived stock movements.</p>`; return; }
      const c = cutoff();
      if (!c) { out.innerHTML = `<p class="empty">Nothing is archived yet.</p>`; return; }
      const { data: it } = await sb.from("items").select("id,code,description,uom").ilike("code", s).maybeSingle();
      if (!it) { out.innerHTML = `<p class="note note-bad">${esc(f.q)} is not an item code.</p>`; return; }
      const data = await fetchAll(() => range(sb.from("move_detail").select("id,doc_date,doc_type,doc_no,qty,unit_cost,amount,party,by_name").eq("item_id", it.id).eq("warehouse_id", w).lt("doc_date", c), "doc_date")
        .order("doc_date", { ascending: false }).order("id", { ascending: false }));
      rows = data.map((m) => ({ ...m, code: it.code, description: it.description, uom: it.uom }));
      head = ["Date", "Type", "Ref", "From / to", "In", "Out", "Unit cost", "By"];
      cells = (m) => [fmtDate(m.doc_date), esc(m.doc_type), esc(m.doc_no || ""), esc(m.party || ""), m.qty > 0 ? qty(m.qty) : "", m.qty < 0 ? qty(-m.qty) : "", money(m.unit_cost), esc(m.by_name || "")];
    }
  } catch (e) { out.innerHTML = `<p class="note note-bad">${esc(errText(e))}</p>`; return; }
  last = { kind, rows };
  cnt.textContent = rows.length ? `${rows.length} archived record${rows.length === 1 ? "" : "s"}` : "";
  out.innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
    : `<p class="empty">No archived records match.</p>`;
}

const itemsCell = (ls) => ls.slice(0, 4).map(([c, d, q, u]) => `${esc(c)} ${esc(d)}: ${qty(q)} ${esc(u)}`).join("<br>") + (ls.length > 4 ? `<br><span class="muted">+${ls.length - 4} more</span>` : "");
const statusText = (s) => ({ posted: "Posted", received: "Received", voided: "Voided", cancelled: "Cancelled", rejected: "Rejected" }[s] || s);

function exportRows() {
  const { kind, rows } = last;
  if (!rows.length) return toast("Search first, then export.", "bad");
  const name = `archive-${kind.k}-${state.warehouse.code}.xlsx`;
  if (kind.t === "doc") return exportXlsx(name, "Archive", rows.flatMap((d) => d.document_lines.map((l) => ({ Type: d.doc_type, Number: d.doc_no, Date: d.doc_date,
    "Supplier / to": d.supplier || d.to_wh?.code || d.issued_to || d.business_unit || "", Code: l.items.code, Description: l.items.description, "U/M": l.items.uom,
    Qty: Number(l.qty), Amount: Number(l.amount || 0), Status: statusText(d.status) }))));
  if (kind.t === "rs") return exportXlsx(name, "Archive", rows.flatMap((d) => d.rs_lines.map((l) => ({ "RS#": d.rs_no, "RS date": d.rs_date, "Delivery location": d.delivery_location || "",
    "Requested by": d.requested_by || "", Code: l.items.code, Description: l.items.description, Requested: Number(l.qty), Served: Number(l.qty_served), Status: d.is_cancelled ? "Cancelled" : l.closed ? "Closed" : "Served" }))));
  if (kind.t === "po") return exportXlsx(name, "Archive", rows.flatMap((d) => d.po_lines.map((l) => ({ "PO#": d.po_no, "PO date": d.po_date, Supplier: d.supplier || "",
    Code: l.items.code, Description: l.items.description, Qty: Number(l.qty), "Unit price": Number(l.unit_cost), Received: Number(l.qty_received), Status: d.is_cancelled ? "Cancelled" : "Delivered" }))));
  if (kind.t === "adj") return exportXlsx(name, "Archive", rows.map((d) => ({ "ADJ#": d.adj_no, Date: d.adj_date, Code: d.items?.code, Description: d.items?.description,
    Variance: Number(d.variance), Amount: Number(d.amount || 0), Reason: d.reason || "", Remarks: d.remarks || "", Status: d.status })));
  if (kind.t === "dc") return exportXlsx(name, "Archive", rows.map((d) => ({ Date: d.count_date, Category: d.categories?.name || "", "Counted by": d.profiles?.full_name || "", Items: (d.daily_count_lines || []).length })));
  return exportXlsx(name, "Archive", rows.map((m) => ({ Date: m.doc_date, Type: m.doc_type, Ref: m.doc_no, Code: m.code, Description: m.description, "From / to": m.party || "",
    In: m.qty > 0 ? Number(m.qty) : "", Out: m.qty < 0 ? -Number(m.qty) : "", "Unit cost": Number(m.unit_cost || 0), By: m.by_name || "" })));
}
