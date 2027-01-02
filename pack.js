/*
 * modudot PDF 생성·편집기 — 관공서·은행 제출 서류 원스톱 패키징 화면 동작
 * ------------------------------------------------------------------
 *  · PDF·JPG·PNG·WebP 여러 개를 한 번에 올려 순서를 정렬(▲▼·삭제)
 *  · 기관 제출 용량 제한(무제한 / 2MB / 5MB / 10MB)을 고르면
 *      ① 원본 품질 그대로 합쳐 보고(제한 없음·여유 있을 때)
 *      ② 제한을 넘으면 페이지를 다시 그려 해상도·JPEG 품질을 단계적으로 낮춰 자동으로 맞춤
 *  · 제출용 파일명을 입력(사용할 수 없는 문자는 자동 정리)하고 통합 PDF 하나로 내려받음
 *  · 결과 파일: <입력한 이름>.pdf (비우면 제출서류-날짜.pdf)
 *
 *  파일은 어떤 서버로도 전송되지 않고 이 브라우저 안에서만 처리됩니다.
 */
(function () {
  'use strict';

  var C = window.PdfPackCore;
  if (!C) return;

  var $ = function (id) { return document.getElementById(id); };
  var LIB_MISSING = 'PDF 처리 라이브러리를 불러오지 못했습니다. 페이지를 새로 고침한 뒤 다시 시도해 주세요.';
  var PDFJS_SRC = './vendor/pdf.min.mjs';
  var WORKER_SRC = './vendor/pdf.worker.min.mjs';
  var pdfjsLoading = null;
  var nextId = 1;

  var els = {
    dropzone: $('pack-dropzone'), pick: $('pack-pick'), input: $('pack-input'), alert: $('pack-alert'),
    limitRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="pack-limit"]')),
    limitHint: $('pack-limit-hint'),
    name: $('pack-name'), nameHint: $('pack-name-hint'), namePreview: $('pack-name-preview'),
    estimate: $('pack-estimate'), run: $('pack-run'), clear: $('pack-clear'),
    empty: $('pack-empty'), list: $('pack-list'), summary: $('pack-summary'),
    progress: $('pack-progress'), result: $('pack-result'), resultTitle: $('pack-result-title'), resultText: $('pack-result-text')
  };

  var state = {
    items: [], busy: false, status: 'idle', lastResult: null, lastFilename: ''
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function showAlert(messages) {
    clearNode(els.alert);
    if (!messages || !messages.length) { els.alert.hidden = true; return; }
    messages.forEach(function (m) { els.alert.appendChild(el('p', 'alert-line', m)); });
    els.alert.hidden = false;
  }

  function setStatus(node, text, isError) {
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('is-error', !!isError);
    node.hidden = !text;
  }

  function formatSize(b) { return C.formatSize(b); }

  function triggerDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 20000);
  }

  function radioValue(radios, fallback) {
    for (var i = 0; i < radios.length; i++) if (radios[i].checked) return radios[i].value;
    return fallback;
  }

  function totalPages() {
    var n = 0;
    for (var i = 0; i < state.items.length; i++) n += state.items[i].pages;
    return n;
  }

  function totalBytes() {
    var n = 0;
    for (var i = 0; i < state.items.length; i++) n += state.items[i].size;
    return n;
  }

  function limitInfo() { return C.limitById(radioValue(els.limitRadios, 'none')); }

  function hideResult() {
    els.result.hidden = true;
    els.result.classList.remove('is-fail');
    state.lastResult = null;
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

  function updateLimitHint() {
    if (!els.limitHint) return;
    var lim = limitInfo();
    els.limitHint.textContent = lim.hint;
    document.documentElement.dataset.packLimit = lim.id;
  }

  function updateNamePreview() {
    var raw = els.name ? els.name.value : '';
    var clean = C.packNameOrDefault(raw, new Date());
    if (els.namePreview) els.namePreview.textContent = '저장 파일명: ' + clean + '.pdf';
    if (els.nameHint) {
      var hasBad = /[\\/:*?"<>|]/.test(raw);
      if (hasBad) els.nameHint.textContent = '사용할 수 없는 문자(\\ / : * ? " < > |)는 자동으로 지웁니다 → “' + clean + '”';
      else if (String(raw).trim().length > 80) els.nameHint.textContent = '파일명은 80자까지만 저장합니다 → “' + clean + '”';
      else els.nameHint.textContent = '비우면 “제출서류-날짜.pdf”로 저장합니다. 확장자 .pdf는 자동으로 붙습니다.';
      els.nameHint.classList.remove('is-error');
    }
    document.documentElement.dataset.packName = clean;
  }

  function updateSummary() {
    var count = state.items.length;
    var pages = totalPages();
    if (els.empty) els.empty.hidden = count > 0;
    if (els.list) els.list.hidden = count === 0;
    if (els.clear) els.clear.disabled = state.busy || count === 0;
    if (els.run) els.run.disabled = state.busy || count === 0;
    if (els.summary) {
      els.summary.textContent = count
        ? count + '개 파일 · ' + pages + '페이지 · 원본 ' + formatSize(totalBytes())
        : '아직 추가한 파일이 없습니다. PDF와 JPG·PNG를 한 번에 올려 한 개의 제출용 PDF로 묶으세요.';
    }
    if (els.estimate) {
      var lim = limitInfo();
      if (!count) {
        els.estimate.textContent = '파일을 추가하면 예상 결과를 보여 줍니다.';
        els.estimate.classList.remove('is-error');
      } else if (lim.bytes > 0) {
        els.estimate.textContent = '『제출용 PDF 만들기』를 누르면 ' + lim.label + '에 맞춰 필요할 때만 자동으로 압축해 합칩니다.';
        els.estimate.classList.remove('is-error');
      } else {
        els.estimate.textContent = '제한 없음 — 원본 품질 그대로 합칩니다.';
        els.estimate.classList.remove('is-error');
      }
    }
    document.documentElement.dataset.packItems = String(count);
    document.documentElement.dataset.packPages = String(pages);
    document.documentElement.dataset.packStatus = state.status;
  }

  function markBusy(flag) {
    state.busy = flag;
    document.documentElement.dataset.packBusy = flag ? 'true' : 'false';
    if (els.pick) els.pick.disabled = flag;
    for (var i = 0; i < els.limitRadios.length; i++) els.limitRadios[i].disabled = flag;
    if (els.name) els.name.disabled = flag;
    updateSummary();
  }

  function itemMetaText(it) {
    var kind = it.kind === 'pdf' ? 'PDF' : C.imageMimeLabel(it.mime);
    return kind + ' · ' + it.pages + '페이지 · ' + formatSize(it.size);
  }

  function render() {
    if (!els.list) return;
    clearNode(els.list);
    state.items.forEach(function (it, idx) {
      var li = el('li', 'pack-item' + (state.busy ? ' is-busy' : ''));
      li.setAttribute('data-item', String(it.id));
      li.setAttribute('data-kind', it.kind);
      li.setAttribute('data-pages', String(it.pages));
      var badge = el('span', 'pack-item-index ' + (it.kind === 'pdf' ? 'is-pdf' : 'is-image'), String(idx + 1));
      badge.setAttribute('aria-hidden', 'true');
      li.appendChild(badge);

      var main = el('div', 'pack-item-main');
      main.appendChild(el('strong', 'pack-item-name', it.name));
      var badges = el('div', 'badges');
      badges.appendChild(el('span', 'badge ' + (it.kind === 'pdf' ? 'info' : 'ok'), itemMetaText(it)));
      main.appendChild(badges);

      var row = el('div', 'order-row');
      var up = el('button', 'btn tiny order-btn move-up', '▲ 위로');
      up.type = 'button'; up.disabled = state.busy || idx === 0;
      up.setAttribute('aria-label', it.name + ' 위로 이동');
      up.addEventListener('click', function () { moveItem(it.id, -1); });
      var down = el('button', 'btn tiny order-btn move-down', '▼ 아래로');
      down.type = 'button'; down.disabled = state.busy || idx === state.items.length - 1;
      down.setAttribute('aria-label', it.name + ' 아래로 이동');
      down.addEventListener('click', function () { moveItem(it.id, 1); });
      var del = el('button', 'btn tiny order-btn remove remove-item', '삭제');
      del.type = 'button'; del.disabled = state.busy;
      del.setAttribute('aria-label', it.name + ' 목록에서 빼기');
      del.addEventListener('click', function () { removeItem(it.id); });
      row.appendChild(up); row.appendChild(down); row.appendChild(del);
      main.appendChild(row);

      li.appendChild(main);
      els.list.appendChild(li);
    });
  }

  function moveItem(id, delta) {
    if (state.busy) return;
    var idx = -1;
    state.items.forEach(function (it, i) { if (it.id === id) idx = i; });
    var to = idx + delta;
    if (idx < 0 || to < 0 || to >= state.items.length) return;
    var t = state.items[idx];
    state.items[idx] = state.items[to];
    state.items[to] = t;
    hideResult();
    state.status = 'idle';
    render();
    updateSummary();
  }

  function removeItem(id) {
    if (state.busy) return;
    var idx = -1;
    state.items.forEach(function (it, i) { if (it.id === id) idx = i; });
    if (idx < 0) return;
    var it = state.items[idx];
    if (it.bitmap && it.bitmap.close) { try { it.bitmap.close(); } catch (e) { /* ignore */ } }
    state.items.splice(idx, 1);
    hideResult();
    state.status = 'idle';
    render();
    updateSummary();
  }

  function resetAll() {
    state.items.forEach(function (it) { if (it.bitmap && it.bitmap.close) { try { it.bitmap.close(); } catch (e) { /* ignore */ } } });
    state.items = [];
    state.status = 'idle';
    showAlert([]);
    hideResult();
    setStatus(els.progress, '');
    render();
    updateSummary();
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

  async function addFiles(fileList) {
    if (state.busy) return;
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var alerts = [];
    hideResult();
    state.status = 'idle';
    for (var i = 0; i < files.length; i++) {
      var file = files[i];
      if (state.items.length >= C.MAX_FILES) { alerts.push('한 번에 최대 ' + C.MAX_FILES + '개 파일까지 추가할 수 있습니다. (“' + file.name + '”부터 제외)'); break; }
      var v = C.validatePackFile({ name: file.name, size: file.size, type: file.type });
      if (!v.ok) { alerts.push('“' + file.name + '”: ' + v.message); continue; }
      var bytes;
      try { bytes = new Uint8Array(await file.arrayBuffer()); } catch (e) { alerts.push('“' + file.name + '”: 파일을 읽지 못했습니다.'); continue; }
      var pages = 0;
      var bitmap = null;
      if (v.kind === 'pdf') {
        if (bytes.length < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) {
          alerts.push('“' + file.name + '”: PDF 파일의 서명(%PDF)이 없습니다. 올바른 PDF인지 확인해 주세요.');
          continue;
        }
        try {
          var pdf = await window.PDFLib.PDFDocument.load(bytes.slice());
          pages = pdf.getPageCount();
          if (pages > C.MAX_PAGES) { alerts.push('“' + file.name + '”: ' + pages + '페이지 — 한 번에 최대 ' + C.MAX_PAGES + '페이지까지 묶을 수 있습니다.'); continue; }
        } catch (err) {
          var en = err && err.name ? err.name : '';
          if (/Encrypt/i.test(en) || /encrypt/i.test(err && err.message ? err.message : '')) {
            alerts.push('“' + file.name + '”: 비밀번호가 걸린 PDF입니다. 먼저 PDF 비밀번호 풀기에서 잠금을 해제한 뒤 다시 추가해 주세요. (./protect.html)');
          } else {
            alerts.push('“' + file.name + '”: PDF를 열지 못했습니다. 파일이 손상되었을 수 있습니다.');
          }
          continue;
        }
      } else {
        try {
          var blob = new Blob([bytes], { type: v.mime });
          bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
          pages = 1;
        } catch (e) {
          alerts.push('“' + file.name + '”: 이미지를 열지 못했습니다. JPG·PNG로 저장한 뒤 다시 시도해 주세요.');
          continue;
        }
      }
      if (totalPages() + pages > C.MAX_PAGES) {
        if (bitmap && bitmap.close) bitmap.close();
        alerts.push('“' + file.name + '”: 합친 결과가 ' + C.MAX_PAGES + '페이지를 넘습니다. (현재 ' + totalPages() + '페이지 + ' + pages + '페이지)');
        continue;
      }
      state.items.push({
        id: nextId++, file: file, name: file.name, kind: v.kind, mime: v.mime,
        size: file.size, bytes: bytes, pages: pages, bitmap: bitmap
      });
    }
    showAlert(alerts);
    render();
    updateSummary();
  }

  /* 이미지 1장을 긴 변 maxSide 이하로 줄여 흰 배경 JPEG 캔버스로 그린다 */
  function drawImageCanvas(bitmap, maxSide) {
    var w = bitmap.width;
    var h = bitmap.height;
    var scale = Math.min(1, maxSide / Math.max(w, h));
    var cw = Math.max(1, Math.round(w * scale));
    var ch = Math.max(1, Math.round(h * scale));
    var canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(bitmap, 0, 0, cw, ch);
    return canvas;
  }

  function canvasToJpegBlob(canvas, quality) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(new Error('이미지를 JPEG로 바꾸지 못했습니다.'));
        }, 'image/jpeg', quality);
      } else {
        reject(new Error('이 브라우저에서는 이미지를 변환할 수 없습니다.'));
      }
    });
  }

  /* 1단계: 원본 품질 그대로 합치기 (PDF는 페이지 복사, 이미지는 A4에 JPEG로 얹기) */
  async function assembleOriginal(items) {
    var PDFLib = window.PDFLib;
    var out = await PDFLib.PDFDocument.create();
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.kind === 'pdf') {
        var src = await PDFLib.PDFDocument.load(it.bytes.slice());
        var copied = await out.copyPages(src, src.getPageIndices());
        copied.forEach(function (p) { out.addPage(p); });
      } else {
        var canvas = drawImageCanvas(it.bitmap, 2400);
        var blob = await canvasToJpegBlob(canvas, 0.90);
        var jpg = new Uint8Array(await blob.arrayBuffer());
        var cw = canvas.width, ch = canvas.height;
        canvas.width = 0; canvas.height = 0;
        var img = await out.embedJpg(jpg);
        var place = C.computePagePlacement(cw, ch);
        var page = out.addPage([place.pageWidth, place.pageHeight]);
        page.drawImage(img, { x: place.x, y: place.y, width: place.width, height: place.height });
      }
    }
    out.setTitle('제출 서류');
    out.setCreator('modudot PDF 생성·편집기');
    out.setProducer('modudot');
    out.setCreationDate(new Date());
    return await out.save({ useObjectStreams: true });
  }

  /* 2단계: 합친 PDF의 모든 페이지를 정해진 해상도·품질로 다시 그려 JPEG PDF로 만든다 */
  async function rasterizePdf(pdfBytes, setting, onProgress) {
    var PDFLib = window.PDFLib;
    var pdfjs = await ensurePdfJs();
    var doc = await pdfjs.getDocument({ data: pdfBytes.slice(), isEvalSupported: false }).promise;
    try {
      var total = doc.numPages;
      var out = await PDFLib.PDFDocument.create();
      for (var i = 1; i <= total; i++) {
        if (onProgress) onProgress(i, total);
        var page = await doc.getPage(i);
        var base = page.getViewport({ scale: 1 });
        var scale = setting.maxSide / Math.max(base.width, base.height);
        var vp = page.getViewport({ scale: scale });
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        page.cleanup();
        var blob = await canvasToJpegBlob(canvas, setting.quality);
        var jpg = new Uint8Array(await blob.arrayBuffer());
        canvas.width = 0; canvas.height = 0;
        var img = await out.embedJpg(jpg);
        var pw = Math.round(base.width * 100) / 100;
        var ph = Math.round(base.height * 100) / 100;
        var outPage = out.addPage([pw, ph]);
        outPage.drawImage(img, { x: 0, y: 0, width: pw, height: ph });
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
      }
      out.setTitle('제출 서류');
      out.setCreator('modudot PDF 생성·편집기');
      out.setProducer('modudot');
      out.setCreationDate(new Date());
      return await out.save({ useObjectStreams: true });
    } finally {
      try { await doc.destroy(); } catch (e) { /* ignore */ }
    }
  }

  async function runPack() {
    if (state.busy || !state.items.length) return;
    if (!window.PDFLib || !window.PDFLib.PDFDocument) { showAlert([LIB_MISSING]); return; }
    var lim = limitInfo();
    var items = state.items.slice();
    var pages = totalPages();
    var rawName = els.name ? els.name.value : '';
    showAlert([]);
    hideResult();
    markBusy(true);
    render();
    state.status = 'working';
    document.documentElement.dataset.packStatus = 'working';
    delete document.documentElement.dataset.packPass;
    setStatus(els.progress, '제출용 PDF 준비 중…');
    try {
      setStatus(els.progress, '원본 품질로 ' + items.length + '개 파일을 합치는 중… (' + pages + '페이지)');
      var originalBytes = await assembleOriginal(items);
      document.documentElement.dataset.packOriginalBytes = String(originalBytes.length);
      var finalBytes = originalBytes;
      var compressed = false;
      var steps = 0;
      var finalSetting = null;
      if (lim.bytes > 0 && originalBytes.length > lim.bytes) {
        compressed = true;
        var ladder = C.buildLadder(lim.bytes);
        for (var s = 0; s < ladder.length; s++) {
          var setting = ladder[s];
          steps = s + 1;
          var outBytes = await rasterizePdf(originalBytes, setting, function (cur, tot) {
            setStatus(els.progress, '용량 제한(' + lim.label + ')에 맞춰 자동 압축 중… ' + cur + '/' + tot + '페이지 · ' +
              (s + 1) + '/' + ladder.length + '단계 · ' + setting.maxSide + 'px · 품질 ' + setting.quality.toFixed(2));
          });
          finalBytes = outBytes;
          finalSetting = setting;
          if (outBytes.length <= lim.bytes) break;
        }
      }
      var filename = C.buildPackFilename(rawName, new Date());
      var finalName = C.packNameOrDefault(rawName, new Date());
      state.lastFilename = filename;
      state.lastResult = { bytes: finalBytes, filename: filename };
      state.status = 'done';
      triggerDownload(new Blob([finalBytes], { type: 'application/pdf' }), filename);

      var check = C.checkSizeText(finalBytes.length, lim.bytes);
      document.documentElement.dataset.packStatus = check.ok ? 'done' : 'over';
      document.documentElement.dataset.packPass = check.ok ? 'true' : 'false';
      document.documentElement.dataset.packBytes = String(finalBytes.length);
      document.documentElement.dataset.packPages = String(pages);
      document.documentElement.dataset.packSteps = String(steps);
      document.documentElement.dataset.packCompressed = compressed ? 'true' : 'false';
      document.documentElement.dataset.packFilename = filename;
      document.documentElement.dataset.packCleanName = finalName;

      var how = !compressed
        ? '원본 품질 유지 (압축 없음)'
        : '자동 압축 ' + steps + '단계 · 최대 변 ' + finalSetting.maxSide + 'px · JPEG 품질 ' + finalSetting.quality.toFixed(2);
      var detail = items.length + '개 파일 · ' + pages + '페이지 · ' + check.text + ' · ' + how;
      if (check.ok) {
        showResult(true, '✅ 제출용 PDF를 만들었습니다 — ' + filename, detail, items.length + '개 파일을 ' + pages + '페이지 PDF 하나로 묶었어요');
        setStatus(els.progress, '저장 완료 — ' + filename + ' (' + check.text + ')');
      } else {
        showResult(false, '⚠️ 제출 용량 제한을 맞추지 못했습니다 — ' + check.text, detail +
          ' — 가장 작은 설정(' + finalSetting.maxSide + 'px · 품질 ' + finalSetting.quality.toFixed(2) + ')까지 낮췄지만 ' + lim.label +
          '를 넘습니다. 파일 수나 페이지를 줄이거나, 먼저 PDF 압축·PDF → JPG·PNG 변환으로 나눠 다시 시도해 주세요.');
        setStatus(els.progress, '저장 완료(용량 초과) — ' + filename + ' (' + check.text + ')', true);
      }
    } catch (err) {
      state.status = 'error';
      document.documentElement.dataset.packStatus = 'error';
      var msg = err && err.message ? err.message : '알 수 없는 오류';
      showResult(false, '❌ 제출용 PDF를 만들지 못했습니다', msg);
      setStatus(els.progress, '제출용 PDF 생성에 실패했습니다: ' + msg, true);
    } finally {
      state.busy = false;
      document.documentElement.dataset.packBusy = 'false';
      markBusy(false);
      render();
      updateSummary();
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
      if (files.length) addFiles(files);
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
      if (files.length) addFiles(files);
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  for (var r = 0; r < els.limitRadios.length; r++) {
    els.limitRadios[r].addEventListener('change', function () { hideResult(); updateLimitHint(); updateSummary(); });
  }
  if (els.name) els.name.addEventListener('input', function () { hideResult(); updateNamePreview(); });
  if (els.run) els.run.addEventListener('click', runPack);
  if (els.clear) els.clear.addEventListener('click', function () { if (!state.busy) resetAll(); });
  wireDropzone();
  updateLimitHint();
  updateNamePreview();
  updateSummary();

  window.PdfPackApp = {
    getState: function () {
      return {
        status: state.status, itemCount: state.items.length, totalPages: totalPages(), busy: state.busy,
        limit: limitInfo().id, name: els.name ? els.name.value : '', lastFilename: state.lastFilename,
        order: state.items.map(function (it) { return it.name; })
      };
    }
  };
})();
