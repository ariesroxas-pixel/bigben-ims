// Opening balances (admins): load each warehouse's current stock from Excel, as of the cut-off date.
import { sb, state, esc, $, qty, money, toast, errText, loadXlsx, fetchAll, confirmBox, fmtDate, activeItems, catalogItems, whCats, whCatNames } from "./lib.js";

export async function render(el) {
  const w = state.warehouse;
  const { data: ob } = await sb.from("documents").select("id,doc_date,posted_at").eq("warehouse_id", w.id).eq("doc_type", "OB").maybeSingle();
  let obInfo = "";
  if (ob) {
    const { data: ls } = await sb.from("document_lines").select("amount").eq("doc_id", ob.id);
    obInfo = `<p class="note note-ok">${esc(w.code)} already has an opening balance as of <b>${fmtDate(ob.doc_date)}</b>:
      ${ls.length} items, ₱${money(ls.reduce((a, l) => a + Number(l.amount), 0))}. Loading a new file replaces it, but only while the warehouse has no other transactions.</p>`;
  }
  el.innerHTML = `
    <div class="page-head"><div><h1>Opening balances</h1>
      <p>Load the stock that <b>${esc(w.code)}</b> has on the cut-off date. Switch warehouse to load another one.</p></div>
      <div class="actions" style="margin:0"><button class="btn" id="tpl">Download template</button></div></div>
    <section class="panel">
      ${obInfo}
      <div class="grid">
        <label>Cut-off date<input id="dt" type="date" value="${ob?.doc_date || "2026-12-31"}"></label>
        <label>Excel or CSV file<input id="file" type="file" accept=".xlsx,.xls,.csv"></label>
      </div>
      <p class="muted" style="font-size:13px">Columns: <b>Code</b>, <b>Qty</b>, <b>Unit cost</b>. Other columns are ignored. Rows with zero quantity are skipped.</p>
      <div id="preview"></div>
    </section>`;
  $("#tpl").onclick = template;
  $("#file").onchange = (e) => e.target.files[0] && preview(e.target.files[0]);
}

async function template() {
  const XLSX = await loadXlsx();
  let items = await fetchAll(() => activeItems("code,description,uom,unit_cost").order("code"));
  if (!items.length) items = await fetchAll(() => catalogItems("code,description,uom,unit_cost").order("code"));   // no item list yet: whole master list
  const ws = XLSX.utils.json_to_sheet(items.map((i) => ({ Code: i.code, Description: i.description, "U/M": i.uom, Qty: "", "Unit cost": i.unit_cost || "" })));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Opening balance");
  XLSX.writeFile(wb, `opening-balance-${state.warehouse.code}.xlsx`);
}

