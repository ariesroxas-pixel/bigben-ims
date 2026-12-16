// Item master: one list for every warehouse, with rack / minimum stock per warehouse.
import { sb, state, esc, $, $$, toast, errText, dialog, money, qty, isAdmin, canEdit, exportXlsx, loadXlsx, normUnit, searchTerm, activeItems, whCats, whCatNames } from "./lib.js";

const PAGE = 50;
let view = { q: "", cat: "", type: "", page: 0 };

export async function render(el) {
  const w = state.warehouse;
  if (view.cat && whCats() && !whCats().includes(Number(view.cat))) view.cat = "";
  el.innerHTML = `
    <div class="page-head"><div><h1>Item master</h1>
      <p>One item list for all warehouses. ${whCats() ? `<b>${esc(w.code)}</b> handles <b>${esc(whCatNames().join(" and "))}</b> items only. ` : ""}Rack and minimum stock shown are for <b>${esc(w.code)}</b>.</p></div>
      <div class="actions" style="margin:0">
        ${isAdmin() ? `<button class="btn" id="imp">Import Excel / CSV</button><button class="btn btn-primary" id="add">Add item</button>` : ""}
        ${!isAdmin() && canEdit() ? `<button class="btn btn-primary" id="req">Request a new item</button>` : ""}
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
const SEL = "id,code,description,uom,item_type,unit_cost,notes,category_id,categories(name),item_warehouse(location,min_stock,warehouse_id)";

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
    const r = it ? await sb.from("items").update(row).eq("id", it.id) : await sb.from("items").insert({ ...row, status: "active" });
    if (r.error) { const er = $("#err", d); er.textContent = errText(r.error); return er.classList.remove("hidden"); }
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
  const d = dialog(`<h2>${esc(it.code)}: rack and minimum stock in ${esc(w.code)}</h2>
    <p class="muted" style="margin-top:-6px">${esc(it.description)}</p>
    <form id="f" class="grid">
      <label>Rack / location<input name="location" value="${esc(iw.location)}" placeholder="e.g. RACK 16 - E"></label>
      <label>Minimum stock (${esc(it.uom)})<input name="min" type="number" min="0" step="any" value="${iw.min_stock ?? 0}"></label>
      <p class="muted span2" style="margin:0;font-size:13px">When stock in ${esc(w.code)} drops below the minimum, the item goes to Need to Purchase (Phase 2).</p>
      <div class="actions span2"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary">Save</button></div>
    </form>`);
  const f = $("#f", d);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const r = await sb.from("item_warehouse").upsert({ item_id: it.id, warehouse_id: w.id, location: f.location.value.trim() || null, min_stock: Number(f.min.value || 0) });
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
