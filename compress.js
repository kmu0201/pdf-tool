/*
 * modudot PDF 생성·편집기 — PDF 압축 화면 동작
 * ------------------------------------------------------------------
 *  · PDF 한 개를 골라 페이지 수·크기를 확인(암호 걸린 PDF는 안내 후 중단)
 *  · PDF.js로 각 페이지를 캔버스에 그려 JPEG로 바꾸고, 로컬 pdf-lib으로 같은 크기 페이지에 다시 얹음
 *  · 프리셋 3종(가볍게 · 고화질 / 보통 · 권장 / 최소 용량 · 문서 확인용)
 *  · 압축 전 용량 → 후 용량 · 절감률 · 페이지 수를 표시하고, 작아졌으면 바로 내려받기
 *  · 원본보다 커지면 솔직하게 알리고 원할 때만 내려받게 함(텍스트 PDF 주의)
 *
 *  PDF와 결과 파일은 어떤 서버로도 전송되지 않습니다.
 */
(function () {
  'use strict';

  var C = window.PdfCompressCore;
  if (!C) return;

  var $ = function (id) { return document.getElementById(id); };
  var LIB_MISSING = 'PDF 처리 라이브러리를 불러오지 못했습니다. 페이지를 새로 고침한 뒤 다시 시도해 주세요.';
  /* PDF.js 4.x는 ESM(.mjs) 번들만 배포하므로 클래식 스크립트인 이 파일에서 동적 import()로 불러온다 */
  var PDFJS_SRC = './vendor/pdf.min.mjs';
  var WORKER_SRC = './vendor/pdf.worker.min.mjs';
  var pdfjsLoading = null;

  var els = {
    dropzone: $('compress-dropzone'), pick: $('compress-pick'), input: $('compress-input'), alert: $('compress-alert'),
    empty: $('compress-empty'), file: $('compress-file'), fileName: $('compress-file-name'), fileMeta: $('compress-file-meta'),
    thumb: $('compress-thumb'), clear: $('compress-clear'),
    presetRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="compress-preset"]')),
    presetHint: $('compress-preset-hint'),
    run: $('compress-run'), progress: $('compress-progress'),
    result: $('compress-result'), resultTitle: $('compress-result-title'), resultText: $('compress-result-text'),
    downloadAgain: $('compress-download-again')
  };

  var state = {
    file: null, bytes: null, name: '', size: 0, pages: 0, pageWidth: 0, pageHeight: 0,
    busy: false, presetId: 'balanced', lastResult: null, status: 'idle'
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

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

  function getPresetId() {
    for (var i = 0; i < els.presetRadios.length; i++) {
      if (els.presetRadios[i].checked) return els.presetRadios[i].value;
    }
    return 'balanced';
  }

  function updatePresetHint() {
    state.presetId = getPresetId();
    if (els.presetHint) els.presetHint.textContent = C.presetById(state.presetId).hint;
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

  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (!pdfjsLoading) {
      pdfjsLoading = import(PDFJS_SRC).then(function (mod) {
        var lib = window.pdfjsLib || mod;
        window.pdfjsLib = lib;
        if (lib && lib.GlobalWorkerOptions) lib.GlobalWorkerOptions.workerSrc = WORKER_SRC;
        return lib;
      }).catch(function () {
        pdfjsLoading = null;
        throw new Error(LIB_MISSING);
      });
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

  async function openPdf(bytes) {
    var pdfjsLib = await ensurePdfJs();
    return pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
  }

  function friendlyPdfError(err) {
    var name = err && err.name ? err.name : '';
    if (name === 'PasswordException') return 'password';
    if (name === 'InvalidPDFException') return 'invalid';
    return 'unknown';
  }

  function markBusy(flag) {
    state.busy = flag;
    document.documentElement.dataset.compressBusy = flag ? 'true' : 'false';
    els.run.disabled = flag || !state.file;
    els.pick.disabled = flag;
    if (els.clear) els.clear.disabled = flag || !state.file;
    els.presetRadios.forEach(function (r) { r.disabled = flag; });
  }

  function hideResult() {
    els.result.hidden = true;
    els.result.classList.remove('is-warn', 'is-error');
    if (els.downloadAgain) els.downloadAgain.hidden = true;
    state.lastResult = null;
  }

  function showResult(kind, title, text) {
    els.result.hidden = false;
    els.result.classList.toggle('is-warn', kind === 'warn');
    els.result.classList.toggle('is-error', kind === 'error');
    els.resultTitle.textContent = title;
    els.resultText.textContent = text;
  }

  function resetFile() {
    state.file = null; state.bytes = null; state.name = ''; state.size = 0;
    state.pages = 0; state.pageWidth = 0; state.pageHeight = 0; state.status = 'idle';
    if (els.file) els.file.hidden = true;
    if (els.empty) els.empty.hidden = false;
    if (els.thumb) { els.thumb.width = 0; els.thumb.height = 0; }
    document.documentElement.dataset.compressStatus = 'idle';
    document.documentElement.dataset.compressPages = '';
    document.documentElement.dataset.compressBefore = '';
    document.documentElement.dataset.compressAfter = '';
    document.documentElement.dataset.compressPercent = '';
    hideResult();
    setStatus(els.progress, '');
  }

  async function drawThumb(page) {
    if (!els.thumb) return;
    var base = page.getViewport({ scale: 1 });
    var scale = Math.min(240 / Math.max(base.width, 1), 240 / Math.max(base.height, 1), 2);
    var vp = page.getViewport({ scale: scale });
    var canvas = els.thumb;
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
  }

  async function selectFile(file) {
    if (state.busy) return;
    showAlert([]);
    resetFile();
    if (!file) return;
    var check = C.validatePdfFile({ name: file.name, size: file.size, type: file.type });
    if (!check.ok) {
      showAlert([check.message + ' (' + file.name + ')']);
      return;
    }
    var bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (e) {
      showAlert(['파일을 읽지 못했습니다. 다시 시도해 주세요.']);
      return;
    }
    if (bytes.length < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) {
      showAlert(['PDF 파일의 서명(%PDF)이 없습니다. 올바른 PDF 파일인지 확인해 주세요. (' + file.name + ')']);
      return;
    }
    setStatus(els.progress, 'PDF 정보를 읽는 중…');
    var doc;
    try {
      /* PDF.js 워커로 데이터를 넘기면 원본 버퍼가 분리되므로 복사본을 넘긴다 */
      doc = await openPdf(bytes.slice());
    } catch (err) {
      var kind = friendlyPdfError(err);
      setStatus(els.progress, '');
      if (kind === 'password') {
        showAlert(['비밀번호가 걸린 PDF입니다. 먼저 PDF 비밀번호 풀기에서 잠금을 해제한 뒤 압축해 주세요.'], { href: './protect.html', text: 'PDF 비밀번호 풀기로 이동 →' });
      } else if (kind === 'invalid') {
        showAlert(['PDF 파일을 열지 못했습니다. 파일이 손상되었거나 PDF가 아닐 수 있습니다. (' + file.name + ')']);
      } else {
        showAlert(['PDF를 여는 중 문제가 생겼습니다: ' + (err && err.message ? err.message : '알 수 없는 오류')]);
      }
      return;
    }
    try {
      var numPages = doc.numPages;
      if (numPages > C.MAX_PAGES) {
        await doc.destroy();
        setStatus(els.progress, '');
        showAlert(['한 번에 압축할 수 있는 PDF는 최대 ' + C.MAX_PAGES + '페이지입니다. (이 파일은 ' + numPages + '페이지) ' +
          'PDF 정리·합치기에서 나눈 뒤 압축해 주세요.'], { href: './index.html', text: 'PDF 나누기 도구로 이동 →' });
        return;
      }
      var first = await doc.getPage(1);
      var base = first.getViewport({ scale: 1 });
      try { await drawThumb(first); } catch (e2) { /* 미리보기 실패는 무시 */ }
      state.file = file;
      state.bytes = bytes;
      state.name = file.name;
      state.size = bytes.length;
      state.pages = numPages;
      state.pageWidth = Math.round(base.width);
      state.pageHeight = Math.round(base.height);
      state.status = 'ready';
      els.empty.hidden = true;
      els.file.hidden = false;
      els.fileName.textContent = file.name;
      els.fileMeta.textContent = C.formatSize(state.size) + ' · ' + numPages + '페이지 · 첫 페이지 ' + state.pageWidth + '×' + state.pageHeight + ' pt';
      document.documentElement.dataset.compressStatus = 'ready';
      document.documentElement.dataset.compressPages = String(numPages);
      document.documentElement.dataset.compressBefore = String(state.size);
      setStatus(els.progress, '');
      await doc.destroy();
    } catch (err2) {
      try { await doc.destroy(); } catch (e3) { /* ignore */ }
      resetFile();
      showAlert(['PDF 정보를 읽는 중 문제가 생겼습니다: ' + (err2 && err2.message ? err2.message : '알 수 없는 오류')]);
    } finally {
      markBusy(false);
    }
  }

  async function encodePage(page, preset) {
    var base = page.getViewport({ scale: 1 });
    var params = C.computeRenderParams(base.width, base.height, preset);
    var vp = page.getViewport({ scale: params.scale });
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    try {
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', preset.quality); });
      if (!blob) throw new Error('이미지로 변환하지 못했습니다.');
      var buf = await blob.arrayBuffer();
      return { jpeg: new Uint8Array(buf), width: canvas.width, height: canvas.height, pageWidth: base.width, pageHeight: base.height };
    } finally {
      canvas.width = 0; canvas.height = 0;
    }
  }

  async function runCompress() {
    if (state.busy || !state.file || !state.bytes) return;
    if (!window.PDFLib || !window.PDFLib.PDFDocument) {
      showResult('error', '❌ PDF 처리 라이브러리를 불러오지 못했습니다', LIB_MISSING);
      return;
    }
    var preset = C.presetById(getPresetId());
    hideResult();
    showAlert([]);
    markBusy(true);
    document.documentElement.dataset.compressStatus = 'working';
    document.documentElement.dataset.compressPreset = preset.id;
    var doc = null;
    try {
      setStatus(els.progress, 'PDF 압축 준비 중…');
      doc = await openPdf(state.bytes.slice());
      var total = doc.numPages;
      var outDoc = await window.PDFLib.PDFDocument.create();
      for (var i = 1; i <= total; i++) {
        setStatus(els.progress, '페이지 ' + i + ' / ' + total + ' 그려서 다시 담는 중… (' + preset.short + ' · ' + preset.maxSide + 'px · JPEG ' + preset.quality.toFixed(2) + ')');
        var page = await doc.getPage(i);
        var enc = await encodePage(page, preset);
        var img = await outDoc.embedJpg(enc.jpeg);
        var pw = Math.round(enc.pageWidth * 100) / 100;
        var ph = Math.round(enc.pageHeight * 100) / 100;
        var outPage = outDoc.addPage([pw, ph]);
        outPage.drawImage(img, { x: 0, y: 0, width: pw, height: ph });
        page.cleanup();
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
      }
      setStatus(els.progress, 'PDF 파일로 저장하는 중…');
      var outBytes = await outDoc.save({ useObjectStreams: true });
      var summary = C.summarizeCompress({ before: state.size, after: outBytes.length, pages: total, presetId: preset.id });
      var filename = C.buildCompressFilename(new Date());
      state.lastResult = { bytes: outBytes, filename: filename, summary: summary, after: outBytes.length, before: state.size };
      document.documentElement.dataset.compressStatus = summary.smaller ? 'done' : (summary.direction === 'larger' ? 'larger' : 'same');
      document.documentElement.dataset.compressAfter = String(outBytes.length);
      document.documentElement.dataset.compressPercent = String(summary.savings.percent);
      document.documentElement.dataset.compressPreset = preset.id;
      document.documentElement.dataset.compressPages = String(total);
      if (summary.smaller) {
        triggerDownload(new Blob([outBytes], { type: 'application/pdf' }), filename);
        showResult('ok', '✅ PDF를 압축했습니다 — ' + filename + ' (' + summary.savings.label + ')',
          summary.headline + ' ' + summary.detail);
        setStatus(els.progress, '저장 완료 — ' + filename + ' (' + summary.savings.text + ')');
      } else {
        if (els.downloadAgain) els.downloadAgain.hidden = false;
        showResult('warn', '⚠️ ' + summary.headline, summary.detail + ' — ' + C.largerAdvice(preset.id) +
          ' 그래도 필요하면 아래 "결과 PDF 내려받기" 버튼으로 내려받을 수 있습니다.');
        setStatus(els.progress, '압축 결과 — ' + summary.savings.text + ' (원본보다 커짐 · 자동 저장하지 않았습니다)', true);
      }
    } catch (err) {
      document.documentElement.dataset.compressStatus = 'error';
      var kind = friendlyPdfError(err);
      var msg = kind === 'password'
        ? '비밀번호가 걸린 PDF입니다. 먼저 PDF 비밀번호 풀기에서 잠금을 해제해 주세요.'
        : (err && err.message ? err.message : '알 수 없는 오류');
      showResult('error', '❌ PDF를 압축하지 못했습니다', msg);
      setStatus(els.progress, 'PDF 압축에 실패했습니다: ' + msg, true);
    } finally {
      if (doc) { try { await doc.destroy(); } catch (e) { /* ignore */ } }
      markBusy(false);
    }
  }

  function downloadAgain() {
    var last = state.lastResult;
    if (!last) return;
    triggerDownload(new Blob([last.bytes], { type: 'application/pdf' }), last.filename);
  }

  function wireDropzone() {
    var dz = els.dropzone;
    if (!dz) return;
    dz.addEventListener('click', function (e) {
      if (e.target === els.input) return;
      if (state.busy) return;
      els.input.click();
    });
    dz.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!state.busy) els.input.click();
      }
    });
    els.pick.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!state.busy) els.input.click();
    });
    els.input.addEventListener('click', function (e) { e.stopPropagation(); });
    els.input.addEventListener('change', function () {
      var files = Array.prototype.slice.call(els.input.files || []);
      els.input.value = '';
      if (files.length) {
        if (files.length > 1) showAlert(['한 번에 PDF 한 개씩 압축합니다. 첫 번째 파일만 열었습니다.']);
        selectFile(files[0]);
      }
    });
    ['dragenter', 'dragover'].forEach(function (evName) {
      dz.addEventListener(evName, function (e) {
        e.preventDefault();
        if (!state.busy) dz.classList.add('is-dragover');
      });
    });
    ['dragleave', 'dragend'].forEach(function (evName) {
      dz.addEventListener(evName, function () { dz.classList.remove('is-dragover'); });
    });
    dz.addEventListener('drop', function (e) {
      e.preventDefault();
      dz.classList.remove('is-dragover');
      if (state.busy) return;
      var files = e.dataTransfer ? Array.prototype.slice.call(e.dataTransfer.files || []) : [];
      if (files.length) selectFile(files[0]);
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  function clearSelected() {
    if (state.busy) return;
    showAlert([]);
    resetFile();
    markBusy(false);
  }

  function init() {
    /* 파일을 고르기 전에 미리 받아 두어 첫 압축이 빠르게 시작되게 함 */
    loadPdfJs().catch(function () { /* 선택 시점에 안내 메시지로 다시 알림 */ });
    wireDropzone();
    els.presetRadios.forEach(function (r) { r.addEventListener('change', updatePresetHint); });
    els.run.addEventListener('click', runCompress);
    if (els.clear) els.clear.addEventListener('click', clearSelected);
    if (els.downloadAgain) els.downloadAgain.addEventListener('click', downloadAgain);
    updatePresetHint();
    resetFile();
    markBusy(false);
    document.documentElement.dataset.compressReady = 'true';
  }

  window.PdfCompressApp = {
    getState: function () {
      return {
        name: state.name, size: state.size, pages: state.pages, presetId: getPresetId(),
        busy: state.busy, status: state.status, ready: !!state.file,
        after: state.lastResult ? state.lastResult.after : 0
      };
    },
    selectFile: selectFile,
    runCompress: runCompress
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