async function preview(file) {
  const box = $("#preview");
  box.innerHTML = `<p class="muted">Reading…</p>`;
  const XLSX = await loadXlsx();
  const wb = XLSX.read(await file.arrayBuffer());
  const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
  const key = (r, ...names) => {
    const k = Object.keys(r).find((x) => names.includes(x.trim().toLowerCase()));
    return k ? r[k] : "";
  };
  const [items, onList] = await Promise.all([
    fetchAll(() => sb.from("items").select("id,code,description,uom,category_id").eq("status", "active")),
    fetchAll(() => sb.from("item_warehouse").select("item_id").eq("warehouse_id", state.warehouse.id)),
  ]);
  const listed = new Set(onList.map((x) => x.item_id));
  const cats = whCats();
  const byCode = new Map(items.map((i) => [i.code.toUpperCase(), i]));
  const good = [], bad = [];
  const seen = new Map();
  raw.forEach((r, i) => {
    const code = String(key(r, "code", "item code")).trim().toUpperCase();
    const q = Number(String(key(r, "qty", "quantity", "ending", "balance")).replace(/,/g, "")) || 0;
    const c = Number(String(key(r, "unit cost", "cost", "unitcost")).replace(/,/g, "")) || 0;
    if (!code && !q) return;
    if (q <= 0) return;
    const it = byCode.get(code);
    if (!it) return bad.push({ row: i + 2, code, why: "Code not in the item master" });
    if (cats && !cats.includes(it.category_id)) return bad.push({ row: i + 2, code, why: `Not a ${whCatNames().join(" / ")} item, so not for ${state.warehouse.code}` });
    if (c < 0) return bad.push({ row: i + 2, code, why: "Negative cost" });
    if (seen.has(it.id)) return bad.push({ row: i + 2, code, why: `Listed twice (also row ${seen.get(it.id)})` });
    seen.set(it.id, i + 2);
    good.push({ item: it, qty: q, unit_cost: c, add: !listed.has(it.id) });
  });
  const total = good.reduce((a, g) => a + g.qty * g.unit_cost, 0);
  const adds = good.filter((g) => g.add);
  box.innerHTML = `
    <p class="note ${bad.length ? "note-warn" : "note-ok"}"><b>${good.length}</b> items ready, total ₱${money(total)}.
      ${bad.length ? `<b>${bad.length}</b> rows have problems and will be skipped. Fix them in the file and load it again, or continue without them.` : ""}
      ${adds.length ? `<b>${adds.length}</b> of them are not yet on the item list of ${esc(state.warehouse.code)} and will be added to it.` : ""}</p>
    ${bad.length ? `<div class="table-wrap" style="max-height:220px"><table><thead><tr><th>Row</th><th>Code</th><th>Problem</th></tr></thead>
      <tbody>${bad.map((b) => `<tr><td>${b.row}</td><td>${esc(b.code)}</td><td>${esc(b.why)}</td></tr>`).join("")}</tbody></table></div>` : ""}
    <div class="table-wrap" style="max-height:340px;margin-top:10px"><table><thead><tr><th>Code</th><th>Description</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Amount</th></tr></thead>
      <tbody>${good.slice(0, 300).map((g) => `<tr><td class="code">${esc(g.item.code)}</td><td>${esc(g.item.description)}</td><td class="n">${qty(g.qty)}</td>
        <td class="n">${money(g.unit_cost)}</td><td class="n">${money(g.qty * g.unit_cost)}</td></tr>`).join("")}</tbody></table></div>
    ${good.length > 300 ? `<p class="muted">Showing the first 300.</p>` : ""}
    <div class="actions">${good.length ? `<button class="btn btn-primary" id="post">Post opening balance for ${esc(state.warehouse.code)}</button>` : ""}</div>`;
  $("#post")?.addEventListener("click", async () => {
    const dt = $("#dt").value;
    if (!dt) return toast("Enter the cut-off date.", "bad");
    if (!(await confirmBox("Post opening balance?", `${good.length} items, ₱${money(total)}, as of ${dt}, into ${state.warehouse.code}.`, "Post"))) return;
    const btn = $("#post"); btn.disabled = true; btn.textContent = "Posting…";
    for (let i = 0; i < adds.length; i += 500) {   // put new items on this warehouse's list first
      const r = await sb.from("item_warehouse").upsert(adds.slice(i, i + 500).map((g) => ({ item_id: g.item.id, warehouse_id: state.warehouse.id })),
        { onConflict: "item_id,warehouse_id", ignoreDuplicates: true });
      if (r.error) { btn.disabled = false; btn.textContent = "Post opening balance"; return toast(errText(r.error), "bad"); }
    }
    const { error } = await sb.rpc("post_opening", { p: { warehouse_id: state.warehouse.id, doc_date: dt,
      lines: good.map((g) => ({ item_id: g.item.id, qty: g.qty, unit_cost: g.unit_cost })) } });
    if (error) { btn.disabled = false; btn.textContent = "Post opening balance"; return toast(errText(error), "bad"); }
    toast("Opening balance posted.");
    location.hash = "#/stock";
  });
}
