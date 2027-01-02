/*
 * modudot PDF 생성·편집기 — PDF 페이지 정리(삭제·순서 재배열) 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 페이지 목록 상태(유지/삭제·순서)를 다루는 순수 함수
 *  · 위로/아래로 이동, 삭제/되돌리기, 남은 페이지 번호 목록
 *  · 결과 파일명(modudot-organized-날짜-시각.pdf)과 요약 문구
 *
 *  모든 처리는 브라우저 안에서만 이뤄지며 PDF는 어떤 서버로도 전송되지 않습니다.
 *  브라우저(globalThis.PdfOrganizeCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfOrganizeCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_BYTES = 100 * 1024 * 1024;
  var MAX_PAGES = 200;

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function validateOrganizeFile(info) {
    var f = info || {};
    var name = String(f.name || '');
    var size = Number(f.size) || 0;
    var mime = String(f.type || '').toLowerCase();
    var ext = (name.indexOf('.') >= 0 ? name.split('.').pop() : '').toLowerCase();
    if (!size || size <= 0) return { ok: false, code: 'empty', message: '비어 있는 파일입니다.' };
    if (size > MAX_BYTES) return { ok: false, code: 'too_large', message: '100MB를 넘는 PDF는 처리할 수 없습니다. (최대 100MB)' };
    if (ext === 'pdf' || mime === 'application/pdf') return { ok: true, ext: 'pdf' };
    return { ok: false, code: 'type', message: 'PDF 파일만 추가할 수 있습니다.' };
  }

  /* PDF 한 개의 페이지 수만큼 '유지' 상태 항목을 만든다 */
  function initialPages(pageCount) {
    var n = Math.max(0, Math.floor(Number(pageCount) || 0));
    var list = [];
    for (var i = 0; i < n; i++) list.push({ index: i, removed: false });
    return list;
  }

  function movePage(pages, index, delta) {
    var list = (pages || []).slice();
    var to = index + delta;
    if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list;
    var t = list[index];
    list[index] = list[to];
    list[to] = t;
    return list;
  }

  function setRemoved(pages, index, removed) {
    var list = (pages || []).slice();
    if (index < 0 || index >= list.length) return list;
    list[index] = { index: list[index].index, removed: !!removed };
    return list;
  }

  function keptCount(pages) {
    var n = 0;
    var list = pages || [];
    for (var i = 0; i < list.length; i++) if (!list[i].removed) n++;
    return n;
  }

  /* 새 PDF에 복사할 원본 페이지 인덱스(0부터) 목록 — 목록 순서 그대로 */
  function keptSourceIndices(pages) {
    var out = [];
    var list = pages || [];
    for (var i = 0; i < list.length; i++) if (!list[i].removed) out.push(list[i].index);
    return out;
  }

  /* 화면에 보여 줄 '몇 페이지 → 몇 페이지' 요약 */
  function summarize(pageCount, kept) {
    var total = Math.max(0, Math.floor(Number(pageCount) || 0));
    var remain = Math.max(0, Math.floor(Number(kept) || 0));
    var removed = total - remain;
    return {
      total: total,
      kept: remain,
      removed: removed,
      text: total + '페이지 중 ' + remain + '페이지 유지' + (removed > 0 ? ' · ' + removed + '페이지 삭제' : '')
    };
  }

  function buildOrganizeFilename(dateObj) {
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    return 'modudot-organized-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '.pdf';
  }

  return {
    MAX_BYTES: MAX_BYTES,
    MAX_PAGES: MAX_PAGES,
    validateOrganizeFile: validateOrganizeFile,
    initialPages: initialPages,
    movePage: movePage,
    setRemoved: setRemoved,
    keptCount: keptCount,
    keptSourceIndices: keptSourceIndices,
    summarize: summarize,
    buildOrganizeFilename: buildOrganizeFilename
  };
});
