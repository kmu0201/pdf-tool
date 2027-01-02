/*
 * modudot PDF 생성·편집기 — PDF → JPG·PNG 변환 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 출력 형식 2종(JPG · PNG)과 JPG 품질 60~95%
 *  · 해상도(DPI) 3종: 보통 150 · 선명 200 · 가볍게 100
 *  · PDF 페이지 크기(pt) → 픽셀 크기(px)·예상 파일 용량 계산
 *  · 페이지별 파일명(원본이름_p1.jpg) · 전체 ZIP 파일명
 *  · 변환 결과 요약 문구
 *
 *  모든 함수는 브라우저 안에서만 동작하며 PDF는 어떤 서버로도 보내지 않습니다.
 *  브라우저(globalThis.PdfToImageCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfToImageCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_BYTES = 100 * 1024 * 1024;
  var MAX_PAGES = 100;
  /* 페이지 한 장이 차지할 수 있는 최대 픽셀 수(약 4,900×4,900) — 브라우저 메모리 보호 */
  var MAX_PIXELS = 24 * 1000 * 1000;
  var QUALITY_MIN = 60;
  var QUALITY_MAX = 95;
  var QUALITY_DEFAULT = 85;

  /* 해상도 프리셋 — PDF 1pt = 1/72인치이므로 scale = dpi / 72 */
  var DPI_PRESETS = [
    {
      id: 'normal', label: '보통 (150 DPI, 웹·민원 제출용)', short: '보통 150 DPI', dpi: 150,
      a4: '1240×1754px', hint: 'A4 1240×1754px — 웹·민원 제출에 알맞은 기본값'
    },
    {
      id: 'sharp', label: '선명 (200 DPI, 인쇄·계약서용)', short: '선명 200 DPI', dpi: 200,
      a4: '1654×2339px', hint: 'A4 1654×2339px — 인쇄·계약서용, 가장 선명하지만 파일이 큼'
    },
    {
      id: 'light', label: '가볍게 (100 DPI, 용량 최소화)', short: '가볍게 100 DPI', dpi: 100,
      a4: '827×1169px', hint: 'A4 827×1169px — 업로드 용량 제한이 빡빡할 때 가장 가벼움'
    }
  ];

  /* 출력 형식 2종 */
  var FORMATS = [
    {
      id: 'jpg', label: 'JPG', ext: 'jpg', mime: 'image/jpeg',
      hint: '용량 절약 — 사진·문서 무난, 품질 60~95% 조절'
    },
    {
      id: 'png', label: 'PNG', ext: 'png', mime: 'image/png',
      hint: '글자 선명 · 무손실 — 작은 글씨·도장에 강하지만 파일이 큼'
    }
  ];

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function dpiById(id) {
    for (var i = 0; i < DPI_PRESETS.length; i++) {
      if (DPI_PRESETS[i].id === String(id)) return DPI_PRESETS[i];
    }
    return DPI_PRESETS[0];
  }

  function formatById(id) {
    for (var i = 0; i < FORMATS.length; i++) {
      if (FORMATS[i].id === String(id)) return FORMATS[i];
    }
    return FORMATS[0];
  }

  /* JPG 품질(%)을 60~95 정수로 정리 */
  function normalizeQuality(v) {
    var n = Number(v);
    if (!isFinite(n)) return QUALITY_DEFAULT;
    return Math.round(clamp(n, QUALITY_MIN, QUALITY_MAX));
  }

  function validatePdfFile(info) {
    var f = info || {};
    var name = String(f.name || '');
    var size = Number(f.size) || 0;
    var mime = String(f.type || '').toLowerCase();
    if (!size || size <= 0) return { ok: false, code: 'empty', message: '비어 있는 파일입니다.' };
    if (size > MAX_BYTES) return { ok: false, code: 'too_large', message: '100MB를 넘는 PDF는 처리할 수 없습니다. (최대 100MB)' };
    var ext = (name.indexOf('.') >= 0 ? name.split('.').pop() : '').toLowerCase();
    if (ext === 'pdf' || mime === 'application/pdf') return { ok: true, ext: 'pdf' };
    return { ok: false, code: 'type', message: 'PDF 파일(.pdf)만 올릴 수 있습니다.' };
  }

  /* PDF 페이지 크기(pt, 회전 반영 후)와 DPI로 렌더링 배율·픽셀 크기 계산 */
  function computePixelSize(pageWidth, pageHeight, dpi) {
    var w = Number(pageWidth) || 0;
    var h = Number(pageHeight) || 0;
    var d = Number(dpi) || 150;
    if (w <= 0 || h <= 0) {
      return { scale: 1, width: 1, height: 1, dpi: d, pageWidth: w, pageHeight: h, capped: false };
    }
    var scale = d / 72;
    var pxW = w * scale;
    var pxH = h * scale;
    var capped = false;
    if (pxW * pxH > MAX_PIXELS) {
      var shrink = Math.sqrt(MAX_PIXELS / (pxW * pxH));
      scale = scale * shrink;
      pxW = w * scale;
      pxH = h * scale;
      capped = true;
    }
    /* 상한에 걸린 경우 반올림으로 MAX_PIXELS를 넘지 않도록 내림한다 */
    var toPx = capped ? Math.floor : Math.round;
    return {
      scale: Math.round(scale * 10000) / 10000,
      width: Math.max(1, toPx(pxW)),
      height: Math.max(1, toPx(pxH)),
      dpi: d,
      pageWidth: Math.round(w * 100) / 100,
      pageHeight: Math.round(h * 100) / 100,
      capped: capped
    };
  }

  /* 픽셀 크기로 예상 파일 용량(바이트) 계산 — 스캔·사진이 섞인 일반 PDF 기준의 어림값.
     실측(스캔 4쪽 PDF: JPG 85%·150DPI 실제 ≈0.29B/px, PNG 100DPI 실제 ≈1.1B/px)에 맞춰 보정했지만,
     글자 위주 PDF는 더 작고 사진 위주 PDF는 더 커질 수 있어 안내 문구에 편차를 명시합니다. */
  function estimateBytes(width, height, formatId, quality) {
    var px = Math.max(0, Number(width) || 0) * Math.max(0, Number(height) || 0);
    if (!px) return 0;
    if (formatById(formatId).id === 'png') return Math.max(512, Math.round(px * 1.1));
    var q = normalizeQuality(quality) / 100;
    return Math.max(512, Math.round(px * (0.27 * q * q)));
  }

  function formatSize(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return Math.round(b) + 'B';
    if (b < 1024 * 1024) {
      var kb = b / 1024;
      return (kb >= 100 ? Math.round(kb) : (kb >= 10 ? Math.round(kb * 10) / 10 : Math.round(kb * 100) / 100)) + 'KB';
    }
    return (b / (1024 * 1024)).toFixed(2) + 'MB';
  }

  /* 페이지 크기 목록(pt)으로 페이지별·전체 예상 용량 계산 */
  function estimatePages(pageDims, formatId, dpiId, quality) {
    var list = Array.isArray(pageDims) ? pageDims : [];
    var fmt = formatById(formatId);
    var preset = dpiById(dpiId);
    var perPage = [];
    var total = 0;
    for (var i = 0; i < list.length; i++) {
      var p = list[i] || {};
      var px = computePixelSize(p.width, p.height, preset.dpi);
      var bytes = estimateBytes(px.width, px.height, fmt.id, quality);
      perPage.push(bytes);
      total += bytes;
    }
    return { count: list.length, perPage: perPage, total: total, dpi: preset.dpi, formatId: fmt.id };
  }

  /* 옵션 한 줄 설명 — 예: "JPG 85% · 보통 150 DPI" / "PNG · 보통 150 DPI" */
  function optionLabel(formatId, dpiId, quality) {
    var fmt = formatById(formatId);
    var preset = dpiById(dpiId);
    if (fmt.id === 'jpg') return 'JPG ' + normalizeQuality(quality) + '% · ' + preset.short;
    return 'PNG · ' + preset.short;
  }

  /* 예상 용량 안내 문구 */
  function estimateText(info) {
    var o = info || {};
    var count = Number(o.count) || 0;
    var total = Math.max(0, Number(o.total) || 0);
    if (count <= 0) return '페이지를 고르면 예상 용량을 계산합니다.';
    var avg = Math.round(total / count);
    return '예상 용량: ' + count + '페이지 · 총 약 ' + formatSize(total) +
      ' (페이지당 평균 약 ' + formatSize(avg) + ') · ' + optionLabel(o.formatId, o.dpiId, o.quality) +
      ' · 실제 출력은 페이지 복잡도에 따라 달라질 수 있습니다.';
  }

  /* 안전한 결과 파일명: 원본이름_p1.jpg */
  function sanitizeBaseName(name) {
    var s = String(name == null ? '' : name).trim();
    s = s.replace(/^.*[\\/]/, '');
    var dot = s.lastIndexOf('.');
    if (dot > 0) s = s.slice(0, dot);
    s = s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
    s = s.replace(/^\.+/, '');
    if (!s) s = 'document';
    if (s.length > 80) s = s.slice(0, 80).trim();
    return s;
  }

  function buildPageFilename(baseName, pageNo, formatId) {
    var base = sanitizeBaseName(baseName);
    var n = Math.max(1, Math.floor(Number(pageNo) || 1));
    return base + '_p' + n + '.' + formatById(formatId).ext;
  }

  function buildZipFilename(dateObj) {
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    return 'modudot-pdf-images-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '.zip';
  }

  /* 변환 결과 요약 */
  function summarizeResult(info) {
    var o = info || {};
    var count = Number(o.count) || 0;
    var total = Math.max(0, Number(o.totalBytes) || 0);
    var fmt = formatById(o.formatId);
    var est = Math.max(0, Number(o.estimateTotal) || 0);
    var headline = count + '페이지를 ' + fmt.label + '로 변환했습니다 — 총 ' + formatSize(total);
    var detail = optionLabel(fmt.id, o.dpiId, o.quality) + ' · 실제 ' + formatSize(total) +
      (est > 0 ? ' (예상 ' + formatSize(est) + ')' : '');
    return {
      headline: headline,
      detail: detail,
      totalText: formatSize(total),
      count: count,
      totalBytes: total
    };
  }

  return {
    MAX_BYTES: MAX_BYTES,
    MAX_PAGES: MAX_PAGES,
    MAX_PIXELS: MAX_PIXELS,
    QUALITY_MIN: QUALITY_MIN,
    QUALITY_MAX: QUALITY_MAX,
    QUALITY_DEFAULT: QUALITY_DEFAULT,
    DPI_PRESETS: DPI_PRESETS,
    FORMATS: FORMATS,
    dpiById: dpiById,
    formatById: formatById,
    normalizeQuality: normalizeQuality,
    validatePdfFile: validatePdfFile,
    computePixelSize: computePixelSize,
    estimateBytes: estimateBytes,
    estimatePages: estimatePages,
    estimateText: estimateText,
    optionLabel: optionLabel,
    formatSize: formatSize,
    sanitizeBaseName: sanitizeBaseName,
    buildPageFilename: buildPageFilename,
    buildZipFilename: buildZipFilename,
    summarizeResult: summarizeResult
  };
});
