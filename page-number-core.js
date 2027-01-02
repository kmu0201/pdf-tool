/*
 * modudot PDF 생성·편집기 — PDF 페이지 번호 넣기 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 번호 형식 4종(1 / 1 / 10 / - 1 - / Page 1 of 10)
 *  · 위치 3종(하단 중앙 · 하단 우측 · 하단 좌측), 글자 크기 3단계
 *  · 시작 번호 검증(1~9999)과 페이지별 표시 번호 계산
 *  · 결과 파일명(modudot-page-numbers-날짜-시각.pdf)
 *
 *  번호는 pdf-lib 기본 라틴 글꼴(Helvetica)로 그려 숫자·영문이 또렷하게 보존됩니다.
 *  모든 처리는 브라우저 안에서만 이뤄지며 PDF는 어떤 서버로도 전송되지 않습니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfPageNumberCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_BYTES = 100 * 1024 * 1024;
  var MAX_PAGES = 200;
  var MAX_START = 9999;

  var FORMATS = [
    { id: 'plain', label: '1', desc: '숫자만', sample: function (n) { return String(n); } },
    { id: 'slash', label: '1 / 10', desc: '현재 / 전체', sample: function (n, total) { return n + ' / ' + total; } },
    { id: 'dash', label: '- 1 -', desc: '양쪽 줄표', sample: function (n) { return '- ' + n + ' -'; } },
    { id: 'pageof', label: 'Page 1 of 10', desc: '영문 표기', sample: function (n, total) { return 'Page ' + n + ' of ' + total; } }
  ];

  var POSITIONS = [
    { id: 'center', label: '하단 중앙', desc: '페이지 아래 가운데' },
    { id: 'right', label: '하단 우측', desc: '오른쪽 아래 모서리' },
    { id: 'left', label: '하단 좌측', desc: '왼쪽 아래 모서리' }
  ];

  var SIZES = [
    { id: 'small', label: '작게 9pt', pt: 9 },
    { id: 'normal', label: '보통 11pt', pt: 11 },
    { id: 'large', label: '크게 14pt', pt: 14 }
  ];

  var MARGIN_BOTTOM = 28;
  var MARGIN_SIDE = 36;

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function formatById(id) {
    for (var i = 0; i < FORMATS.length; i++) if (FORMATS[i].id === String(id)) return FORMATS[i];
    return FORMATS[0];
  }

  function positionById(id) {
    for (var i = 0; i < POSITIONS.length; i++) if (POSITIONS[i].id === String(id)) return POSITIONS[i];
    return POSITIONS[0];
  }

  function sizeById(id) {
    for (var i = 0; i < SIZES.length; i++) if (SIZES[i].id === String(id)) return SIZES[i];
    return SIZES[1];
  }

  function validatePdfFile(info) {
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

  function parseStartNumber(raw) {
    var s = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!/^\d+$/.test(s)) return { ok: false, code: 'format', message: '시작 번호는 1 이상의 숫자로 입력해 주세요.' };
    var n = parseInt(s, 10);
    if (n < 1) return { ok: false, code: 'range', message: '시작 번호는 1부터 넣을 수 있습니다.' };
    if (n > MAX_START) return { ok: false, code: 'range', message: '시작 번호는 ' + MAX_START + '까지 넣을 수 있습니다.' };
    return { ok: true, value: n };
  }

  /* n번째(1부터) 페이지에 찍히는 번호와 전체 번호 수 */
  function numberFor(pageNumber, start, pageCount) {
    var s = Math.max(1, Math.floor(Number(start) || 1));
    var c = Math.max(0, Math.floor(Number(pageCount) || 0));
    var n = s + Math.max(0, Math.floor(Number(pageNumber) || 1) - 1);
    var total = s + c - 1;
    return { number: n, total: total };
  }

  function labelFor(formatId, pageNumber, start, pageCount) {
    var fmt = formatById(formatId);
    var v = numberFor(pageNumber, start, pageCount);
    return { text: fmt.sample(v.number, v.total), number: v.number, total: v.total };
  }

  /* pdf-lib drawText x 좌표(왼쪽 아래 기준) — y는 페이지 높이에서 아래 여백만큼 띄운다 */
  function computeX(positionId, pageWidth, textWidth) {
    var pos = positionById(positionId).id;
    var w = Number(pageWidth) || 0;
    var tw = Number(textWidth) || 0;
    if (pos === 'right') return Math.round(Math.max(MARGIN_SIDE * 0.5, w - MARGIN_SIDE - tw) * 100) / 100;
    if (pos === 'left') return Math.round(Math.min(w - tw, MARGIN_SIDE) * 100) / 100;
    return Math.round(((w - tw) / 2) * 100) / 100;
  }

  function computeY(pageHeight, fontPt) {
    var h = Number(pageHeight) || 0;
    var f = Number(fontPt) || 11;
    return Math.round(Math.max(MARGIN_BOTTOM * 0.5, Math.min(MARGIN_BOTTOM, h - f)) * 100) / 100;
  }

  function buildPageNumberFilename(dateObj) {
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    return 'modudot-page-numbers-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '.pdf';
  }

  return {
    MAX_BYTES: MAX_BYTES,
    MAX_PAGES: MAX_PAGES,
    MAX_START: MAX_START,
    FORMATS: FORMATS,
    POSITIONS: POSITIONS,
    SIZES: SIZES,
    MARGIN_BOTTOM: MARGIN_BOTTOM,
    MARGIN_SIDE: MARGIN_SIDE,
    formatById: formatById,
    positionById: positionById,
    sizeById: sizeById,
    validatePdfFile: validatePdfFile,
    parseStartNumber: parseStartNumber,
    numberFor: numberFor,
    labelFor: labelFor,
    computeX: computeX,
    computeY: computeY,
    buildPageNumberFilename: buildPageNumberFilename
  };
});
