// Setup → Company & reports: the Central Warehouse app's "Company and report details" (D51).
// Company name and address, form codes on printed slips and reports, report signatories, lists used on the forms.
import { sb, state, esc, $, toast, errText, isAdmin } from "./lib.js";

const lines = (v) => (Array.isArray(v) ? v : []).join("\n");
const split = (v) => String(v || "").split("\n").map((x) => x.trim()).filter(Boolean);

export async function render(el) {
  if (!isAdmin()) { el.innerHTML = `<p class="note note-bad">Only admins can change these details.</p>`; return; }
  const { data } = await sb.from("app_settings").select("data").eq("id", 1).maybeSingle();
  const s = data?.data || {};
  const f = (name, label, ph = "") => `<label>${label}<input name="${name}" value="${esc(s[name] || "")}" placeholder="${esc(ph)}"></label>`;
  el.innerHTML = `
    <div class="page-head"><div><h1>Company and report details</h1>
      <p>Shown on printed slips, reports and Excel exports. Changes apply to every warehouse.</p></div></div>
    <form id="sf" autocomplete="off">
    <section class="panel"><h2>Company</h2>
      <div class="grid4 g2">${f("company", "Company name *")}${f("address", "Address")}</div></section>
    <section class="panel"><h2>Form codes</h2>
      <div class="grid4">
        <label class="span2">Form code on reports (MUR)<input name="formCode" value="${esc(s.formCode || "")}"></label>
        ${f("wsFormCode", "Withdrawal slip form code")}${f("wsFormRev", "Withdrawal slip revision")}
        ${f("rrFormCode", "Receiving log form code")}${f("rrFormRev", "Receiving log revision")}
        ${f("mdrFormCode", "Material delivery receipt form code")}${f("mdrFormRev", "MDR revision")}
        ${f("tsFormCode", "Transfer slip form code")}${f("tsFormRev", "Transfer slip revision")}
      </div></section>
    <section class="panel"><h2>Report signatories</h2>
      <div class="grid4">
        ${f("preparedBy", "Prepared by")}${f("preparedTitle", "Title")}
        ${f("checkedBy", "Checked by")}${f("checkedTitle", "Title")}
        ${f("notedBy", "Noted by")}${f("notedTitle", "Title")}
        <label class="span2">Site location (Daily MUR)<input name="siteLocation" value="${esc(s.siteLocation || "")}"></label>
      </div></section>
    <section class="panel"><h2>Lists used on the forms</h2>
      <div class="grid4 g2">
        <label>Receiving warehouses / departments <small class="muted">one per line</small><textarea name="destinations" rows="6">${esc(lines(s.destinations))}</textarea></label>
        <label>Business units / project sites <small class="muted">one per line</small><textarea name="businessUnits" rows="6">${esc(lines(s.businessUnits))}</textarea></label>
        <label>Delivery receivers <small class="muted">one per line: name | plate no.</small><textarea name="receivers" rows="6">${esc((s.receivers || []).map((r) => r.plate ? `${r.name} | ${r.plate}` : r.name).join("\n"))}</textarea></label>
        <label>Inspected by <small class="muted">one per line</small><textarea name="inspectors" rows="6">${esc(lines(s.inspectors))}</textarea></label>
      </div></section>
    <p class="note note-bad hidden" id="err"></p>
    <div class="actions"><button class="btn btn-primary">Save settings</button></div>
    </form>`;
  const form = $("#sf", el);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    const p = { ...fd,
      destinations: [...new Set(split(fd.destinations))].sort((a, b) => a.localeCompare(b)),
      businessUnits: [...new Set(split(fd.businessUnits).map((x) => x.toUpperCase()))],
      inspectors: split(fd.inspectors),
      receivers: split(fd.receivers).map((x) => { const [name, plate] = x.split("|").map((y) => y.trim()); return { name, plate: (plate || "").toUpperCase() }; }) };
    const btn = form.querySelector(".btn-primary"); btn.disabled = true;
    const { error } = await sb.rpc("save_settings", { p });
    btn.disabled = false;
    const err = $("#err", el);
    if (error) { err.textContent = errText(error); err.classList.remove("hidden"); return; }
    err.classList.add("hidden");
    state.settings = { ...state.settings, ...p };
    toast("Settings saved.");
  });
}
