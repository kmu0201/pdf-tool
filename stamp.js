/*
 * modudot PDF 생성·편집기 — 투명 전자도장·직인 생성기 화면 동작
 * ------------------------------------------------------------------
 *  · 이름/상호(한글 2~6자), 모양 3종(원형·타원형·사각 직인), 접미사(없음·인·의 인)
 *  · 색상 프리셋 + 직접 선택, 테두리 굵기, 빈티지 인주 질감(선택), 해상도 512/1024
 *  · Canvas 2D로 도장을 직접 그려 투명 배경 PNG(512·1024px)로 저장
 *  · '견적서·거래명세서에 바로 쓰기' → sessionStorage에만 잠깐 담아 invoice.html#tool로 이동
 *
 *  입력한 이름·상호와 만든 도장 이미지는 어떤 서버로도 전송하지 않습니다.
 */
(function () {
  'use strict';

  var C = window.PdfStampCore;
  if (!C) return;

  var $ = function (id) { return document.getElementById(id); };

  /* 한글 명조(바탕) 계열 우선 — 도장 잉크 느낌. 없으면 기기 기본 한글 폰트로 떨어집니다. */
  var FONT_STACK = '"Nanum Myeongjo", "Noto Serif KR", "Noto Serif CJK KR", "AppleMyungjo", "Apple SD Gothic Neo", ' +
    '"Batang", "바탕", "Gungsuh", "궁서", "Malgun Gothic", "맑은 고딕", "Noto Sans CJK KR", "Noto Sans KR", sans-serif';
  var NAME_WEIGHT = '800';
  var SUFFIX_WEIGHT = '700';

  var canvas = null;
  var ctx = null;
  var state = {
    name: C.DEFAULTS.name,
    shape: C.DEFAULTS.shape,
    suffix: C.DEFAULTS.suffix,
    color: C.DEFAULTS.color,
    borderWidth: C.DEFAULTS.borderWidth,
    vintage: C.DEFAULTS.vintage,
    resolution: C.DEFAULTS.resolution
  };
  var lastLayout = null;
  var composing = false;

  /* ---------------- 상태 표시 ---------------- */
  function setStatus(msg, isError) {
    var node = $('stamp-status');
    if (!node) return;
    node.textContent = msg || '';
    if (isError) node.classList.add('is-error');
    else node.classList.remove('is-error');
  }

  function setNameError(msg) {
    var node = $('stamp-name-hint');
    var input = $('stamp-name-input');
    if (node) {
      node.textContent = msg || '한글 2~6자 · 숫자·영문·기호는 넣을 수 없습니다.';
      if (msg) node.classList.add('is-error');
      else node.classList.remove('is-error');
      if (msg) node.setAttribute('role', 'alert');
      else node.removeAttribute('role');
    }
    if (input) {
      if (msg) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  }

  function setDataset() {
    var root = document.documentElement;
    root.dataset.stampShape = state.shape;
    root.dataset.stampSuffix = state.suffix;
    root.dataset.stampColor = state.color;
    root.dataset.stampResolution = String(state.resolution);
    root.dataset.stampVintage = state.vintage ? 'on' : 'off';
    root.dataset.stampName = state.name;
  }

  /* ---------------- 글자 측정 · 배치 계산 ---------------- */
  function measureLine(context, text, fontSize, weight, tracking) {
    context.font = weight + ' ' + fontSize + 'px ' + FONT_STACK;
    var chars = Array.from(text);
    var widths = [];
    var total = 0;
    var asc = 0;
    var desc = 0;
    for (var i = 0; i < chars.length; i++) {
      var m = context.measureText(chars[i]);
      widths.push(m.width);
      total += m.width;
      if (chars[i].trim() !== '') {
        var a = m.actualBoundingBoxAscent;
        var d = m.actualBoundingBoxDescent;
        if (!isFinite(a) || a <= 0) a = fontSize * 0.78;
        if (!isFinite(d) || d < 0) d = fontSize * 0.12;
        if (a > asc) asc = a;
        if (d > desc) desc = d;
      }
    }
    if (chars.length > 1) total += tracking * (chars.length - 1);
    if (asc === 0) asc = fontSize * 0.78;
    if (desc === 0) desc = fontSize * 0.12;
    return { chars: chars, widths: widths, width: total, ascent: asc, descent: desc };
  }

  function buildCandidate(context, lines, area, fontSize) {
    var items = [];
    var total = 0;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var isSuffix = line.role === 'suffix';
      var fs = isSuffix ? fontSize * C.SUFFIX_RATIO : fontSize;
      var weight = isSuffix ? SUFFIX_WEIGHT : NAME_WEIGHT;
      var tracking = fs * (isSuffix ? 0.03 : 0.09);
      var m = measureLine(context, line.text, fs, weight, tracking);
      var gapBefore = i === 0 ? 0 : (isSuffix ? fontSize * 0.16 : fontSize * 0.10);
      items.push({ text: line.text, role: line.role, fontSize: fs, weight: weight, tracking: tracking, m: m, gapBefore: gapBefore });
      total += gapBefore + m.ascent + m.descent;
    }
    var y = 500 - total / 2;
    var fits = true;
    for (var j = 0; j < items.length; j++) {
      var it = items[j];
      y += it.gapBefore;
      var inkH = it.m.ascent + it.m.descent;
      var centerY = y + inkH / 2;
      var baseline = centerY + (it.m.ascent - it.m.descent) / 2;
      var rect = { x0: 500 - it.m.width / 2, x1: 500 + it.m.width / 2, y0: y, y1: y + inkH };
      it.rect = rect;
      it.centerY = centerY;
      it.baseline = baseline;
      it.inkH = inkH;
      if (!C.rectInsideArea(area, rect)) fits = false;
      y += inkH;
    }
    return { fontSize: fontSize, items: items, area: area, fits: fits };
  }

  function computeLayout(context, st) {
    var lines = C.buildLines(st.name, st.suffix);
    var area = C.stampInnerArea(st.shape, st.borderWidth);
    var lo = 20;
    var hi = 520;
    var best = null;
    for (var i = 0; i < 44; i++) {
      var mid = (lo + hi) / 2;
      var cand = buildCandidate(context, lines, area, mid);
      if (cand.fits) { best = cand; lo = mid; }
      else hi = mid;
    }
    if (!best) best = buildCandidate(context, lines, area, 20);
    return best;
  }

  /* ---------------- 도형 경로 ---------------- */
  function roundedRectPath(context, x, y, w, h, r) {
    var rr = Math.max(0, Math.min(r, w / 2, h / 2));
    context.beginPath();
    context.moveTo(x + rr, y);
    context.lineTo(x + w - rr, y);
    context.arcTo(x + w, y, x + w, y + rr, rr);
    context.lineTo(x + w, y + h - rr);
    context.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    context.lineTo(x + rr, y + h);
    context.arcTo(x, y + h, x, y + h - rr, rr);
    context.lineTo(x, y + rr);
    context.arcTo(x, y, x + rr, y, rr);
    context.closePath();
  }

  /* ---------------- 빈티지 인주 질감 (결정적 난수 → 미리보기와 저장본이 같음) ---------------- */
  function hashString(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function applyVintage(context, st) {
    var seed = hashString([st.name, st.shape, st.suffix, st.color, st.borderWidth].join('|'));
    var rnd = mulberry32(seed);
    context.save();
    context.globalCompositeOperation = 'destination-out';

    /* 1) 잔 점(모래알 같은 미세한 빈 곳) */
    context.fillStyle = '#000';
    for (var i = 0; i < 620; i++) {
      var x = rnd() * 1000;
      var y = rnd() * 1000;
      var r = 1.2 + rnd() * rnd() * 6.2;
      context.globalAlpha = 0.10 + rnd() * 0.45;
      context.beginPath();
      context.arc(x, y, r, 0, Math.PI * 2);
      context.fill();
    }

    /* 2) 넓고 흐린 얼룩(인주가 덜 묻은 부분) */
    for (var j = 0; j < 14; j++) {
      var bx = rnd() * 1000;
      var by = rnd() * 1000;
      var br = 10 + rnd() * 26;
      var grad = context.createRadialGradient(bx, by, 0, bx, by, br);
      grad.addColorStop(0, 'rgba(0,0,0,0.17)');
      grad.addColorStop(0.6, 'rgba(0,0,0,0.06)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      context.globalAlpha = 1;
      context.fillStyle = grad;
      context.beginPath();
      context.arc(bx, by, br, 0, Math.PI * 2);
      context.fill();
    }

    /* 3) 가는 긁힘 자국 */
    context.strokeStyle = '#000';
    context.lineCap = 'round';
    for (var k = 0; k < 24; k++) {
      var sx = rnd() * 1000;
      var sy = rnd() * 1000;
      var len = 14 + rnd() * 58;
      var ang = rnd() * Math.PI * 2;
      context.globalAlpha = 0.10 + rnd() * 0.26;
      context.lineWidth = 0.8 + rnd() * 1.8;
      context.beginPath();
      context.moveTo(sx, sy);
      context.lineTo(sx + Math.cos(ang) * len, sy + Math.sin(ang) * len);
      context.stroke();
    }
    context.restore();
  }

  /* ---------------- 도장 그리기 ---------------- */
  function drawStamp(context, st) {
    var color = st.color;
    var bw = C.clampBorder(st.borderWidth);
    var g = C.shapeGeometry(st.shape);

    context.save();
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineJoin = 'round';
    context.lineCap = 'round';

    /* 바깥 테두리 + 안쪽 가는선 */
    if (g.type === 'ellipse') {
      context.lineWidth = bw;
      context.beginPath();
      context.ellipse(g.cx, g.cy, g.rx - bw / 2, g.ry - bw / 2, 0, 0, Math.PI * 2);
      context.stroke();
      context.lineWidth = C.HAIRLINE;
      context.beginPath();
      context.ellipse(g.cx, g.cy, g.rx - bw - C.INNER_GAP - C.HAIRLINE / 2, g.ry - bw - C.INNER_GAP - C.HAIRLINE / 2, 0, 0, Math.PI * 2);
      context.stroke();
    } else {
      var w = g.x1 - g.x0;
      var h = g.y1 - g.y0;
      context.lineWidth = bw;
      roundedRectPath(context, g.x0 + bw / 2, g.y0 + bw / 2, w - bw, h - bw, Math.max(0, g.r - bw / 2));
      context.stroke();
      var ins = bw + C.INNER_GAP;
      context.lineWidth = C.HAIRLINE;
      roundedRectPath(context, g.x0 + ins + C.HAIRLINE / 2, g.y0 + ins + C.HAIRLINE / 2, w - 2 * ins - C.HAIRLINE, h - 2 * ins - C.HAIRLINE, Math.max(0, g.r - ins));
      context.stroke();
    }

    /* 글자 — 이름/상호는 크게, 접미사는 작게. 테두리 안쪽 영역에 맞는 최대 크기를 이분 탐색 */
    var layout = computeLayout(context, st);
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
    for (var i = 0; i < layout.items.length; i++) {
      var item = layout.items[i];
      context.font = item.weight + ' ' + item.fontSize + 'px ' + FONT_STACK;
      context.lineWidth = item.fontSize * (item.role === 'suffix' ? 0.012 : 0.022);
      var x = 500 - item.m.width / 2;
      for (var j = 0; j < item.m.chars.length; j++) {
        var ch = item.m.chars[j];
        if (ch.trim() !== '') {
          context.fillText(ch, x, item.baseline);
          context.strokeText(ch, x, item.baseline);
        }
        x += item.m.widths[j] + (j < item.m.chars.length - 1 ? item.tracking : 0);
      }
    }

    if (st.vintage) applyVintage(context, st);
    context.restore();
    return layout;
  }

  function updateReadout(layout) {
    var res = state.resolution;
    var chip = $('stamp-res-label');
    if (chip) chip.textContent = res + ' × ' + res + ' px';
    var shape = C.shapeById(state.shape);
    var suf = C.suffixText(state.suffix);
    if (canvas) {
      canvas.setAttribute('aria-label', state.name + ' ' + shape.label + ' 도장 미리보기' + (suf ? ' (' + suf + ')' : ''));
    }
    var meta = $('stamp-preview-caption');
    if (meta && layout) {
      meta.textContent = shape.label + ' · ' + state.name + (suf ? ' ' + suf : '') + ' · ' + res + '×' + res + 'px 투명 PNG · 글자 크기 ' + Math.round(layout.fontSize);
    }
  }

  function syncStampActions() {
    var on = !!state.name;
    ['btn-download-transparent', 'btn-download-white', 'btn-use-invoice'].forEach(function (id) {
      var btn = $(id);
      if (btn) btn.disabled = !on;
    });
  }

  function render() {
    if (!canvas || !ctx) return;
    var res = state.resolution;
    if (canvas.width !== res) canvas.width = res;
    if (canvas.height !== res) canvas.height = res;
    var scale = res / C.CANVAS_UNITS;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, res, res);
    setDataset();
    var stage = $('stamp-preview-stage');
    var meta = $('stamp-preview-caption');
    if (!state.name) {
      lastLayout = null;
      if (stage) stage.classList.add('is-empty');
      canvas.setAttribute('aria-label', '이름·상호를 입력하면 도장 미리보기가 표시됩니다');
      if (meta) meta.textContent = '이름·상호를 입력하면 도장 미리보기가 나타납니다.';
      syncStampActions();
      return;
    }
    if (stage) stage.classList.remove('is-empty');
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    lastLayout = drawStamp(ctx, state);
    updateReadout(lastLayout);
    syncStampActions();
  }

  /* ---------------- 입력 읽기 ---------------- */
  function checkedValue(name, fallback) {
    var node = document.querySelector('input[name="' + name + '"]:checked');
    return node ? node.value : fallback;
  }

  function applyNameInput(forceError) {
    var input = $('stamp-name-input');
    var res = C.validateName(input.value);
    if (res.ok) {
      state.name = res.name;
      setNameError('');
      render();
      return true;
    }
    state.name = String(input.value || '').trim() ? state.name : '';
    if (forceError || input.value.trim()) setNameError(res.reason);
    else setNameError('');
    render();
    return false;
  }

  /* ---------------- 저장 · 연동 ---------------- */
  function canvasToBlob(target, type) {
    return new Promise(function (resolve, reject) {
      if (target.toBlob) {
        target.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(new Error('이미지를 만들지 못했습니다.'));
        }, type || 'image/png');
      } else {
        try {
          var data = target.toDataURL(type || 'image/png');
          var bin = atob(data.split(',')[1]);
          var arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          resolve(new Blob([arr], { type: type || 'image/png' }));
        } catch (e) {
          reject(e);
        }
      }
    });
  }

  function triggerDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 20000);
  }

  function makeOutputCanvas(whiteBackground) {
    var out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    var c = out.getContext('2d');
    if (whiteBackground) {
      c.fillStyle = '#ffffff';
      c.fillRect(0, 0, out.width, out.height);
    }
    c.drawImage(canvas, 0, 0);
    return out;
  }

  async function downloadPng(whiteBackground) {
    if (!state.name) {
      setStatus('이름·상호를 입력한 뒤 저장해 주세요.', true);
      return;
    }
    try {
      var out = makeOutputCanvas(whiteBackground);
      var blob = await canvasToBlob(out, 'image/png');
      var filename = C.buildStampFilename(state.name, whiteBackground);
      triggerDownload(blob, filename);
      setStatus((whiteBackground ? '흰 배경 PNG' : '투명 PNG') + '를 저장했습니다 — ' + filename + ' (' + out.width + '×' + out.height + 'px)');
    } catch (err) {
      setStatus('PNG를 만들지 못했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'), true);
    }
  }

  /* 견적서로 넘길 이미지 — 용량이 크면(1024px 등) 512px로 줄여 같은 화질을 유지하며 sessionStorage를 아껴 씁니다. */
  function makeHandoffDataUrl() {
    var url = canvas.toDataURL('image/png');
    if (url.length <= C.MAX_HANDOFF_URL || state.resolution === 512) return url;
    var small = document.createElement('canvas');
    small.width = 512;
    small.height = 512;
    var c = small.getContext('2d');
    c.drawImage(canvas, 0, 0, 512, 512);
    return small.toDataURL('image/png');
  }

  function useInInvoice() {
    if (!applyNameInput(true)) {
      $('stamp-name-input').focus();
      setStatus('이름·상호를 먼저 확인해 주세요.', true);
      return;
    }
    var dataUrl = makeHandoffDataUrl();
    var payload = C.makeHandoff({ dataUrl: dataUrl, name: state.name, shape: state.shape, resolution: state.resolution });
    if (!payload) {
      setStatus('도장 이미지를 만들지 못했습니다.', true);
      return;
    }
    try {
      window.sessionStorage.setItem(C.HANDOFF_KEY, payload);
    } catch (err) {
      setStatus('브라우저 저장 공간을 쓸 수 없어 견적서로 도장을 넘기지 못했습니다. 대신 투명 PNG를 내려받아 도장 이미지로 올려 주세요.', true);
      return;
    }
    setStatus('만든 도장을 들고 견적서·거래명세서 페이지로 이동합니다…');
    window.location.href = './invoice.html#tool';
  }

  /* ---------------- 색상 UI ---------------- */
  function syncColorUi() {
    var preset = null;
    for (var i = 0; i < C.COLORS.length; i++) if (C.COLORS[i].value === state.color) preset = C.COLORS[i].id;
    var radios = document.querySelectorAll('input[name="stamp-color"]');
    for (var r = 0; r < radios.length; r++) radios[r].checked = radios[r].value === state.color;
    var custom = $('stamp-color-custom');
    if (custom) custom.value = state.color;
    var hex = $('stamp-color-hex');
    if (hex) hex.textContent = state.color;
    var customWrap = $('stamp-color-custom-wrap');
    if (customWrap) {
      if (preset === null) customWrap.classList.add('is-active');
      else customWrap.classList.remove('is-active');
    }
  }

  /* ---------------- 초기화 · 이벤트 ---------------- */
  function resetAll() {
    state = {
      name: C.DEFAULTS.name, shape: C.DEFAULTS.shape, suffix: C.DEFAULTS.suffix,
      color: C.DEFAULTS.color, borderWidth: C.DEFAULTS.borderWidth,
      vintage: C.DEFAULTS.vintage, resolution: C.DEFAULTS.resolution
    };
    $('stamp-name-input').value = state.name;
    setRadio('stamp-shape', state.shape);
    setRadio('stamp-suffix', state.suffix);
    $('stamp-border').value = String(state.borderWidth);
    $('stamp-border-value').textContent = String(state.borderWidth);
    $('stamp-vintage').checked = state.vintage;
    setRadio('stamp-resolution', String(state.resolution));
    syncColorUi();
    setNameError('');
    render();
    setStatus('기본값으로 되돌렸습니다.');
  }

  function setRadio(name, value) {
    var radios = document.querySelectorAll('input[name="' + name + '"]');
    for (var i = 0; i < radios.length; i++) radios[i].checked = radios[i].value === value;
  }

  function bindEvents() {
    var input = $('stamp-name-input');
    input.addEventListener('compositionstart', function () { composing = true; });
    input.addEventListener('compositionend', function () {
      composing = false;
      if (applyNameInput(false) && state.name) {
        /* 유효한 이름이면 상태 안내를 새로 출력 */
        setStatus('“' + state.name + '” 도장을 다시 그렸습니다.');
      }
    });
    input.addEventListener('input', function () {
      if (composing) return;
      applyNameInput(false);
    });
    input.addEventListener('blur', function () {
      if (!composing) applyNameInput(true);
    });

    var shapes = document.querySelectorAll('input[name="stamp-shape"]');
    for (var i = 0; i < shapes.length; i++) {
      shapes[i].addEventListener('change', function () {
        state.shape = C.shapeById(this.value).id;
        var hint = $('shape-hint');
        if (hint) hint.textContent = C.shapeById(state.shape).hint;
        render();
      });
    }

    var suffixes = document.querySelectorAll('input[name="stamp-suffix"]');
    for (var j = 0; j < suffixes.length; j++) {
      suffixes[j].addEventListener('change', function () {
        state.suffix = C.suffixById(this.value).id;
        render();
      });
    }

    var colors = document.querySelectorAll('input[name="stamp-color"]');
    for (var k = 0; k < colors.length; k++) {
      colors[k].addEventListener('change', function () {
        var c = C.parseHexColor(this.value);
        if (!c) return;
        state.color = c;
        syncColorUi();
        render();
      });
    }

    var custom = $('stamp-color-custom');
    custom.addEventListener('input', function () {
      var c = C.parseHexColor(custom.value);
      if (!c) return;
      state.color = c;
      syncColorUi();
      render();
    });
    if (custom.addEventListener) custom.addEventListener('change', function () {
      var c = C.parseHexColor(custom.value);
      if (!c) return;
      state.color = c;
      syncColorUi();
      render();
    });

    var border = $('stamp-border');
    border.addEventListener('input', function () {
      state.borderWidth = C.clampBorder(border.value);
      $('stamp-border-value').textContent = String(state.borderWidth);
      render();
    });

    $('stamp-vintage').addEventListener('change', function () {
      state.vintage = $('stamp-vintage').checked;
      render();
    });

    var resolutions = document.querySelectorAll('input[name="stamp-resolution"]');
    for (var m = 0; m < resolutions.length; m++) {
      resolutions[m].addEventListener('change', function () {
        state.resolution = C.normalizeResolution(this.value);
        render();
      });
    }

    $('btn-download-transparent').addEventListener('click', function () { downloadPng(false); });
    $('btn-download-white').addEventListener('click', function () { downloadPng(true); });
    $('btn-use-invoice').addEventListener('click', useInInvoice);
    $('btn-reset').addEventListener('click', resetAll);
  }

  function init() {
    canvas = $('stamp-canvas');
    ctx = canvas.getContext('2d');
    $('stamp-name-input').value = state.name;
    $('stamp-border').value = String(state.borderWidth);
    $('stamp-border-value').textContent = String(state.borderWidth);
    $('stamp-vintage').checked = state.vintage;
    setRadio('stamp-shape', state.shape);
    setRadio('stamp-suffix', state.suffix);
    setRadio('stamp-resolution', String(state.resolution));
    syncColorUi();
    bindEvents();
    render();
    document.documentElement.dataset.stampReady = 'true';
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  /* 테스트에서 상태를 확인할 수 있도록 최소한의 API만 노출 */
  window.PdfStampApp = {
    getState: function () {
      return {
        name: state.name, shape: state.shape, suffix: state.suffix, color: state.color,
        borderWidth: state.borderWidth, vintage: state.vintage, resolution: state.resolution
      };
    },
    getLayout: function () { return lastLayout; },
    render: render
  };
})();
