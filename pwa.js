/* 모두닷 서비스 공통 스크립트 — 헤더 메뉴 + 서비스 워커 등록
 *
 *  - 헤더 '전체 도구'(details.nav-tools) 와 모바일 ≡ 시트(#navMoreMenu)를 클릭·바깥 클릭·Escape 로 여닫습니다.
 *  - 헤더의 [↓ 설치] 는 https://modudot.com/install 로 가는 고정 링크입니다.
 *    설치 안내·설치 팝업(환경별 안내)은 그 페이지가 담당합니다.
 *  - ./sw.js 를 등록해 오프라인에서도 열리고, 새 배포는 자동으로 받아옵니다.
 *  - 이 파일이 ?v=버전 쿼리로 로드되면 같은 버전을 sw.js 주소에도 붙여,
 *    엣지 캐시에 옛 sw.js 가 남아 있어도 새 워커가 바로 설치되게 합니다.
 */
(function () {
  "use strict";

  var scriptEl = document.currentScript;

  /* ---------- 1) 헤더 메뉴 ---------- */
  var tools = document.querySelector("details.nav-tools");
  var moreBtn = document.getElementById("navMoreToggle");
  var moreMenu = document.getElementById("navMoreMenu");

  function setMore(open) {
    if (!moreBtn || !moreMenu) return;
    moreBtn.setAttribute("aria-expanded", open ? "true" : "false");
    moreMenu.hidden = !open;
  }

  if (moreBtn && moreMenu) {
    moreBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      var open = moreBtn.getAttribute("aria-expanded") === "true";
      if (tools) tools.open = false;
      setMore(!open);
    });
  }
  if (tools) {
    tools.addEventListener("toggle", function () {
      if (tools.open) setMore(false);
    });
  }
  document.addEventListener("click", function (e) {
    var t = e.target;
    if (tools && tools.open && !tools.contains(t)) tools.open = false;
    if (moreMenu && !moreMenu.hidden && !moreMenu.contains(t)
        && !(moreBtn && moreBtn.contains(t))) setMore(false);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (tools && tools.open) {
      tools.open = false;
      var sum = tools.querySelector("summary");
      if (sum) sum.focus();
    }
    if (moreMenu && !moreMenu.hidden) {
      setMore(false);
      if (moreBtn) moreBtn.focus();
    }
  });

  /* ---------- 2) 서비스 워커 등록 ---------- */
  /* ---------- 서비스 워커 등록 ---------- */
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener("load", function () {
      var q = "";
      try {
        var m = scriptEl && scriptEl.src && /[?&]v=(\d+)/.exec(scriptEl.src);
        if (m) q = "?v=" + m[1];
      } catch (_) { /* 버전을 못 읽으면 기본 주소로 등록 */ }
      navigator.serviceWorker.register("./sw.js" + q, { updateViaCache: "none" }).catch(function () {});
    });
  }
})();
