/* 모두닷 PDF 생성·편집기 — 결과 공유 (공통 모듈)
 *
 *  - 결과 화면의 [data-share-tool] 버튼 하나로 "이 페이지 링크 + 한 줄 요약"을 공유합니다.
 *    · 모바일(navigator.share 지원): 기기 기본 공유 시트(제목 + 요약 + 주소)
 *    · 데스크톱(navigator.share 미지원): 클립보드에 복사 + 짧은 안내 토스트
 *  - 공유 문구에는 페이지가 만든 집계 요약(data-share-summary: 파일 수·페이지 수·곳 수)만 넣습니다.
 *    파일 이름·문서 내용·입력한 문구는 넣지 않으며, 어떤 서버로도 보내지 않습니다.
 *  - DOM API(createElement·textContent)만 사용합니다. HTML 문자열 주입·eval·외부 요청 없음.
 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  function resultSummary(id) {
    var el = $(id);
    if (!el || el.hidden) return '';
    return String(el.getAttribute('data-share-summary') || '').trim();
  }

  function fromResult(resultId) {
    return {
      ready: function () { return resultSummary(resultId) !== ''; },
      summary: function () { return resultSummary(resultId); }
    };
  }

  /* 도구별 공유 문구 — 요약은 결과 상자의 data-share-summary(집계 수치)만 읽습니다. */
  var CONFIG = {
    pack: {
      title: '제출 서류 원스톱 패키징',
      desc: 'PDF·사진을 순서대로 묶고 제출 용량에 맞춰 PDF 하나로 만드는 무료 도구',
      ready: fromResult('pack-result').ready,
      summary: fromResult('pack-result').summary
    },
    organize: {
      title: 'PDF 페이지 정리',
      desc: 'PDF에서 페이지를 삭제하고 순서를 바꿔 새 PDF로 저장하는 무료 도구',
      ready: fromResult('org-result').ready,
      summary: fromResult('org-result').summary
    },
    watermark: {
      title: 'PDF 워터마크 넣기',
      desc: '한글 문구·투명도·회전·반복을 골라 PDF 모든 페이지에 워터마크를 넣는 무료 도구',
      ready: fromResult('wm-result').ready,
      summary: fromResult('wm-result').summary
    },
    'page-number': {
      title: 'PDF 페이지 번호 넣기',
      desc: 'PDF 하단 중앙·우측에 시작 번호와 형식을 맞춰 페이지 번호를 넣는 무료 도구',
      ready: fromResult('pn-result').ready,
      summary: fromResult('pn-result').summary
    },
    'pdf-to-image': {
      title: 'PDF JPG·PNG 변환',
      desc: 'PDF를 페이지별 JPG·PNG 이미지로 바꿔 내려받는 무료 도구',
      ready: fromResult('image-result').ready,
      summary: fromResult('image-result').summary
    }
  };

  function pageUrl() {
    return location.origin + location.pathname;
  }

  function buildShare(key) {
    var cfg = CONFIG[key];
    var url = pageUrl();
    var summary = '';
    try { summary = String(cfg.summary() || ''); } catch (e) { summary = ''; }
    summary = summary.replace(/\s+/g, ' ').trim().slice(0, 140) || cfg.desc;
    return {
      title: cfg.title,
      text: '[' + cfg.title + '] ' + summary,
      url: url,
      clipboard: '[' + cfg.title + '] ' + summary + '\n' + url
    };
  }

  function isReady(key) {
    var cfg = CONFIG[key];
    if (!cfg) return false;
    try { return !!cfg.ready(); } catch (e) { return false; }
  }

  /* ---------- 클립보드 복사 ---------- */
  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.className = 'share-copy-proxy';
    ta.textContent = text;
    ta.setAttribute('readonly', '');
    ta.setAttribute('aria-hidden', 'true');
    ta.setAttribute('tabindex', '-1');
    document.body.appendChild(ta);
    var ok = false;
    try {
      ta.select();
      ok = !!document.execCommand('copy');
    } catch (e) { ok = false; }
    if (ta.parentNode) ta.parentNode.removeChild(ta);
    return ok;
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return legacyCopy(text); }
      );
    }
    return Promise.resolve(legacyCopy(text));
  }

  /* ---------- 안내 토스트 ---------- */
  var toastEl = null;
  var toastTimer = null;

  function showToast(message) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'share-toast';
      toastEl.className = 'share-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('is-show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('is-show');
    }, 2200);
  }

  function copyResult(data) {
    copyText(data.clipboard).then(function (ok) {
      if (ok) showToast('링크와 요약을 복사했어요');
      else showToast('자동 복사가 안 됐어요. 주소창의 링크를 직접 복사해 주세요.');
    });
  }

  function onShareClick(btn) {
    var key = btn.getAttribute('data-share-tool');
    if (!CONFIG[key]) return;
    if (!isReady(key)) {
      showToast('결과가 나오면 공유할 수 있어요.');
      return;
    }
    var data = buildShare(key);
    if (typeof navigator.share === 'function') {
      navigator.share({ title: data.title + ' — 모두닷', text: data.text, url: data.url })
        .catch(function (err) {
          if (err && err.name === 'AbortError') return; /* 사용자가 공유 시트를 닫음 */
          copyResult(data); /* 공유 시트를 못 열면 클립보드 복사로 대체 */
        });
    } else {
      copyResult(data);
    }
  }

  var buttons = [];
  function sync() {
    buttons.forEach(function (btn) {
      var hide = !isReady(btn.getAttribute('data-share-tool'));
      if (btn.hidden !== hide) btn.hidden = hide;
    });
  }

  function init() {
    buttons = Array.prototype.slice.call(document.querySelectorAll('[data-share-tool]'));
    buttons.forEach(function (btn) {
      btn.addEventListener('click', function () { onShareClick(btn); });
    });
    sync();
    if (typeof MutationObserver === 'function') {
      var mo = new MutationObserver(sync);
      var opts = { attributes: true, subtree: true, attributeFilter: ['hidden', 'data-share-summary'] };
      mo.observe(document.body, opts);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
