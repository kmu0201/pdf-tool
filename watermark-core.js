/*
 * modudot PDF 생성·편집기 — PDF 워터마크 넣기 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 문구 검증(한글·영문 1~40자), 투명도(5~100%), 회전(-45°·0°·45°·90°), 위치(중앙·타일·좌상단·우하단)
 *  · 글자 크기 3단계(작게·보통·크게)와 페이지 폭에 맞춘 글자 픽셀 크기 계산
 *  · 회전한 워터마크 그림을 페이지의 원하는 중심에 놓는 pdf-lib 좌표 계산
 *  · 결과 파일명(modudot-watermark-날짜-시각.pdf)
 *
 *  모든 처리는 브라우저 안에서만 이뤄지며 PDF는 어떤 서버로도 전송되지 않습니다.
 *  브라우저(globalThis.PdfWatermarkCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfWatermarkCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_TEXT = 40;
  var MAX_BYTES = 100 * 1024 * 1024;
  var MAX_PAGES = 200;

  var ROTATIONS = [
    { id: '-45', deg: -45, label: '-45°', short: '왼쪽 아래로 45°' },
    { id: '0', deg: 0, label: '0° (가로)', short: '가로' },
    { id: '45', deg: 45, label: '45° 대각선', short: '대각선 45°' },
    { id: '90', deg: 90, label: '90° 세로', short: '세로 90°' }
  ];

  var POSITIONS = [
    { id: 'center', label: '가운데', hint: '페이지 한가운데에 큼직하게 한 번' },
    { id: 'tile', label: '전체 반복 (타일)', hint: '페이지 전체에 일정한 간격으로 반복해 복사·캡처를 막습니다' },
    { id: 'top-left', label: '좌상단', hint: '페이지 왼쪽 위에 작게' },
    { id: 'bottom-right', label: '우하단', hint: '페이지 오른쪽 아래에 작게' }
  ];

  var SIZES = [
    { id: 'small', label: '작게', scale: 0.055 },
    { id: 'medium', label: '보통', scale: 0.085 },
    { id: 'large', label: '크게', scale: 0.12 }
  ];

  var COLORS = [
    { id: 'gray', value: '#374151', label: '진회색' },
    { id: 'red', value: '#c81e1e', label: '빨강' },
    { id: 'blue', value: '#1d4ed8', label: '파랑' },
    { id: 'black', value: '#111827', label: '검정' }
  ];

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function rotationById(id) {
    for (var i = 0; i < ROTATIONS.length; i++) if (ROTATIONS[i].id === String(id)) return ROTATIONS[i];
    return ROTATIONS[2];
  }

  function positionById(id) {
    for (var i = 0; i < POSITIONS.length; i++) if (POSITIONS[i].id === String(id)) return POSITIONS[i];
    return POSITIONS[0];
  }

  function sizeById(id) {
    for (var i = 0; i < SIZES.length; i++) if (SIZES[i].id === String(id)) return SIZES[i];
    return SIZES[1];
  }

  function colorById(id) {
    for (var i = 0; i < COLORS.length; i++) if (COLORS[i].id === String(id)) return COLORS[i];
    return COLORS[0];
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

  function validateWatermarkText(raw) {
    var text = String(raw === undefined || raw === null ? '' : raw).replace(/\s+/g, ' ').trim();
    if (!text) return { ok: false, code: 'empty', message: '워터마크로 넣을 문구를 입력해 주세요. 예: 대외비, COPY, 초안' };
    if (text.length > MAX_TEXT) return { ok: false, code: 'too_long', message: '워터마크 문구는 ' + MAX_TEXT + '자까지 넣을 수 있습니다. (현재 ' + text.length + '자)' };
    return { ok: true, text: text };
  }

  function clampOpacity(percent) {
    var n = Number(percent);
    if (!isFinite(n)) return 25;
    if (n < 5) return 5;
    if (n > 100) return 100;
    return Math.round(n);
  }

  /* 페이지 폭(pt)에 대한 기준 글자 크기(pt) — 긴 문구는 페이지 폭의 80%를 넘지 않게 줄인다 */
  function fitFontSize(basePx, textWidthAtBase, maxWidth) {
    var base = Math.max(1, Number(basePx) || 1);
    var w = Number(textWidthAtBase) || 0;
    var max = Number(maxWidth) || 0;
    if (w > 0 && max > 0 && w > max) return Math.max(1, base * (max / w));
    return base;
  }

  /* 워터마크를 놓을 페이지 좌표계(pdf-lib: 왼쪽 아래가 0,0 / y 위로 증가)의 중심점 목록 */
  function placementCenters(pageW, pageH, positionId) {
    var w = Number(pageW) || 1;
    var h = Number(pageH) || 1;
    var pos = positionById(positionId).id;
    if (pos === 'tile') {
      var pts = [];
      var cols = 3;
      var rows = 4;
      for (var r = 0; r < rows; r++) {
        for (var c = 0; c < cols; c++) {
          pts.push({ x: w * ((c + 0.5) / cols), y: h * ((r + 0.5) / rows) });
        }
      }
      return pts;
    }
    if (pos === 'top-left') return [{ x: w * 0.27, y: h * 0.84 }];
    if (pos === 'bottom-right') return [{ x: w * 0.73, y: h * 0.16 }];
    return [{ x: w / 2, y: h / 2 }];
  }

  /* 중심(cx, cy)에 오도록 회전된 그림의 pdf-lib drawImage x·y(그림 왼쪽 아래 기준) 계산 */
  function anchorForCenter(cx, cy, imgW, imgH, deg) {
    var rad = (Number(deg) || 0) * Math.PI / 180;
    var cos = Math.cos(rad);
    var sin = Math.sin(rad);
    var x = cx - (imgW * cos - imgH * sin) / 2;
    var y = cy - (imgW * sin + imgH * cos) / 2;
    return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
  }

  /* 이전 버전에서 넘어온 이름 그대로의 검증 함수(다른 도구와 같은 이름) */
  function validatePdfFile(info) { return validateOrganizeFile(info); }

  function buildWatermarkFilename(dateObj) {
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    return 'modudot-watermark-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '.pdf';
  }

  function optionSummary(opts) {
    var o = opts || {};
    var rot = rotationById(o.rotation);
    var pos = positionById(o.position);
    var size = sizeById(o.size);
    return '“' + String(o.text || '').trim() + '” · ' + pos.label + ' · ' + rot.label + ' · ' + size.label +
      ' · 투명도 ' + clampOpacity(o.opacity) + '%';
  }

  return {
    MAX_TEXT: MAX_TEXT,
    MAX_BYTES: MAX_BYTES,
    MAX_PAGES: MAX_PAGES,
    ROTATIONS: ROTATIONS,
    POSITIONS: POSITIONS,
    SIZES: SIZES,
    COLORS: COLORS,
    rotationById: rotationById,
    positionById: positionById,
    sizeById: sizeById,
    colorById: colorById,
    validatePdfFile: validatePdfFile,
    validateWatermarkText: validateWatermarkText,
    clampOpacity: clampOpacity,
    fitFontSize: fitFontSize,
    placementCenters: placementCenters,
    anchorForCenter: anchorForCenter,
    buildWatermarkFilename: buildWatermarkFilename,
    optionSummary: optionSummary
  };
});
