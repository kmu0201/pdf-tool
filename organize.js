/*
 * modudot PDF 생성·편집기 — PDF 페이지 정리(삭제·순서 재배열) 화면 동작
 * ------------------------------------------------------------------
 *  · PDF 한 개를 골라 페이지 썸네일을 격자로 보여 줌(최대 200페이지 · 100MB)
 *  · ▲ 위로 · ▼ 아래로로 순서를 바꾸고, 삭제/되돌리기로 남길 페이지만 고름
 *  · PDF.js(로컬 번들)로 썸네일을 그리고, pdf-lib으로 고른 순서대로 페이지를 복사해 새 PDF로 저장
 *  · 결과 파일명: modudot-organized-날짜-시각.pdf
 *
 *  PDF와 결과 파일은 어떤 서버로도 전송되지 않습니다.
 */
(function () {
  'use strict';

  var C = window.PdfOrganizeCore;
  if (!C) return;

  var $ = function (id) { return document.getElementById(id); };
  var LIB_MISSING = 'PDF 처리 라이브러리를 불러오지 못했습니다. 페이지를 새로 고침한 뒤 다시 시도해 주세요.';
  var PDFJS_SRC = './vendor/pdf.min.mjs';
  var WORKER_SRC = './vendor/pdf.worker.min.mjs';
  var pdfjsLoading = null;

  var els = {
    dropzone: $('org-dropzone'), pick: $('org-pick'), input: $('org-input'), alert: $('org-alert'),
    empty: $('org-empty'), file: $('org-file'), fileName: $('org-file-name'), fileMeta: $('org-file-meta'),
    clear: $('org-clear'), grid: $('org-grid'), summary: $('org-summary'),
    run: $('org-run'), progress: $('org-progress'),
    result: $('org-result'), resultTitle: $('org-result-title'), resultText: $('org-result-text')
  };

  var state = {
    file: null, name: '', bytes: null, size: 0, pageCount: 0,
    pages: [], doc: null, thumbs: {}, thumbState: {}, busy: false, status: 'idle', lastFilename: ''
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

  function friendlyPdfError(err) {
    var name = err && err.name ? err.name : '';
    if (name === 'PasswordException') return 'password';
    if (name === 'InvalidPDFException') return 'invalid';
    return 'unknown';
  }

  function markBusy(flag) {
    state.busy = flag;
    document.documentElement.dataset.organizeBusy = flag ? 'true' : 'false';
    els.run.disabled = flag || !state.bytes || C.keptCount(state.pages) === 0;
    els.pick.disabled = flag;
    if (els.clear) els.clear.disabled = flag || !state.bytes;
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

  function resetAll() {
    if (state.doc) { try { state.doc.destroy(); } catch (e) { /* ignore */ } }
    state.file = null; state.name = ''; state.bytes = null; state.size = 0; state.pageCount = 0;
    state.pages = []; state.doc = null; state.thumbs = {}; state.thumbState = {};
    state.status = 'idle';
    els.grid.hidden = true;
    clearNode(els.grid);
    els.file.hidden = true;
    els.empty.hidden = false;
    els.summary.textContent = '';
    showAlert([]);
    hideResult();
    setStatus(els.progress, '');
    document.documentElement.dataset.organizeStatus = 'idle';
    document.documentElement.dataset.organizePages = '';
    document.documentElement.dataset.organizeKept = '';
    document.documentElement.dataset.organizeOrder = '';
    markBusy(false);
  }

  /* 썸네일 1장을 PDF.js로 그려 state.thumbs[i] 에 캔버스를 저장한다 */
  function ensureThumb(index) {
    if (state.thumbs[index] || state.thumbState[index] === 'working' || !state.doc) return;
    state.thumbState[index] = 'working';
    state.doc.getPage(index + 1).then(function (page) {
      var base = page.getViewport({ scale: 1 });
      var targetW = 180;
      var scale = Math.min(1.5, targetW / Math.max(1, base.width));
      var vp = page.getViewport({ scale: scale });
      var canvas = document.createElement('canvas');
      canvas.className = 'org-thumb';
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      canvas.setAttribute('aria-label', (index + 1) + '페이지 미리보기');
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return page.render({ canvasContext: ctx, viewport: vp }).promise.then(function () {
        state.thumbs[index] = canvas;
        state.thumbState[index] = 'done';
        page.cleanup();
        var card = els.grid.querySelector('[data-page="' + index + '"]');
        if (card) {
          var wrap = card.querySelector('.org-thumb-wrap');
          if (wrap) {
            var sk = wrap.querySelector('.org-thumb-skeleton');
            if (sk) wrap.removeChild(sk);
            if (canvas.parentNode !== wrap) wrap.appendChild(canvas);
          }
        }
      });
    }).catch(function () {
      state.thumbState[index] = 'failed';
      var card = els.grid.querySelector('[data-page="' + index + '"]');
      if (card) {
        var wrap = card.querySelector('.org-thumb-wrap');
        if (wrap) {
          var sk = wrap.querySelector('.org-thumb-skeleton');
          if (sk) sk.textContent = '미리보기 없음';
        }
      }
    });
  }

  function buildCard(item, pos, total) {
    var card = el('article', 'org-card' + (item.removed ? ' is-removed' : ''));
    card.setAttribute('data-page', String(item.index));

    var wrap = el('div', 'org-thumb-wrap');
    if (state.thumbs[item.index]) {
      wrap.appendChild(state.thumbs[item.index]);
    } else {
      wrap.appendChild(el('span', 'org-thumb-skeleton', state.thumbState[item.index] === 'failed' ? '미리보기 없음' : '불러오는 중…'));
    }
    wrap.appendChild(el('span', 'org-num', '원래 ' + (item.index + 1) + '페이지'));
    if (item.removed) wrap.appendChild(el('span', 'org-flag', '삭제됨'));
    card.appendChild(wrap);

    var bits = ['현재 ' + (pos + 1) + '번째'];
    card.appendChild(el('span', 'file-note', bits.join(' · ')));

    var row = el('div', 'order-row');
    var up = el('button', 'btn tiny order-btn move-up', '▲ 위로');
    up.type = 'button';
    up.disabled = state.busy || pos === 0;
    up.setAttribute('aria-label', (item.index + 1) + '페이지를 앞으로 이동');
    up.addEventListener('click', function () { move(item.index, -1); });
    var down = el('button', 'btn tiny order-btn move-down', '▼ 아래로');
    down.type = 'button';
    down.disabled = state.busy || pos === total - 1;
    down.setAttribute('aria-label', (item.index + 1) + '페이지를 뒤로 이동');
    down.addEventListener('click', function () { move(item.index, 1); });
    var toggle = el('button', 'btn tiny ' + (item.removed ? 'order-btn restore-page' : 'order-btn remove remove-page'), item.removed ? '되돌리기' : '삭제');
    toggle.type = 'button';
    toggle.disabled = state.busy;
    toggle.setAttribute('aria-label', (item.index + 1) + '페이지' + (item.removed ? ' 되돌리기' : ' 삭제'));
    toggle.addEventListener('click', function () { toggleRemoved(item.index); });
    row.appendChild(up);
    row.appendChild(down);
    row.appendChild(toggle);
    card.appendChild(row);
    return card;
  }

  function render() {
    if (!state.bytes) return;
    clearNode(els.grid);
    els.grid.hidden = false;
    state.pages.forEach(function (item, pos) {
      els.grid.appendChild(buildCard(item, pos, state.pages.length));
      ensureThumb(item.index);
    });
    var kept = C.keptCount(state.pages);
    var sum = C.summarize(state.pageCount, kept);
    els.summary.textContent = sum.text + ' — 결과 PDF에는 위 목록에 남은 페이지가 표시된 순서대로 들어갑니다.';
    document.documentElement.dataset.organizeKept = String(kept);
    document.documentElement.dataset.organizeOrder = C.keptSourceIndices(state.pages).join(',');
    els.run.disabled = state.busy || kept === 0;
    markBusy(state.busy);
  }

  function move(originalIndex, delta) {
    if (state.busy) return;
    var pos = -1;
    state.pages.forEach(function (p, i) { if (p.index === originalIndex) pos = i; });
    if (pos < 0) return;
    state.pages = C.movePage(state.pages, pos, delta);
    hideResult();
    render();
  }

  function toggleRemoved(originalIndex) {
    if (state.busy) return;
    var pos = -1;
    state.pages.forEach(function (p, i) { if (p.index === originalIndex) pos = i; });
    if (pos < 0) return;
    var wasRemoved = state.pages[pos].removed;
    state.pages = C.setRemoved(state.pages, pos, !wasRemoved);
    if (!wasRemoved && C.keptCount(state.pages) === 0) {
      state.pages = C.setRemoved(state.pages, pos, false);
      showAlert(['모든 페이지를 삭제할 수는 없습니다. 최소 1페이지는 남겨 주세요.']);
    } else {
      showAlert([]);
    }
    hideResult();
    render();
  }

  async function handleFile(file) {
    if (state.busy || !file) return;
    var v = C.validateOrganizeFile({ name: file.name, size: file.size, type: file.type });
    if (!v.ok) { showAlert([v.message]); return; }
    resetAll();
    var bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch (e) { showAlert(['파일을 읽지 못했습니다. 다시 시도해 주세요.']); return; }
    if (bytes.length < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) {
      showAlert(['PDF 파일의 서명(%PDF)이 없습니다. 올바른 PDF 파일인지 확인해 주세요. (' + file.name + ')']);
      return;
    }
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
        showAlert(['한 번에 정리할 수 있는 PDF는 최대 ' + C.MAX_PAGES + '페이지입니다. (이 파일은 ' + numPages + '페이지) PDF 정리·합치기의 나누기로 먼저 나눠 주세요.']);
        markBusy(false);
        return;
      }
      state.file = file; state.name = file.name; state.bytes = bytes; state.size = bytes.length;
      state.pageCount = numPages; state.pages = C.initialPages(numPages); state.doc = doc; state.status = 'ready';
      els.empty.hidden = true; els.file.hidden = false;
      els.fileName.textContent = file.name;
      els.fileMeta.textContent = formatSize(state.size) +
        ' · ' + numPages + '페이지 · 페이지를 삭제하거나 순서를 바꾼 뒤 정리한 PDF 만들기를 누르세요.';
      setStatus(els.progress, '');
      document.documentElement.dataset.organizeStatus = 'ready';
      document.documentElement.dataset.organizePages = String(numPages);
      markBusy(false);
      render();
    } catch (err) {
      if (doc) { try { await doc.destroy(); } catch (e2) { /* ignore */ } }
      state.doc = null;
      setStatus(els.progress, '');
      var kind = friendlyPdfError(err);
      if (kind === 'password') {
        showAlert(['비밀번호가 걸린 PDF입니다. 먼저 PDF 비밀번호 풀기에서 잠금을 해제한 뒤 페이지를 정리해 주세요.'], { href: './protect.html', text: 'PDF 비밀번호 풀기로 이동 →' });
      } else if (kind === 'invalid') {
        showAlert(['PDF 파일을 열지 못했습니다. 파일이 손상되었거나 PDF가 아닐 수 있습니다. (' + file.name + ')']);
      } else {
        showAlert(['PDF를 여는 중 문제가 생겼습니다: ' + (err && err.message ? err.message : '알 수 없는 오류')]);
      }
      markBusy(false);
    }
  }

  async function runOrganize() {
    if (state.busy || !state.bytes) return;
    if (!window.PDFLib || !window.PDFLib.PDFDocument) { showAlert([LIB_MISSING]); return; }
    var indices = C.keptSourceIndices(state.pages);
    if (!indices.length) { showAlert(['남길 페이지가 없습니다. 최소 1페이지는 남겨 주세요.']); return; }
    showAlert([]);
    hideResult();
    markBusy(true);
    document.documentElement.dataset.organizeStatus = 'working';
    setStatus(els.progress, '고른 페이지를 새 PDF로 복사하는 중…');
    try {
      var src = await window.PDFLib.PDFDocument.load(state.bytes.slice());
      var out = await window.PDFLib.PDFDocument.create();
      var copied = await out.copyPages(src, indices);
      copied.forEach(function (p) { out.addPage(p); });
      out.setTitle('PDF 페이지 정리');
      out.setCreator('modudot PDF 생성·편집기');
      out.setProducer('modudot');
      out.setCreationDate(new Date());
      var outBytes = await out.save({ useObjectStreams: true });
      var filename = C.buildOrganizeFilename(new Date());
      state.lastFilename = filename;
      state.status = 'done';
      triggerDownload(new Blob([outBytes], { type: 'application/pdf' }), filename);
      var sum = C.summarize(state.pageCount, indices.length);
      var detail = sum.text + ' · ' + formatSize(outBytes.length) + ' · 남긴 순서: ' + indices.map(function (n) { return (n + 1) + '페이지'; }).join(' → ');
      document.documentElement.dataset.organizeStatus = 'done';
      document.documentElement.dataset.organizeResultBytes = String(outBytes.length);
      document.documentElement.dataset.organizeResultPages = String(indices.length);
      document.documentElement.dataset.organizeFilename = filename;
      showResult(true, '✅ PDF 페이지를 정리했습니다 — ' + filename, detail, indices.length + '페이지 PDF를 정리했어요');
      setStatus(els.progress, '저장 완료 — ' + filename + ' (' + sum.text + ')');
    } catch (err) {
      document.documentElement.dataset.organizeStatus = 'error';
      var msg = err && err.message ? err.message : '알 수 없는 오류';
      showResult(false, '❌ PDF 페이지를 정리하지 못했습니다', msg);
      setStatus(els.progress, 'PDF 정리에 실패했습니다: ' + msg, true);
    } finally {
      markBusy(false);
      render();
    }
  }

  function formatSize(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return b + 'B';
    if (b < 1024 * 1024) return Math.round(b / 1024) + 'KB';
    return (b / (1024 * 1024)).toFixed(2) + 'MB';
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
      e.preventDefault();
      dz.classList.remove('is-dragover');
      var files = e.dataTransfer ? Array.prototype.slice.call(e.dataTransfer.files || []) : [];
      if (files.length) handleFile(files[0]);
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  if (els.clear) els.clear.addEventListener('click', function () { if (!state.busy) resetAll(); });
  if (els.run) els.run.addEventListener('click', runOrganize);
  wireDropzone();
  resetAll();

  window.PdfOrganizeApp = {
    getState: function () {
      return {
        status: state.status, pageCount: state.pageCount, kept: C.keptCount(state.pages),
        order: C.keptSourceIndices(state.pages), busy: state.busy, lastFilename: state.lastFilename,
        ready: !!state.bytes
      };
    }
  };
})();
