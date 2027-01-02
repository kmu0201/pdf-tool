/*
 * modudot PDF 툴 — 순수 함수 코어
 * ------------------------------------------------------------------
 *  · PDF · 이미지 파일 검증, 파일명 정리
 *  · 페이지 범위 해석 (예: 1-3, 5, 7-9)
 *  · 이미지 → PDF 용지·여백 계산 (A4 / 원본 맞춤)
 *  · 회전 각도 계산 · JPEG EXIF 방향(Orientation) 판독
 *  · 무압축(STORE) ZIP 생성 (외부 라이브러리 없음)
 *  · pdf-lib 오류 → 한국어 안내 문구 변환
 *
 *  모든 함수는 브라우저 안에서만 동작하며 어떤 값도 서버로 보내지 않습니다.
 *  브라우저(globalThis.PdfToolCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfToolCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_PDF_BYTES = 100 * 1024 * 1024;   /* PDF 1개당 최대 100MB */
  var MAX_IMAGE_BYTES = 50 * 1024 * 1024;  /* 이미지 1장당 최대 50MB */
  var MAX_FILES = 100;

  var ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
  var IMAGE_EXT_TO_MIME = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    jfif: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp'
  };
  var MIME_TO_EXT = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp'
  };

  var MM_TO_PT = 72 / 25.4;
  var PX_TO_PT = 72 / 96;          /* 96dpi 화면 픽셀 → PDF 포인트 */
  var A4_PORTRAIT = { width: 595.28, height: 841.89 };
  var A4_LANDSCAPE = { width: 841.89, height: 595.28 };

  function toBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new TypeError('Uint8Array 또는 ArrayBuffer가 필요합니다.');
  }

  function normalizeMime(mime) {
    var m = String(mime || '').trim().toLowerCase();
    if (m === 'image/jpg' || m === 'image/pjpeg') return 'image/jpeg';
    if (m === 'image/x-png') return 'image/png';
    if (m === 'application/x-pdf' || m === 'application/acrobat' || m === 'applications/vnd.pdf' || m === 'text/pdf' || m === 'text/x-pdf') return 'application/pdf';
    return m;
  }

  function extensionForMime(mime) {
    return MIME_TO_EXT[normalizeMime(mime)] || '';
  }

  function imageMimeLabel(mime) {
    var m = normalizeMime(mime);
    if (m === 'image/jpeg') return 'JPG';
    if (m === 'image/png') return 'PNG';
    if (m === 'image/webp') return 'WebP';
    return m ? m.replace('image/', '').toUpperCase() : '이미지';
  }

  /* ------------------------------------------------------------------ */
  /* 파일 검증 · 이름 정리                                               */
  /* ------------------------------------------------------------------ */

  function validatePdfFile(fileInfo) {
    var info = fileInfo || {};
    var name = String(info.name || '');
    var type = normalizeMime(info.type);
    var size = Number(info.size);

    if (!Number.isFinite(size) || size <= 0) {
      return { ok: false, code: 'empty', message: '비어 있는 파일입니다.' };
    }
    if (size > MAX_PDF_BYTES) {
      return { ok: false, code: 'too_large', message: '100MB를 넘는 PDF는 처리할 수 없습니다. (최대 100MB/개)' };
    }
    var extMatch = name.match(/\.([a-z0-9]+)$/i);
    var ext = extMatch ? extMatch[1].toLowerCase() : '';
    var mimeOk = type === 'application/pdf';
    var extOk = ext === 'pdf';
    if (!mimeOk && !extOk) {
      return { ok: false, code: 'type', message: 'PDF 파일(.pdf)만 추가할 수 있습니다.' };
    }
    return { ok: true, mime: 'application/pdf', ext: 'pdf' };
  }

  function validateImageFile(fileInfo) {
    var info = fileInfo || {};
    var name = String(info.name || '');
    var type = normalizeMime(info.type);
    var size = Number(info.size);

    if (!Number.isFinite(size) || size <= 0) {
      return { ok: false, code: 'empty', message: '비어 있는 파일입니다.' };
    }
    if (size > MAX_IMAGE_BYTES) {
      return { ok: false, code: 'too_large', message: '50MB를 넘는 이미지는 처리할 수 없습니다. (최대 50MB/장)' };
    }
    var extMatch = name.match(/\.([a-z0-9]+)$/i);
    var ext = extMatch ? extMatch[1].toLowerCase() : '';
    var mimeFromExt = IMAGE_EXT_TO_MIME[ext] || null;
    var mimeOk = ALLOWED_IMAGE_MIMES.indexOf(type) !== -1;
    var extOk = !!mimeFromExt;

    if (!mimeOk && !extOk) {
      if (type === 'image/gif' || type === 'image/bmp' || type === 'image/avif' || type === 'image/svg+xml' ||
          ext === 'gif' || ext === 'bmp' || ext === 'avif' || ext === 'svg' || ext === 'heic' || ext === 'heif') {
        return { ok: false, code: 'unsupported', message: 'JPG · PNG · WebP 이미지만 PDF로 바꿀 수 있습니다. (GIF · BMP · SVG · HEIC 등은 먼저 JPG로 바꿔 주세요.)' };
      }
      return { ok: false, code: 'type', message: 'JPG · PNG · WebP 이미지 파일만 지원합니다.' };
    }
    var mime = mimeOk ? type : mimeFromExt;
    return { ok: true, mime: mime, ext: ext };
  }

  function sanitizeFilename(name, fallback) {
    var fb = fallback || 'document';
    var raw = String(name == null ? '' : name);
    /* 경로 구분자·제어문자·양방향 제어문자 제거, 마지막 경로 요소만 사용 */
    raw = raw.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
    raw = raw.split(/[\\/]/).pop() || '';
    raw = raw.trim();
    /* 윈도우·macOS·리눅스에서 문제를 일으키는 문자 치환 */
    raw = raw.replace(/[<>:"\\|?*]/g, '_');
    raw = raw.replace(/\s+/g, ' ');
    raw = raw.replace(/^\.+/, '').replace(/[. ]+$/g, '');
    if (!raw) raw = fb;

    var extMatch = raw.match(/(\.[A-Za-z0-9]{1,8})$/);
    var ext = extMatch ? extMatch[1].toLowerCase() : '';
    var base = ext ? raw.slice(0, -extMatch[1].length) : raw;
    if (!base) base = fb;
    if (base.length > 96) base = base.slice(0, 96).replace(/[. ]+$/g, '') || fb;
    var out = base + ext;
    if (out.length > 120) out = out.slice(0, 120);
    return out || fb;
  }

  function baseName(name, fallback) {
    var fb = fallback || 'document';
    var clean = sanitizeFilename(name, fb);
    var m = clean.match(/\.(pdf)$/i);
    var base = m ? clean.slice(0, -m[0].length) : clean.replace(/\.[A-Za-z0-9]{1,8}$/, '');
    base = base.replace(/[. ]+$/g, '');
    return base || fb;
  }

  function ensureUniqueName(name, usedLower, maxLength) {
    var limit = maxLength || 120;
    var original = String(name || 'file');
    var key = original.toLowerCase();
    if (!usedLower || typeof usedLower.has !== 'function') {
      return original;
    }
    if (!usedLower.has(key)) {
      usedLower.add(key);
      return original;
    }
    var dot = original.lastIndexOf('.');
    var base = dot > 0 ? original.slice(0, dot) : original;
    var ext = dot > 0 ? original.slice(dot) : '';
    for (var i = 1; i < 10000; i++) {
      var suffix = ' (' + i + ')';
      var cut = Math.max(1, limit - suffix.length - ext.length);
      var candidate = base.slice(0, cut) + suffix + ext;
      var ck = candidate.toLowerCase();
      if (!usedLower.has(ck)) {
        usedLower.add(ck);
        return candidate;
      }
    }
    var fallback = 'file-' + Date.now() + ext;
    usedLower.add(fallback.toLowerCase());
    return fallback;
  }

  /* 원본 이름 + 접미사 + .pdf 출력 파일명 */
  function buildPdfFilename(originalName, suffix, fallbackBase) {
    var fb = fallbackBase || 'document';
    var base = baseName(originalName, fb);
    var sfx = String(suffix || '');
    if (sfx) {
      var lowerBase = base.toLowerCase();
      var lowerSfx = sfx.toLowerCase();
      if (lowerBase.length > lowerSfx.length && lowerBase.slice(-lowerSfx.length) === lowerSfx) {
        base = base.slice(0, -sfx.length);
      }
    }
    var maxBase = Math.max(1, 120 - sfx.length - 4);
    if (base.length > maxBase) base = base.slice(0, maxBase).replace(/[. ]+$/g, '') || fb;
    return sanitizeFilename(base + sfx + '.pdf', fb + '.pdf');
  }

  function padNumber(n, width) {
    var s = String(n);
    while (s.length < width) s = '0' + s;
    return s;
  }

  function stamp(dateObj) {
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    return '' + d.getFullYear() + padNumber(d.getMonth() + 1, 2) + padNumber(d.getDate(), 2) +
      '-' + padNumber(d.getHours(), 2) + padNumber(d.getMinutes(), 2) + padNumber(d.getSeconds(), 2);
  }

  function formatBytes(bytes) {
    var n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '-';
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 2 : 1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  /* ------------------------------------------------------------------ */
  /* PDF 서명 · 오류 분류                                                 */
  /* ------------------------------------------------------------------ */

  function hasPdfSignature(input) {
    var b = toBytes(input);
    var limit = Math.min(b.length - 5, 1024);
    for (var i = 0; i <= limit; i++) {
      if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46 && b[i + 4] === 0x2D) {
        return true;
      }
    }
    return false;
  }

  function decodePdfError(err) {
    var message = '';
    if (err && typeof err === 'object') {
      message = String(err.message || '');
    } else if (err != null) {
      message = String(err);
    }
    var lower = message.toLowerCase();
    if (lower.indexOf('encrypted') !== -1 || lower.indexOf('password') !== -1 || lower.indexOf('decrypt') !== -1) {
      return {
        code: 'encrypted',
        message: '암호화된(비밀번호가 걸린) PDF는 열 수 없습니다. PDF 뷰어·편집기에서 비밀번호 보호를 해제해 저장한 뒤 다시 시도해 주세요.'
      };
    }
    if (lower.indexOf('nosuchfile') !== -1 || lower.indexOf('eof') !== -1 || lower.indexOf('trailer') !== -1 ||
        lower.indexOf('xref') !== -1 || lower.indexOf('invalid') !== -1 || lower.indexOf('failed to parse') !== -1 ||
        lower.indexOf('unexpected') !== -1 || lower.indexOf('cannot read') !== -1 || lower.indexOf('undefined') !== -1) {
      return {
        code: 'invalid',
        message: 'PDF 파일을 읽지 못했습니다. 파일이 손상되었거나 PDF 형식이 아닐 수 있습니다.'
      };
    }
    return {
      code: 'unknown',
      message: 'PDF를 처리하지 못했습니다. 파일이 손상되었거나 지원하지 않는 형식일 수 있습니다.'
    };
  }

  /* ------------------------------------------------------------------ */
  /* 페이지 범위 해석                                                    */
  /* ------------------------------------------------------------------ */

  function parsePageRanges(text, pageCount) {
    var count = Number(pageCount);
    var raw = String(text == null ? '' : text);
    raw = raw.replace(/[，、;；]/g, ',').replace(/[~～–—]/g, '-').replace(/\s*-\s*/g, '-').trim();

    if (!Number.isFinite(count) || count < 1) {
      return { ok: false, code: 'no_doc', message: '먼저 PDF 파일을 추가해 주세요.' };
    }
    if (!raw) {
      return { ok: false, code: 'empty', message: '페이지 범위를 입력해 주세요. 예: 1-3, 5, 7-9' };
    }

    var tokens = raw.split(/[\s,]+/).filter(Boolean);
    var groups = [];
    var flat = [];
    var seenFlat = {};

    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      var m = token.match(/^(\d+)(?:-(\d+))?$/);
      if (!m) {
        return {
          ok: false,
          code: 'syntax',
          message: '\'' + token + '\'은(는) 올바른 페이지 범위가 아닙니다. 숫자와 하이픈으로 입력해 주세요. 예: 1-3, 5, 7-9'
        };
      }
      var start = parseInt(m[1], 10);
      var end = m[2] != null ? parseInt(m[2], 10) : start;
      if (start < 1 || end < 1) {
        return { ok: false, code: 'range', message: '페이지 번호는 1부터 시작합니다.' };
      }
      if (start > end) {
        return {
          ok: false,
          code: 'range',
          message: '\'' + token + '\': 시작 페이지가 끝 페이지보다 클 수 없습니다. 예: 1-3'
        };
      }
      if (end > count) {
        return {
          ok: false,
          code: 'range',
          message: '\'' + token + '\': ' + end + '페이지는 전체 ' + count + '페이지를 넘습니다.'
        };
      }
      var group = [];
      var seenGroup = {};
      for (var p = start; p <= end; p++) {
        var idx = p - 1;
        if (!seenGroup[idx]) {
          seenGroup[idx] = true;
          group.push(idx);
        }
        if (!seenFlat[idx]) {
          seenFlat[idx] = true;
          flat.push(idx);
        }
      }
      groups.push(group);
    }

    return { ok: true, groups: groups, pages: flat, pageCount: count, text: raw };
  }

  /* [3,1,2] (1-based) → "1-3" */
  function compactRangeLabel(numbers) {
    var nums = (numbers || []).map(Number).filter(function (n) { return Number.isFinite(n); });
    if (!nums.length) return '';
    var sorted = nums.slice().sort(function (a, b) { return a - b; });
    var uniq = [sorted[0]];
    for (var i = 1; i < sorted.length; i++) {
      if (sorted[i] !== sorted[i - 1]) uniq.push(sorted[i]);
    }
    var parts = [];
    var start = uniq[0];
    var prev = uniq[0];
    for (var j = 1; j <= uniq.length; j++) {
      if (j < uniq.length && uniq[j] === prev + 1) {
        prev = uniq[j];
        continue;
      }
      parts.push(start === prev ? String(start) : start + '-' + prev);
      if (j < uniq.length) {
        start = uniq[j];
        prev = uniq[j];
      }
    }
    return parts.join('_');
  }

  /* 분할 결과 파일명: 원본이름_1-3.pdf */
  function buildPartFilename(originalName, label, fallbackBase) {
    var fb = fallbackBase || 'document';
    var base = baseName(originalName, fb);
    var cleanLabel = sanitizeFilename(String(label || 'part'), 'part').replace(/\.pdf$/i, '').replace(/[. ]+$/g, '');
    if (!cleanLabel) cleanLabel = 'part';
    var maxBase = Math.max(1, 120 - cleanLabel.length - 5);
    if (base.length > maxBase) base = base.slice(0, maxBase).replace(/[. ]+$/g, '') || fb;
    return sanitizeFilename(base + '_' + cleanLabel + '.pdf', fb + '.pdf');
  }

  /* ------------------------------------------------------------------ */
  /* 회전 · 이미지 → PDF 계산                                            */
  /* ------------------------------------------------------------------ */

  var ANGLE_CHOICES = [90, 180, 270];

  function normalizeAngle(angle) {
    var a = Number(angle);
    if (!Number.isFinite(a)) return 0;
    a = ((a % 360) + 360) % 360;
    return a;
  }

  /* current: 페이지의 현재 회전 각도(시계 방향, 도), delta: 더할 회전 각도 */
  function nextRotation(current, delta) {
    return normalizeAngle(normalizeAngle(current) + normalizeAngle(delta));
  }

  function angleLabel(degrees) {
    var a = normalizeAngle(degrees);
    if (a === 0) return '0° (정상)';
    if (a === 90) return '90° 시계 방향';
    if (a === 180) return '180°';
    if (a === 270) return '270° 시계 방향 (90° 반시계)';
    return a + '°';
  }

  function round2(n) {
    return Math.round(Number(n) * 100) / 100;
  }

  /*
   * 이미지 1장이 놓일 PDF 페이지의 크기와 배치를 계산한다.
   * options.pageMode: 'a4-portrait' | 'a4-landscape' | 'original'
   * options.marginMm: 0 | 10 | 20 (0~50)
   * 반환: { pageWidth, pageHeight, x, y, width, height } (단위 pt)
   */
  function computeImagePlacement(options) {
    var o = options || {};
    var imgW = Number(o.imgWidth) || 0;
    var imgH = Number(o.imgHeight) || 0;
    var mode = String(o.pageMode || 'a4-portrait');
    var marginMm = Number(o.marginMm);
    if (!Number.isFinite(marginMm) || marginMm < 0) marginMm = 0;
    if (marginMm > 50) marginMm = 50;
    var margin = marginMm * MM_TO_PT;

    var naturalW = Math.max(1, imgW * PX_TO_PT);
    var naturalH = Math.max(1, imgH * PX_TO_PT);

    if (mode === 'original') {
      var pw = naturalW + margin * 2;
      var ph = naturalH + margin * 2;
      return { pageWidth: round2(pw), pageHeight: round2(ph), x: round2(margin), y: round2(margin), width: round2(naturalW), height: round2(naturalH) };
    }

    var base = mode === 'a4-landscape' ? A4_LANDSCAPE : A4_PORTRAIT;
    var contentW = base.width - margin * 2;
    var contentH = base.height - margin * 2;
    if (contentW <= 1 || contentH <= 1) {
      /* 여백이 너무 커서 내용 영역이 없으면 여백을 0으로 되돌린다 */
      contentW = base.width;
      contentH = base.height;
      margin = 0;
    }
    var scale = Math.min(contentW / naturalW, contentH / naturalH);
    var w = naturalW * scale;
    var h = naturalH * scale;
    var x = margin + (contentW - w) / 2;
    var y = margin + (contentH - h) / 2;
    return { pageWidth: base.width, pageHeight: base.height, x: round2(x), y: round2(y), width: round2(w), height: round2(h) };
  }

  /* JPEG EXIF Orientation(1~8) 판독 — 1이면 정상 */
  function readJpegOrientation(input) {
    var b = toBytes(input);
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

  /* ------------------------------------------------------------------ */
  /* ZIP (STORE, 무압축)                                                 */
  /* ------------------------------------------------------------------ */

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(input) {
    var bytes = toBytes(input);
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function encodeUtf8(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(text));
    var s = unescape(encodeURIComponent(String(text)));
    var arr = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
    return arr;
  }

  function dosDateTime(dateObj) {
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    var year = Math.max(1980, d.getFullYear());
    var dosDate = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    var dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
    return { time: dosTime & 0xFFFF, date: dosDate & 0xFFFF };
  }

  function createZipBlob(entries, options) {
    if (typeof Blob === 'undefined') throw new Error('Blob을 사용할 수 없는 환경입니다.');
    if (!Array.isArray(entries) || entries.length === 0) throw new Error('ZIP에 넣을 파일이 없습니다.');
    if (entries.length > 65535) throw new Error('ZIP에는 65,535개까지 넣을 수 있습니다.');

    var opts = options || {};
    var dt = dosDateTime(opts.date);
    var used = new Set();
    var localParts = [];
    var centralParts = [];
    var centralSize = 0;
    var offset = 0;

    function makeHeader(size) {
      var u8 = new Uint8Array(size);
      return { u8: u8, dv: new DataView(u8.buffer) };
    }

    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i] || {};
      var name = sanitizeFilename(entry.name || ('file-' + (i + 1)), 'file');
      name = ensureUniqueName(name, used, 120);
      var nameBytes = encodeUtf8(name);
      var data = toBytes(entry.bytes || entry.data || new Uint8Array(0));
      var size = data.length;
      if (size > 0xFFFFFFFE || offset > 0xFFFFFFFE) throw new Error('4GB를 넘는 ZIP은 지원하지 않습니다.');
      var crc = crc32(data);

      /* Local file header (30 bytes + name) */
      var lh = makeHeader(30);
      lh.dv.setUint32(0, 0x04034B50, true);
      lh.dv.setUint16(4, 20, true);   /* version needed */
      lh.dv.setUint16(6, 0x0800, true); /* UTF-8 파일명 */
      lh.dv.setUint16(8, 0, true);    /* method = store */
      lh.dv.setUint16(10, dt.time, true);
      lh.dv.setUint16(12, dt.date, true);
      lh.dv.setUint32(14, crc, true);
      lh.dv.setUint32(18, size, true);
      lh.dv.setUint32(22, size, true);
      lh.dv.setUint16(26, nameBytes.length, true);
      lh.dv.setUint16(28, 0, true);

      localParts.push(lh.u8, nameBytes, data);
      offset += 30 + nameBytes.length + size;

      /* Central directory header (46 bytes + name) */
      var ch = makeHeader(46);
      ch.dv.setUint32(0, 0x02014B50, true);
      ch.dv.setUint16(4, 20, true);   /* version made by */
      ch.dv.setUint16(6, 20, true);   /* version needed */
      ch.dv.setUint16(8, 0x0800, true);
      ch.dv.setUint16(10, 0, true);
      ch.dv.setUint16(12, dt.time, true);
      ch.dv.setUint16(14, dt.date, true);
      ch.dv.setUint32(16, crc, true);
      ch.dv.setUint32(20, size, true);
      ch.dv.setUint32(24, size, true);
      ch.dv.setUint16(28, nameBytes.length, true);
      ch.dv.setUint16(30, 0, true);   /* extra len */
      ch.dv.setUint16(32, 0, true);   /* comment len */
      ch.dv.setUint16(34, 0, true);   /* disk start */
      ch.dv.setUint16(36, 0, true);   /* internal attr */
      ch.dv.setUint32(38, 0, true);   /* external attr */
      ch.dv.setUint32(42, offset - (30 + nameBytes.length + size), true); /* local header offset */
      centralParts.push(ch.u8, nameBytes);
      centralSize += 46 + nameBytes.length;
    }

    var cdOffset = offset;
    var eocd = makeHeader(22);
    eocd.dv.setUint32(0, 0x06054B50, true);
    eocd.dv.setUint16(4, 0, true);
    eocd.dv.setUint16(6, 0, true);
    eocd.dv.setUint16(8, entries.length, true);
    eocd.dv.setUint16(10, entries.length, true);
    eocd.dv.setUint32(12, centralSize, true);
    eocd.dv.setUint32(16, cdOffset, true);
    eocd.dv.setUint16(20, 0, true);

    return new Blob(localParts.concat(centralParts, [eocd.u8]), { type: 'application/zip' });
  }

  return {
    MAX_PDF_BYTES: MAX_PDF_BYTES,
    MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
    MAX_FILES: MAX_FILES,
    ALLOWED_IMAGE_MIMES: ALLOWED_IMAGE_MIMES,
    IMAGE_EXT_TO_MIME: IMAGE_EXT_TO_MIME,
    A4_PORTRAIT: A4_PORTRAIT,
    A4_LANDSCAPE: A4_LANDSCAPE,
    MM_TO_PT: MM_TO_PT,
    PX_TO_PT: PX_TO_PT,
    ANGLE_CHOICES: ANGLE_CHOICES,
    normalizeMime: normalizeMime,
    extensionForMime: extensionForMime,
    imageMimeLabel: imageMimeLabel,
    validatePdfFile: validatePdfFile,
    validateImageFile: validateImageFile,
    sanitizeFilename: sanitizeFilename,
    baseName: baseName,
    ensureUniqueName: ensureUniqueName,
    buildPdfFilename: buildPdfFilename,
    buildPartFilename: buildPartFilename,
    padNumber: padNumber,
    stamp: stamp,
    formatBytes: formatBytes,
    hasPdfSignature: hasPdfSignature,
    decodePdfError: decodePdfError,
    parsePageRanges: parsePageRanges,
    compactRangeLabel: compactRangeLabel,
    normalizeAngle: normalizeAngle,
    nextRotation: nextRotation,
    angleLabel: angleLabel,
    computeImagePlacement: computeImagePlacement,
    readJpegOrientation: readJpegOrientation,
    crc32: crc32,
    createZipBlob: createZipBlob
  };
});
