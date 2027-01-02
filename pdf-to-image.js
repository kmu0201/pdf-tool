/*
 * modudot PDF 생성·편집기 — PDF → JPG·PNG 변환 화면 동작
 * ------------------------------------------------------------------
 *  · PDF 한 개를 골라 페이지 수·크기·첫 페이지 미리보기 확인(비밀번호 PDF는 풀기 페이지로 안내)
 *  · 출력 형식 JPG(품질 60~95%) / PNG(무손실), 해상도 100·150·200 DPI, 전체 또는 지정 페이지
 *  · PDF.js(로컬 모듈 워커·isEvalSupported:false)로 각 페이지를 캔버스에 그려 toBlob으로 이미지 변환
 *  · 페이지별 미리보기·실제 용량·개별 다운로드 + 전체 ZIP(코어의 STORE ZIP 재사용)
 *
 *  PDF와 변환한 이미지는 어떤 서버로도 전송되지 않습니다.
 */
(function () {
  'use strict';

  var C = window.PdfToImageCore;
  var T = window.PdfToolCore;
  if (!C) return;

  var $ = function (id) { return document.getElementById(id); };
  var LIB_MISSING = 'PDF 처리 라이브러리를 불러오지 못했습니다. 인터넷 연결을 확인하고 페이지를 새로 고침한 뒤 다시 시도해 주세요.';
  /* PDF.js 4.x는 ESM(.mjs) 번들만 배포하므로 클래식 스크립트인 이 파일에서 동적 import()로 불러온다 */
  var PDFJS_SRC = './vendor/pdf.min.mjs';
  var WORKER_SRC = './vendor/pdf.worker.min.mjs';
  var pdfjsLoading = null;

  var els = {
    dropzone: $('image-dropzone'), pick: $('image-pick'), input: $('image-input'), alert: $('image-alert'),
    empty: $('image-empty'), file: $('image-file'), fileName: $('image-file-name'), fileMeta: $('image-file-meta'),
    thumb: $('image-thumb'), clear: $('image-clear'),
    formatRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="image-format"]')),
    formatHint: $('image-format-hint'),
    qualityGroup: $('image-quality-group'), quality: $('image-quality'), qualityValue: $('image-quality-value'),
    dpiRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="image-dpi"]')),
    dpiHint: $('image-dpi-hint'),
    rangeAll: $('image-range-all'), rangeCustom: $('image-range-custom'),
    rangeInput: $('image-range'), rangeChips: $('image-range-chips'), rangeHint: $('image-range-hint'),
    estimate: $('image-estimate'), run: $('image-run'), progress: $('image-progress'),
    result: $('image-result'), resultTitle: $('image-result-title'), resultText: $('image-result-text'),
    resultsPanel: $('image-results-panel'), resultsEmpty: $('image-results-empty'), results: $('image-results'),
    resultsSummary: $('image-results-summary'), zipBtn: $('image-zip-btn'), zipStatus: $('image-zip-status')
  };

  var state = {
    file: null, bytes: null, name: '', size: 0, pages: 0, pageDims: [],
    busy: false, status: 'idle', results: [], objectUrls: [], estimate: null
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

  function getFormat() {
    for (var i = 0; i < els.formatRadios.length; i++) {
      if (els.formatRadios[i].checked) return els.formatRadios[i].value;
    }
    return 'jpg';
  }

  function getDpiId() {
    for (var i = 0; i < els.dpiRadios.length; i++) {
      if (els.dpiRadios[i].checked) return els.dpiRadios[i].value;
    }
    return 'normal';
  }

  function getQuality() {
    return C.normalizeQuality(els.quality ? els.quality.value : C.QUALITY_DEFAULT);
  }

  function getRangeMode() {
    return els.rangeCustom && els.rangeCustom.checked ? 'custom' : 'all';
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

  /* 선택한 페이지(1부터 시작하는 페이지 번호 목록) — 전체 또는 지정 범위 */
  function selectedPages() {
    if (!state.file) return { ok: false, pages: [], indexes: [], message: '먼저 PDF 파일을 선택해 주세요.' };
    if (getRangeMode() === 'all') {
      var all = [];
      for (var i = 1; i <= state.pages; i++) all.push(i);
      return { ok: true, pages: all, indexes: all.map(function (n) { return n - 1; }) };
    }
    if (!T || typeof T.parsePageRanges !== 'function') {
      return { ok: false, pages: [], indexes: [], message: '페이지 범위 기능을 불러오지 못했습니다. 페이지를 새로 고침해 주세요.' };
    }
    var parsed = T.parsePageRanges(els.rangeInput ? els.rangeInput.value : '', state.pages);
    if (!parsed.ok) return { ok: false, pages: [], indexes: [], message: parsed.message };
    return {
      ok: true,
      pages: parsed.pages.map(function (idx) { return idx + 1; }),
      indexes: parsed.pages
    };
  }

  function markBusy(flag) {
    state.busy = flag;
    document.documentElement.dataset.imageBusy = flag ? 'true' : 'false';
    els.pick.disabled = flag;
    if (els.clear) els.clear.disabled = flag || !state.file;
    els.formatRadios.forEach(function (r) { r.disabled = flag; });
    els.dpiRadios.forEach(function (r) { r.disabled = flag; });
    if (els.quality) els.quality.disabled = flag || getFormat() !== 'jpg';
    if (els.rangeAll) els.rangeAll.disabled = flag;
    if (els.rangeCustom) els.rangeCustom.disabled = flag;
    if (els.rangeInput) els.rangeInput.disabled = flag || getRangeMode() !== 'custom';
    updateRunState();
  }

  function updateRunState() {
    var sel = state.file ? selectedPages() : { ok: false };
    els.run.disabled = state.busy || !state.file || !sel.ok;
    if (els.zipBtn) els.zipBtn.disabled = state.busy || state.results.length < 1;
    if (els.rangeInput) els.rangeInput.disabled = state.busy || getRangeMode() !== 'custom' || !state.file;
  }

  function hideResult() {
    els.result.hidden = true;
    els.result.classList.remove('is-warn', 'is-error');
  }

  function showResult(kind, title, text, shareSummary) {
    els.result.hidden = false;
    els.result.classList.toggle('is-warn', kind === 'warn');
    els.result.classList.toggle('is-error', kind === 'error');
    els.resultTitle.textContent = title;
    els.resultText.textContent = text;
    if (kind === 'ok' && shareSummary) els.result.setAttribute('data-share-summary', shareSummary);
    else els.result.removeAttribute('data-share-summary');
  }

  function revokeResults() {
    state.objectUrls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) { /* ignore */ } });
    state.objectUrls = [];
    state.results = [];
    if (els.results) clearNode(els.results);
    if (els.resultsSummary) els.resultsSummary.textContent = '';
    if (els.resultsEmpty) els.resultsEmpty.hidden = false;
    if (els.zipBtn) els.zipBtn.disabled = true;
    if (els.zipStatus) setStatus(els.zipStatus, '');
    document.documentElement.dataset.imageCount = '';
    document.documentElement.dataset.imageBytes = '';
    document.documentElement.dataset.imageZip = '';
  }

  function resetFile() {
    revokeResults();
    state.file = null; state.bytes = null; state.name = ''; state.size = 0;
    state.pages = 0; state.pageDims = []; state.status = 'idle'; state.estimate = null;
    if (els.file) els.file.hidden = true;
    if (els.empty) els.empty.hidden = false;
    if (els.thumb) { els.thumb.width = 0; els.thumb.height = 0; }
    document.documentElement.dataset.imageStatus = 'idle';
    document.documentElement.dataset.imagePages = '';
    document.documentElement.dataset.imageEstimate = '';
    document.documentElement.dataset.imageFormat = '';
    document.documentElement.dataset.imageDpi = '';
    document.documentElement.dataset.imageQuality = '';
    document.documentElement.dataset.imageAutoSaved = '';
    hideResult();
    setStatus(els.progress, '');
    updateRangeUI();
  }

  /* 형식·해상도·품질·범위에 맞춰 안내와 예상 용량을 갱신 */
  function updateOptionUI() {
    var fmt = C.formatById(getFormat());
    var dpiId = getDpiId();
    var preset = C.dpiById(dpiId);
    var q = getQuality();
    if (els.formatHint) els.formatHint.textContent = fmt.hint;
    if (els.qualityGroup) els.qualityGroup.hidden = fmt.id !== 'jpg';
    if (els.qualityValue) els.qualityValue.textContent = q + '%';
    if (els.dpiHint) els.dpiHint.textContent = preset.hint;
    if (els.quality) els.quality.disabled = state.busy || fmt.id !== 'jpg';
    els.run.textContent = fmt.id === 'png' ? 'PNG로 변환하기' : 'JPG로 변환하기';
    updateEstimate();
  }

  function updateRangeUI() {
    var mode = getRangeMode();
    if (els.rangeInput) {
      if (els.rangeInput.parentElement) els.rangeInput.parentElement.hidden = mode !== 'custom';
      else els.rangeInput.hidden = mode !== 'custom';
    }
    if (els.rangeChips) clearNode(els.rangeChips);
    if (els.rangeHint) els.rangeHint.classList.remove('is-error');

    if (!state.file) {
      if (els.rangeHint) els.rangeHint.textContent = 'PDF를 고르면 전체·일부 페이지만 고를 수 있습니다.';
      updateEstimate();
      updateRunState();
      return;
    }
    if (mode === 'all') {
      if (els.rangeHint) els.rangeHint.textContent = '전체 ' + state.pages + '페이지를 변환합니다. 일부는 "지정 페이지" 선택.';
      updateEstimate();
      updateRunState();
      return;
    }
    var sel = selectedPages();
    if (!sel.ok) {
      if (els.rangeHint) {
        els.rangeHint.textContent = sel.message;
        els.rangeHint.classList.add('is-error');
      }
      updateEstimate();
      updateRunState();
      return;
    }
    if (els.rangeHint) els.rangeHint.textContent = '선택한 ' + sel.pages.length + '페이지를 변환합니다 (' + sel.pages.join(', ') + '페이지).';
    if (els.rangeChips) {
      var limit = 30;
      sel.pages.slice(0, limit).forEach(function (n) {
        els.rangeChips.appendChild(el('span', 'page-chip', n + '페이지'));
      });
      if (sel.pages.length > limit) els.rangeChips.appendChild(el('span', 'page-chip is-more', '+' + (sel.pages.length - limit)));
    }
    updateEstimate();
    updateRunState();
  }

  function updateEstimate() {
    var fmt = getFormat();
    var dpiId = getDpiId();
    var q = getQuality();
    document.documentElement.dataset.imageFormat = fmt;
    document.documentElement.dataset.imageDpi = String(C.dpiById(dpiId).dpi);
    document.documentElement.dataset.imageQuality = String(q);
    if (!els.estimate) return null;
    els.estimate.classList.remove('is-error');
    if (!state.file) {
      state.estimate = null;
      els.estimate.textContent = 'PDF를 고르면 변환할 페이지 수와 예상 파일 용량을 보여 줍니다.';
      document.documentElement.dataset.imageEstimate = '';
      return null;
    }
    var sel = selectedPages();
    if (!sel.ok) {
      state.estimate = null;
      els.estimate.textContent = '페이지 범위를 확인해 주세요. 예: 1-3, 5';
      els.estimate.classList.add('is-error');
      document.documentElement.dataset.imageEstimate = '';
      return null;
    }
    var dims = sel.indexes.map(function (idx) { return state.pageDims[idx] || { width: 0, height: 0 }; });
    var est = C.estimatePages(dims, fmt, dpiId, q);
    state.estimate = { count: est.count, total: est.total, perPage: est.perPage, formatId: fmt, dpiId: dpiId, quality: q };
    els.estimate.textContent = C.estimateText({ count: est.count, total: est.total, formatId: fmt, dpiId: dpiId, quality: q });
    document.documentElement.dataset.imageEstimate = String(est.total);
    return state.estimate;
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
        showAlert(['비밀번호가 걸린 PDF입니다. 먼저 PDF 비밀번호 풀기에서 잠금을 해제한 뒤 변환해 주세요.'], { href: './protect.html', text: 'PDF 비밀번호 풀기로 이동 →' });
      } else if (kind === 'invalid') {
        showAlert(['PDF 파일을 열지 못했습니다. 파일이 손상되었거나 PDF가 아닐 수 있습니다. (' + file.name + ')']);
      } else {
        showAlert(['PDF를 여는 중 문제가 생겼습니다: ' + (err && err.message ? err.message : '알 수 없는 오류')]);
      }
      markBusy(false);
      return;
    }
    try {
      var numPages = doc.numPages;
      if (numPages > C.MAX_PAGES) {
        await doc.destroy();
        setStatus(els.progress, '');
        showAlert(['한 번에 변환할 수 있는 PDF는 최대 ' + C.MAX_PAGES + '페이지입니다. (이 파일은 ' + numPages + '페이지) ' +
          'PDF 정리·합치기에서 나눈 뒤 변환하거나, 페이지 범위를 나눠 여러 번 변환해 주세요.'], { href: './index.html', text: 'PDF 나누기 도구로 이동 →' });
        return;
      }
      var dims = [];
      var firstBase = null;
      for (var i = 1; i <= numPages; i++) {
        var pg = await doc.getPage(i);
        var vp = pg.getViewport({ scale: 1 });
        dims.push({ width: vp.width, height: vp.height });
        if (i === 1) firstBase = { width: vp.width, height: vp.height };
        if (i === 1) { try { await drawThumb(pg); } catch (e2) { /* 미리보기 실패는 무시 */ } }
        pg.cleanup();
      }
      state.file = file;
      state.bytes = bytes;
      state.name = file.name;
      state.size = bytes.length;
      state.pages = numPages;
      state.pageDims = dims;
      state.status = 'ready';
      els.empty.hidden = true;
      els.file.hidden = false;
      els.fileName.textContent = file.name;
      els.fileMeta.textContent = C.formatSize(state.size) + ' · ' + numPages + '페이지 · 첫 페이지 ' +
        Math.round(firstBase.width) + '×' + Math.round(firstBase.height) + ' pt';
      document.documentElement.dataset.imageStatus = 'ready';
      document.documentElement.dataset.imagePages = String(numPages);
      setStatus(els.progress, '');
      await doc.destroy();
      updateRangeUI();
      updateOptionUI();
      markBusy(false);
    } catch (err2) {
      try { await doc.destroy(); } catch (e3) { /* ignore */ }
      resetFile();
      showAlert(['PDF 정보를 읽는 중 문제가 생겼습니다: ' + (err2 && err2.message ? err2.message : '알 수 없는 오류')]);
      markBusy(false);
    }
  }

  async function encodePage(page, format, dpi, quality) {
    var base = page.getViewport({ scale: 1 });
    var px = C.computePixelSize(base.width, base.height, dpi);
    var vp = page.getViewport({ scale: px.scale });
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    try {
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      var blob = await new Promise(function (resolve) {
        if (format.id === 'jpg') canvas.toBlob(resolve, format.mime, quality / 100);
        else canvas.toBlob(resolve, format.mime);
      });
      if (!blob) throw new Error('이미지로 변환하지 못했습니다.');
      var buf = await blob.arrayBuffer();
      return { bytes: new Uint8Array(buf), blob: blob, width: canvas.width, height: canvas.height, capped: px.capped };
    } finally {
      canvas.width = 0; canvas.height = 0;
    }
  }

  function addResultCard(r) {
    if (!els.results) return;
    var card = el('article', 'image-card');
    card.dataset.page = String(r.page);
    card.dataset.filename = r.filename;
    card.dataset.bytes = String(r.bytes.length);
    var img = document.createElement('img');
    img.className = 'image-card-thumb';
    img.src = r.url;
    img.alt = r.page + '페이지 ' + r.formatLabel + ' 미리보기';
    img.loading = 'lazy';
    var body = el('div', 'image-card-body');
    body.appendChild(el('strong', 'image-card-title', r.page + '페이지'));
    body.appendChild(el('span', 'image-card-meta', r.width + '×' + r.height + 'px · ' + C.formatSize(r.bytes.length) + (r.capped ? ' · 최대 픽셀에 맞춰 축소' : '')));
    body.appendChild(el('span', 'image-card-name', r.filename));
    var btn = el('button', 'btn ghost image-card-download', '내려받기');
    btn.type = 'button';
    btn.setAttribute('aria-label', r.filename + ' 내려받기');
    btn.addEventListener('click', function () {
      triggerDownload(new Blob([r.bytes], { type: r.mime }), r.filename);
      document.documentElement.dataset.imageLastDownload = r.filename;
      setStatus(els.progress, '저장 완료 — ' + r.filename + ' (' + C.formatSize(r.bytes.length) + ')');
    });
    card.appendChild(img);
    card.appendChild(body);
    card.appendChild(btn);
    els.results.appendChild(card);
  }

  async function runConvert() {
    if (state.busy || !state.file || !state.bytes) return;
    if (!T || typeof T.createZipBlob !== 'function') {
      showResult('error', '❌ 파일 도구를 불러오지 못했습니다', LIB_MISSING);
      return;
    }
    var sel = selectedPages();
    if (!sel.ok) {
      if (els.rangeHint) { els.rangeHint.textContent = sel.message; els.rangeHint.classList.add('is-error'); }
      return;
    }
    var format = C.formatById(getFormat());
    var preset = C.dpiById(getDpiId());
    var quality = getQuality();
    var estimate = state.estimate;
    hideResult();
    showAlert([]);
    revokeResults();
    markBusy(true);
    document.documentElement.dataset.imageStatus = 'working';
    document.documentElement.dataset.imageFormat = format.id;
    document.documentElement.dataset.imageDpi = String(preset.dpi);
    document.documentElement.dataset.imageQuality = String(quality);
    var doc = null;
    try {
      setStatus(els.progress, 'PDF 준비 중…');
      doc = await openPdf(state.bytes.slice());
      var total = sel.pages.length;
      var totalBytes = 0;
      for (var k = 0; k < total; k++) {
        var pageNo = sel.pages[k];
        setStatus(els.progress, format.label + ' 변환 중… ' + (k + 1) + ' / ' + total + ' (' + pageNo + '페이지 · ' + preset.short + ')');
        var page = await doc.getPage(pageNo);
        var enc = await encodePage(page, format, preset.dpi, quality);
        page.cleanup();
        var filename = C.buildPageFilename(state.name, pageNo, format.id);
        var url = URL.createObjectURL(enc.blob);
        var r = {
          page: pageNo, bytes: enc.bytes, blob: enc.blob, width: enc.width, height: enc.height,
          mime: format.mime, filename: filename, formatLabel: format.label, url: url, capped: enc.capped
        };
        state.results.push(r);
        state.objectUrls.push(url);
        totalBytes += enc.bytes.length;
        addResultCard(r);
        /* 화면이 멈추지 않도록 한 프레임 양보 */
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
      }
      var summary = C.summarizeResult({
        count: total, totalBytes: totalBytes, formatId: format.id, dpiId: preset.id, quality: quality,
        estimateTotal: estimate ? estimate.total : 0
      });
      state.status = 'done';
      document.documentElement.dataset.imageStatus = 'done';
      document.documentElement.dataset.imageCount = String(total);
      document.documentElement.dataset.imageBytes = String(totalBytes);
      if (els.resultsEmpty) els.resultsEmpty.hidden = true;
      if (els.resultsSummary) els.resultsSummary.textContent = total + '페이지 · ' + C.formatSize(totalBytes) + ' · ' + summary.detail;
      if (els.zipBtn) els.zipBtn.disabled = false;
      var shareSummary = total + '페이지를 ' + String(format.id).toUpperCase() + ' 이미지로 변환했어요';
      if (total === 1) {
        triggerDownload(new Blob([state.results[0].bytes], { type: state.results[0].mime }), state.results[0].filename);
        document.documentElement.dataset.imageAutoSaved = state.results[0].filename;
        showResult('ok', '✅ ' + summary.headline, summary.detail + ' — 1페이지짜리라 방금 자동으로 저장했습니다. 아래 결과 카드의 "내려받기"로 다시 받을 수도 있습니다.', shareSummary);
        setStatus(els.progress, '저장 완료 — ' + state.results[0].filename + ' (' + C.formatSize(totalBytes) + ')');
      } else {
        showResult('ok', '✅ ' + summary.headline, summary.detail + ' — 아래 결과 카드에서 페이지별로 내려받거나 "전체 ZIP 다운로드"로 한 번에 받으세요.', shareSummary);
        setStatus(els.progress, '변환 완료 — ' + total + '페이지 · ' + C.formatSize(totalBytes));
      }
    } catch (err) {
      document.documentElement.dataset.imageStatus = 'error';
      state.status = 'error';
      var kind = friendlyPdfError(err);
      var msg = kind === 'password'
        ? '비밀번호가 걸린 PDF입니다. 먼저 PDF 비밀번호 풀기에서 잠금을 해제해 주세요.'
        : (err && err.message ? err.message : '알 수 없는 오류');
      showResult('error', '❌ 이미지로 변환하지 못했습니다', msg);
      setStatus(els.progress, '변환에 실패했습니다: ' + msg, true);
    } finally {
      if (doc) { try { await doc.destroy(); } catch (e) { /* ignore */ } }
      markBusy(false);
    }
  }

  function downloadZip() {
    if (state.busy || !state.results.length) return;
    if (!T || typeof T.createZipBlob !== 'function') {
      setStatus(els.zipStatus, '❌ ZIP 도구를 불러오지 못했습니다. 페이지를 새로 고침해 주세요.', true);
      return;
    }
    try {
      var entries = state.results.map(function (r) { return { name: r.filename, bytes: r.bytes }; });
      var zipBlob = T.createZipBlob(entries, { date: new Date() });
      var zipName = C.buildZipFilename(new Date());
      triggerDownload(zipBlob, zipName);
      document.documentElement.dataset.imageZip = zipName;
      setStatus(els.zipStatus, '✅ ZIP 파일(' + entries.length + '개 · ' + C.formatSize(zipBlob.size) + ') 저장을 시작했습니다 → ' + zipName);
    } catch (err) {
      setStatus(els.zipStatus, 'ZIP 파일을 만들지 못했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'), true);
    }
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
        if (files.length > 1) showAlert(['한 번에 PDF 한 개씩 변환합니다. 첫 번째 파일만 열었습니다.']);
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
    loadPdfJs().catch(function () { /* 선택 시점에 안내 메시지로 다시 알림 */ });
    wireDropzone();
    els.formatRadios.forEach(function (r) { r.addEventListener('change', updateOptionUI); });
    els.dpiRadios.forEach(function (r) { r.addEventListener('change', updateOptionUI); });
    if (els.quality) {
      els.quality.addEventListener('input', updateOptionUI);
      els.quality.addEventListener('change', updateOptionUI);
    }
    if (els.rangeAll) els.rangeAll.addEventListener('change', updateRangeUI);
    if (els.rangeCustom) els.rangeCustom.addEventListener('change', updateRangeUI);
    if (els.rangeInput) els.rangeInput.addEventListener('input', updateRangeUI);
    els.run.addEventListener('click', runConvert);
    if (els.clear) els.clear.addEventListener('click', clearSelected);
    if (els.zipBtn) els.zipBtn.addEventListener('click', downloadZip);
    resetFile();
    updateOptionUI();
    markBusy(false);
    document.documentElement.dataset.imageReady = 'true';
  }

  window.PdfToImageApp = {
    getState: function () {
      var sel = state.file ? selectedPages() : { ok: false, pages: [] };
      var totalBytes = state.results.reduce(function (sum, r) { return sum + r.bytes.length; }, 0);
      return {
        name: state.name, size: state.size, pages: state.pages,
        format: getFormat(), dpiId: getDpiId(), dpi: C.dpiById(getDpiId()).dpi, quality: getQuality(),
        rangeMode: getRangeMode(), rangeText: els.rangeInput ? els.rangeInput.value : '',
        selectedPages: sel.ok ? sel.pages : [], selectionOk: !!sel.ok,
        busy: state.busy, status: state.status, ready: !!state.file,
        count: state.results.length, totalBytes: totalBytes,
        estimateTotal: state.estimate ? state.estimate.total : 0,
        results: state.results.map(function (r) { return { page: r.page, filename: r.filename, bytes: r.bytes.length, width: r.width, height: r.height }; }),
        zipName: document.documentElement.dataset.imageZip || '',
        autoSaved: document.documentElement.dataset.imageAutoSaved || ''
      };
    },
    selectFile: selectFile,
    runConvert: runConvert,
    downloadZip: downloadZip
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
