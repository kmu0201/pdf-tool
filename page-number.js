/*
 * modudot PDF 생성·편집기 — PDF 페이지 번호 넣기 화면 동작
 * ------------------------------------------------------------------
 *  · PDF 한 개를 골라 페이지 수를 확인하고 첫 페이지 미리보기를 보여 줌
 *  · 번호 형식 4종(1 / 1 / 10 / - 1 - / Page 1 of 10), 위치(하단 중앙·우측·좌측)
 *  · 시작 번호(1~9999)와 글자 크기(9·11·14pt)를 정해 pdf-lib 기본 글꼴로 모든 페이지 하단에 번호를 그린다
 *  · 결과 파일명: modudot-page-numbers-날짜-시각.pdf
 *
 *  PDF와 결과 파일은 어떤 서버로도 전송되지 않습니다.
 */
(function () {
  'use strict';

  var C = window.PdfPageNumberCore;
  if (!C) return;

  var $ = function (id) { return document.getElementById(id); };
  var LIB_MISSING = 'PDF 처리 라이브러리를 불러오지 못했습니다. 페이지를 새로 고침한 뒤 다시 시도해 주세요.';
  var PDFJS_SRC = './vendor/pdf.min.mjs';
  var WORKER_SRC = './vendor/pdf.worker.min.mjs';
  var pdfjsLoading = null;
  var A4 = { width: 595.28, height: 841.89 };

  var els = {
    dropzone: $('pn-dropzone'), pick: $('pn-pick'), input: $('pn-input'), alert: $('pn-alert'),
    fileEmpty: $('pn-file-empty'), fileMeta: $('pn-file-meta'),
    start: $('pn-start'), startHint: $('pn-start-hint'), summary: $('pn-options-summary'),
    preview: $('pn-preview'), previewNote: $('pn-preview-note'),
    run: $('pn-run'), progress: $('pn-progress'),
    result: $('pn-result'), resultTitle: $('pn-result-title'), resultText: $('pn-result-text')
  };

  var state = {
    file: null, name: '', bytes: null, size: 0, pageCount: 0, pageWidth: 595.28, pageHeight: 841.89,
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
    var startRes = C.parseStartNumber(els.start ? els.start.value : '1');
    return {
      format: radioValue('pn-format', 'plain'),
      position: radioValue('pn-position', 'center'),
      size: radioValue('pn-size', 'normal'),
      startRaw: els.start ? els.start.value : '1',
      startOk: startRes.ok,
      start: startRes.ok ? startRes.value : 1,
      startMessage: startRes.ok ? '' : startRes.message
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

  function drawPreview() {
    var canvas = els.preview;
    if (!canvas) return;
    var opts = getOptions();
    var pageW = state.pageCount ? state.pageWidth : A4.width;
    var pageH = state.pageCount ? state.pageHeight : A4.height;
    var W = 660;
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
      ctx.strokeRect(16, 16, W - 32, H - 32);
      ctx.fillStyle = '#9aa8bd';
      ctx.font = '600 20px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('PDF를 고르면 첫 페이지에 번호 위치를 미리 보여 줍니다', W / 2, H / 2);
    }
    if (!opts.startOk) {
      if (els.previewNote) els.previewNote.textContent = opts.startMessage;
      return;
    }
    var fontPt = C.sizeById(opts.size).pt;
    var total = state.pageCount || 10;
    var label = C.labelFor(opts.format, 1, opts.start, total);
    var px = fontPt * scale;
    ctx.font = '600 ' + px.toFixed(1) + 'px Helvetica, Arial, system-ui, sans-serif';
    ctx.fillStyle = '#35465c';
    ctx.textBaseline = 'alphabetic';
    var tw = ctx.measureText(label.text).width;
    var x = C.computeX(opts.position, pageW, tw / scale) * scale;
    var yFromBottom = C.computeY(pageH, fontPt) * scale;
    var yTop = H - yFromBottom;
    ctx.fillText(label.text, x, yTop);
    if (els.previewNote) {
      var lastLabel = C.labelFor(opts.format, state.pageCount || 10, opts.start, total);
      els.previewNote.textContent = C.positionById(opts.position).label + ' · ' + C.sizeById(opts.size).label + ' · 1페이지 “' + label.text + '”' +
        (state.pageCount ? ' → ' + state.pageCount + '페이지 “' + lastLabel.text + '”' : ' (예시 10페이지 기준)');
    }
  }

  function updateSummary() {
    var opts = getOptions();
    if (els.startHint) {
      els.startHint.textContent = opts.startOk ? '첫 페이지에 찍히는 번호입니다. 1~9999까지 넣을 수 있습니다.' : opts.startMessage;
      els.startHint.classList.toggle('is-error', !opts.startOk);
    }
    if (els.summary) {
      if (!opts.startOk) {
        els.summary.textContent = opts.startMessage;
      } else if (state.pageCount) {
        var first = C.labelFor(opts.format, 1, opts.start, state.pageCount);
        var last = C.labelFor(opts.format, state.pageCount, opts.start, state.pageCount);
        els.summary.textContent = state.pageCount + '페이지 · 첫 페이지 “' + first.text + '” → 마지막 “' + last.text + '” · ' +
          C.positionById(opts.position).label + ' · ' + C.sizeById(opts.size).label;
      } else {
        els.summary.textContent = '표시 예: “' + C.labelFor(opts.format, 1, opts.start, 10).text + '” · ' +
          C.positionById(opts.position).label + ' · ' + C.sizeById(opts.size).label;
      }
    }
    if (els.run) els.run.disabled = state.busy || !state.bytes || !opts.startOk;
    drawPreview();
  }

  function markBusy(flag) {
    state.busy = flag;
    document.documentElement.dataset.pnBusy = flag ? 'true' : 'false';
    var inputs = document.querySelectorAll('#pn-start, input[name="pn-format"], input[name="pn-position"], input[name="pn-size"]');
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
        showAlert(['한 번에 번호를 넣을 수 있는 PDF는 최대 ' + C.MAX_PAGES + '페이지입니다. (이 파일은 ' + numPages + '페이지) PDF 정리·합치기의 나누기로 먼저 나눠 주세요.']);
        markBusy(false);
        return;
      }
      var first = await doc.getPage(1);
      var base = first.getViewport({ scale: 1 });
      var preview = null;
      try {
        var sc = 660 / Math.max(1, base.width);
        var vp = first.getViewport({ scale: sc });
        preview = document.createElement('canvas');
        preview.width = Math.max(1, Math.round(vp.width));
        preview.height = Math.max(1, Math.round(vp.height));
        var pctx = preview.getContext('2d');
        pctx.fillStyle = '#ffffff';
        pctx.fillRect(0, 0, preview.width, preview.height);
        await first.render({ canvasContext: pctx, viewport: vp }).promise;
      } catch (e2) { preview = null; }
      first.cleanup();
      await doc.destroy();
      state.file = file; state.name = file.name; state.bytes = bytes; state.size = bytes.length;
      state.pageCount = numPages; state.pageWidth = base.width; state.pageHeight = base.height;
      state.previewBase = preview; state.status = 'ready';
      if (els.fileEmpty) els.fileEmpty.hidden = true;
      if (els.fileMeta) els.fileMeta.hidden = false;
      if (els.fileMeta) els.fileMeta.textContent = '선택한 PDF: ' + file.name + ' · ' + formatSize(state.size) + ' · ' + numPages + '페이지 · ' + Math.round(base.width) + '×' + Math.round(base.height) + 'pt';
      setStatus(els.progress, '');
      document.documentElement.dataset.pnStatus = 'ready';
      document.documentElement.dataset.pnPages = String(numPages);
      markBusy(false);
    } catch (err) {
      if (doc) { try { await doc.destroy(); } catch (e3) { /* ignore */ } }
      setStatus(els.progress, '');
      var kind = friendlyPdfError(err);
      if (kind === 'password') {
        showAlert(['비밀번호가 걸린 PDF입니다. 먼저 PDF 비밀번호 풀기에서 잠금을 해제한 뒤 페이지 번호를 넣어 주세요.'], { href: './protect.html', text: 'PDF 비밀번호 풀기로 이동 →' });
      } else if (kind === 'invalid') {
        showAlert(['PDF 파일을 열지 못했습니다. 파일이 손상되었거나 PDF가 아닐 수 있습니다. (' + file.name + ')']);
      } else {
        showAlert(['PDF를 여는 중 문제가 생겼습니다: ' + (err && err.message ? err.message : '알 수 없는 오류')]);
      }
      markBusy(false);
    }
  }

  async function runNumbering() {
    if (state.busy || !state.bytes) return;
    if (!window.PDFLib || !window.PDFLib.PDFDocument) { showAlert([LIB_MISSING]); return; }
    var opts = getOptions();
    if (!opts.startOk) { showAlert([opts.startMessage]); updateSummary(); return; }
    showAlert([]);
    hideResult();
    markBusy(true);
    document.documentElement.dataset.pnStatus = 'working';
    setStatus(els.progress, '페이지 번호를 넣는 중…');
    try {
      var PDFLib = window.PDFLib;
      var doc = await PDFLib.PDFDocument.load(state.bytes.slice());
      var font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
      var pages = doc.getPages();
      var fmt = C.formatById(opts.format);
      var pos = C.positionById(opts.position);
      var sizeOpt = C.sizeById(opts.size);
      var fontPt = sizeOpt.pt;
      var color = PDFLib.rgb(0.21, 0.28, 0.38);
      var firstText = '';
      var lastText = '';
      for (var i = 0; i < pages.length; i++) {
        var page = pages[i];
        var ps = page.getSize();
        var label = C.labelFor(fmt.id, i + 1, opts.start, pages.length);
        if (i === 0) firstText = label.text;
        if (i === pages.length - 1) lastText = label.text;
        var tw = font.widthOfTextAtSize(label.text, fontPt);
        var x = C.computeX(pos.id, ps.width, tw);
        var y = C.computeY(ps.height, fontPt);
        page.drawText(label.text, { x: x, y: y, size: fontPt, font: font, color: color });
        if (i % 20 === 19) {
          setStatus(els.progress, '페이지 번호를 넣는 중… (' + (i + 1) + '/' + pages.length + ')');
          await new Promise(function (resolve) { setTimeout(resolve, 0); });
        }
      }
      doc.setTitle('페이지 번호 — ' + firstText);
      doc.setCreator('modudot PDF 생성·편집기');
      doc.setProducer('modudot');
      doc.setModificationDate(new Date());
      setStatus(els.progress, 'PDF 파일로 저장하는 중…');
      var outBytes = await doc.save({ useObjectStreams: true });
      var filename = C.buildPageNumberFilename(new Date());
      state.lastFilename = filename;
      state.status = 'done';
      triggerDownload(new Blob([outBytes], { type: 'application/pdf' }), filename);
      document.documentElement.dataset.pnStatus = 'done';
      document.documentElement.dataset.pnPages = String(pages.length);
      document.documentElement.dataset.pnBytes = String(outBytes.length);
      document.documentElement.dataset.pnFilename = filename;
      document.documentElement.dataset.pnFormat = fmt.id;
      document.documentElement.dataset.pnPosition = pos.id;
      document.documentElement.dataset.pnSize = sizeOpt.id;
      document.documentElement.dataset.pnStart = String(opts.start);
      document.documentElement.dataset.pnFirst = firstText;
      document.documentElement.dataset.pnLast = lastText;
      var detail = pages.length + '페이지 · 첫 페이지 “' + firstText + '” → 마지막 “' + lastText + '” · ' + pos.label + ' · ' + sizeOpt.label + ' · ' + formatSize(outBytes.length);
      showResult(true, '✅ 페이지 번호를 넣었습니다 — ' + filename, detail, pages.length + '페이지에 페이지 번호를 넣었어요');
      setStatus(els.progress, '저장 완료 — ' + filename + ' (' + pages.length + '페이지)');
    } catch (err) {
      document.documentElement.dataset.pnStatus = 'error';
      var msg = err && err.message ? err.message : '알 수 없는 오류';
      showResult(false, '❌ 페이지 번호를 넣지 못했습니다', msg);
      setStatus(els.progress, '페이지 번호 작업에 실패했습니다: ' + msg, true);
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

  if (els.start) els.start.addEventListener('input', function () { hideResult(); updateSummary(); });
  ['pn-format', 'pn-position', 'pn-size'].forEach(function (name) {
    var list = document.querySelectorAll('input[name="' + name + '"]');
    for (var i = 0; i < list.length; i++) list[i].addEventListener('change', function () { hideResult(); updateSummary(); });
  });
  if (els.run) els.run.addEventListener('click', runNumbering);
  wireDropzone();
  updateSummary();

  window.PdfPageNumberApp = {
    getState: function () {
      var o = getOptions();
      return {
        status: state.status, pageCount: state.pageCount, busy: state.busy, ready: !!state.bytes,
        filename: state.lastFilename,
        options: { format: o.format, position: o.position, size: o.size, start: o.start, startOk: o.startOk }
      };
    }
  };
})();
