// Item master: one list for every warehouse, with rack / minimum stock per warehouse.
import { sb, state, esc, $, $$, toast, errText, dialog, confirmBox, money, qty, isAdmin, canEdit, exportXlsx, loadXlsx, normUnit, searchTerm, activeItems, catalogItems, isMainWh, whCats, whCatNames } from "./lib.js";

const PAGE = 50;
let view = { q: "", cat: "", type: "", page: 0 };

export async function render(el) {
  const w = state.warehouse;
  if (view.cat && whCats() && !whCats().includes(Number(view.cat))) view.cat = "";
  el.innerHTML = `
    <div class="page-head"><div><h1>Items of ${esc(w.code)}</h1>
      <p>${isMainWh() ? `<b>${esc(w.code)}</b> is a main warehouse: its item list is every ${esc(whCatNames().join(" and "))} item in the master list, new items included.`
        : `<b>${esc(w.code)}</b> has its own item list, taken from the master list.${whCats() ? ` It handles ${esc(whCatNames().join(" and "))} items only.` : ""} Only items on this list can be used in its RS, PO and stock.`}</p></div>
      <div class="actions" style="margin:0">
        ${canEdit() ? `<button class="btn" id="upl">Upload item list</button>` : ""}
        ${isAdmin() ? `<button class="btn" id="imp">Import to master list</button><button class="btn btn-primary" id="add">Add item</button>` : ""}
        ${!isAdmin() && canEdit() ? `<button class="btn" id="req">Request a new item</button>` : ""}
        ${canEdit() ? `<button class="btn btn-primary" id="addList">Add to item list</button>` : ""}
      </div></div>
    <section class="panel">
      <div class="toolbar">
        <label class="grow">Find<input id="q" type="search" placeholder="Code or description" value="${esc(view.q)}"></label>
        <label>Category<select id="cat"><option value="">All categories</option>
          ${state.categories.filter((c) => !whCats() || whCats().includes(c.id)).map((c) => `<option value="${c.id}" ${String(c.id) === view.cat ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
        <label>Type<select id="type"><option value="">Consumables and tools</option>
          <option value="consumable" ${view.type === "consumable" ? "selected" : ""}>Consumables</option>
          <option value="tool" ${view.type === "tool" ? "selected" : ""}>Tools</option></select></label>
        <button class="btn" id="exp">Export to Excel</button>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Code</th><th>Description</th><th>Category</th><th>U/M</th><th>Type</th><th class="n">Unit cost</th><th>Rack / location (${esc(w.code)})</th><th class="n">Min stock</th><th></th></tr></thead>
        <tbody id="rows"><tr><td colspan="9" class="empty">Loading…</td></tr></tbody>
      </table></div>
      <div class="pager" id="pager"></div>
    </section>`;

  let t;
  $("#q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { view.q = e.target.value; view.page = 0; load(); }, 300); });
  $("#cat").addEventListener("change", (e) => { view.cat = e.target.value; view.page = 0; load(); });
  $("#type").addEventListener("change", (e) => { view.type = e.target.value; view.page = 0; load(); });
  $("#exp").addEventListener("click", exportAll);
  $("#add")?.addEventListener("click", () => editItem(null));
  $("#imp")?.addEventListener("click", importDialog);
  $("#addList")?.addEventListener("click", addToList);
  $("#upl")?.addEventListener("click", uploadList);
  $("#req")?.addEventListener("click", () => import("./page-requests.js").then((m) => m.requestDialog()));
  await load();
}

function query(sel, opts) {
  let q = activeItems(sel, opts);
  const s = searchTerm(view.q);
  if (s) q = q.or(`code.ilike.%${s}%,description.ilike.%${s}%`);
  if (view.cat) q = q.eq("category_id", view.cat);
  if (view.type) q = q.eq("item_type", view.type);
  return q;
}
const SEL = "id,code,description,uom,item_type,unit_cost,notes,category_id,categories(name),item_warehouse!inner(location,min_stock,reorder_point,reorder_qty,warehouse_id)";

async function load() {
  const w = state.warehouse;
  const from = view.page * PAGE;
  const { data, count, error } = await query(SEL, { count: "exact" })
    .eq("item_warehouse.warehouse_id", w.id).order("code").range(from, from + PAGE - 1);
  const tb = $("#rows");
  if (!tb) return;
  if (error) { tb.innerHTML = `<tr><td colspan="9" class="empty">${esc(errText(error))}</td></tr>`; return; }
  if (!data.length) { tb.innerHTML = `<tr><td colspan="9" class="empty">No items match.</td></tr>`; $("#pager").innerHTML = ""; return; }
  tb.innerHTML = data.map((it) => {
    const iw = it.item_warehouse[0] || {};
    return `<tr>
      <td class="code">${esc(it.code)}</td><td>${esc(it.description)}${it.notes ? `<br><small class="muted">${esc(it.notes)}</small>` : ""}</td>
      <td>${esc(it.categories?.name || "")}</td><td>${esc(it.uom)}</td>
      <td>${it.item_type === "tool" ? '<span class="pill">Tool</span>' : "Consumable"}</td>
      <td class="n">${money(it.unit_cost)}</td><td>${esc(iw.location || "")}</td><td class="n">${iw.min_stock ? qty(iw.min_stock) : ""}</td>
      <td class="row-actions">
        ${canEdit() ? `<button class="btn btn-sm" data-rack="${it.id}">Rack / min</button>` : ""}
        ${isAdmin() ? `<button class="btn btn-sm" data-edit="${it.id}">Edit</button>` : ""}
        ${canEdit() && !isMainWh() ? `<button class="btn btn-sm" data-remove="${it.id}" title="Remove from this warehouse's item list">Remove</button>` : ""}
      </td></tr>`;
  }).join("");
  const pages = Math.ceil(count / PAGE);
  $("#pager").innerHTML = `<span>${from + 1}–${from + data.length} of ${count.toLocaleString("en-PH")}</span>
    <button class="btn btn-sm" id="prev" ${view.page ? "" : "disabled"}>Previous</button>
    <button class="btn btn-sm" id="next" ${view.page + 1 < pages ? "" : "disabled"}>Next</button>`;
  $("#prev").onclick = () => { view.page--; load(); };
  $("#next").onclick = () => { view.page++; load(); };
  $$("[data-edit]", tb).forEach((b) => b.onclick = () => editItem(data.find((x) => x.id === b.dataset.edit)));
  $$("[data-rack]", tb).forEach((b) => b.onclick = () => editRack(data.find((x) => x.id === b.dataset.rack)));
  $$("[data-remove]", tb).forEach((b) => b.onclick = async () => {
    const it = data.find((x) => x.id === b.dataset.remove);
    if (!(await confirmBox("Remove from item list?", `${it.code} ${it.description} will no longer be usable in ${state.warehouse.code}. It stays in the master list.`, "Remove"))) return;
    const r = await sb.from("item_warehouse").delete().eq("item_id", it.id).eq("warehouse_id", state.warehouse.id);
    if (r.error) return toast(errText(r.error), "bad");
    toast(`${it.code} removed from the item list.`); load();
  });
}

function catOptions(sel) {
  return state.categories.map((c) => `<option value="${c.id}" ${c.id === sel ? "selected" : ""}>${esc(c.name)}</option>`).join("");
}
function unitOptions(sel) {
  return state.units.map((u) => `<option value="${esc(u.code)}" ${u.code === sel ? "selected" : ""}>${esc(u.code)} (${esc(u.name)})</option>`).join("");
}

function editItem(it) {
  const d = dialog(`<h2>${it ? "Edit item " + esc(it.code) : "Add item"}</h2>
    <form id="f" class="grid">
      <label>Item code<input name="code" value="${esc(it?.code)}" required maxlength="20" style="text-transform:uppercase"></label>
      <label>Type<select name="item_type"><option value="consumable">Consumable</option><option value="tool" ${it?.item_type === "tool" ? "selected" : ""}>Tool</option></select></label>
      <label class="span2">Description<input name="description" value="${esc(it?.description)}" required></label>
      <label>Category<select name="category_id">${catOptions(it?.category_id)}</select></label>
      <label>Unit of measure<select name="uom">${unitOptions(it?.uom || "pcs")}</select></label>
      <label>Unit cost (latest)<input name="unit_cost" type="number" min="0" step="any" value="${it?.unit_cost ?? 0}"></label>
      <label>Notes<input name="notes" value="${esc(it?.notes)}" placeholder="e.g. For Stock"></label>
      <p class="note note-bad hidden span2" id="err"></p>
      <div class="actions span2"><button type="button" class="btn" data-close>Cancel</button>
        ${it ? `<button type="button" class="btn btn-danger" id="deact">Deactivate item</button>` : ""}
        <button class="btn btn-primary">${it ? "Save changes" : "Add item"}</button></div>
    </form>`);
  const f = $("#f", d);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const row = {
      code: f.code.value.trim().toUpperCase(), description: f.description.value.trim(), item_type: f.item_type.value,
      category_id: Number(f.category_id.value), uom: f.uom.value, unit_cost: Number(f.unit_cost.value || 0), notes: f.notes.value.trim() || null,
    };
    const r = it ? await sb.from("items").update(row).eq("id", it.id) : await sb.from("items").insert({ ...row, status: "active" }).select("id").single();
    if (r.error) { const er = $("#err", d); er.textContent = errText(r.error); return er.classList.remove("hidden"); }
    if (!it && !isMainWh()) {   // a new item added while in a plant / site goes on that warehouse's list too
      const r2 = await sb.from("item_warehouse").upsert({ item_id: r.data.id, warehouse_id: state.warehouse.id }, { onConflict: "item_id,warehouse_id", ignoreDuplicates: true });
      if (r2.error) toast(errText(r2.error), "bad");
    }
    d.close(); toast(it ? "Item saved." : "Item added."); load();
  });
  $("#deact", d)?.addEventListener("click", async () => {
    const r = await sb.from("items").update({ status: "inactive" }).eq("id", it.id);
    if (r.error) return toast(errText(r.error), "bad");
    d.close(); toast("Item deactivated. It no longer shows in lists."); load();
  });
}

function editRack(it) {
  const w = state.warehouse, iw = it.item_warehouse[0] || {};
  const d = dialog(`<h2>${esc(it.code)}: rack and reorder levels in ${esc(w.code)}</h2>
    <p class="muted" style="margin-top:-6px">${esc(it.description)}</p>
    <form id="f" class="grid">
      <label>Rack / location<input name="location" value="${esc(iw.location)}" placeholder="e.g. RACK 16 - E"></label>
      <label>Minimum stock (${esc(it.uom)})<input name="min" type="number" min="0" step="any" value="${iw.min_stock ?? 0}"></label>
      <label>Reorder point (${esc(it.uom)})<input name="rop" type="number" min="0" step="any" value="${iw.reorder_point || ""}" placeholder="blank or 0 = minimum stock"></label>
      <label>Reorder qty (${esc(it.uom)})<input name="rqty" type="number" min="0" step="any" value="${iw.reorder_qty || ""}" placeholder="blank = up to 2× reorder point"></label>
      <p class="muted span2" style="margin:0;font-size:13px">At or below the reorder point (or the minimum stock when no reorder point is set), the item shows as <b>Need to purchase</b> in ${esc(w.code)}.</p>
      <div class="actions span2"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">Save</button></div>
    </form>`);
  const f = $("#f", d);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const r = await sb.from("item_warehouse").upsert({ item_id: it.id, warehouse_id: w.id, location: f.location.value.trim() || null, min_stock: Number(f.min.value || 0),
      reorder_point: Number(f.rop.value || 0), reorder_qty: Number(f.rqty.value || 0) });
    if (r.error) return toast(errText(r.error), "bad");
    d.close(); toast("Saved."); load();
  });
}

async function exportAll() {
  const w = state.warehouse, rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query(SEL).eq("item_warehouse.warehouse_id", w.id).order("code").range(from, from + 999);
    if (error) return toast(errText(error), "bad");
    data.forEach((it) => {
      const iw = it.item_warehouse[0] || {};
      rows.push({ Code: it.code, Description: it.description, Category: it.categories?.name || "", "U/M": it.uom, Type: it.item_type,
        "Unit cost": Number(it.unit_cost), Location: iw.location || "", "Min stock": Number(iw.min_stock || 0), Notes: it.notes || "" });
    });
    if (data.length < 1000) break;
  }
  await exportXlsx(`item-master-${w.code}.xlsx`, "Items", rows);
}

// ---------------------------------------------------------------- add items from the master list to this warehouse's list
function addToList() {
  const w = state.warehouse;
  const d = dialog(`<h2>Add to the item list of ${esc(w.code)}</h2>
    <p class="muted" style="margin-top:-6px">Pick items from the master list${whCats() ? ` (${esc(whCatNames().join(" and "))} items)` : ""}. New item codes still go through Request a new item.</p>
    <div class="toolbar"><label class="grow">Find in master list<input id="fq" type="search" placeholder="Code or description"></label></div>
    <div class="table-wrap" style="max-height:320px"><table><thead><tr><th></th><th>Code</th><th>Description</th><th>U/M</th></tr></thead>
      <tbody id="fr"><tr><td colspan="4" class="empty">Type at least 2 letters.</td></tr></tbody></table></div>
    <label style="margin-top:12px">Or paste item codes (one per line, or separated by commas)<textarea id="codes" rows="3" placeholder="MCA00006&#10;MCO10004"></textarea></label>
    <p class="note hidden" id="msg"></p>
    <div class="actions"><button class="btn" data-close>Close</button><button class="btn btn-primary" id="go">Add to item list</button></div>`, { wide: true });
  const picked = new Set();
  let t;
  $("#fq", d).addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => find(e.target.value), 300); });
  async function find(text) {
    const s = searchTerm(text), tb = $("#fr", d);
    if (s.length < 2) { tb.innerHTML = `<tr><td colspan="4" class="empty">Type at least 2 letters.</td></tr>`; return; }
    const [{ data }, { data: on }] = await Promise.all([
      catalogItems("id,code,description,uom").or(`code.ilike.%${s}%,description.ilike.%${s}%`).order("code").limit(50),
      sb.from("item_warehouse").select("item_id").eq("warehouse_id", w.id),
    ]);
    const have = new Set((on || []).map((x) => x.item_id));
    tb.innerHTML = (data || []).length ? data.map((i) => `<tr><td>${have.has(i.id) ? '<span class="muted" style="font-size:12px">on list</span>'
      : `<input type="checkbox" data-id="${i.id}" ${picked.has(i.id) ? "checked" : ""}>`}</td><td class="code">${esc(i.code)}</td><td>${esc(i.description)}</td><td>${esc(i.uom)}</td></tr>`).join("")
      : `<tr><td colspan="4" class="empty">No match in the master list.</td></tr>`;
    $$("input[data-id]", tb).forEach((c) => (c.onchange = () => (c.checked ? picked.add(c.dataset.id) : picked.delete(c.dataset.id))));
  }
  $("#go", d).onclick = async () => {
    const msg = $("#msg", d), btn = $("#go", d);
    const codes = $("#codes", d).value.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
    const ids = new Set(picked), missing = [];
    if (codes.length) {
      const { data } = await catalogItems("id,code").in("code", codes);
      const found = new Map((data || []).map((x) => [x.code.toUpperCase(), x.id]));
      codes.forEach((c) => (found.has(c) ? ids.add(found.get(c)) : missing.push(c)));
    }
    if (!ids.size) { msg.textContent = missing.length ? `Not in the master list${whCats() ? " for this warehouse" : ""}: ${missing.join(", ")}` : "Tick items or paste codes first."; msg.className = "note note-bad"; return; }
    btn.disabled = true;
    const r = await sb.from("item_warehouse").upsert([...ids].map((id) => ({ item_id: id, warehouse_id: w.id })), { onConflict: "item_id,warehouse_id", ignoreDuplicates: true });
    btn.disabled = false;
    if (r.error) { msg.textContent = errText(r.error); msg.className = "note note-bad"; return; }
    d.close();
    toast(`${ids.size} item(s) added to the item list of ${w.code}.${missing.length ? ` Not found: ${missing.join(", ")}.` : ""}`);
    load();
  };
}

// ---------------------------------------------------------------- warehouse uploads its own item list
async function uploadTemplate() {
  const XLSX = await loadXlsx();
  const ws = XLSX.utils.json_to_sheet([{ Code: "MCA00006", Description: "CEMENT IN BAG (UNION TYPE 1P)", Category: "Construction", "U/M": "bag", "Unit cost": 196, Location: "RACK 1", "Min stock": 10, Notes: "" },
    { Code: "", Description: "Item with no code yet (the IM Head gives the code)", Category: "Construction", "U/M": "pcs", "Unit cost": "", Location: "", "Min stock": "", Notes: "" }]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Item list");
  XLSX.writeFile(wb, `item-list-${state.warehouse.code}.xlsx`);
}

function uploadList() {
  const w = state.warehouse;
  const d = dialog(`<h2>Upload the item list of ${esc(w.code)}</h2>
    <p>Columns (first row): <b>Code, Description, Category, U/M, Unit cost, Location, Min stock, Notes</b>.</p>
    <ul class="muted" style="font-size:13px;margin:0 0 10px 18px;padding:0">
      <li>Code already in the master list: added to this warehouse's item list (location and min stock saved).</li>
      <li>New code: added to the <b>master list</b> and to this list. The officers are notified.</li>
      <li>No code: sent to the IM Head as an item request; added to this list once approved.</li></ul>
    <div class="toolbar"><button class="btn" id="tplU">Download template</button><label class="grow">File<input type="file" id="fileU" accept=".xlsx,.xls,.csv"></label></div>
    <div id="prevU" style="margin-top:10px"></div>
    <div class="actions"><button class="btn" data-close>Close</button><button class="btn btn-primary" id="goU" disabled>Upload</button></div>`, { wide: true });
  $("#tplU", d).onclick = uploadTemplate;
  let rows = [];
  $("#fileU", d).addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const box = $("#prevU", d);
    box.innerHTML = `<p class="muted">Reading…</p>`;
    try {
      const XLSX = await loadXlsx();
      const wb = XLSX.read(await file.arrayBuffer());
      const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
      const pick = (r, ...names) => { for (const k of Object.keys(r)) if (names.includes(k.trim().toLowerCase())) return r[k]; return ""; };
      const cats = new Map(state.categories.map((c) => [c.name.toLowerCase(), c]));
      const bad = [], seen = new Set();
      rows = [];
      raw.forEach((r, i) => {
        const code = String(pick(r, "code", "item code")).trim().toUpperCase();
        const desc = String(pick(r, "description", "item description")).trim();
        if (!code && !desc) return;
        if (code && seen.has(code)) return bad.push({ row: i + 2, code, why: "Listed twice" });
        if (code) seen.add(code);
        const catTxt = String(pick(r, "category")).trim(), unitTxt = String(pick(r, "u/m", "uom", "unit")).trim();
        rows.push({ row: i + 2, code, description: desc, category: cats.get(catTxt.toLowerCase())?.name || catTxt, uom: normUnit(unitTxt) || unitTxt,
          unit_cost: Number(String(pick(r, "unit cost", "cost")).replace(/,/g, "")) || 0, location: String(pick(r, "location", "rack")).trim(),
          min_stock: Number(pick(r, "min stock", "minimum stock", "minstock")) || 0, notes: String(pick(r, "notes", "remarks")).trim(),
          _catOk: cats.has(catTxt.toLowerCase()), _unitOk: !!normUnit(unitTxt) });
      });
      // which codes are already in the master list
      const codes = rows.filter((r) => r.code).map((r) => r.code), known = new Set();
      for (let i = 0; i < codes.length; i += 200) {
        const { data } = await sb.from("items").select("code").in("code", codes.slice(i, i + 200));
        (data || []).forEach((x) => known.add(x.code.toUpperCase()));
      }
      const ok = [];
      rows.forEach((r) => {
        if (r.code && known.has(r.code)) return ok.push({ ...r, kind: "On the master list" });
        const why = !r.description ? "No description" : !r._catOk ? `Unknown category "${r.category}"` : !r._unitOk ? `Unknown unit "${r.uom}"` : "";
        if (why) return bad.push({ row: r.row, code: r.code, why });
        ok.push({ ...r, kind: r.code ? "New to the master list" : "No code: item request" });
      });
      rows = ok;
      const n = (k) => ok.filter((r) => r.kind === k).length;
      box.innerHTML = `<p class="note ${ok.length ? "note-ok" : "note-bad"}"><b>${ok.length}</b> rows ready:
          ${n("On the master list")} already on the master list, <b>${n("New to the master list")}</b> new to the master list,
          ${n("No code: item request")} without a code (item requests).${bad.length ? ` <b>${bad.length}</b> rows will be skipped.` : ""}</p>
        ${bad.length ? `<div class="table-wrap" style="max-height:160px"><table><thead><tr><th>Row</th><th>Code</th><th>Problem</th></tr></thead>
          <tbody>${bad.map((b) => `<tr><td>${b.row}</td><td>${esc(b.code)}</td><td>${esc(b.why)}</td></tr>`).join("")}</tbody></table></div>` : ""}
        <div class="table-wrap" style="max-height:260px;margin-top:8px"><table><thead><tr><th>Row</th><th>Code</th><th>Description</th><th>Category</th><th>U/M</th><th></th></tr></thead>
          <tbody>${ok.slice(0, 200).map((r) => `<tr><td>${r.row}</td><td class="code">${esc(r.code)}</td><td>${esc(r.description)}</td><td>${esc(r.category)}</td><td>${esc(r.uom)}</td>
            <td>${r.kind === "On the master list" ? `<span class="muted">${r.kind}</span>` : `<span class="pill">${r.kind}</span>`}</td></tr>`).join("")}</tbody></table></div>`;
      $("#goU", d).disabled = !ok.length;
    } catch (err) {
      box.innerHTML = `<p class="note note-bad">${esc(errText(err))}</p>`;
    }
  });
  $("#goU", d).addEventListener("click", async () => {
    const btn = $("#goU", d);
    btn.disabled = true;
    const tot = { linked: 0, added: 0, requested: 0, skipped: [] };
    for (let i = 0; i < rows.length; i += 300) {
      btn.textContent = `Uploading ${Math.min(i + 300, rows.length)} / ${rows.length}…`;
      const { data, error } = await sb.rpc("upload_item_list", { p: { warehouse_id: w.id,
        rows: rows.slice(i, i + 300).map(({ _catOk, _unitOk, kind, ...r }) => r) } });
      if (error) { btn.textContent = "Upload"; btn.disabled = false; return toast(errText(error), "bad"); }
      tot.linked += data.linked; tot.added += data.added; tot.requested += data.requested; tot.skipped.push(...data.skipped);
    }
    $("#prevU", d).innerHTML = `<p class="note note-ok">Done: <b>${tot.linked + tot.added}</b> items are now on the item list of ${esc(w.code)}
        (${tot.added} of them new to the master list). ${tot.requested ? `${tot.requested} without a code were sent to the IM Head.` : ""}</p>
      ${tot.skipped.length ? `<p class="note note-warn">${tot.skipped.length} rows were not saved:<br>${tot.skipped.slice(0, 30).map((s) => `Row ${esc(s.row)} ${esc(s.code)}: ${esc(s.why)}`).join("<br>")}</p>` : ""}`;
    btn.textContent = "Upload";
    $("#fileU", d).value = "";
    load();
  });
}

// ---------------------------------------------------------------- import (admins)
function importDialog() {
  const w = state.warehouse;
  const d = dialog(`<h2>Import items from Excel or CSV</h2>
    <p>Columns (first row): <b>Code, Description, Category, U/M, Unit cost, Location, Min stock, Notes</b>.
      Existing codes are updated, new codes are added. Location and Min stock are saved for <b>${esc(w.code)}</b>.</p>
    <label>File<input type="file" id="file" accept=".xlsx,.xls,.csv"></label>
    <div id="prev" style="margin-top:14px"></div>
    <div class="actions"><button class="btn" data-close>Close</button><button class="btn btn-primary" id="go" disabled>Import</button></div>`, { wide: true });
  let good = [];
  $("#file", d).addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const XLSX = await loadXlsx();
      const wb = XLSX.read(await file.arrayBuffer());
      const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
      const pick = (r, ...names) => { for (const k of Object.keys(r)) if (names.includes(k.trim().toLowerCase())) return r[k]; return ""; };
      const cats = new Map(state.categories.map((c) => [c.name.toLowerCase(), c.id]));
      const bad = [];
      good = [];
      raw.forEach((r, i) => {
        const code = String(pick(r, "code", "item code")).trim().toUpperCase();
        const desc = String(pick(r, "description", "item description")).trim();
        if (!code && !desc) return;
        const uom = normUnit(pick(r, "u/m", "uom", "unit"));
        const cat = cats.get(String(pick(r, "category")).trim().toLowerCase());
        const why = !code ? "no code" : !desc ? "no description" : !uom ? `unknown unit "${pick(r, "u/m", "uom", "unit")}"` : !cat ? `unknown category "${pick(r, "category")}"` : "";
        if (why) return bad.push(`Row ${i + 2} (${code || "?"}): ${why}`);
        good.push({ code, description: desc, uom, category_id: cat, unit_cost: Number(pick(r, "unit cost", "cost")) || 0,
          notes: String(pick(r, "notes", "remarks")).trim() || null, location: String(pick(r, "location", "rack")).trim() || null,
          min: Number(pick(r, "min stock", "minimum stock", "minstock")) || 0 });
      });
      $("#prev", d).innerHTML = `<p class="note ${good.length ? "note-ok" : "note-bad"}">${good.length} rows ready to import.</p>
        ${bad.length ? `<p class="note note-warn">${bad.length} rows skipped:<br>${bad.slice(0, 20).map(esc).join("<br>")}${bad.length > 20 ? "<br>…" : ""}</p>` : ""}`;
      $("#go", d).disabled = !good.length;
    } catch (err) {
      $("#prev", d).innerHTML = `<p class="note note-bad">${esc(errText(err))}</p>`;
    }
  });
  $("#go", d).addEventListener("click", async () => {
    const btn = $("#go", d);
    btn.disabled = true;
    for (let i = 0; i < good.length; i += 500) {
      btn.textContent = `Importing ${Math.min(i + 500, good.length)} / ${good.length}…`;
      const chunk = good.slice(i, i + 500);
      const { data, error } = await sb.from("items").upsert(chunk.map(({ location, min, ...it }) => ({ ...it, status: "active" })), { onConflict: "code" }).select("id,code");
      if (error) { btn.textContent = "Import"; btn.disabled = false; return toast(errText(error), "bad"); }
      const ids = new Map(data.map((x) => [x.code, x.id]));
      const iw = chunk.filter((r) => r.location || r.min).map((r) => ({ item_id: ids.get(r.code), warehouse_id: w.id, location: r.location, min_stock: r.min }));
      if (iw.length) {
        const r2 = await sb.from("item_warehouse").upsert(iw);
        if (r2.error) return toast(errText(r2.error), "bad");
      }
    }
    d.close(); toast(`${good.length} items imported.`); load();
  });
}
