/* IM Big Ben multi-warehouse add-on (multi-warehouse-1):
 *  - the sidebar shows the warehouse you are working in, and lets you switch if you have more than one
 *  - IM Head (admin with all warehouses): "Warehouse access" sets which warehouses each account can open
 *  - an account with no warehouse yet sees a note instead of empty screens
 */
(function () {
  "use strict";
  var FS = window.__FS;
  if (!FS || !FS.warehouse) return;
  var W = FS.warehouse;
  var DB = FS.initializeFirestore();

  var css = document.createElement("style");
  css.id = "bbWarehouse";
  css.textContent =
    ".bb-wh{margin:0 14px 10px;padding:10px 12px;border:1px solid rgba(255,255,255,.12);border-radius:10px;background:rgba(255,255,255,.04);color:var(--side-ink,#E2DED5)}" +
    ".bb-wh-label{font-size:10px;letter-spacing:.12em;text-transform:uppercase;opacity:.7;margin-bottom:4px}" +
    ".bb-wh-name{font-weight:700;font-size:13px;line-height:1.3;color:#fff}" +
    ".bb-wh-code{font-size:11px;color:var(--hivis,#D4A72C);font-weight:600;margin-top:2px}" +
    ".bb-wh select{width:100%;margin-top:8px;padding:6px 8px;border-radius:8px;border:1px solid rgba(255,255,255,.2);background:#1f1f1f;color:#fff;font:inherit;font-size:12px}" +
    ".bb-wh .bb-wh-link{display:inline-block;margin-top:8px;font-size:12px;color:var(--hivis,#D4A72C);text-decoration:underline;cursor:pointer;background:none;border:0;padding:0;font:inherit}" +
    ".bb-wa-back{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:flex-start;justify-content:center;padding:40px 16px;overflow:auto}" +
    ".bb-wa{background:var(--panel,#fff);color:var(--ink,#1f1f1f);border-radius:14px;max-width:980px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.35)}" +
    ".bb-wa header{display:flex;justify-content:space-between;align-items:center;padding:18px 22px;border-bottom:1px solid var(--line,#ddd)}" +
    ".bb-wa h2{margin:0;font-size:20px}.bb-wa .bb-wa-body{padding:14px 22px;max-height:70vh;overflow:auto}" +
    ".bb-wa table{width:100%;border-collapse:collapse;font-size:13px}.bb-wa th,.bb-wa td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line-2,#eee);vertical-align:top}" +
    ".bb-wa .bb-wa-whs{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:4px 12px}" +
    ".bb-wa label{display:flex!important;flex-direction:row!important;justify-content:flex-start!important;gap:6px;align-items:flex-start;cursor:pointer;margin:0;font-weight:400;text-align:left;width:auto}" +
    ".bb-wa input[type=checkbox]{width:16px!important;height:16px;flex:none!important;margin:2px 0 0!important;padding:0}" +
    ".bb-wa label span{line-height:1.25}.bb-wa small{color:var(--ink-3,#666)}" +
    ".bb-wa footer{display:flex;justify-content:flex-end;gap:10px;padding:14px 22px;border-top:1px solid var(--line,#ddd)}" +
    ".bb-wa button.bb-primary{background:var(--hivis,#D4A72C);color:var(--hivis-ink,#1f1f1f);border:0;border-radius:999px;padding:9px 18px;font-weight:700;cursor:pointer}" +
    ".bb-wa button.bb-plain{background:none;border:1px solid var(--line,#ccc);border-radius:999px;padding:9px 18px;cursor:pointer;color:inherit}" +
    ".bb-wa-add{padding:12px 22px;border-top:1px solid var(--line,#ddd);background:var(--panel-2,#f9f8f5)}" +
    ".bb-wa-addrow{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}.bb-wa-addrow input,.bb-wa-addrow select{padding:8px 10px;border:1px solid var(--line,#ccc);border-radius:8px;font:inherit;background:var(--panel,#fff);color:inherit}" +
    ".bb-wa-addrow input[data-nname]{flex:1;min-width:200px}" +
    ".bb-nowh{position:fixed;inset:0;z-index:9998;background:var(--paper,#f5f4f1);display:flex;align-items:center;justify-content:center;padding:24px}" +
    ".bb-nowh div{max-width:460px;background:var(--panel,#fff);border:1px solid var(--line,#ddd);border-radius:14px;padding:26px;text-align:center}" +
    ".bb-nowh button{margin-top:14px;background:var(--hivis,#D4A72C);border:0;border-radius:999px;padding:9px 18px;font-weight:700;cursor:pointer}";
  document.head.appendChild(css);

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function info() { return W.info() || { list: [], allowed: [] }; }
  function whName(code) { var w = info().list.filter(function (x) { return x.code === code; })[0]; return w ? w.name : code; }
  function isMainAdmin() { var me = info().me; return !!(me && me.role === "admin" && me.allWarehouses && me.active !== false); }

  // ---------- sidebar block ----------
  function drawBlock() {
    var side = document.getElementById("side");
    if (!side) return;
    var head = side.querySelector(".side-head");
    if (!head) return;
    var i = info(), cur = W.current();
    var box = side.querySelector(".bb-wh");
    var signedIn = !!i.me;
    if (!signedIn || !cur || cur === "_none") { if (box) box.remove(); return; }
    var key = cur + "|" + i.allowed.join(",") + "|" + isMainAdmin();
    if (box && box.getAttribute("data-key") === key) return;
    if (!box) { box = document.createElement("div"); box.className = "bb-wh"; head.insertAdjacentElement("afterend", box); }
    box.setAttribute("data-key", key);
    var html = '<div class="bb-wh-label">Warehouse</div><div class="bb-wh-name">' + esc(whName(cur)) + '</div><div class="bb-wh-code">' + esc(cur) + "</div>";
    if (i.allowed.length > 1) {
      html += '<select aria-label="Switch warehouse">' + i.allowed.map(function (c) {
        return '<option value="' + esc(c) + '"' + (c === cur ? " selected" : "") + ">" + esc(c + " · " + whName(c)) + "</option>";
      }).join("") + "</select>";
    }
    if (isMainAdmin()) html += '<button type="button" class="bb-wh-link" data-wa>Warehouse access</button>';
    box.innerHTML = html;
    var sel = box.querySelector("select");
    if (sel) sel.addEventListener("change", function () { if (sel.value !== cur) W.switchTo(sel.value); });
    var wa = box.querySelector("[data-wa]");
    if (wa) wa.addEventListener("click", openAccess);
  }

  // ---------- account with no warehouse ----------
  function drawNoWarehouse() {
    var i = info(), el = document.querySelector(".bb-nowh");
    var none = !!i.me && i.me.active !== false && W.current() === "_none";
    if (!none) { if (el) el.remove(); return; }
    if (el) return;
    el = document.createElement("div");
    el.className = "bb-nowh";
    el.innerHTML = "<div><h2>No warehouse yet</h2><p>Your account isn’t linked to a warehouse yet. Ask the IM Head to give you access in <b>Warehouse access</b>, then sign in again.</p><button type=\"button\">Sign out</button></div>";
    el.querySelector("button").addEventListener("click", function () {
      FS.signOut(FS.getAuth()).then(function () { location.reload(); });
    });
    document.body.appendChild(el);
  }

  // ---------- Warehouse access (IM Head) ----------
  async function openAccess() {
    var list = info().list;
    try { var ws = await FS.getDoc(FS.doc(DB, "meta", "warehouses")); if (ws.exists()) list = ws.data().list || list; } catch (e) {}
    var back = document.createElement("div");
    back.className = "bb-wa-back";
    back.innerHTML = '<div class="bb-wa" role="dialog" aria-modal="true" aria-label="Warehouse access"><header><h2>Warehouse access</h2><button type="button" class="bb-plain" data-x>Close</button></header>' +
      '<div class="bb-wa-body"><p>Loading accounts…</p></div>' +
      '<div class="bb-wa-add" hidden><b>Add a warehouse</b><div class="bb-wa-addrow">' +
      '<input data-ncode placeholder="Code, e.g. BBC-RLX" maxlength="24"><input data-nname placeholder="Name, e.g. RLX Taytay">' +
      '<select data-ntype><option value="project_site">Project site</option><option value="plant">Plant</option><option value="central">Central warehouse</option></select>' +
      '<button type="button" class="bb-primary" data-nsave>Add</button></div></div>' +
      '<footer><button type="button" class="bb-plain" data-add style="margin-right:auto">Add warehouse</button><button type="button" class="bb-plain" data-x>Cancel</button><button type="button" class="bb-primary" data-save>Save</button></footer></div>';
    document.body.appendChild(back);
    var close = function () { back.remove(); };
    back.querySelectorAll("[data-x]").forEach(function (b) { b.addEventListener("click", close); });
    var body = back.querySelector(".bb-wa-body");
    var users;
    try {
      var snap = await FS.getDocs(FS.collection(DB, "users"));
      users = snap.docs.map(function (d) { return Object.assign({ uid: d.id }, d.data()); })
        .filter(function (u) { return u.active !== false && !u.replacedBy; })
        .sort(function (a, b) { return String(a.name || "").localeCompare(String(b.name || "")); });
    } catch (e) { body.innerHTML = "<p>Couldn’t load the accounts: " + esc(e.message) + "</p>"; return; }
    body.innerHTML = "<p><small>Tick the warehouses each person can open. <b>All warehouses</b> also lets an admin manage accounts and this list. <b>WS approver</b> lets the person approve withdrawal slips in their warehouses (Project Engineer, Plant GM; a viewer account is enough). Changes apply the next time the person signs in or reloads.</small></p>" +
      "<table><thead><tr><th style=\"width:210px\">Account</th><th>Warehouses</th></tr></thead><tbody>" +
      users.map(function (u) {
        var mine = Array.isArray(u.warehouses) ? u.warehouses : [];
        return '<tr data-uid="' + esc(u.uid) + '"><td><b>' + esc(u.name) + "</b><br><small>" + esc(u.username) + " · " + esc(u.role) + "</small><br>" +
          '<label style="margin-top:6px"><input type="checkbox" data-all' + (u.allWarehouses ? " checked" : "") + "> All warehouses</label><br>" +
          '<label style="margin-top:4px" title="Can approve withdrawal slips before release (Project Engineer, Plant GM)"><input type="checkbox" data-appr' + (u.wsApprover ? " checked" : "") + "> WS approver</label></td>" +
          '<td><div class="bb-wa-whs">' + list.map(function (w) {
            return '<label><input type="checkbox" data-wh="' + esc(w.code) + '"' + (mine.indexOf(w.code) >= 0 ? " checked" : "") + "> <span>" + esc(w.code) + "<br><small>" + esc(w.name) + "</small></span></label>";
          }).join("") + "</div></td></tr>";
      }).join("") + "</tbody></table>";
    function sync(tr) {
      var all = tr.querySelector("[data-all]").checked;
      tr.querySelectorAll("[data-wh]").forEach(function (c) { c.disabled = all; });
    }
    body.querySelectorAll("tr[data-uid]").forEach(function (tr) {
      sync(tr);
      tr.querySelector("[data-all]").addEventListener("change", function () { sync(tr); });
    });
    var addBox = back.querySelector(".bb-wa-add");
    back.querySelector("[data-add]").addEventListener("click", function () { addBox.hidden = !addBox.hidden; if (!addBox.hidden) addBox.querySelector("[data-ncode]").focus(); });
    back.querySelector("[data-nsave]").addEventListener("click", async function (ev) {
      var btn = ev.currentTarget;
      var code = addBox.querySelector("[data-ncode]").value.trim();
      var name = addBox.querySelector("[data-nname]").value.trim();
      var type = addBox.querySelector("[data-ntype]").value;
      btn.disabled = true;
      var r = await FS.client().rpc("fs_add_warehouse", { p_code: code, p_name: name, p_type: type });
      btn.disabled = false;
      if (r.error) { alert("Couldn’t add the warehouse: " + r.error.message); return; }
      alert(code + " · " + name + " added. Tick who can open it, then Save.");
      close(); openAccess();
    });
    back.querySelector("[data-save]").addEventListener("click", async function (ev) {
      var btn = ev.currentTarget; btn.disabled = true; btn.textContent = "Saving…";
      try {
        var batch = FS.writeBatch(DB), n = 0;
        body.querySelectorAll("tr[data-uid]").forEach(function (tr) {
          var u = users.filter(function (x) { return x.uid === tr.getAttribute("data-uid"); })[0];
          var all = tr.querySelector("[data-all]").checked;
          var whs = Array.prototype.slice.call(tr.querySelectorAll("[data-wh]:checked")).map(function (c) { return c.getAttribute("data-wh"); });
          var appr = tr.querySelector("[data-appr]").checked;
          var before = JSON.stringify([!!u.allWarehouses, (u.warehouses || []).slice().sort(), !!u.wsApprover]);
          if (before === JSON.stringify([all, whs.slice().sort(), appr])) return;
          batch.update(FS.doc(DB, "users", u.uid), { allWarehouses: all, warehouses: whs, wsApprover: appr });
          n++;
        });
        if (n) await batch.commit();
        close();
        if (n) location.reload();
      } catch (e) {
        btn.disabled = false; btn.textContent = "Save";
        alert("Couldn’t save: " + e.message);
      }
    });
  }

  function tick() { try { drawBlock(); drawNoWarehouse(); } catch (e) { console.warn(e); } }
  window.addEventListener("bb-warehouse", tick);
  new MutationObserver(function () { if (document.getElementById("side") && !document.querySelector("#side .bb-wh")) tick(); })
    .observe(document.documentElement, { childList: true, subtree: true });
  setInterval(function () { W.ready().then(tick, function () {}); }, 4000);
})();
