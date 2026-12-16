// Coded slip forms as printed by the CW app (D56, D57): Withdrawal Slip (2 copies on one page when it fits),
// Material Delivery Receipt (3 copies on one landscape page) and Transfer Slip (2 copies on one page when it fits). Form codes and revisions come from Company & reports.
import { state, esc, qty, printForm, fmtDate } from "./lib.js";

const mdy = (d) => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : "");
const hm = (t) => { if (!t) return ""; const [h, m] = t.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const logo = () => new URL("logo.png", location.href).href;
const f = (label, v, cls = "") => `<div class="fm-f ${cls}"><span>${label}</span><b>${v}</b></div>`;
// "To" on the slip: the receiving warehouse, else the project / business unit, else the department / person
export const slipTo = (d) => d.to_wh ? `${d.to_wh.code} · ${d.to_wh.name}` : d.business_unit || d.issued_to || "";
export const slipFrom = (d) => d.from_text || (d.wh ? `${d.wh.code} · ${d.wh.name}` : "");
const stamp = (d) => d.status === "voided" ? `<p class="void-stamp">VOIDED. Reason: ${esc(d.void_reason || "")}</p>` : d.status === "cancelled" ? `<p class="void-stamp">CANCELLED</p>` : "";
const lineRemark = (l) => [l.po_no ? "PO# " + l.po_no : "", l.remarks || ""].filter(Boolean).join(" · ");

const CSS = `
  .fm{border:1px solid #000;padding:0;font:11px/1.3 Arial,sans-serif}
  .fm-head{display:grid;grid-template-columns:auto 1fr;align-items:center;border-bottom:1px solid #000}
  .fm-logo{height:34px;padding:4px 8px;border-right:1px solid #000}
  .fm-title{text-align:center;padding:4px}.fm-title b{display:block;font-size:13px}.fm-title span{display:block;font-size:10px}
  .fm-top{display:grid;grid-template-columns:1.4fr 1fr;gap:0 10px;padding:6px 8px;border-bottom:1px solid #000}
  .fm-f{display:flex;gap:6px;margin:2px 0}.fm-f span{white-space:nowrap}.fm-f b{flex:1;border-bottom:1px solid #000;font-weight:600;min-height:13px}
  .fm-no{color:#b42318;font-size:13px}
  .fm-table{width:100%;border-collapse:collapse}.fm-table th,.fm-table td{border:1px solid #000;padding:2px 4px;height:15px;font-size:10.5px}
  .fm-table th{background:#f2f2f2;text-align:center}.c{text-align:center}
  .fm-signs{display:grid;gap:8px 12px;padding:8px}.fm-signs-mdr{grid-template-columns:1fr 1fr}.fm-signs-ts{grid-template-columns:1fr 1fr}
  .fm-sl{font-size:10px}.fm-line{border-bottom:1px solid #000;min-height:16px;text-align:center;font-weight:600}.fm-signs small{display:block;text-align:center;font-size:9px}
  .mdr-three{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px}
  .ts-two .fm{margin-bottom:14px}.cut{border-top:1px dashed #000;margin:10px 0}
  .copy{font-size:9px;text-align:right;margin:2px 0}
  .void-stamp{color:#b42318;font-weight:bold;border:2px solid #b42318;padding:3px 6px;margin:4px}
  .pb{page-break-before:always}
  .ws{font:12px/1.3 Arial,sans-serif;color:#111;max-width:8.2in;margin:0 auto}
  .ws-head{display:flex;justify-content:center;align-items:center;gap:22px;margin-bottom:8px}.ws-head img{height:44px}
  .ws-title{display:grid;text-align:center;line-height:1.15}.ws-title b{font-size:17px;font-weight:600}.ws-title span{font-size:10.5px}
  .ws-top{display:grid;grid-template-columns:1.35fr 1fr;gap:28px;margin-bottom:6px}
  .ws-f{display:flex;align-items:flex-end;gap:6px;margin:3px 0}.ws-f>span{font-weight:700;white-space:nowrap}
  .ws-f>b{flex:1;border-bottom:1px solid #111;font-weight:400;min-height:1.35em;padding:0 4px;white-space:nowrap;overflow:hidden}
  .ws .serial{color:#C4281C;font-family:"Courier New",monospace;font-size:19px;font-weight:700;letter-spacing:.06em}
  .ws-table{width:100%;border-collapse:collapse;border:1.5px solid #111}
  .ws-table th{font-weight:600;padding:4px 6px;border:1px solid #111;text-align:center}
  .ws-table td{border:1px solid #111;padding:2px 6px;height:19px}.ws-q{width:15%;text-align:center;white-space:nowrap}.ws-r{width:32%}
  .ws-table tfoot td{border-top:1.5px solid #111}
  .ws-foot{display:grid;grid-template-columns:.9fr 1.3fr 1.25fr;gap:22px;margin-top:8px}
  body{margin:8mm}`;

function mdrCopy(d, lines, label) {
  const rows = lines.map((l, i) => `<tr><td class="c">${i + 1}</td><td class="c">${qty(l.qty)} ${esc(l.items.uom)}</td><td>${esc(l.items.code)} ${esc(l.items.description)}</td><td>${esc(lineRemark(l))}</td></tr>`);
  rows.push('<tr><td></td><td></td><td class="c">***NF***</td><td></td></tr>');
  for (let n = rows.length; n < 20; n++) rows.push("<tr><td></td><td></td><td></td><td></td></tr>");
  const s = state.settings;
  return `<div><div class="copy">${label}</div><article class="fm">
    ${stamp(d)}
    <header class="fm-head"><img class="fm-logo" src="${logo()}" alt="BIGBEN">
      <div class="fm-title"><b>MATERIAL DELIVERY RECEIPT</b><span>${esc(s.mdrFormCode || "F-IM-2.8")}</span><span>${esc(s.mdrFormRev || "")}</span></div></header>
    <div class="fm-top">
      <div>${f("Issuing Warehouse:", esc(slipFrom(d)))}${f("Receiving Warehouse:", esc(slipTo(d)))}${f("Plate No.:", esc(d.plate_no || ""))}</div>
      <div>${f("MDR#", `<span class="fm-no">${esc(d.doc_no)}</span>`)}${f("Date:", mdy(d.doc_date))}${f("Time:", hm(d.doc_time))}</div>
    </div>
    <table class="fm-table"><colgroup><col style="width:11%"><col style="width:14%"><col style="width:48%"><col></colgroup>
      <thead><tr><th>Item no.</th><th>QTY</th><th>Item Description</th><th>Remarks</th></tr></thead><tbody>${rows.join("")}</tbody></table>
    <div class="fm-signs fm-signs-mdr">
      <div><span class="fm-sl">Released by:</span><div class="fm-line">${esc(d.released_by || "")}</div><small>Name &amp; Signature</small></div>
      <div><span class="fm-sl">Approved by:</span><div class="fm-line">${esc(d.approved_name || d.appr?.full_name || "")}</div><small>Name &amp; Signature</small></div>
      <div><span class="fm-sl">Delivered by:</span><div class="fm-line">${esc(d.delivered_by || "")}</div><small>Name &amp; Signature</small></div>
      <div><span class="fm-sl">Received by:</span><div class="fm-line">${esc(d.received_by || "")}</div><small>Name &amp; Signature</small></div>
    </div></article></div>`;
}

function tsCopy(d, lines) {
  const rows = lines.map((l) => `<tr><td class="c">${qty(l.qty)}</td><td class="c">${esc(l.items.uom)}</td><td>${esc(l.items.code)} ${esc(l.items.description)}</td><td>${esc(lineRemark(l))}</td><td></td></tr>`);
  for (let n = rows.length; n < 10; n++) rows.push("<tr><td></td><td></td><td></td><td></td><td></td></tr>");
  const s = state.settings;
  return `<article class="fm">
    ${stamp(d)}
    <header class="fm-head"><img class="fm-logo" src="${logo()}" alt="BIGBEN">
      <div class="fm-title"><b>TRANSFER SLIP</b><span>${esc(s.tsFormCode || "F-IM-2.2")}</span><span>${esc(s.tsFormRev || "")}</span></div></header>
    <div class="fm-top">
      <div>${f("From:", esc(slipFrom(d)))}${f("To:", esc(slipTo(d)))}</div>
      <div>${f("TS No:", `<span class="fm-no">${esc(d.doc_no)}</span>`)}${f("Delivery Vehicle Plate No:", esc(d.plate_no || ""))}</div>
    </div>
    <table class="fm-table"><colgroup><col style="width:9%"><col style="width:9%"><col style="width:46%"><col><col></colgroup>
      <thead><tr><th rowspan="2">QTY</th><th rowspan="2">UNIT</th><th rowspan="2">ITEM DESCRIPTION</th><th colspan="2">CONDITION/REMARKS</th></tr>
        <tr><th><u>Before</u> Transfer</th><th><u>After</u> Transfer</th></tr></thead>
      <tbody>${rows.join("")}</tbody></table>
    <div class="fm-signs fm-signs-ts">
      <div>${f("Prepared by:", esc(d.released_by || ""))}${f("Date &amp; Time:", `${mdy(d.doc_date)} ${hm(d.doc_time)}`.trim())}</div>
      <div>${f("Transferred by:", esc(d.delivered_by || ""))}${f("Date &amp; Time:", "")}</div>
      <div>${f("Approved by:", esc(d.approved_name || d.appr?.full_name || ""))}${f("Date &amp; Time:", "")}</div>
      <div>${f("Received by:", esc(d.received_by || ""))}${f("Date &amp; Time:", "")}</div>
    </div></article>`;
}

// d: document with wh / to_wh / appr joined; lines: [{qty, remarks, po_no?, items:{code, description, uom}}]
export function printMdr(d, lines) {
  const copies = ["Original", "Duplicate", "Triplicate"];
  const body = lines.length <= 19
    ? `<div class="mdr-three">${copies.map((c) => mdrCopy(d, lines, c)).join("")}</div>`
    : copies.map((c, i) => `<div class="${i ? "pb" : ""}">${mdrCopy(d, lines, c)}</div>`).join("");
  printForm(`MDR ${d.doc_no}`, `<style>${CSS}</style>${body}`, { landscape: lines.length <= 19, bare: true });
}
export function printTs(d, lines) {
  const one = tsCopy(d, lines);
  const body = lines.length <= 10 ? `<div class="ts-two">${one}<div class="cut"></div>${one}</div>` : `${one}<div class="pb">${one}</div>`;
  printForm(`TS ${d.doc_no}`, `<style>${CSS}</style>${body}`, { bare: true });
}
export { fmtDate };

// Withdrawal Slip as on the F-IM-2.1a pad (CW layout): 11 rows; 2 copies on one page when it fits.
function wsCopy(d, lines) {
  const n = (label, v, cls = "") => `<div class="ws-f ${cls}"><span>${label}</span><b>${v}</b></div>`;
  const rows = lines.map((l) => `<tr><td class="ws-q">${qty(l.qty)} ${esc(l.items.uom)}</td><td>${esc(l.items.code)} &nbsp;${esc(l.items.description)}</td><td>${esc(l.remarks || "")}</td></tr>`);
  for (let i = rows.length; i < 11; i++) rows.push("<tr><td></td><td></td><td></td></tr>");
  const s = state.settings;
  const tq = lines.reduce((a, l) => a + Number(l.qty || 0), 0);
  return `<article class="ws">
    <header class="ws-head"><img src="${logo()}" alt="BIGBEN"><div class="ws-title"><b>WITHDRAWAL SLIP</b><span>${esc(s.wsFormCode || "F-IM-2.1a")}</span><span>${esc(s.wsFormRev || "")}</span></div></header>
    ${stamp(d)}
    <div class="ws-top">
      <div>${n("ISSUING WAREHOUSE :", esc(slipFrom(d)))}${n("RECEIVING WAREHOUSE:", esc(d.to_wh ? slipTo(d) : d.issued_to || d.business_unit || ""))}</div>
      <div>${n("WS NO:", `<span class="serial">${esc(d.doc_no)}</span>`)}${n(d.ref_type === "JO" ? "Ref JO NO.:" : "Ref RS NO.:", esc(d.ref_no || ""))}${n("DATE:", fmtDate(d.doc_date))}</div>
    </div>
    <table class="ws-table"><thead><tr><th class="ws-q">Qty./Unit</th><th>PARTICULARS</th><th class="ws-r">REMARKS</th></tr></thead>
      <tbody>${rows.join("")}</tbody>
      <tfoot><tr><td colspan="2"><b>TOTAL</b> &nbsp; ${qty(tq)} (${lines.length} item${lines.length === 1 ? "" : "s"})</td><td>${esc(d.remarks || "")}</td></tr></tfoot></table>
    <div class="ws-foot">
      <div>${n("TIME", ": " + hm(d.doc_time))}${n("PLATE NO.", ": " + esc(d.plate_no || ""))}</div>
      <div>${n("RELEASED BY:", esc(d.released_by || ""))}${n("DELIVERED BY:", esc(d.delivered_by || ""))}${n("RECEIVED BY:", esc(d.received_by || ""))}</div>
      <div>${n("APPROVED BY:", esc(d.approved_name || d.appr?.full_name || ""))}</div>
    </div></article>`;
}
export function printWs(d, lines) {
  const one = wsCopy(d, lines);
  const body = lines.length <= 11 ? `${one}<div class="cut"></div>${one}` : `${one}<div class="pb">${one}</div>`;
  printForm(`WS ${d.doc_no}`, `<style>${CSS}</style>${body}`, { bare: true });
}

// Receiving Log as on coded form F-IM-1.1 (CW layout): one row per item delivered, landscape, at least 12 rows.
// docs: [{doc_date, supplier, dr_no, si_no, plate_no, received_by, inspected_by, remarks, status, void_reason, po_no,
//         lines:[{qty_delivered, qty, receive_status, remarks, items:{uom, description}}]}]
const RL_CSS = `
  .rl{font:10.5px/1.25 Arial,Helvetica,sans-serif;color:#111}
  .rl-head{display:flex;align-items:center;gap:26px}.rl-head img{height:44px}
  .rl-title{flex:1;display:grid;text-align:center;line-height:1.2;margin-right:140px}.rl-title b{font-size:15px}.rl-title span{font-size:11px}
  .rl-wh{font-weight:700;font-size:12.5px;margin:12px 0 6px}
  .rl-table{width:100%;border-collapse:collapse;table-layout:fixed;border:1.5px solid #111}
  .rl-table th{background:#E3ECF3;border:1px solid #111;font-weight:700;font-size:10.5px;padding:3px 4px;text-align:center;vertical-align:middle}
  .rl-table th.rl-rem{font-weight:400;font-size:8.5px;line-height:1.2}
  .rl-table td{border:1px solid #111;padding:3px 4px;height:24px;vertical-align:middle;overflow-wrap:anywhere;text-align:left}
  .rl-table td.rl-tick{text-align:center;font-size:13px;font-weight:700}.rl-table td.n{text-align:right}
  .rl-table tr.rl-void td{color:#777}.void-ink{color:#A01D13}
  .rl-signs{display:grid;grid-template-columns:repeat(3,1fr);gap:60px;margin-top:34px}.rl-signs>div{text-align:center;font-size:11px}
  .rl-line{border-bottom:1px solid #111;min-height:20px;font-weight:700;font-size:12.5px;padding-bottom:2px}
  body{margin:8mm}`;
export function receivingLogHtml(docs, { heading = "", category = "", prepared = "", minRows = 12 } = {}) {
  const tick = (b) => (b ? "&#10003;" : "");
  const md = (d) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}/${d.slice(0, 4)}` : "");
  const rows = [];
  docs.forEach((d) => d.lines.forEach((l) => {
    const st = l.receive_status || "Accepted", notes = [];
    if (d.status === "voided") notes.push(`<b class="void-ink">VOIDED: ${esc(d.void_reason || "")}</b>`);
    if (st === "Partially Accepted") notes.push(`Accepted ${qty(l.qty)} of ${qty(l.qty_delivered ?? l.qty)}`);
    if (l.remarks) notes.push(esc(l.remarks));
    if (d.remarks) notes.push(esc(d.remarks));
    rows.push(`<tr${d.status === "voided" ? ' class="rl-void"' : ""}><td>${md(d.doc_date)}</td><td>${esc(l.items?.uom || "")}</td><td class="n">${qty(l.qty_delivered ?? l.qty)}</td>
      <td>${esc(l.items?.description || "")}</td><td>${esc(d.supplier || "")}</td><td>${esc(d.dr_no || d.si_no || "")}</td><td>${esc(d.po_no || "")}</td><td>${esc(d.plate_no || "")}</td>
      <td>${esc(d.received_by || "")}</td><td>${esc(d.inspected_by || "")}</td>
      <td class="rl-tick">${tick(st === "Accepted")}</td><td class="rl-tick">${tick(st === "Rejected")}</td><td class="rl-tick">${tick(st === "Partially Accepted")}</td><td>${notes.join("; ")}</td></tr>`);
  }));
  for (let i = rows.length; i < minRows; i++) rows.push(`<tr>${"<td></td>".repeat(14)}</tr>`);
  const s = state.settings;
  return `<style>${RL_CSS}</style><article class="rl">
    <header class="rl-head"><img src="${logo()}" alt="BIGBEN"><div class="rl-title"><b>Receiving Log</b><span>${esc(s.rrFormCode || "F-IM-1.1")}</span><span>${esc(s.rrFormRev || "Rev. 0 01/29/2024")}</span></div></header>
    <p class="rl-wh">${esc(heading || `Warehouse - ${category || "All categories"}`)}</p>
    <table class="rl-table">
      <colgroup><col style="width:6.5%"><col style="width:3.8%"><col style="width:3.8%"><col style="width:14%"><col style="width:10.5%"><col style="width:8.5%"><col style="width:5.2%"><col style="width:6%">
        <col style="width:7.3%"><col style="width:7%"><col style="width:5.6%"><col style="width:5.6%"><col style="width:6.4%"><col></colgroup>
      <thead><tr><th colspan="10"></th><th colspan="3">Action Taken</th><th></th></tr>
        <tr><th>DATE</th><th>Unit</th><th>Qty</th><th>Item</th><th>Supplier</th><th>DR#</th><th>PO#</th><th>Plate #</th><th>Received by</th><th>Inspected by</th>
          <th>Accepted</th><th>Rejected</th><th>Partial Acceptance</th><th class="rl-rem">Remarks (e.g. Indicate Sample Reference No. from QC)</th></tr></thead>
      <tbody>${rows.join("")}</tbody></table>
    <div class="rl-signs">
      <div><div class="rl-line">${esc(prepared)}</div><span>Warehouseman</span></div>
      <div><div class="rl-line">${esc(s.notedBy || "")}</div><span>${esc(s.notedTitle || "IM Head")}</span></div>
      <div><div class="rl-line"></div><span>Purchasing/Accounting Staff</span></div>
    </div></article>`;
}
export function printReceivingLog(docs, opts = {}) {
  printForm("Receiving Log", receivingLogHtml(docs, opts), { landscape: true, bare: true });
}

// One copy of a slip as a full page, for the on-screen preview (shown in a frame so its styles stay apart from the app's).
export function slipPreviewHtml(d, lines) {
  const body = d.doc_type === "MDR" ? mdrCopy(d, lines, "Original") : d.doc_type === "TS" ? tsCopy(d, lines) : wsCopy(d, lines);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CSS}body{margin:14px;background:#fff}</style></head><body>${body}</body></html>`;
}
