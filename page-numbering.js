// Numbering (admins): prefix and next number of each document type, per warehouse.
import { sb, state, esc, $, $$, toast, errText } from "./lib.js";

const TYPES = { WS: "Withdrawal Slip", MDR: "Material Delivery Receipt", TS: "Transfer Slip", RR: "Receiving Report",
  LP: "Local Purchase", ADJ: "Adjustment", RET: "Return / Backload" };

export async function render(el) {
  const { data: whs } = await sb.from("warehouses").select("id,code,name").order("sort");
  el.innerHTML = `
    <div class="page-head"><div><h1>Numbering</h1>
      <p>Each warehouse numbers its own documents. Set the prefix and the <b>next</b> number to use, e.g. to continue from the old system.</p></div></div>
    <section class="panel">
      <div class="toolbar"><label>Warehouse<select id="wh">${whs.map((w) => `<option value="${w.id}">${esc(w.code)} – ${esc(w.name)}</option>`).join("")}</select></label></div>
      <div id="list"></div>
    </section>`;
  $("#wh").value = state.warehouse.id;
  $("#wh").onchange = load;
  await load();
}

async function load() {
  const wh = $("#wh").value;
  const { data, error } = await sb.from("document_series").select("*").eq("warehouse_id", wh);
  const box = $("#list");
  if (error) { box.innerHTML = `<p class="note note-bad">${esc(errText(error))}</p>`; return; }
  const by = new Map(data.map((s) => [s.doc_type, s]));
  box.innerHTML = `<form id="f"><div class="table-wrap"><table>
    <thead><tr><th>Document</th><th>Prefix</th><th class="n">Next number</th><th class="n">Digits</th><th>Next document will be</th></tr></thead>
    <tbody>${Object.entries(TYPES).filter(([t]) => by.has(t)).map(([t, label]) => {
      const s = by.get(t);
      return `<tr data-t="${t}"><td>${label} (${t})</td><td><input class="p" value="${esc(s.prefix)}" required maxlength="20"></td>
        <td><input class="x n" type="number" min="1" value="${s.next_no}" required></td><td><input class="d n" type="number" min="1" max="10" value="${s.pad}" required></td>
        <td class="code sample"></td></tr>`;
    }).join("")}</tbody></table></div>
    <p class="note note-warn">Only lower a next number if you are sure that number was never used, or two documents will share a number.</p>
    <div class="actions"><button class="btn btn-primary">Save numbering</button></div></form>`;
  const sample = (tr) => (tr.querySelector(".sample").textContent = tr.querySelector(".p").value + String(tr.querySelector(".x").value).padStart(Number(tr.querySelector(".d").value || 1), "0"));
  $$("tr[data-t]", box).forEach((tr) => { sample(tr); tr.querySelectorAll("input").forEach((i) => i.addEventListener("input", () => sample(tr))); });
  $("#f").addEventListener("submit", async (e) => {
    e.preventDefault();
    for (const tr of $$("tr[data-t]", box)) {
      const { error: er } = await sb.from("document_series").update({
        prefix: tr.querySelector(".p").value.trim(), next_no: Number(tr.querySelector(".x").value), pad: Number(tr.querySelector(".d").value),
      }).eq("warehouse_id", wh).eq("doc_type", tr.dataset.t);
      if (er) return toast(errText(er), "bad");
    }
    toast("Numbering saved.");
  });
}
