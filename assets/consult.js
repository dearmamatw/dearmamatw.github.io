/* 一對一孕產準備陪談預約表單
 * CONSULT_ENDPOINT 設定前不會送出任何資料（網址加 ?preview-open 可預覽開放狀態）。
 * 只蒐集安排服務需要的基本資料，不蒐集健康資訊。
 */
(function () {
  var CONSULT_ENDPOINT = "";
  var PREVIEW = /[?&]preview-open\b/.test(location.search);
  var OPEN = !!CONSULT_ENDPOINT || PREVIEW;
  var form = document.getElementById("consult-form");
  if (!form) return;
  var btn = form.querySelector('button[type="submit"]');
  var note = document.getElementById("consult-note");
  if (OPEN) {
    btn.disabled = false; btn.textContent = btn.getAttribute("data-open-label");
    if (note) note.textContent = note.getAttribute("data-open-note");
  }
  function val(n) { var el = form.querySelector('[name="' + n + '"]'); return el ? el.value.trim() : ""; }
  function picked(n) { return [].map.call(form.querySelectorAll('[name="' + n + '"]:checked'), function (i) { return i.value; }); }
  function show(n, bad) { var e = form.querySelector('[data-err="' + n + '"]'); if (e) e.hidden = !bad; }
  function validate() {
    var ok = true, r;
    r = !!val("name"); show("name", !r); ok = ok && r;
    r = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val("email")); show("email", !r); ok = ok && r;
    ["stage", "needs", "slots"].forEach(function (n) { var g = picked(n).length > 0; show(n, !g); ok = ok && g; });
    r = form.querySelector('[name="consent"]').checked; show("consent", !r); ok = ok && r;
    return ok;
  }
  function collect() {
    return {
      name: val("name"), email: val("email"), contact: val("contact"),
      stage: picked("stage")[0] || "", needs: picked("needs"), slots: picked("slots"),
      partner: picked("partner")[0] || "", consent_version: form.getAttribute("data-consent-version"),
      source: "consult_page"
    };
  }
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!validate()) { var f = form.querySelector(".err:not([hidden])"); if (f) f.scrollIntoView({ block: "center" }); return; }
    if (!OPEN) return;
    var done = function () {
      if (window.dmTrack) window.dmTrack("consult_form_submit"); // 只送事件名稱
      form.querySelectorAll("label, fieldset, button, .consent").forEach(function (el) { el.hidden = true; });
      var d = document.getElementById("consult-done"); d.hidden = false; d.focus();
    };
    if (!CONSULT_ENDPOINT) { done(); return; } // 預覽模式：資料不會送出
    fetch(CONSULT_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(collect()) })
      .then(function (r) { if (!r.ok) throw new Error(r.status); done(); })
      .catch(function () { if (note) note.textContent = "送出時發生問題，請稍後再試，或寫信到 dearmama.tw@gmail.com。"; });
  });
  window.DearMamaConsult = { validate: validate, collect: collect };
})();
