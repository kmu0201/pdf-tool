/*
 * modudot PDF 생성·편집기 — 관공서·은행 제출용 스캔 PDF 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 보정 모드 3종(원본 / 흑백 스캔풍 / 선명한 컬러) 정의와 픽셀 보정 계산
 *  · 제출 용량 제한(제한 없음 / 2MB / 5MB / 10MB)과 자동 품질·해상도 단계
 *  · 회전 각도 정규화, A4 페이지 배치 계산, EXIF 방향 결과 크기 계산
 *  · 결과 용량 판정 문구("1.74MB / 제한 2MB 통과"), 안전한 파일명
 *
 *  모든 함수는 브라우저 안에서만 동작하며 사진은 어떤 서버로도 보내지 않습니다.
 *  브라우저(globalThis.PdfScanCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfScanCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_FILES = 50;
  var MAX_IMAGE_BYTES = 50 * 1024 * 1024;
  var A4 = { width: 595.28, height: 841.89 };
  var DEFAULT_MAX_SIDE = 2400;

  var MODES = [
    { id: 'original', label: '원본', short: '원본', hint: '촬영한 사진 그대로 담습니다. EXIF 방향 정보만 바로잡아 눕지 않게 합니다.' },
    { id: 'bw', label: '흑백 스캔풍', short: '흑백 스캔풍', hint: '종이 배경은 하얗게, 글자는 진하게 — 대비와 밝기를 보정해 복사·스캔한 문서처럼 만듭니다.' },
    { id: 'color', label: '선명한 컬러', short: '선명한 컬러', hint: '색은 살리면서 밝기와 채도를 보정해 글자·도장·직인이 또렷하게 보이게 합니다.' }
  ];

  var LIMITS = [
    { id: 'none', bytes: 0, label: '제한 없음', short: '제한 없음' },
    { id: '2', bytes: 2 * 1024 * 1024, label: '2MB 이하', short: '2MB' },
    { id: '5', bytes: 5 * 1024 * 1024, label: '5MB 이하', short: '5MB' },
    { id: '10', bytes: 10 * 1024 * 1024, label: '10MB 이하', short: '10MB' }
  ];

  /* 제한 없음일 때 기본값: 가늘게 인쇄된 문서 글자까지 남기는 해상도 */
  var FREE_SETTING = { maxSide: DEFAULT_MAX_SIDE, quality: 0.90 };

  /* 용량 제한이 있을 때 자동으로 내려가는 해상도(긴 변 px) · JPEG 품질 순서 */
  var LADDER = [
    { maxSide: 2200, quality: 0.88 },
    { maxSide: 2200, quality: 0.78 },
    { maxSide: 2200, quality: 0.68 },
    { maxSide: 1800, quality: 0.82 },
    { maxSide: 1800, quality: 0.70 },
    { maxSide: 1500, quality: 0.80 },
    { maxSide: 1500, quality: 0.68 },
    { maxSide: 1200, quality: 0.78 },
    { maxSide: 1200, quality: 0.64 },
    { maxSide: 1000, quality: 0.74 },
    { maxSide: 1000, quality: 0.60 },
    { maxSide: 800, quality: 0.68 },
    { maxSide: 640, quality: 0.58 }
  ];

  /* JPEG 한 장을 PDF에 넣을 때 드는 헤더·객체 오버헤드의 넉넉한 추정치 */
  var PDF_OVERHEAD_PER_PAGE = 2600;
  var PDF_OVERHEAD_BASE = 1200;

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function modeById(id) {
    for (var i = 0; i < MODES.length; i++) {
      if (MODES[i].id === id) return MODES[i];
    }
    return MODES[0];
  }

  function limitById(id) {
    for (var i = 0; i < LIMITS.length; i++) {
      if (LIMITS[i].id === String(id)) return LIMITS[i];
    }
    return LIMITS[0];
  }

  function validateScanFile(info) {
    var f = info || {};
    var name = String(f.name || '');
    var size = Number(f.size) || 0;
    var mime = String(f.type || '').toLowerCase();
    if (!size || size <= 0) return { ok: false, code: 'empty', message: '비어 있는 파일입니다.' };
    if (size > MAX_IMAGE_BYTES) return { ok: false, code: 'too_large', message: '50MB를 넘는 사진은 처리할 수 없습니다. (최대 50MB/장)' };
    var ext = (name.indexOf('.') >= 0 ? name.split('.').pop() : '').toLowerCase();
    if (ext === 'jfif') ext = 'jpg';
    if (ext === 'jpeg') ext = 'jpg';
    var extMap = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
    if (extMap[ext]) return { ok: true, mime: extMap[ext], ext: ext };
    if (mime === 'image/jpeg') return { ok: true, mime: mime, ext: 'jpg' };
    if (mime === 'image/png') return { ok: true, mime: mime, ext: 'png' };
    if (mime === 'image/webp') return { ok: true, mime: mime, ext: 'webp' };
    return { ok: false, code: 'type', message: 'JPG · PNG · WebP 사진만 추가할 수 있습니다. (GIF · HEIC 등은 먼저 JPG로 바꿔 주세요.)' };
  }

  /* JPEG EXIF Orientation(1~8) 판독 — 1이면 정상. 2~8이면 'EXIF 방향 보정' 대상 */
  function readJpegOrientation(input) {
    var b = input instanceof Uint8Array ? input : new Uint8Array(input || []);
    if (b.length < 4 || b[0] !== 0xFF || b[1] !== 0xD8) return 1;
    var i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xFF) { i++; continue; }
      var marker = b[i + 1];
      if (marker === 0xFF) { i++; continue; }
      if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { i += 2; continue; }
      if (marker === 0xD9 || marker === 0xDA) break;
      if (i + 4 > b.length) break;
      var len = (b[i + 2] << 8) | b[i + 3];
      if (len < 2) break;
      if (marker === 0xE1 && len >= 16 && i + 10 <= b.length &&
          b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66 &&
          b[i + 8] === 0x00 && b[i + 9] === 0x00) {
        var tiff = i + 10;
        var le = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
        var be = b[tiff] === 0x4D && b[tiff + 1] === 0x4D;
        if (!le && !be) return 1;
        var u16 = function (o) { return le ? (b[o] | (b[o + 1] << 8)) : ((b[o] << 8) | b[o + 1]); };
        var u32le = function (o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; };
        var u32be = function (o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; };
        if (u16(tiff + 2) !== 0x002A) return 1;
        var ifdOff = tiff + (le ? u32le(tiff + 4) : u32be(tiff + 4));
        if (ifdOff + 2 > b.length) return 1;
        var count = u16(ifdOff);
        for (var k = 0; k < count; k++) {
          var e = ifdOff + 2 + k * 12;
          if (e + 12 > b.length) break;
          if (u16(e) === 0x0112) {
            var v = u16(e + 8);
            return (v >= 1 && v <= 8) ? v : 1;
          }
        }
        return 1;
      }
      i += 2 + len;
    }
    return 1;
  }

  function normalizeRotation(deg) {
    var n = ((Number(deg) || 0) % 360 + 360) % 360;
    return (n === 90 || n === 180 || n === 270) ? n : 0;
  }

  function rotateDimensions(width, height, deg) {
    var rot = normalizeRotation(deg);
    return (rot === 90 || rot === 270)
      ? { width: height, height: width }
      : { width: width, height: height };
  }

  /* 긴 변이 maxSide를 넘지 않도록 비율을 유지하며 줄인다 */
  function fitDimensions(width, height, maxSide) {
    var w = Number(width) || 0;
    var h = Number(height) || 0;
    if (w <= 0 || h <= 0) return { width: 0, height: 0 };
    var limit = Number(maxSide) || 0;
    if (limit <= 0 || Math.max(w, h) <= limit) return { width: w, height: h };
    var scale = limit / Math.max(w, h);
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
  }

  function percentileFromHist(hist, total, p) {
    if (!total) return 0;
    var target = total * p;
    var acc = 0;
    for (var i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i;
    }
    return 255;
  }

  function stretch01(c, lo, hi) {
    if (hi <= lo) return c / 255;
    return clamp((c - lo) / (hi - lo), 0, 1);
  }

  /*
   * 스캔 보정 — RGBA 픽셀 배열(data)을 제자리에서 바꾼다.
   *  · bw   : 밝기(luminance) 2%·98% 지점을 기준으로 대비를 늘이고, 밝은 배경을
   *           더 밝게(종이 하양), 어두운 글자는 더 진하게 만든 회색조.
   *  · color: RGB 채널별 1%·99% 지점 스트레치 + 밝기 보정 + 채도 16% 강화.
   *  원본(original)이거나 데이터가 없으면 아무것도 하지 않고 null을 돌려준다.
   */
  function applyScanFilter(data, mode) {
    if (!data || (mode !== 'bw' && mode !== 'color')) return null;
    var n = data.length >> 2;
    if (!n) return null;
    var histL = new Uint32Array(256);
    var lum = new Uint8Array(n);
    var i, o, l;
    for (i = 0; i < n; i++) {
      o = i << 2;
      l = (data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114) | 0;
      lum[i] = l;
      histL[l]++;
    }
    var lo = percentileFromHist(histL, n, 0.02);
    var hi = percentileFromHist(histL, n, 0.98);
    if (hi - lo < 24) { lo = 0; hi = 255; }

    if (mode === 'bw') {
      for (i = 0; i < n; i++) {
        var v = (lum[i] - lo) / (hi - lo);
        v = clamp((v - 0.5) * 1.4 + 0.56, 0, 1);
        v = Math.pow(v, 0.82);
        var g = (v * 255 + 0.5) | 0;
        o = i << 2;
        data[o] = g;
        data[o + 1] = g;
        data[o + 2] = g;
        data[o + 3] = 255;
      }
      return { mode: 'bw', lo: lo, hi: hi };
    }

    var histR = new Uint32Array(256);
    var histG = new Uint32Array(256);
    var histB = new Uint32Array(256);
    for (i = 0; i < n; i++) {
      o = i << 2;
      histR[data[o]]++;
      histG[data[o + 1]]++;
      histB[data[o + 2]]++;
    }
    var rlo = percentileFromHist(histR, n, 0.01);
    var rhi = percentileFromHist(histR, n, 0.99);
    var glo = percentileFromHist(histG, n, 0.01);
    var ghi = percentileFromHist(histG, n, 0.99);
    var blo = percentileFromHist(histB, n, 0.01);
    var bhi = percentileFromHist(histB, n, 0.99);
    if (rhi - rlo < 24) { rlo = 0; rhi = 255; }
    if (ghi - glo < 24) { glo = 0; ghi = 255; }
    if (bhi - blo < 24) { blo = 0; bhi = 255; }
    var SAT = 1.16;
    for (i = 0; i < n; i++) {
      o = i << 2;
      var r = Math.pow(stretch01(data[o], rlo, rhi), 0.9);
      var g2 = Math.pow(stretch01(data[o + 1], glo, ghi), 0.9);
      var b = Math.pow(stretch01(data[o + 2], blo, bhi), 0.9);
      var y = 0.299 * r + 0.587 * g2 + 0.114 * b;
      r = clamp(y + (r - y) * SAT, 0, 1);
      g2 = clamp(y + (g2 - y) * SAT, 0, 1);
      b = clamp(y + (b - y) * SAT, 0, 1);
      data[o] = Math.round(r * 255);
      data[o + 1] = Math.round(g2 * 255);
      data[o + 2] = Math.round(b * 255);
      data[o + 3] = 255;
    }
    return { mode: 'color', lo: lo, hi: hi };
  }

  /* 제한에 맞추기 위한 시도 순서(해상도·품질). 제한 없음이면 한 번만 시도한다. */
  function buildLadder(limitBytes) {
    if (!limitBytes || limitBytes <= 0) {
      return [{ maxSide: FREE_SETTING.maxSide, quality: FREE_SETTING.quality }];
    }
    return LADDER.map(function (s) { return { maxSide: s.maxSide, quality: s.quality }; });
  }

  /* JPEG 바이트 합계로 최종 PDF 용량을 넉넉하게 예측한다 */
  function estimatePdfBytes(jpegSizes) {
    var sum = PDF_OVERHEAD_BASE;
    for (var i = 0; i < jpegSizes.length; i++) {
      sum += (Number(jpegSizes[i]) || 0) + PDF_OVERHEAD_PER_PAGE;
    }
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

  /* 결과 판정: "1.74MB / 제한 2MB 통과" · "1.2MB / 제한 없음" · "2.31MB / 제한 2MB 초과" */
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

  /* A4 세로 한 장 안에 사진을 비율 그대로 꽉 차게 가운데 배치 */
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

  function buildScanFilename(dateObj) {
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    return 'modudot-scan-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '.pdf';
  }

  return {
    MAX_FILES: MAX_FILES,
    MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
    A4: A4,
    DEFAULT_MAX_SIDE: DEFAULT_MAX_SIDE,
    MODES: MODES,
    LIMITS: LIMITS,
    FREE_SETTING: FREE_SETTING,
    LADDER: LADDER,
    modeById: modeById,
    limitById: limitById,
    validateScanFile: validateScanFile,
    readJpegOrientation: readJpegOrientation,
    normalizeRotation: normalizeRotation,
    rotateDimensions: rotateDimensions,
    fitDimensions: fitDimensions,
    percentileFromHist: percentileFromHist,
    applyScanFilter: applyScanFilter,
    buildLadder: buildLadder,
    estimatePdfBytes: estimatePdfBytes,
    formatSize: formatSize,
    limitShortLabel: limitShortLabel,
    checkSizeText: checkSizeText,
    computePagePlacement: computePagePlacement,
    buildScanFilename: buildScanFilename
  };
});
