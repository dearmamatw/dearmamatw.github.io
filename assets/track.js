/* Dear Mama 轉換追蹤（不含個資）
 * 只記錄「事件名稱」，不記錄任何表單內容、人生階段、需求、懷孕或健康資訊。
 * 目前只寫進 window.dataLayer，尚未接任何分析或廣告平台。
 * 日後接上分析工具時，也只能轉送事件名稱與頁面路徑。
 */
(function () {
  var ALLOWED = {
    site_visit: 1,            // 網站訪問（每頁自動）
    subscribe_cta_click: 1,   // 點「免費訂閱」
    subscribe_complete: 1,    // 免費訂閱完成（串接 Brevo 後觸發）
    consult_page_view: 1,     // 顧問服務頁面瀏覽
    consult_cta_click: 1,     // 點「預約旅程顧問」
    consult_form_submit: 1    // 預約表單完成
  };
  window.dataLayer = window.dataLayer || [];
  window.dmTrack = function (name) {
    if (!ALLOWED[name]) return;
    window.dataLayer.push({ event: name, page: location.pathname });
    if (/[?&]debug-track\b/.test(location.search) && window.console) console.log("[track]", name, location.pathname);
  };
  window.dmTrack("site_visit");
  var pageEvent = document.body && document.body.getAttribute("data-page-event");
  if (pageEvent) window.dmTrack(pageEvent);
  document.addEventListener("click", function (e) {
    var el = e.target.closest && e.target.closest("[data-track]");
    if (el) window.dmTrack(el.getAttribute("data-track"));
  });
})();
