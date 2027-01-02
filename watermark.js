/*
 * modudot PDF 생성·편집기 — PDF 워터마크 넣기 화면 동작
 * ------------------------------------------------------------------
 *  · 한글·영문 문구를 캔버스에 그려 PNG로 만든 뒤 pdf-lib으로 모든 페이지에 얹는다
 *    (한글 글꼴을 PDF에 따로 넣지 않아도 기기 글꼴 그대로 또렷하게 표현)
 *  · 투명도 5~100%, 회전 -45°·0°·45°·90°, 위치 가운데·전체 반복(타일)·좌상단·우하단
 *  · 글자 크기 작게·보통·크게, 색상 4종(진회색·빨강·파랑·검정)
 *  · 첫 페이지 미리보기 캔버스에 워터마크가 놓일 모습을 바로 보여 줌
 *  · 결과 파일명: modudot-watermark-날짜-시각.pdf
 *
 *  PDF와 결과 파일은 어떤 서버로도 전송되지 않습니다.
 */
(function () {
  'use strict';

  var C = window.PdfWatermarkCore;
  if (!C) return;

  var $ = function (id) { return document.getElementById(id); };
  var LIB_MISSING = 'PDF 처리 라이브러리를 불러오지 못했습니다. 페이지를 새로 고침한 뒤 다시 시도해 주세요.';
  var PDFJS_SRC = './vendor/pdf.min.mjs';
  var WORKER_SRC = './vendor/pdf.worker.min.mjs';
  var pdfjsLoading = null;
  var A4 = { width: 595.28, height: 841.89 };

  var els = {
    dropzone: $('wm-dropzone'), pick: $('wm-pick'), input: $('wm-input'), alert: $('wm-alert'),
    text: $('wm-text'), textHint: $('wm-text-hint'),
    opacity: $('wm-opacity'), opacityValue: $('wm-opacity-value'),
    summary: $('wm-options-summary'),
    preview: $('wm-preview'), previewNote: $('wm-preview-note'),
    fileMeta: $('wm-file-meta'), fileEmpty: $('wm-file-empty'),
    run: $('wm-run'), progress: $('wm-progress'),
    result: $('wm-result'), resultTitle: $('wm-result-title'), resultText: $('wm-result-text')
  };

  var state = {
    file: null, name: '', bytes: null, size: 0, pageCount: 0,
    busy: false, status: 'idle', previewBase: null, lastFilename: ''
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function showAlert(messages, link) {
    clearNode(els.alert);
    if (!messages || !messages.length) { els.alert.hidden = true; return; }
    messages.forEach(function (m) { els.alert.appendChild(el('p', 'alert-line', m)); });
    if (link && link.href) {
      var p = el('p', 'alert-line');
      var a = document.createElement('a');
      a.href = link.href;
      a.textContent = link.text;
      p.appendChild(a);
      els.alert.appendChild(p);
    }
    els.alert.hidden = false;
  }

  function setStatus(node, text, isError) {
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('is-error', !!isError);
    node.hidden = !text;
  }

  function formatSize(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return b + 'B';
    if (b < 1024 * 1024) return Math.round(b / 1024) + 'KB';
    return (b / (1024 * 1024)).toFixed(2) + 'MB';
  }

  function radioValue(name, fallback) {
    var list = document.querySelectorAll('input[name="' + name + '"]');
    for (var i = 0; i < list.length; i++) if (list[i].checked) return list[i].value;
    return fallback;
  }

  function getOptions() {
    var text = els.text ? els.text.value : '';
    return {
      text: text,
      opacity: C.clampOpacity(els.opacity ? els.opacity.value : 25),
      rotation: radioValue('wm-rotation', '45'),
      position: radioValue('wm-position', 'center'),
      size: radioValue('wm-size', 'medium'),
      color: radioValue('wm-color', 'gray')
    };
  }

  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (!pdfjsLoading) {
      pdfjsLoading = import(PDFJS_SRC).then(function (mod) {
        var lib = window.pdfjsLib || mod;
        window.pdfjsLib = lib;
        if (lib && lib.GlobalWorkerOptions) lib.GlobalWorkerOptions.workerSrc = WORKER_SRC;
        return lib;
      }).catch(function () { pdfjsLoading = null; throw new Error(LIB_MISSING); });
    }
    return pdfjsLoading;
  }

  function ensurePdfJs() {
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER_SRC;
      return Promise.resolve(window.pdfjsLib);
    }
    return loadPdfJs().then(function (lib) {
      if (!lib) throw new Error(LIB_MISSING);
      lib.GlobalWorkerOptions.workerSrc = WORKER_SRC;
      return lib;
    });
  }

  function friendlyPdfError(err) {
    var name = err && err.name ? err.name : '';
    if (name === 'PasswordException') return 'password';
    if (name === 'InvalidPDFException') return 'invalid';
    return 'unknown';
  }

  function triggerDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 20000);
  }

  /* 페이지(pt)와 옵션으로 워터마크 배치 목록을 만든다: [{cx, cy, fontPt, text}] */
  function computeLayout(pageW, pageH, opts) {
    var text = String(opts.text || '').replace(/\s+/g, ' ').trim();
    if (!text) return [];
    var size = C.sizeById(opts.size);
    var pos = C.positionById(opts.position).id;
    var fontPt = pageW * size.scale;
    var maxW = pageW * (pos === 'tile' ? 0.30 : (pos === 'center' ? 0.84 : 0.44));
    var centers = C.placementCenters(pageW, pageH, pos);
    return centers.map(function (pt) { return { cx: pt.x, cy: pt.y, fontPt: fontPt, maxW: maxW, text: text }; });
  }

  function fitFontPt(text, fontPt, maxW) {
    var m = document.createElement('canvas').getContext('2d');
    m.font = '800 100px "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    var w100 = m.measureText(text).width || 1;
    var widthAtFont = w100 * (fontPt / 100);
    return C.fitFontSize(fontPt, widthAtFont, maxW);
  }

  /* 미리보기 캔버스에 A4 페이지(또는 첫 페이지 축소본)와 워터마크를 그린다 */
  function drawPreview() {
    var canvas = els.preview;
    if (!canvas) return;
    var W = 700;
    var pageW = A4.width;
    var pageH = A4.height;
    var scale = W / pageW;
    var H = Math.round(pageH * scale);
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
    var ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    if (state.previewBase) {
      ctx.drawImage(state.previewBase, 0, 0, W, H);
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = '#dbe3ef';
      ctx.lineWidth = 1;
      ctx.strokeRect(18, 18, W - 36, H - 36);
      ctx.fillStyle = '#9aa8bd';
      ctx.font = '600 22px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('PDF를 고르면 첫 페이지에 미리 보여 줍니다', W / 2, H / 2);
    }
    var opts = getOptions();
    var textRes = C.validateWatermarkText(opts.text);
    if (!textRes.ok) {
      if (els.previewNote) els.previewNote.textContent = '문구를 입력하면 페이지에 놓일 위치·회전·투명도를 미리 보여 줍니다.';
      return;
    }
    var color = C.colorById(opts.color).value;
    var rot = C.rotationById(opts.rotation).deg;
    var items = computeLayout(pageW, pageH, opts);
    ctx.save();
    ctx.globalAlpha = opts.opacity / 100;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    items.forEach(function (it) {
      var pt = fitFontPt(it.text, it.fontPt, it.maxW);
      var px = pt * scale;
      ctx.save();
      ctx.translate(it.cx * scale, (pageH - it.cy) * scale);
      ctx.rotate(-rot * Math.PI / 180);
      ctx.font = '800 ' + px.toFixed(1) + 'px "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
      ctx.fillText(it.text, 0, 0);
      ctx.restore();
    });
    ctx.restore();
    if (els.previewNote) els.previewNote.textContent = C.optionSummary(opts) + ' · 실제 PDF에는 페이지 크기에 맞춰 같은 비율로 들어갑니다.';
  }

  function updateSummary() {
    var opts = getOptions();
    if (els.opacityValue) els.opacityValue.textContent = C.clampOpacity(opts.opacity) + '%';
    var res = C.validateWatermarkText(opts.text);
    if (els.textHint) {
      els.textHint.textContent = res.ok ? '한글·영문 모두 넣을 수 있습니다. (' + res.text.length + '/40자)' : res.message;
      els.textHint.classList.toggle('is-error', !res.ok && String(opts.text || '').trim().length > 0);
    }
    if (els.summary) {
      els.summary.textContent = res.ok ? C.optionSummary(opts) : '문구를 입력하면 워터마크 설정 요약이 표시됩니다.';
    }
    if (els.run) els.run.disabled = state.busy || !state.bytes || !res.ok;
    drawPreview();
  }

  function markBusy(flag) {
    state.busy = flag;
    document.documentElement.dataset.wmBusy = flag ? 'true' : 'false';
    var inputs = document.querySelectorAll('#wm-text, #wm-opacity, input[name="wm-rotation"], input[name="wm-position"], input[name="wm-size"], input[name="wm-color"]');
    for (var i = 0; i < inputs.length; i++) inputs[i].disabled = flag;
    if (els.pick) els.pick.disabled = flag;
    updateSummary();
  }

  function hideResult() {
    els.result.hidden = true;
    els.result.classList.remove('is-fail');
    state.lastFilename = '';
  }

  function showResult(ok, title, text, shareSummary) {
    els.result.hidden = false;
    els.result.classList.toggle('is-fail', !ok);
    els.resultTitle.textContent = title;
    els.resultText.textContent = text;
    if (ok && shareSummary) els.result.setAttribute('data-share-summary', shareSummary);
    else els.result.removeAttribute('data-share-summary');
  }

  async function handleFile(file) {
    if (state.busy || !file) return;
    var v = C.validatePdfFile({ name: file.name, size: file.size, type: file.type });
    if (!v.ok) { showAlert([v.message]); return; }
    var bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch (e) { showAlert(['파일을 읽지 못했습니다. 다시 시도해 주세요.']); return; }
    if (bytes.length < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) {
      showAlert(['PDF 파일의 서명(%PDF)이 없습니다. 올바른 PDF 파일인지 확인해 주세요. (' + file.name + ')']);
      return;
    }
    showAlert([]);
    hideResult();
    markBusy(true);
    setStatus(els.progress, 'PDF 정보를 읽는 중…');
    var doc = null;
    try {
      var lib = await ensurePdfJs();
      doc = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
      var numPages = doc.numPages;
      if (numPages > C.MAX_PAGES) {
        await doc.destroy();
        setStatus(els.progress, '');
        showAlert(['한 번에 워터마크를 넣을 수 있는 PDF는 최대 ' + C.MAX_PAGES + '페이지입니다. (이 파일은 ' + numPages + '페이지) PDF 정리·합치기의 나누기로 먼저 나눠 주세요.']);
        markBusy(false);
        return;
      }
      /* 첫 페이지 미리보기 썸네일 */
      var preview = null;
      var base = null;
      try {
        var first = await doc.getPage(1);
        base = first.getViewport({ scale: 1 });
        var sc = 700 / Math.max(1, base.width);
        var vp = first.getViewport({ scale: sc });
        preview = document.createElement('canvas');
        preview.width = Math.max(1, Math.round(vp.width));
        preview.height = Math.max(1, Math.round(vp.height));
        var pctx = preview.getContext('2d');
        pctx.fillStyle = '#ffffff';
        pctx.fillRect(0, 0, preview.width, preview.height);
        await first.render({ canvasContext: pctx, viewport: vp }).promise;
        first.cleanup();
      } catch (e2) { preview = null; }
      await doc.destroy();
      state.file = file; state.name = file.name; state.bytes = bytes; state.size = bytes.length;
      state.pageCount = numPages; state.previewBase = preview; state.status = 'ready';
      if (els.fileEmpty) els.fileEmpty.hidden = true;
      if (els.fileMeta) els.fileMeta.hidden = false;
      if (els.fileMeta) els.fileMeta.textContent = '선택한 PDF: ' + file.name + ' · ' + formatSize(state.size) + ' · ' + numPages + '페이지' +
        (base ? ' · 첫 페이지 ' + Math.round(base.width) + '×' + Math.round(base.height) + 'pt' : '');
      setStatus(els.progress, '');
      document.documentElement.dataset.wmStatus = 'ready';
      document.documentElement.dataset.wmPages = String(numPages);
      markBusy(false);
    } catch (err) {
      if (doc) { try { await doc.destroy(); } catch (e3) { /* ignore */ } }
      setStatus(els.progress, '');
      var kind = friendlyPdfError(err);
      if (kind === 'password') {
        showAlert(['비밀번호가 걸린 PDF입니다. 먼저 PDF 비밀번호 풀기에서 잠금을 해제한 뒤 워터마크를 넣어 주세요.'], { href: './protect.html', text: 'PDF 비밀번호 풀기로 이동 →' });
      } else if (kind === 'invalid') {
        showAlert(['PDF 파일을 열지 못했습니다. 파일이 손상되었거나 PDF가 아닐 수 있습니다. (' + file.name + ')']);
      } else {
        showAlert(['PDF를 여는 중 문제가 생겼습니다: ' + (err && err.message ? err.message : '알 수 없는 오류')]);
      }
      markBusy(false);
    }
  }

  /* 문구를 투명 배경 캔버스에 그려 PNG 바이트로 만든다 (pxPerPt 배율로 선명하게) */
  async function makeTextPng(text, fontPt, color) {
    var pxPerPt = 3;
    var fontPx = Math.max(8, fontPt * pxPerPt);
    var m = document.createElement('canvas').getContext('2d');
    var font = '800 ' + fontPx.toFixed(1) + 'px "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    m.font = font;
    var tw = Math.ceil(m.measureText(text).width || 1);
    var pad = Math.ceil(fontPx * 0.25);
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(2, tw + pad * 2);
    canvas.height = Math.max(2, Math.ceil(fontPx * 1.5));
    var ctx = canvas.getContext('2d');
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);
    var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/png'); });
    if (!blob) throw new Error('워터마크 그림을 만들지 못했습니다.');
    var bytes = new Uint8Array(await blob.arrayBuffer());
    return { bytes: bytes, wPt: canvas.width / pxPerPt, hPt: canvas.height / pxPerPt };
  }

  async function runWatermark() {
    if (state.busy || !state.bytes) return;
    if (!window.PDFLib || !window.PDFLib.PDFDocument) { showAlert([LIB_MISSING]); return; }
    var opts = getOptions();
    var textRes = C.validateWatermarkText(opts.text);
    if (!textRes.ok) { showAlert([textRes.message]); updateSummary(); return; }
    opts.text = textRes.text;
    showAlert([]);
    hideResult();
    markBusy(true);
    document.documentElement.dataset.wmStatus = 'working';
    setStatus(els.progress, '워터마크를 준비하는 중…');
    try {
      var PDFLib = window.PDFLib;
      var doc = await PDFLib.PDFDocument.load(state.bytes.slice());
      var pages = doc.getPages();
      var color = C.colorById(opts.color).value;
      var rotation = C.rotationById(opts.rotation);
      var degree = PDFLib.degrees(rotation.deg);
      var pngCache = {};
      var added = 0;
      for (var i = 0; i < pages.length; i++) {
        var page = pages[i];
        var size = page.getSize();
        setStatus(els.progress, '페이지 ' + (i + 1) + ' / ' + pages.length + '에 워터마크를 넣는 중…');
        var items = computeLayout(size.width, size.height, opts);
        for (var k = 0; k < items.length; k++) {
          var it = items[k];
          var fontPt = fitFontPt(it.text, it.fontPt, it.maxW);
          var key = fontPt.toFixed(1);
          if (!pngCache[key]) pngCache[key] = await makeTextPng(it.text, fontPt, color);
          var png = pngCache[key];
          var img = await doc.embedPng(png.bytes);
          var anchor = C.anchorForCenter(it.cx, it.cy, png.wPt, png.hPt, rotation.deg);
          page.drawImage(img, {
            x: anchor.x, y: anchor.y, width: png.wPt, height: png.hPt,
            rotate: degree, opacity: opts.opacity / 100
          });
          added++;
        }
        if (i % 5 === 4) await new Promise(function (resolve) { setTimeout(resolve, 0); });
      }
      doc.setTitle('워터마크 — ' + opts.text);
      doc.setCreator('modudot PDF 생성·편집기');
      doc.setProducer('modudot');
      doc.setModificationDate(new Date());
      setStatus(els.progress, 'PDF 파일로 저장하는 중…');
      var outBytes = await doc.save({ useObjectStreams: true });
      var filename = C.buildWatermarkFilename(new Date());
      state.lastFilename = filename;
      state.status = 'done';
      triggerDownload(new Blob([outBytes], { type: 'application/pdf' }), filename);
      document.documentElement.dataset.wmStatus = 'done';
      document.documentElement.dataset.wmPages = String(pages.length);
      document.documentElement.dataset.wmBytes = String(outBytes.length);
      document.documentElement.dataset.wmFilename = filename;
      document.documentElement.dataset.wmText = opts.text;
      document.documentElement.dataset.wmOpacity = String(opts.opacity);
      document.documentElement.dataset.wmRotation = String(rotation.deg);
      document.documentElement.dataset.wmPosition = C.positionById(opts.position).id;
      document.documentElement.dataset.wmPlaced = String(added);
      var detail = pages.length + '페이지 · ' + C.optionSummary(opts) + ' · ' + formatSize(outBytes.length) + ' · 워터마크 ' + added + '곳';
      showResult(true, '✅ 워터마크를 넣었습니다 — ' + filename, detail, pages.length + '페이지에 워터마크 ' + added + '곳을 넣었어요');
      setStatus(els.progress, '저장 완료 — ' + filename + ' (' + pages.length + '페이지)');
    } catch (err) {
      document.documentElement.dataset.wmStatus = 'error';
      var msg = err && err.message ? err.message : '알 수 없는 오류';
      showResult(false, '❌ 워터마크를 넣지 못했습니다', msg);
      setStatus(els.progress, '워터마크 작업에 실패했습니다: ' + msg, true);
    } finally {
      markBusy(false);
    }
  }

  function wireDropzone() {
    var dz = els.dropzone;
    if (!dz) return;
    dz.addEventListener('click', function (e) {
      if (e.target === els.input) return;
      if (!state.busy) els.input.click();
    });
    dz.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!state.busy) els.input.click(); }
    });
    els.pick.addEventListener('click', function (e) { e.stopPropagation(); if (!state.busy) els.input.click(); });
    els.input.addEventListener('click', function (e) { e.stopPropagation(); });
    els.input.addEventListener('change', function () {
      var files = Array.prototype.slice.call(els.input.files || []);
      els.input.value = '';
      if (files.length) handleFile(files[0]);
    });
    ['dragenter', 'dragover'].forEach(function (evName) {
      dz.addEventListener(evName, function (e) { e.preventDefault(); dz.classList.add('is-dragover'); });
    });
    ['dragleave', 'dragend'].forEach(function (evName) {
      dz.addEventListener(evName, function () { dz.classList.remove('is-dragover'); });
    });
    dz.addEventListener('drop', function (e) {
      e.preventDefault(); dz.classList.remove('is-dragover');
      var files = e.dataTransfer ? Array.prototype.slice.call(e.dataTransfer.files || []) : [];
      if (files.length) handleFile(files[0]);
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  if (els.text) els.text.addEventListener('input', function () { hideResult(); updateSummary(); });
  if (els.opacity) els.opacity.addEventListener('input', function () { hideResult(); updateSummary(); });
  ['wm-rotation', 'wm-position', 'wm-size', 'wm-color'].forEach(function (name) {
    var list = document.querySelectorAll('input[name="' + name + '"]');
    for (var i = 0; i < list.length; i++) list[i].addEventListener('change', function () { hideResult(); updateSummary(); });
  });
  if (els.run) els.run.addEventListener('click', runWatermark);
  wireDropzone();
  updateSummary();

  window.PdfWatermarkApp = {
    getState: function () {
      var o = getOptions();
      return {
        status: state.status, pageCount: state.pageCount, busy: state.busy, ready: !!state.bytes,
        filename: state.lastFilename, options: { text: o.text, opacity: C.clampOpacity(o.opacity), rotation: o.rotation, position: o.position, size: o.size, color: o.color }
      };
    }
  };
})();
