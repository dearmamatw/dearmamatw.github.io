/* Dear Mama × Dear Journey 首頁互動（中英文共用）
 * 1. 需求標籤篩選資源
 * 2. 深夜來信表單：互斥選項、條件式欄位、驗證
 *    表單在 SUBSCRIBE_ENDPOINT 設定前不會送出任何資料。
 */
(function () {
  "use strict";

  // 選好電子報／CRM 工具並完成個資與資安驗收後，才填入網址並啟用按鈕。
  // 需求代碼（Me → We → Village）：body emotion growth｜partner parenting finance｜family support career；另有 other、exploring。
  // 舊代碼 sleep 已併入 body：舊資料保留原值並加上 body，不刪除。
  var SUBSCRIBE_ENDPOINT = "https://dearmama-subscribe.dearmama-tw.workers.dev/subscribe";
  // 填入網址後，訂閱開放：各站與資源結果的「深夜來信」出口一起出現，按鈕啟用
  var SUBSCRIBE_OPEN = !!SUBSCRIBE_ENDPOINT || /[?&]preview-open\b/.test(location.search);

  if (SUBSCRIBE_OPEN) {
    document.querySelectorAll(".station .letter-cta").forEach(function (a) { a.hidden = false; });
    var btn = document.querySelector('#letter-form button[type="submit"]');
    if (btn) { btn.disabled = false; btn.textContent = btn.getAttribute("data-open-label"); }
    var note = document.getElementById("pre-note");
    if (note) note.textContent = note.getAttribute("data-open-note");
  }

  /* ---------- 1. 需求標籤篩選 ---------- */
  var needBtns = document.querySelectorAll(".need");
  // 有期限的資源：data-from／data-until 用台北日期（YYYY-MM-DD，含當天）。
  // 期限外的項目直接移除，不參與篩選與計數。例：優惠到 2027-02-28，3/1 起自動換成一般書籍頁。
  var todayTPE = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  document.querySelectorAll(".res-list li[data-from], .res-list li[data-until], .event-list [data-from], .event-list [data-until]").forEach(function (li) {
    var from = li.getAttribute("data-from"), until = li.getAttribute("data-until");
    if ((from && todayTPE < from) || (until && todayTPE > until)) li.parentNode.removeChild(li);
  });
  // 近期活動：還有活動就藏起空狀態；全部下架就只留空狀態
  document.querySelectorAll(".events").forEach(function (box) {
    var list = box.querySelector(".event-list"), empty = box.querySelector(".empty");
    var has = list && list.children.length > 0;
    if (list) list.hidden = !has;
    if (empty) empty.hidden = has;
  });
  var resItems = document.querySelectorAll(".res-list li");
  var resStatus = document.getElementById("res-status");
  var resEmpty = document.getElementById("res-empty");
  var resBox = document.querySelector(".resources");

  function applyFilter(code, label) {
    var shown = 0;
    resItems.forEach(function (li) {
      var codes = (li.getAttribute("data-needs") || "").split(" ");
      var match = !code || codes.indexOf(code) !== -1;
      li.hidden = !match;
      if (match) shown++;
    });
    if (resStatus) {
      resStatus.textContent = code
        ? resBox.getAttribute("data-label-filtered").replace("{need}", label).replace("{n}", shown)
        : resBox.getAttribute("data-label-all");
    }
    if (resEmpty) resEmpty.hidden = shown !== 0;
    // 兩區（我們的內容／夥伴資源）各自沒有結果時，連標題一起藏起來；地圖上不相關的據點變淡
    document.querySelectorAll(".res-group-title").forEach(function (h) {
      var g = h.getAttribute("data-group");
      var box = document.querySelector('[data-group="' + g + '"]:not(h3)');
      var any = box && box.querySelector(".res-list li:not([hidden])");
      h.hidden = !any; if (box) box.hidden = !any;
    });
    document.querySelectorAll(".tw-pin").forEach(function (pin) {
      var place = pin.getAttribute("data-place");
      var on = document.querySelector('.res-list li[data-place="' + place + '"]:not([hidden])');
      pin.classList.toggle("dim", !on);
    });
    if (resEmpty && code) {
      var link = resEmpty.querySelector("a");
      if (link) link.setAttribute("data-prefill-need", code);
    }
    // 有結果時，結果下方出現「想收到這個需求的深夜來信」
    var cta = document.getElementById("res-cta");
    if (cta) {
      var show = SUBSCRIBE_OPEN && !!code && shown > 0;
      cta.hidden = !show;
      if (show) {
        var a = cta.querySelector("a");
        a.textContent = cta.getAttribute("data-label").replace("{need}", label);
        a.setAttribute("data-prefill-need", code);
      }
    }
  }

  needBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      var on = btn.getAttribute("aria-pressed") === "true";
      needBtns.forEach(function (b) { b.setAttribute("aria-pressed", "false"); });
      if (on) { applyFilter(null); return; }
      btn.setAttribute("aria-pressed", "true");
      applyFilter(btn.getAttribute("data-need"), btn.getAttribute("data-label") || btn.textContent.trim());
    });
  });

  // 從空狀態連到表單時，幫忙勾好對應需求（使用者仍可修改）
  // 從某一站連到表單時，幫忙勾好那一站
  document.addEventListener("click", function (e) {
    if (!e.target.closest) return;
    var a = e.target.closest("[data-prefill-need], [data-prefill-stage]");
    if (!a) return;
    var name = a.hasAttribute("data-prefill-need") ? "needs" : "stage";
    var code = a.getAttribute(name === "needs" ? "data-prefill-need" : "data-prefill-stage");
    var box = document.querySelector('input[name="' + name + '"][value="' + code + '"]');
    if (box && !box.checked) { box.checked = true; box.dispatchEvent(new Event("change", { bubbles: true })); }
  });

  // 切換語言時，保留目前所在的區塊（中英文區塊 id 相同）
  document.querySelectorAll("[data-lang-switch]").forEach(function (a) {
    a.addEventListener("click", function () {
      var ids = ["journey", "resources", "listen", "letter", "dear-journey", "about", "work"];
      var current = "";
      ids.forEach(function (id) {
        var el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top < window.innerHeight / 3) current = id;
      });
      if (current) a.setAttribute("href", a.getAttribute("href").split("#")[0] + "#" + current);
    });
  });

  /* ---------- 2. 深夜來信表單 ---------- */
  var form = document.getElementById("letter-form");
  if (!form) return;

  // 同一題裡標了 data-exclusive 的選項，和其他選項互斥
  form.addEventListener("change", function (e) {
    var t = e.target;
    if (t.type !== "checkbox" || !t.name) return;
    var group = form.querySelectorAll('input[type="checkbox"][name="' + t.name + '"]');
    if (t.checked) {
      group.forEach(function (o) {
        if (o === t) return;
        if (t.hasAttribute("data-exclusive") || o.hasAttribute("data-exclusive")) o.checked = false;
      });
    }
    if (t.name === "stage") updateConditional();
    clearError(t.name);
  });

  function updateConditional() {
    var picked = Array.prototype.map.call(form.querySelectorAll('input[name="stage"]:checked'), function (i) { return i.value; });
    var any = false;
    form.querySelectorAll("[data-cond]").forEach(function (box) {
      // data-cond 可以放多個階段，用空白分隔
      var show = box.getAttribute("data-cond").split(" ").some(function (c) { return picked.indexOf(c) !== -1; });
      box.hidden = !show;
      if (show) any = true;
      if (!show) {
        box.querySelectorAll("input, select").forEach(function (f) {
          if (f.type === "checkbox" || f.type === "radio") f.checked = false; else f.value = "";
        });
        box.querySelectorAll(".kid-row[data-kid]:not([data-kid='1'])").forEach(function (r) { r.hidden = true; });
        var add = box.querySelector(".add-kid"); if (add) add.hidden = false;
      }
    });
    var wrap = document.getElementById("cond-wrap");
    if (wrap) wrap.hidden = !any;
    // 有日期欄位出現時，才出現日期同意（預設不勾）
    var dc = document.getElementById("dates-consent");
    if (dc) {
      var dateShown = !!form.querySelector("[data-cond]:not([hidden]) [data-date-field]");
      dc.hidden = !dateShown;
      if (!dateShown) { dc.querySelector("input").checked = false; setError("dates", false); }
    }
  }

  // 孩子出生年月：年份選單（今年往前 18 年）、月份選單
  var nowTPE = new Date(Date.now() + 8 * 3600000);
  var thisYear = nowTPE.getUTCFullYear(), thisMonth = nowTPE.getUTCMonth() + 1;
  var zhPage = document.documentElement.lang.indexOf("zh") === 0;
  var EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  form.querySelectorAll('select[name="kid_year"]').forEach(function (sel) {
    for (var y = thisYear; y >= thisYear - 17; y--) sel.add(new Option(zhPage ? y + " 年" : String(y), String(y)));
  });
  form.querySelectorAll('select[name="kid_month"]').forEach(function (sel) {
    for (var m = 1; m <= 12; m++) sel.add(new Option(zhPage ? m + " 月" : EN_MONTHS[m - 1], (m < 10 ? "0" : "") + m));
  });
  var addKid = form.querySelector(".add-kid");
  if (addKid) addKid.addEventListener("click", function () {
    var next = form.querySelector(".kid-row[hidden]");
    if (next) { next.hidden = false; var f = next.querySelector("select"); if (f) f.focus(); }
    if (!form.querySelector(".kid-row[hidden]")) addKid.hidden = true;
  });

  // 讀出日期欄位：{ due: "YYYY-MM-DD"|"", kids: ["YYYY-MM"], partial: bool, future: bool }
  function readDates() {
    var out = { due: "", kids: [], partial: false, future: false };
    var due = form.querySelector('[data-cond]:not([hidden]) input[name="due_date"]');
    if (due && due.value) out.due = due.value;
    form.querySelectorAll("[data-cond]:not([hidden]) .kid-row:not([hidden])").forEach(function (row) {
      var y = row.querySelector('[name="kid_year"]').value, m = row.querySelector('[name="kid_month"]').value;
      if (y && m) {
        if (Number(y) * 12 + Number(m) > thisYear * 12 + thisMonth) out.future = true;
        else if (out.kids.indexOf(y + "-" + m) === -1) out.kids.push(y + "-" + m);
      } else if (y || m) out.partial = true;
    });
    return out;
  }

  function setError(name, show) {
    var el = form.querySelector('[data-err="' + name + '"]');
    if (el) el.hidden = !show;
  }
  function clearError(name) { setError(name, false); }

  function validate() {
    var ok = true;
    var email = form.querySelector('input[name="email"]');
    var emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim());
    setError("email", !emailOk); if (!emailOk) ok = false;
    ["role", "stage", "needs"].forEach(function (n) {
      var has = form.querySelector('input[name="' + n + '"]:checked');
      setError(n, !has); if (!has) ok = false;
    });
    var consent = form.querySelector('input[name="consent"]').checked;
    setError("consent", !consent); if (!consent) ok = false;
    var dates = readDates(), dErr = document.getElementById("err-dates");
    if (dErr) {
      var dc = form.querySelector('input[name="dates_consent"]');
      var msg = "";
      if (dates.partial) msg = dErr.getAttribute("data-partial");
      else if (dates.future) msg = dErr.getAttribute("data-future");
      else if ((dates.due || dates.kids.length) && dc && !dc.checked) msg = dErr.getAttribute("data-consent") || dErr.textContent;
      if (!dErr.getAttribute("data-consent")) dErr.setAttribute("data-consent", dErr.textContent);
      if (msg) { dErr.textContent = msg; ok = false; }
      setError("dates", !!msg);
    }
    return ok;
  }

  // 收集資料（使用穩定代碼，不用顯示文字）
  function collect() {
    function all(n) { return Array.prototype.map.call(form.querySelectorAll('input[name="' + n + '"]:checked'), function (i) { return i.value; }); }
    var details = {};
    var dates = readDates(), dc = form.querySelector('input[name="dates_consent"]');
    form.querySelectorAll("[data-cond]:not([hidden]) select:not([data-date-field])").forEach(function (s) { if (s.value) details[s.name] = s.value; });
    form.querySelectorAll("[data-cond]:not([hidden]) input[type=checkbox]:checked").forEach(function (c) {
      (details[c.name] = details[c.name] || []).push(c.value);
    });
    return {
      email: form.email.value.trim(),
      display_name: form.display_name.value.trim(),
      language: document.documentElement.lang.indexOf("zh") === 0 ? "zh-Hant" : "en",
      roles: all("role"), stages: all("stage"), needs: all("needs"),
      stage_details: details,
      stage_details_date: new Date().toISOString().slice(0, 10),
      consent_version: form.getAttribute("data-consent-version"),
      due_date: dates.due,
      child_births: dates.kids,
      dates_consent: !!(dc && dc.checked && (dates.due || dates.kids.length))
    };
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!validate()) {
      var first = form.querySelector(".err:not([hidden])");
      if (first) first.scrollIntoView({ block: "center" });
      return;
    }
    if (!SUBSCRIBE_ENDPOINT) return; // 尚未開放：不送出任何資料
    send();
  });

  // 送到中繼程式（Cloudflare Worker → Brevo 雙重確認信）。金鑰不在這裡。
  var zh = document.documentElement.lang.indexOf("zh") === 0;
  var MSG = zh ? {
    sending: "送出中…",
    done: "快完成了！請到信箱收一封確認信，按下確認後才會開始收到深夜來信。沒看到的話，記得看看垃圾信匣。",
    turnstile: "請先完成上方的真人驗證，再送出一次。",
    too_many: "送出次數有點多，請稍後再試。",
    fail: "這次沒有送出成功，請稍後再試一次。"
  } : {
    sending: "Sending…",
    done: "Almost there! Please check your inbox and confirm your email to start receiving Midnight Letters. Don't forget to check your spam folder.",
    turnstile: "Please complete the verification above, then try again.",
    too_many: "Too many attempts. Please try again later.",
    fail: "Something went wrong. Please try again in a moment."
  };

  function payload() {
    var p = collect();
    p.display_name = p.display_name || "";
    p.consent = true;
    p.source = location.pathname + (location.hash || "#letter");
    var ts = form.querySelector('[name="cf-turnstile-response"]');
    p.turnstile_token = ts ? ts.value : "";
    return p;
  }

  function send() {
    var btn = form.querySelector('button[type="submit"]');
    var note = document.getElementById("pre-note");
    var label = btn.textContent;
    btn.disabled = true; btn.textContent = MSG.sending;
    fetch(SUBSCRIBE_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload())
    }).then(function (r) { return r.json().catch(function () { return { ok: false }; }); })
      .then(function (j) {
        if (j.ok) {
          if (window.dmTrack) window.dmTrack("subscribe_complete");
          form.querySelectorAll("fieldset, label, .err").forEach(function (el) { el.hidden = true; });
          btn.hidden = true;
          if (note) { note.textContent = MSG.done; note.setAttribute("role", "status"); }
          return;
        }
        if (note) note.textContent = MSG[j.error] || MSG.fail;
        if (window.turnstile) window.turnstile.reset();
        btn.disabled = false; btn.textContent = label;
      }, function () {
        if (note) note.textContent = MSG.fail;
        btn.disabled = false; btn.textContent = label;
      });
  }

  // 供測試使用
  window.DearMamaForm = { validate: validate, collect: collect, updateConditional: updateConditional };
  updateConditional();
  // 合作邀約：複製信箱
  document.querySelectorAll(".copy-mail").forEach(function (b) {
    b.addEventListener("click", function () {
      var text = b.getAttribute("data-copy"), label = b.textContent;
      var done = function () { b.textContent = b.getAttribute("data-done"); setTimeout(function () { b.textContent = label; }, 2000); };
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, function () { window.prompt("", text); }); }
      else { window.prompt("", text); }
    });
  });
})();
