/*
 * modudot PDF 생성·편집기 — 관공서·은행 제출 서류 원스톱 패키징 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 제출 파일 검증(PDF·JPG·PNG·WebP), 최대 30개 파일 · 100페이지
 *  · 기관 제출 용량 제한(제한 없음 / 2MB / 5MB / 10MB)과 자동 압축 단계(긴 변 px · JPEG 품질)
 *  · 제출용 파일명 정리(사용할 수 없는 문자 제거·기본 이름·확장자 .pdf)
 *  · 용량 판정 문구("1.74MB / 제한 2MB 통과"), A4 이미지 배치, 결과 파일명
 *
 *  모든 처리는 브라우저 안에서만 이뤄지며 파일은 어떤 서버로도 전송되지 않습니다.
 *  브라우저(globalThis.PdfPackCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfPackCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_FILES = 30;
  var MAX_PAGES = 100;
  var MAX_PDF_BYTES = 100 * 1024 * 1024;
  var MAX_IMAGE_BYTES = 50 * 1024 * 1024;
  var A4 = { width: 595.28, height: 841.89 };
  var DEFAULT_MAX_SIDE = 2400;
  var NAME_MAX = 80;
  var DEFAULT_NAME = '제출서류';

  var LIMITS = [
    { id: 'none', bytes: 0, label: '제한 없음', short: '제한 없음', hint: '원본 품질 그대로 합칩니다 (압축 없음)' },
    { id: '2', bytes: 2 * 1024 * 1024, label: '2MB 이하', short: '2MB', hint: '관공서·은행 첨부 제한이 2MB일 때 자동으로 맞춥니다' },
    { id: '5', bytes: 5 * 1024 * 1024, label: '5MB 이하', short: '5MB', hint: '가장 흔한 5MB 제한에 자동으로 맞춥니다' },
    { id: '10', bytes: 10 * 1024 * 1024, label: '10MB 이하', short: '10MB', hint: '10MB 제한에 자동으로 맞춥니다' }
  ];

  /* 용량 제한이 있을 때만 쓰는 자동 압축 단계(페이지 긴 변 px · JPEG 품질) */
  var LADDER = [
    { maxSide: 2200, quality: 0.86 },
    { maxSide: 2200, quality: 0.74 },
    { maxSide: 1800, quality: 0.82 },
    { maxSide: 1800, quality: 0.68 },
    { maxSide: 1500, quality: 0.78 },
    { maxSide: 1500, quality: 0.64 },
    { maxSide: 1200, quality: 0.74 },
    { maxSide: 1200, quality: 0.60 },
    { maxSide: 1000, quality: 0.68 },
    { maxSide: 1000, quality: 0.56 },
    { maxSide: 800, quality: 0.62 },
    { maxSide: 640, quality: 0.52 }
  ];

  var PDF_OVERHEAD_PER_PAGE = 2600;
  var PDF_OVERHEAD_BASE = 1200;

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function limitById(id) {
    for (var i = 0; i < LIMITS.length; i++) if (LIMITS[i].id === String(id)) return LIMITS[i];
    return LIMITS[0];
  }

  function extOf(name) {
    var s = String(name || '');
    return (s.indexOf('.') >= 0 ? s.split('.').pop() : '').toLowerCase();
  }

  function validatePackFile(info) {
    var f = info || {};
    var name = String(f.name || '');
    var size = Number(f.size) || 0;
    var mime = String(f.type || '').toLowerCase();
    if (!size || size <= 0) return { ok: false, code: 'empty', message: '비어 있는 파일입니다.' };
    var ext = extOf(name);
    if (ext === 'pdf' || mime === 'application/pdf') {
      if (size > MAX_PDF_BYTES) return { ok: false, code: 'too_large', message: '100MB를 넘는 PDF는 처리할 수 없습니다. (최대 100MB/파일)' };
      return { ok: true, kind: 'pdf', mime: 'application/pdf', ext: 'pdf' };
    }
    if (ext === 'jfif' || ext === 'jpeg') ext = 'jpg';
    var extMap = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
    var m = extMap[ext] || (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp' ? mime : '');
    if (m) {
      if (size > MAX_IMAGE_BYTES) return { ok: false, code: 'too_large', message: '50MB를 넘는 이미지는 처리할 수 없습니다. (최대 50MB/장)' };
      return { ok: true, kind: 'image', mime: m, ext: ext };
    }
    return { ok: false, code: 'type', message: 'PDF · JPG · PNG 파일만 추가할 수 있습니다. (GIF · HEIC 등은 먼저 JPG로 바꿔 주세요.)' };
  }

  function imageMimeLabel(mime) {
    if (mime === 'image/jpeg') return 'JPG';
    if (mime === 'image/png') return 'PNG';
    if (mime === 'image/webp') return 'WebP';
    return '이미지';
  }

  /* 파일 이름으로 쓸 수 없는 문자(\/:*?"<>| 와 제어문자)를 지우고 공백을 정리한다 */
  function sanitizeFilename(raw) {
    var s = String(raw === undefined || raw === null ? '' : raw);
    s = s.replace(/[\u0000-\u001f\u007f]/g, '');
    s = s.replace(/[\\/:*?"<>|]/g, '');
    s = s.replace(/\s+/g, ' ').trim();
    s = s.replace(/^\.+/, '').replace(/\.+$/, '').trim();
    if (s.length > NAME_MAX) s = s.slice(0, NAME_MAX).trim();
    return s;
  }

  /* 비어 있으면 날짜가 붙은 기본 이름, 있으면 정리한 이름 (확장자 .pdf는 붙이지 않은 몸통) */
  function packNameOrDefault(raw, dateObj) {
    var cleaned = sanitizeFilename(raw);
    if (cleaned) return cleaned;
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    return DEFAULT_NAME + '-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
  }

  function buildPackFilename(raw, dateObj) {
    return packNameOrDefault(raw, dateObj) + '.pdf';
  }

  function buildLadder(limitBytes) {
    if (!limitBytes || limitBytes <= 0) return [{ maxSide: DEFAULT_MAX_SIDE, quality: 0.90 }];
    return LADDER.map(function (s) { return { maxSide: s.maxSide, quality: s.quality }; });
  }

  function estimatePdfBytes(jpegSizes) {
    var sum = PDF_OVERHEAD_BASE;
    var list = jpegSizes || [];
    for (var i = 0; i < list.length; i++) sum += (Number(list[i]) || 0) + PDF_OVERHEAD_PER_PAGE;
    return sum;
  }

  function formatSize(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return b + 'B';
    if (b < 1024 * 1024) return Math.round(b / 1024) + 'KB';
    return (b / (1024 * 1024)).toFixed(2) + 'MB';
  }

  function limitShortLabel(limitBytes) {
    if (!limitBytes || limitBytes <= 0) return '';
    return '제한 ' + formatSize(limitBytes).replace('.00', '');
  }

  function checkSizeText(pdfBytes, limitBytes) {
    var size = Number(pdfBytes) || 0;
    var lim = Number(limitBytes) || 0;
    if (lim <= 0) return { ok: true, limited: false, pdfBytes: size, text: formatSize(size) + ' / 제한 없음' };
    var ok = size <= lim;
    return {
      ok: ok,
      limited: true,
      pdfBytes: size,
      text: formatSize(size) + ' / ' + limitShortLabel(lim) + (ok ? ' 통과' : ' 초과')
    };
  }

  function computePagePlacement(imgWidth, imgHeight) {
    var w0 = Number(imgWidth) || 0;
    var h0 = Number(imgHeight) || 0;
    if (w0 <= 0 || h0 <= 0) return { x: 0, y: 0, width: A4.width, height: A4.height, pageWidth: A4.width, pageHeight: A4.height };
    var scale = Math.min(A4.width / w0, A4.height / h0);
    var w = w0 * scale;
    var h = h0 * scale;
    return {
      pageWidth: A4.width,
      pageHeight: A4.height,
      x: Math.round(((A4.width - w) / 2) * 100) / 100,
      y: Math.round(((A4.height - h) / 2) * 100) / 100,
      width: Math.round(w * 100) / 100,
      height: Math.round(h * 100) / 100
    };
  }

  return {
    MAX_FILES: MAX_FILES,
    MAX_PAGES: MAX_PAGES,
    MAX_PDF_BYTES: MAX_PDF_BYTES,
    MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
    A4: A4,
    DEFAULT_MAX_SIDE: DEFAULT_MAX_SIDE,
    DEFAULT_NAME: DEFAULT_NAME,
    LIMITS: LIMITS,
    LADDER: LADDER,
    limitById: limitById,
    validatePackFile: validatePackFile,
    imageMimeLabel: imageMimeLabel,
    sanitizeFilename: sanitizeFilename,
    packNameOrDefault: packNameOrDefault,
    buildPackFilename: buildPackFilename,
    buildLadder: buildLadder,
    estimatePdfBytes: estimatePdfBytes,
    formatSize: formatSize,
    limitShortLabel: limitShortLabel,
    checkSizeText: checkSizeText,
    computePagePlacement: computePagePlacement
  };
});
