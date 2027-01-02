/*
 * modudot PDF 생성·편집기 — 투명 전자도장·직인 생성기 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 이름/상호 검증(한글 2~6자), 모양 3종(원형·타원형·사각 직인)
 *  · 접미사(없음 / 인 / 의 인) 자동 줄바꿈 계산
 *  · 색상·테두리 굵기·해상도 정규화, 도장 크기 영역(내접 영역) 계산
 *  · 안전한 PNG 파일명, 견적서 페이지로 넘기는 sessionStorage 핸드오프 검증
 *
 *  모든 함수는 브라우저 안에서만 동작하며 어떤 값도 서버로 보내지 않습니다.
 *  브라우저(globalThis.PdfStampCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfStampCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------------- 모양 · 접미사 · 색상 ---------------- */
  var SHAPES = [
    { id: 'circle', label: '원형', desc: '개인 막도장', hint: '동그란 테두리 — 개인 막도장·이름 도장에 잘 맞습니다.' },
    { id: 'ellipse', label: '타원형', desc: '개인 인감 느낌', hint: '가로로 넓은 타원 — 개인 인감 느낌을 냅니다.' },
    { id: 'square', label: '사각 직인', desc: '회사·상호 직인', hint: '네모 테두리 — 회사·상호 직인에 잘 맞습니다.' }
  ];

  var SUFFIXES = [
    { id: 'none', label: '없음', text: '' },
    { id: 'in', label: '인(印)', text: '인' },
    { id: 'jiin', label: '의 인(之印)', text: '의 인' }
  ];

  var COLORS = [
    { id: 'red', label: '인주 빨강', value: '#c81e1e' },
    { id: 'vermilion', label: '진한 주홍', value: '#d9381e' },
    { id: 'blue', label: '파랑', value: '#1d4ed8' },
    { id: 'black', label: '검정', value: '#111827' }
  ];

  var RESOLUTIONS = [512, 1024];
  var NAME_MIN = 2, NAME_MAX = 6;
  var BORDER_MIN = 10, BORDER_MAX = 34, BORDER_DEFAULT = 18;
  var HANDOFF_KEY = 'modudot.stamp.handoff.v1';
  var MAX_HANDOFF_URL = 3 * 1024 * 1024;          /* data URL 문자 수 상한(약 2.2MB PNG) */
  var HANGUL_RE = /^[가-힣]+$/;

  var DEFAULTS = {
    name: '',
    shape: 'circle',
    suffix: 'none',
    color: '#c81e1e',
    borderWidth: BORDER_DEFAULT,
    vintage: true,
    resolution: 512
  };

  /* 도장 좌표계: 0~1000 정사각형(해상도와 무관한 설계 단위) */
  var CANVAS_UNITS = 1000;
  var SHAPE_GEOM = {
    circle: { type: 'ellipse', cx: 500, cy: 500, rx: 470, ry: 470 },
    ellipse: { type: 'ellipse', cx: 500, cy: 500, rx: 466, ry: 352 },
    square: { type: 'roundrect', x0: 62, y0: 62, x1: 938, y1: 938, r: 44 }
  };
  var INNER_GAP = 12;      /* 바깥 테두리 ↔ 안쪽 가는선 간격 */
  var HAIRLINE = 3;        /* 안쪽 가는선 굵기 */
  var TEXT_PAD = 22;       /* 가는선 ↔ 글자 여백 */
  var SUFFIX_RATIO = 0.56; /* 접미사 글자 크기 비율 */

  /* ---------------- 기본 도우미 ---------------- */
  function clamp(value, min, max) {
    var n = Number(value);
    if (!isFinite(n)) return min;
    return Math.max(min, Math.min(max, n));
  }

  function cleanName(raw) {
    return String(raw == null ? '' : raw).replace(/\s+/g, '').trim();
  }

  function validateName(raw) {
    var name = cleanName(raw);
    if (!name) return { ok: false, name: '', reason: '도장에 넣을 이름이나 상호를 입력해 주세요.' };
    if (!HANGUL_RE.test(name)) return { ok: false, name: name, reason: '이름·상호는 한글만 입력할 수 있습니다. (숫자·영문·기호 불가)' };
    if (name.length < NAME_MIN) return { ok: false, name: name, reason: '이름·상호는 한글 2자 이상 입력해 주세요.' };
    if (name.length > NAME_MAX) return { ok: false, name: name, reason: '이름·상호는 한글 6자 이하로 입력해 주세요.' };
    return { ok: true, name: name, reason: '' };
  }

  function shapeById(id) {
    for (var i = 0; i < SHAPES.length; i++) if (SHAPES[i].id === id) return SHAPES[i];
    return SHAPES[0];
  }

  function suffixById(id) {
    for (var i = 0; i < SUFFIXES.length; i++) if (SUFFIXES[i].id === id) return SUFFIXES[i];
    return SUFFIXES[0];
  }

  function suffixText(id) {
    return suffixById(id).text;
  }

  function colorById(id) {
    for (var i = 0; i < COLORS.length; i++) if (COLORS[i].id === id) return COLORS[i];
    return COLORS[0];
  }

  function parseHexColor(value) {
    var s = String(value == null ? '' : value).trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(s)) return s;
    if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    return null;
  }

  function clampBorder(value) {
    var n = Number(value);
    if (!isFinite(n)) return BORDER_DEFAULT;
    return Math.max(BORDER_MIN, Math.min(BORDER_MAX, Math.round(n)));
  }

  function normalizeResolution(value) {
    return Number(value) === 1024 ? 1024 : 512;
  }

  /* ---------------- 접미사 자동 줄바꿈 ---------------- */
  /* 이름 2~3자는 한 줄, 4자는 2+2, 5자는 2+3, 6자는 3+3으로 나누고
   * 접미사(인 / 의 인)는 별도 줄에 작게 붙입니다. */
  function buildLines(name, suffixId) {
    var n = cleanName(name);
    var lines = [];
    if (n.length <= 3) {
      lines.push({ text: n, role: 'name' });
    } else if (n.length === 4) {
      lines.push({ text: n.slice(0, 2), role: 'name' });
      lines.push({ text: n.slice(2, 4), role: 'name' });
    } else if (n.length === 5) {
      lines.push({ text: n.slice(0, 2), role: 'name' });
      lines.push({ text: n.slice(2, 5), role: 'name' });
    } else {
      lines.push({ text: n.slice(0, 3), role: 'name' });
      lines.push({ text: n.slice(3, 6), role: 'name' });
    }
    var suf = suffixText(suffixId);
    if (suf) lines.push({ text: suf, role: 'suffix' });
    return lines;
  }

  /* ---------------- 도장 영역(테두리 안쪽, 글자가 들어갈 수 있는 영역) ---------------- */
  function shapeGeometry(shapeId) {
    return SHAPE_GEOM[shapeById(shapeId).id];
  }

  function stampInnerArea(shapeId, borderWidth) {
    var g = shapeGeometry(shapeId);
    var bw = clampBorder(borderWidth);
    if (g.type === 'ellipse') {
      return {
        type: 'ellipse', cx: g.cx, cy: g.cy,
        rx: Math.max(40, g.rx - bw - INNER_GAP - HAIRLINE - TEXT_PAD),
        ry: Math.max(40, g.ry - bw - INNER_GAP - HAIRLINE - TEXT_PAD)
      };
    }
    var inset = bw + INNER_GAP + HAIRLINE + TEXT_PAD;
    return {
      type: 'roundrect', x0: g.x0 + inset, y0: g.y0 + inset,
      x1: g.x1 - inset, y1: g.y1 - inset, r: Math.max(0, g.r - inset)
    };
  }

  function insideArea(area, x, y) {
    if (area.type === 'ellipse') {
      var dx = (x - area.cx) / area.rx;
      var dy = (y - area.cy) / area.ry;
      return dx * dx + dy * dy <= 1.0000001;
    }
    return x >= area.x0 && x <= area.x1 && y >= area.y0 && y <= area.y1;
  }

  function rectInsideArea(area, rect) {
    return insideArea(area, rect.x0, rect.y0) && insideArea(area, rect.x1, rect.y0) &&
      insideArea(area, rect.x0, rect.y1) && insideArea(area, rect.x1, rect.y1);
  }

  /* ---------------- 파일 이름 · 핸드오프 ---------------- */
  function buildStampFilename(name, whiteBackground) {
    var safe = cleanName(name).replace(/[^가-힣0-9A-Za-z_-]/g, '').slice(0, 20) || '도장';
    return 'stamp-' + safe + (whiteBackground ? '-흰배경' : '') + '.png';
  }

  /* 도장 페이지 → 견적서 페이지로 넘기는 값(같은 탭의 sessionStorage에만 잠깐 보관) */
  function makeHandoff(payload) {
    var p = payload && typeof payload === 'object' ? payload : {};
    var url = typeof p.dataUrl === 'string' ? p.dataUrl : '';
    if (!url) return null;
    return JSON.stringify({
      v: 1,
      dataUrl: url,
      name: cleanName(p.name).slice(0, NAME_MAX) || '도장',
      shape: shapeById(p.shape).id,
      resolution: normalizeResolution(p.resolution),
      createdAt: Date.now()
    });
  }

  function validateHandoff(raw) {
    var obj = raw;
    if (typeof raw === 'string') {
      try { obj = JSON.parse(raw); } catch (e) { return { ok: false, reason: '저장된 도장 정보를 읽지 못했습니다.' }; }
    }
    if (!obj || typeof obj !== 'object') return { ok: false, reason: '저장된 도장 정보가 없습니다.' };
    var url = typeof obj.dataUrl === 'string' ? obj.dataUrl : '';
    if (url.slice(0, 22) !== 'data:image/png;base64,') return { ok: false, reason: '도장 이미지 형식이 올바르지 않습니다.' };
    if (url.length > MAX_HANDOFF_URL) return { ok: false, reason: '도장 이미지가 너무 커서 적용할 수 없습니다.' };
    var name = cleanName(obj.name).slice(0, NAME_MAX) || '도장';
    return { ok: true, dataUrl: url, name: name, shape: shapeById(obj.shape).id, resolution: normalizeResolution(obj.resolution) };
  }

  return {
    SHAPES: SHAPES,
    SUFFIXES: SUFFIXES,
    COLORS: COLORS,
    RESOLUTIONS: RESOLUTIONS,
    NAME_MIN: NAME_MIN,
    NAME_MAX: NAME_MAX,
    BORDER_MIN: BORDER_MIN,
    BORDER_MAX: BORDER_MAX,
    BORDER_DEFAULT: BORDER_DEFAULT,
    HANDOFF_KEY: HANDOFF_KEY,
    MAX_HANDOFF_URL: MAX_HANDOFF_URL,
    CANVAS_UNITS: CANVAS_UNITS,
    INNER_GAP: INNER_GAP,
    HAIRLINE: HAIRLINE,
    TEXT_PAD: TEXT_PAD,
    SUFFIX_RATIO: SUFFIX_RATIO,
    DEFAULTS: DEFAULTS,
    clamp: clamp,
    cleanName: cleanName,
    validateName: validateName,
    shapeById: shapeById,
    suffixById: suffixById,
    suffixText: suffixText,
    colorById: colorById,
    parseHexColor: parseHexColor,
    clampBorder: clampBorder,
    normalizeResolution: normalizeResolution,
    buildLines: buildLines,
    shapeGeometry: shapeGeometry,
    stampInnerArea: stampInnerArea,
    insideArea: insideArea,
    rectInsideArea: rectInsideArea,
    buildStampFilename: buildStampFilename,
    makeHandoff: makeHandoff,
    validateHandoff: validateHandoff
  };
});
