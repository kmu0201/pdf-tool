/*
 * modudot PDF 툴 — 화면 동작
 * ------------------------------------------------------------------
 *  · PDF 합치기 (순서 변경 · 페이지 수 표시 · 원클릭 합치기)
 *  · PDF 나누기 / 페이지 추출 (범위 추출 · 범위별 분리 · 1페이지씩 분리 · ZIP)
 *  · PDF 회전 (전체 / 선택 페이지 · 90° / 180° / 270°)
 *  · 이미지 → PDF (JPG · PNG · WebP · 순서 조정 · A4 / 원본 맞춤 · 여백)
 *
 *  pdf-lib는 ./vendor/pdf-lib.min.js 로컬 번들만 사용하며,
 *  파일 내용은 어떤 서버로도 전송하지 않습니다.
 *  사용자 입력·파일명은 문자열 DOM 주입 API 없이 createElement + textContent로만 표시합니다.
 */
(function () {
  'use strict';

  var C = window.PdfToolCore;
  if (!C) return;

  var LIB_MISSING = 'PDF 처리 라이브러리를 불러오지 못했습니다. 페이지를 새로 고침한 뒤 다시 시도해 주세요.';

  var $ = function (id) { return document.getElementById(id); };

  var els = {
    tabs: Array.prototype.slice.call(document.querySelectorAll('.tab-btn')),
    panels: Array.prototype.slice.call(document.querySelectorAll('.tab-panel')),

    mergeDropzone: $('merge-dropzone'), mergePick: $('merge-pick'), mergeInput: $('merge-input'),
    mergeAlert: $('merge-alert'), mergeList: $('merge-list'), mergeEmpty: $('merge-empty'),
    mergeSummary: $('merge-summary'), mergeRun: $('merge-run'), mergeClear: $('merge-clear'),
    mergeProgress: $('merge-progress'),

    splitDropzone: $('split-dropzone'), splitPick: $('split-pick'), splitInput: $('split-input'),
    splitAlert: $('split-alert'), splitDocInfo: $('split-doc-info'), splitMode: $('split-mode'),
    splitModeHint: $('split-mode-hint'), splitRange: $('split-range'), splitAll: $('split-all'),
    splitRangeSummary: $('split-range-summary'), splitRangeChips: $('split-range-chips'),
    splitRun: $('split-run'), splitStatus: $('split-status'), splitSummary: $('split-summary'),
    splitZipBtn: $('split-zip-btn'), splitClear: $('split-clear'), splitEmpty: $('split-empty'),
    splitResults: $('split-results'),

    rotateDropzone: $('rotate-dropzone'), rotatePick: $('rotate-pick'), rotateInput: $('rotate-input'),
    rotateAlert: $('rotate-alert'), rotateDocInfo: $('rotate-doc-info'),
    rotateTargetRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="rotate-target"]')),
    rotateRangeWrap: $('rotate-range-wrap'), rotateRange: $('rotate-range'),
    rotateRangeSummary: $('rotate-range-summary'), rotateRangeChips: $('rotate-range-chips'),
    rotateAngleRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="rotate-angle"]')),
    rotateRun: $('rotate-run'), rotateStatus: $('rotate-status'), rotateSummary: $('rotate-summary'),
    rotateEmpty: $('rotate-empty'), rotatePreview: $('rotate-preview'),

    imgDropzone: $('img-dropzone'), imgPick: $('img-pick'), imgInput: $('img-input'),
    imgAlert: $('img-alert'), imgPageSize: $('img-pagesize'), imgMargin: $('img-margin'),
    imgPageHint: $('img-page-hint'), imgSummary: $('img-summary'), imgRun: $('img-run'),
    imgClear: $('img-clear'), imgProgress: $('img-progress'), imgEmpty: $('img-empty'), imgList: $('img-list')
  };

  var state = {
    activeTab: 'merge',
    merge: { items: [], busy: false, seq: 0 },
    split: { doc: null, results: [], busy: false },
    rotate: { doc: null, busy: false },
    img: { items: [], busy: false, seq: 0 }
  };

  var TAB_IDS = ['merge', 'split', 'rotate', 'img'];

  /* ------------------------------------------------------------------ */
  /* 공통 도우미                                                          */
  /* ------------------------------------------------------------------ */

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function showAlert(node, messages) {
    if (!node) return;
    clearNode(node);
    if (!messages || !messages.length) { node.hidden = true; return; }
    messages.forEach(function (m) { node.appendChild(el('p', 'alert-line', m)); });
    node.hidden = false;
  }

  function setStatus(node, text, isError) {
    if (!node) return;
    node.textContent = text ? String(text) : '';
    if (isError) node.classList.add('is-error');
    else node.classList.remove('is-error');
    node.hidden = !text;
  }

  function markBusy(group, flag) {
    state[group].busy = !!flag;
    document.documentElement.dataset[group + 'Busy'] = flag ? 'true' : 'false';
  }

  function triggerDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = C.sanitizeFilename(filename || 'download.pdf', 'download.pdf');
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 20000);
  }

  function rangeArray(count) {
    var out = [];
    for (var i = 0; i < count; i++) out.push(i);
    return out;
  }

  function getRadioValue(list, fallback) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].checked) return list[i].value;
    }
    return fallback;
  }

  function appendMeta(dl, term, value) {
    dl.appendChild(el('dt', null, term));
    dl.appendChild(el('dd', null, value));
  }

  function renderDocInfo(container, doc, emptyText) {
    if (!container) return;
    clearNode(container);
    if (!doc) {
      container.appendChild(el('p', 'field-hint', emptyText));
      return;
    }
    var box = el('div', 'meta-box');
    box.appendChild(el('p', 'meta-title', '선택한 PDF'));
    var dl = el('dl', 'meta-list');
    appendMeta(dl, '파일', doc.name);
    appendMeta(dl, '페이지', doc.pageCount + '페이지');
    appendMeta(dl, '크기', C.formatBytes(doc.size));
    box.appendChild(dl);
    container.appendChild(box);
  }

  function renderChips(container, numbers, max) {
    if (!container) return;
    clearNode(container);
    var limit = max || 14;
    numbers.slice(0, limit).forEach(function (n) {
      container.appendChild(el('span', 'page-chip', String(n)));
    });
    if (numbers.length > limit) {
      container.appendChild(el('span', 'page-chip is-more', '+' + (numbers.length - limit) + '페이지'));
    }
    container.hidden = numbers.length === 0;
  }

  /* pdf-lib 문서를 읽고, 암호화·손상 여부를 한국어 오류로 돌려준다 */
  async function loadPdfDocument(uint8) {
    var lib = window.PDFLib;
    if (!lib) {
      return { ok: false, error: { code: 'nolib', message: LIB_MISSING } };
    }
    if (!C.hasPdfSignature(uint8)) {
      return {
        ok: false,
        error: { code: 'invalid', message: 'PDF 파일을 읽지 못했습니다. 파일이 손상되었거나 PDF 형식이 아닐 수 있습니다.' }
      };
    }
    try {
      var doc = await lib.PDFDocument.load(uint8);
      /* 페이지 트리를 지금 읽어 손상된 PDF의 지연 오류도 여기서 잡는다 */
      var pageCount = doc.getPages().length;
      if (!pageCount) {
        return { ok: false, error: { code: 'invalid', message: '페이지가 없는 PDF입니다.' } };
      }
      return { ok: true, doc: doc, pageCount: pageCount };
    } catch (err) {
      return { ok: false, error: C.decodePdfError(err) };
    }
  }

  /* ------------------------------------------------------------------ */
  /* 탭                                                                  */
  /* ------------------------------------------------------------------ */

  function selectTab(name, focusTab) {
    if (TAB_IDS.indexOf(name) === -1) name = 'merge';
    state.activeTab = name;
    els.tabs.forEach(function (btn) {
      var on = btn.dataset.tab === name;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
      if (on && focusTab) btn.focus();
      var panel = document.getElementById(btn.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    });
    document.documentElement.dataset.activeTab = name;
  }

  function bindTabs() {
    els.tabs.forEach(function (btn, i) {
      btn.addEventListener('click', function () { selectTab(btn.dataset.tab); });
      btn.addEventListener('keydown', function (e) {
        var next = null;
        if (e.key === 'ArrowRight') next = (i + 1) % els.tabs.length;
        else if (e.key === 'ArrowLeft') next = (i - 1 + els.tabs.length) % els.tabs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = els.tabs.length - 1;
        if (next == null) return;
        e.preventDefault();
        selectTab(els.tabs[next].dataset.tab, true);
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* 드롭존 연결                                                          */
  /* ------------------------------------------------------------------ */

  function wireDropzone(cfg) {
    var dz = cfg.dropzone, input = cfg.input, pick = cfg.pickBtn;
    if (!dz || !input) return;

    dz.addEventListener('click', function (e) {
      if (e.target === input) return;
      e.preventDefault();
      input.click();
    });
    dz.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        input.click();
      }
    });
    if (pick) {
      pick.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        input.click();
      });
    }
    input.addEventListener('click', function (e) { e.stopPropagation(); });
    input.addEventListener('change', function () {
      var files = Array.prototype.slice.call(input.files || []);
      input.value = '';
      if (files.length) cfg.onFiles(files);
    });
    ['dragenter', 'dragover'].forEach(function (evName) {
      dz.addEventListener(evName, function (e) {
        e.preventDefault();
        e.stopPropagation();
        dz.classList.add('is-dragover');
      });
    });
    ['dragleave', 'dragend'].forEach(function (evName) {
      dz.addEventListener(evName, function (e) {
        e.preventDefault();
        e.stopPropagation();
        dz.classList.remove('is-dragover');
      });
    });
    dz.addEventListener('drop', function (e) {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.remove('is-dragover');
      var files = [];
      var dt = e.dataTransfer;
      if (dt && dt.files && dt.files.length) files = Array.prototype.slice.call(dt.files);
      if (files.length) cfg.onFiles(files);
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  /* ------------------------------------------------------------------ */
  /* 1. PDF 합치기                                                        */
  /* ------------------------------------------------------------------ */

  async function addMergeFiles(files) {
    if (state.merge.busy) {
      showAlert(els.mergeAlert, ['앞선 작업이 끝난 뒤에 다시 시도해 주세요.']);
      return;
    }
    var problems = [];
    markBusy('merge', true);
    setStatus(els.mergeProgress, 'PDF를 확인하는 중…');
    renderMerge();
    try {
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        if (state.merge.items.length >= C.MAX_FILES) {
          problems.push('한 번에 최대 ' + C.MAX_FILES + '개까지 합칠 수 있습니다.');
          break;
        }
        var v = C.validatePdfFile({ name: file.name, type: file.type, size: file.size });
        if (!v.ok) {
          problems.push(file.name + ' — ' + v.message);
          continue;
        }
        setStatus(els.mergeProgress, file.name + ' 확인 중…');
        var bytes;
        try {
          bytes = new Uint8Array(await file.arrayBuffer());
        } catch (e) {
          problems.push(file.name + ' — 파일을 읽지 못했습니다.');
          continue;
        }
        var res = await loadPdfDocument(bytes);
        if (!res.ok) {
          problems.push(file.name + ' — ' + res.error.message);
          continue;
        }
        var pageCount = res.pageCount;
        state.merge.items.push({
          id: ++state.merge.seq,
          name: file.name,
          size: file.size,
          pageCount: pageCount,
          doc: res.doc
        });
      }
    } finally {
      markBusy('merge', false);
      setStatus(els.mergeProgress, '');
      showAlert(els.mergeAlert, problems);
      renderMerge();
    }
  }

  function moveMergeItem(index, dir) {
    if (state.merge.busy) return;
    var items = state.merge.items;
    var target = index + dir;
    if (target < 0 || target >= items.length) return;
    var tmp = items[index];
    items[index] = items[target];
    items[target] = tmp;
    renderMerge();
  }

  function removeMergeItem(id) {
    if (state.merge.busy) return;
    state.merge.items = state.merge.items.filter(function (it) { return it.id !== id; });
    renderMerge();
  }

  function renderMerge() {
    var items = state.merge.items;
    var totalPages = items.reduce(function (s, it) { return s + it.pageCount; }, 0);
    els.mergeSummary.textContent = items.length
      ? ('PDF ' + items.length + '개 · 총 ' + totalPages + '페이지 — 위에서부터 순서대로 하나의 PDF로 합칩니다.')
      : '아직 추가된 PDF가 없습니다.';
    els.mergeEmpty.hidden = items.length > 0;
    els.mergeRun.disabled = items.length === 0 || state.merge.busy;
    els.mergeClear.disabled = items.length === 0 || state.merge.busy;

    var list = els.mergeList;
    clearNode(list);
    items.forEach(function (item, idx) {
      var li = el('li', 'file-item no-thumb');
      li.dataset.id = String(item.id);

      var main = el('div', 'file-main');
      var top = el('div', 'file-top');
      var headRow = el('div', 'file-head-row');
      headRow.appendChild(el('span', 'file-index' + (idx === 0 ? ' is-next' : ''), String(idx + 1)));
      var nameEl = el('p', 'file-name', item.name);
      nameEl.title = item.name;
      headRow.appendChild(nameEl);
      top.appendChild(headRow);

      var delBtn = el('button', 'btn icon-btn order-btn remove remove-item', '삭제');
      delBtn.type = 'button';
      delBtn.setAttribute('aria-label', item.name + ' 삭제');
      delBtn.disabled = state.merge.busy;
      delBtn.addEventListener('click', function () { removeMergeItem(item.id); });
      top.appendChild(delBtn);
      main.appendChild(top);

      var badges = el('div', 'badges');
      badges.appendChild(el('span', 'badge info', item.pageCount + '페이지'));
      badges.appendChild(el('span', 'badge', C.formatBytes(item.size)));
      main.appendChild(badges);

      var orderRow = el('div', 'order-row');
      var up = el('button', 'btn order-btn move-up', '▲ 위로');
      up.type = 'button';
      up.disabled = idx === 0 || state.merge.busy;
      up.setAttribute('aria-label', item.name + ' 위로 이동');
      up.addEventListener('click', function () { moveMergeItem(idx, -1); });
      var down = el('button', 'btn order-btn move-down', '▼ 아래로');
      down.type = 'button';
      down.disabled = idx === items.length - 1 || state.merge.busy;
      down.setAttribute('aria-label', item.name + ' 아래로 이동');
      down.addEventListener('click', function () { moveMergeItem(idx, 1); });
      orderRow.appendChild(up);
      orderRow.appendChild(down);
      main.appendChild(orderRow);

      li.appendChild(main);
      list.appendChild(li);
    });
  }

  async function runMerge() {
    if (state.merge.busy || !state.merge.items.length) return;
    var lib = window.PDFLib;
    if (!lib) { showAlert(els.mergeAlert, [LIB_MISSING]); return; }
    showAlert(els.mergeAlert, []);
    markBusy('merge', true);
    renderMerge();
    setStatus(els.mergeProgress, 'PDF를 합치는 중…');
    document.documentElement.dataset.mergeStatus = 'working';
    try {
      var out = await lib.PDFDocument.create();
      var total = 0;
      for (var i = 0; i < state.merge.items.length; i++) {
        var item = state.merge.items[i];
        var copied = await out.copyPages(item.doc, item.doc.getPageIndices());
        for (var j = 0; j < copied.length; j++) {
          out.addPage(copied[j]);
          total++;
        }
      }
      var bytes = await out.save();
      var blob = new Blob([bytes], { type: 'application/pdf' });
      var filename = 'modudot-merged-' + C.stamp() + '.pdf';
      triggerDownload(blob, filename);
      setStatus(els.mergeProgress, '✅ 합치기 완료 — PDF ' + state.merge.items.length + '개 · 총 ' + total + '페이지 · ' + C.formatBytes(blob.size) + ' → ' + filename);
      document.documentElement.dataset.mergeStatus = 'done';
    } catch (err) {
      setStatus(els.mergeProgress, C.decodePdfError(err).message, true);
      document.documentElement.dataset.mergeStatus = 'error';
    } finally {
      markBusy('merge', false);
      renderMerge();
    }
  }

  function clearMerge() {
    if (state.merge.busy) return;
    state.merge.items = [];
    showAlert(els.mergeAlert, []);
    setStatus(els.mergeProgress, '');
    delete document.documentElement.dataset.mergeStatus;
    renderMerge();
  }

  /* ------------------------------------------------------------------ */
  /* 2. PDF 나누기 / 페이지 추출                                          */
  /* ------------------------------------------------------------------ */

  async function addSplitFile(files) {
    if (!files.length || state.split.busy) return;
    var file = files[0];
    var problems = [];
    if (files.length > 1) {
      problems.push('나누기는 PDF 1개씩 처리합니다. 첫 번째 파일(' + file.name + ')만 사용합니다.');
    }
    var v = C.validatePdfFile({ name: file.name, type: file.type, size: file.size });
    if (!v.ok) {
      showAlert(els.splitAlert, problems.concat([file.name + ' — ' + v.message]));
      return;
    }
    markBusy('split', true);
    updateSplitUI();
    try {
      var bytes = new Uint8Array(await file.arrayBuffer());
      var res = await loadPdfDocument(bytes);
      if (!res.ok) {
        showAlert(els.splitAlert, problems.concat([file.name + ' — ' + res.error.message]));
        return;
      }
      var pageCount = res.pageCount;
      state.split.doc = { name: file.name, size: file.size, pageCount: pageCount, doc: res.doc };
      state.split.results = [];
      showAlert(els.splitAlert, problems);
      els.splitRange.value = pageCount > 1 ? ('1-' + pageCount) : '1';
      renderSplitResults();
      setStatus(els.splitStatus, '');
      delete document.documentElement.dataset.splitStatus;
    } finally {
      markBusy('split', false);
      updateSplitUI();
    }
  }

  function splitModeHint(mode) {
    if (mode === 'groups') return '예: 1-3, 5, 7-9 → 파일 3개(_p1-3.pdf, _p5.pdf, _p7-9.pdf)로 나눕니다.';
    if (mode === 'each') return '범위 입력 없이 모든 페이지를 1장씩 개별 PDF로 나눕니다.';
    return '예: 1-3, 5, 7-9 → 한 PDF에 1·2·3·5·7·8·9페이지를 모읍니다.';
  }

  function splitRunLabel(mode) {
    if (mode === 'groups') return '✂️ 범위별로 분리';
    if (mode === 'each') return '✂️ 전체 1페이지씩 분리';
    return '✂️ 선택 페이지 추출';
  }

  function updateSplitUI() {
    var doc = state.split.doc;
    var mode = els.splitMode.value;
    var each = mode === 'each';

    renderDocInfo(els.splitDocInfo, doc, '아직 선택한 PDF가 없습니다. 위 영역에서 PDF를 추가해 주세요.');
    if (els.splitModeHint) els.splitModeHint.textContent = splitModeHint(mode);
    els.splitRun.textContent = splitRunLabel(mode);

    els.splitRange.disabled = !doc || each || state.split.busy;
    els.splitAll.disabled = !doc || each || state.split.busy;
    els.splitRange.classList.toggle('is-invalid', false);

    var valid = false;
    var summaryText = '';
    var summaryClass = 'range-summary';
    var chips = [];

    if (!doc) {
      summaryText = each ? 'PDF를 추가하면 모든 페이지를 1장씩 분리합니다.' : 'PDF를 추가하면 페이지 범위를 입력할 수 있습니다.';
    } else if (each) {
      valid = true;
      summaryText = '전체 ' + doc.pageCount + '페이지 → 파일 ' + doc.pageCount + '개로 1장씩 분리합니다.';
      summaryClass += ' is-ok';
      els.splitRange.placeholder = each ? '전체 분리 중에는 범위 입력을 쓰지 않습니다' : '예: 1-3, 5, 7-9';
    } else {
      var parsed = C.parsePageRanges(els.splitRange.value, doc.pageCount);
      if (parsed.ok) {
        valid = true;
        var n = parsed.pages.length;
        if (mode === 'single') {
          summaryText = '총 ' + doc.pageCount + '페이지 중 ' + n + '페이지를 골라 하나의 PDF로 뽑습니다.';
        } else {
          summaryText = '범위 ' + parsed.groups.length + '개 → 파일 ' + parsed.groups.length + '개 (페이지 ' + n + '개).';
        }
        summaryClass += ' is-ok';
        chips = parsed.pages.map(function (i) { return i + 1; });
      } else {
        summaryText = parsed.message;
        summaryClass += ' is-error';
        els.splitRange.classList.add('is-invalid');
      }
    }

    els.splitRangeSummary.textContent = summaryText;
    els.splitRangeSummary.className = summaryClass;
    renderChips(els.splitRangeChips, chips, 14);

    els.splitRun.disabled = !doc || state.split.busy || !valid;
    els.splitZipBtn.disabled = state.split.results.length < 2 || state.split.busy;
    els.splitClear.disabled = state.split.results.length === 0 || state.split.busy;
  }

  function buildSplitPlan(doc, mode) {
    var plan = [];
    if (mode === 'each') {
      var digits = String(doc.pageCount).length;
      for (var i = 0; i < doc.pageCount; i++) {
        var lbl = 'p' + C.padNumber(i + 1, digits);
        plan.push({ label: lbl, pages: [i], filename: C.buildPartFilename(doc.name, lbl, 'document') });
      }
      return plan;
    }
    var parsed = C.parsePageRanges(els.splitRange.value, doc.pageCount);
    if (!parsed.ok) return null;
    if (mode === 'single') {
      var label = 'p' + C.compactRangeLabel(parsed.pages.map(function (x) { return x + 1; }));
      plan.push({ label: label, pages: parsed.pages, filename: C.buildPartFilename(doc.name, label, 'document') });
      return plan;
    }
    parsed.groups.forEach(function (g) {
      var l = 'p' + C.compactRangeLabel(g.map(function (x) { return x + 1; }));
      plan.push({ label: l, pages: g, filename: C.buildPartFilename(doc.name, l, 'document') });
    });
    return plan;
  }

  async function runSplit() {
    if (state.split.busy || !state.split.doc) return;
    var lib = window.PDFLib;
    if (!lib) { showAlert(els.splitAlert, [LIB_MISSING]); return; }
    var doc = state.split.doc;
    var mode = els.splitMode.value;
    var plan = buildSplitPlan(doc, mode);
    if (!plan) { updateSplitUI(); return; }

    showAlert(els.splitAlert, []);
    markBusy('split', true);
    updateSplitUI();
    setStatus(els.splitStatus, '페이지를 나누는 중… (0/' + plan.length + ')');
    document.documentElement.dataset.splitStatus = 'working';
    var results = [];
    try {
      for (var k = 0; k < plan.length; k++) {
        var part = plan[k];
        var out = await lib.PDFDocument.create();
        var copied = await out.copyPages(doc.doc, part.pages);
        for (var c = 0; c < copied.length; c++) out.addPage(copied[c]);
        var bytes = await out.save();
        results.push({ id: k + 1, filename: part.filename, bytes: bytes, size: bytes.length, pageCount: part.pages.length });
        setStatus(els.splitStatus, '페이지를 나누는 중… (' + (k + 1) + '/' + plan.length + ')');
      }
      state.split.results = results;
      renderSplitResults();
      if (results.length === 1) {
        triggerDownload(new Blob([results[0].bytes], { type: 'application/pdf' }), results[0].filename);
        setStatus(els.splitStatus, '✅ ' + results[0].filename + ' (' + results[0].pageCount + '페이지 · ' + C.formatBytes(results[0].size) + ') 저장을 시작했습니다.');
        document.documentElement.dataset.splitStatus = 'done-single';
      } else {
        setStatus(els.splitStatus, '✅ ' + results.length + '개 파일로 나눴습니다. 아래 목록에서 개별 다운로드하거나 ZIP 일괄 다운로드를 누르세요.');
        document.documentElement.dataset.splitStatus = 'done-multi';
      }
    } catch (err) {
      setStatus(els.splitStatus, C.decodePdfError(err).message, true);
      document.documentElement.dataset.splitStatus = 'error';
    } finally {
      markBusy('split', false);
      updateSplitUI();
    }
  }

  function renderSplitResults() {
    var results = state.split.results;
    var list = els.splitResults;
    clearNode(list);
    els.splitEmpty.hidden = results.length > 0;
    var totalSize = results.reduce(function (s, r) { return s + r.size; }, 0);
    els.splitSummary.textContent = results.length
      ? ('결과 ' + results.length + '개 · 합계 ' + C.formatBytes(totalSize))
      : '아직 추출한 결과가 없습니다.';

    results.forEach(function (r, idx) {
      var li = el('li', 'file-item no-thumb');
      li.dataset.id = String(r.id);

      var main = el('div', 'file-main');
      var top = el('div', 'file-top');
      var head = el('div', 'file-head-row');
      head.appendChild(el('span', 'file-index' + (idx === 0 ? ' is-next' : ''), String(idx + 1)));
      var nameEl = el('p', 'file-name', r.filename);
      nameEl.title = r.filename;
      head.appendChild(nameEl);
      top.appendChild(head);
      main.appendChild(top);

      var badges = el('div', 'badges');
      badges.appendChild(el('span', 'badge info', r.pageCount + '페이지'));
      badges.appendChild(el('span', 'badge', C.formatBytes(r.size)));
      main.appendChild(badges);

      var actions = el('div', 'order-row');
      var dl = el('button', 'btn order-btn download-split', '⬇ 다운로드');
      dl.type = 'button';
      dl.setAttribute('aria-label', r.filename + ' 다운로드');
      dl.addEventListener('click', function () {
        triggerDownload(new Blob([r.bytes], { type: 'application/pdf' }), r.filename);
      });
      actions.appendChild(dl);
      main.appendChild(actions);

      li.appendChild(main);
      list.appendChild(li);
    });
  }

  function downloadSplitZip() {
    if (state.split.busy || state.split.results.length < 2) return;
    try {
      var used = new Set();
      var entries = state.split.results.map(function (r) {
        return {
          name: C.ensureUniqueName(C.sanitizeFilename(r.filename, 'part.pdf'), used, 120),
          bytes: r.bytes
        };
      });
      var zipBlob = C.createZipBlob(entries, { date: new Date() });
      var zipName = 'modudot-split-' + C.stamp() + '.zip';
      triggerDownload(zipBlob, zipName);
      setStatus(els.splitStatus, '✅ ZIP 파일(' + entries.length + '개 · ' + C.formatBytes(zipBlob.size) + ') 저장을 시작했습니다 → ' + zipName);
      document.documentElement.dataset.splitStatus = 'zip';
    } catch (err) {
      setStatus(els.splitStatus, 'ZIP 파일을 만들지 못했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'), true);
      document.documentElement.dataset.splitStatus = 'error';
    }
  }

  function clearSplitResults() {
    if (state.split.busy) return;
    state.split.results = [];
    renderSplitResults();
    setStatus(els.splitStatus, '');
    delete document.documentElement.dataset.splitStatus;
    updateSplitUI();
  }

  /* ------------------------------------------------------------------ */
  /* 3. PDF 회전                                                          */
  /* ------------------------------------------------------------------ */

  async function addRotateFile(files) {
    if (!files.length || state.rotate.busy) return;
    var file = files[0];
    var problems = [];
    if (files.length > 1) {
      problems.push('회전은 PDF 1개씩 처리합니다. 첫 번째 파일(' + file.name + ')만 사용합니다.');
    }
    var v = C.validatePdfFile({ name: file.name, type: file.type, size: file.size });
    if (!v.ok) {
      showAlert(els.rotateAlert, problems.concat([file.name + ' — ' + v.message]));
      return;
    }
    markBusy('rotate', true);
    updateRotateUI();
    try {
      var bytes = new Uint8Array(await file.arrayBuffer());
      var res = await loadPdfDocument(bytes);
      if (!res.ok) {
        showAlert(els.rotateAlert, problems.concat([file.name + ' — ' + res.error.message]));
        return;
      }
      var pageCount = res.pageCount;
      var rotations = res.doc.getPages().map(function (p) {
        return C.normalizeAngle(p.getRotation().angle);
      });
      state.rotate.doc = {
        name: file.name,
        size: file.size,
        pageCount: pageCount,
        doc: res.doc,
        bytes: bytes,
        rotations: rotations
      };
      showAlert(els.rotateAlert, problems);
      els.rotateRange.value = pageCount > 1 ? ('1-' + pageCount) : '1';
      setStatus(els.rotateStatus, '');
      delete document.documentElement.dataset.rotateStatus;
    } finally {
      markBusy('rotate', false);
      updateRotateUI();
    }
  }

  function renderRotatePreview(doc, selected, delta) {
    var wrap = els.rotatePreview;
    clearNode(wrap);
    if (!doc) { wrap.hidden = true; return; }
    wrap.hidden = false;
    var selSet = {};
    selected.forEach(function (i) { selSet[i] = true; });
    var maxChips = 60;
    var shown = Math.min(doc.pageCount, maxChips);
    for (var i = 0; i < shown; i++) {
      var cur = doc.rotations[i];
      if (selSet[i]) {
        wrap.appendChild(el('span', 'rotate-chip is-changed', (i + 1) + '페이지 · ' + cur + '° → ' + C.nextRotation(cur, delta) + '°'));
      } else {
        wrap.appendChild(el('span', 'rotate-chip', (i + 1) + '페이지 · ' + cur + '°'));
      }
    }
    if (doc.pageCount > shown) {
      wrap.appendChild(el('span', 'rotate-chip', '+' + (doc.pageCount - shown) + '페이지 더 있음'));
    }
  }

  function updateRotateUI() {
    var doc = state.rotate.doc;
    var target = getRadioValue(els.rotateTargetRadios, 'all');
    var delta = C.normalizeAngle(getRadioValue(els.rotateAngleRadios, '90'));

    renderDocInfo(els.rotateDocInfo, doc, '아직 선택한 PDF가 없습니다. 위 영역에서 PDF를 추가해 주세요.');
    els.rotateRangeWrap.hidden = target !== 'selected';

    var selected = null;
    var rangeOk = false;
    var rangeMsg = '';
    var rangeClass = 'range-summary';
    var chips = [];
    var summaryText = 'PDF를 추가하면 페이지별 현재 회전 각도를 보여 드립니다.';

    if (doc) {
      if (target === 'all') {
        selected = rangeArray(doc.pageCount);
        rangeOk = true;
        summaryText = '전체 ' + doc.pageCount + '페이지를 ' + C.angleLabel(delta) + ' 회전합니다. (이미 회전된 페이지는 현재 각도에 더해집니다)';
      } else {
        var parsed = C.parsePageRanges(els.rotateRange.value, doc.pageCount);
        if (parsed.ok) {
          selected = parsed.pages;
          rangeOk = true;
          rangeMsg = '총 ' + doc.pageCount + '페이지 중 ' + selected.length + '페이지 선택됨';
          rangeClass += ' is-ok';
          chips = selected.map(function (i) { return i + 1; });
          summaryText = selected.length + '페이지를 ' + C.angleLabel(delta) + ' 회전합니다. (이미 회전된 페이지는 현재 각도에 더해집니다)';
        } else {
          selected = [];
          rangeMsg = parsed.message;
          rangeClass += ' is-error';
          els.rotateRange.classList.add('is-invalid');
          summaryText = '회전할 페이지 범위를 확인해 주세요.';
        }
      }
    }
    if (rangeOk) els.rotateRange.classList.remove('is-invalid');
    if (!doc || target !== 'selected') els.rotateRange.classList.remove('is-invalid');

    els.rotateSummary.textContent = summaryText;
    els.rotateEmpty.hidden = !!doc;
    els.rotateRangeSummary.textContent = rangeMsg;
    els.rotateRangeSummary.className = rangeClass;
    renderChips(els.rotateRangeChips, chips, 14);
    renderRotatePreview(doc, selected || [], delta);

    els.rotateRun.disabled = !doc || state.rotate.busy || !rangeOk;
  }

  async function runRotate() {
    if (state.rotate.busy || !state.rotate.doc) return;
    var lib = window.PDFLib;
    if (!lib) { showAlert(els.rotateAlert, [LIB_MISSING]); return; }
    var doc = state.rotate.doc;
    var target = getRadioValue(els.rotateTargetRadios, 'all');
    var delta = C.normalizeAngle(getRadioValue(els.rotateAngleRadios, '90'));
    var selected;
    if (target === 'all') {
      selected = rangeArray(doc.pageCount);
    } else {
      var parsed = C.parsePageRanges(els.rotateRange.value, doc.pageCount);
      if (!parsed.ok) { updateRotateUI(); return; }
      selected = parsed.pages;
    }

    showAlert(els.rotateAlert, []);
    markBusy('rotate', true);
    updateRotateUI();
    setStatus(els.rotateStatus, '회전하는 중…');
    document.documentElement.dataset.rotateStatus = 'working';
    try {
      var fresh = await lib.PDFDocument.load(doc.bytes.slice());
      var pages = fresh.getPages();
      var selSet = {};
      selected.forEach(function (i) { selSet[i] = true; });
      for (var i = 0; i < pages.length; i++) {
        if (!selSet[i]) continue;
        var cur = C.normalizeAngle(pages[i].getRotation().angle);
        pages[i].setRotation(lib.degrees(C.nextRotation(cur, delta)));
      }
      var out = await fresh.save();
      var blob = new Blob([out], { type: 'application/pdf' });
      var filename = C.buildPdfFilename(doc.name, '-rotated', 'document');
      triggerDownload(blob, filename);
      setStatus(els.rotateStatus, '✅ ' + selected.length + '페이지를 ' + C.angleLabel(delta) + '(으)로 회전 → ' + filename + ' (' + C.formatBytes(blob.size) + ') 저장을 시작했습니다.');
      document.documentElement.dataset.rotateStatus = 'done';
    } catch (err) {
      setStatus(els.rotateStatus, C.decodePdfError(err).message, true);
      document.documentElement.dataset.rotateStatus = 'error';
    } finally {
      markBusy('rotate', false);
      updateRotateUI();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 4. 이미지 → PDF                                                      */
  /* ------------------------------------------------------------------ */

  function loadImageElement(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('이미지를 열지 못했습니다. 파일이 손상되었거나 이미지가 아닐 수 있습니다.')); };
      img.src = url;
    });
  }

  /* EXIF 방향을 반영해 바로 세운 비트맵(또는 <img>)을 돌려준다 */
  async function getOrientedBitmap(blob) {
    if (typeof createImageBitmap === 'function') {
      try {
        return await createImageBitmap(blob, { imageOrientation: 'from-image' });
      } catch (e1) {
        try { return await createImageBitmap(blob); } catch (e2) { /* <img> 폴백 */ }
      }
    }
    var url = URL.createObjectURL(blob);
    try {
      var img = await loadImageElement(url);
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function detectAlpha(bitmap) {
    try {
      var size = 48;
      var c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      var ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(bitmap, 0, 0, size, size);
      var data = ctx.getImageData(0, 0, size, size).data;
      for (var i = 3; i < data.length; i += 4) {
        if (data[i] < 250) return true;
      }
    } catch (e) { /* 판독 불가 시 불투명으로 간주 */ }
    return false;
  }

  async function canvasEncode(bitmap, mime, quality, whiteBg) {
    var w = bitmap.width || bitmap.naturalWidth;
    var h = bitmap.height || bitmap.naturalHeight;
    if (!w || !h) throw new Error('이미지 크기를 읽지 못했습니다.');
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    if (whiteBg) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    var blob = await new Promise(function (resolve) {
      canvas.toBlob(function (b) { resolve(b); }, mime, quality);
    });
    if (!blob) throw new Error('이미지를 변환하지 못했습니다.');
    var bytes = new Uint8Array(await blob.arrayBuffer());
    return { bytes: bytes, width: w, height: h, mime: mime };
  }

  async function prepareImage(file, mime) {
    var url = URL.createObjectURL(file);
    var img;
    try {
      img = await loadImageElement(url);
    } catch (e) {
      URL.revokeObjectURL(url);
      throw e;
    }
    var width = img.naturalWidth || img.width;
    var height = img.naturalHeight || img.height;
    if (!width || !height) {
      URL.revokeObjectURL(url);
      throw new Error('이미지 크기를 읽지 못했습니다.');
    }
    var bytes = new Uint8Array(await file.arrayBuffer());

    if (mime === 'image/jpeg') {
      var orient = C.readJpegOrientation(bytes);
      if (orient === 1) {
        return { kind: 'jpg', bytes: bytes, width: width, height: height, orientation: 1, hasAlpha: false, normalized: false, thumbUrl: url };
      }
      /* EXIF 방향이 있으면 브라우저가 바로잡아 그린 캔버스로 다시 만든다 */
      var bmpJ = await getOrientedBitmap(file);
      try {
        var norm = await canvasEncode(bmpJ, 'image/jpeg', 0.95, true);
        URL.revokeObjectURL(url);
        var thumbJ = URL.createObjectURL(new Blob([norm.bytes], { type: 'image/jpeg' }));
        return { kind: 'jpg', bytes: norm.bytes, width: norm.width, height: norm.height, orientation: orient, hasAlpha: false, normalized: true, thumbUrl: thumbJ };
      } finally {
        if (bmpJ && typeof bmpJ.close === 'function') bmpJ.close();
      }
    }

    if (mime === 'image/png') {
      return { kind: 'png', bytes: bytes, width: width, height: height, orientation: 1, hasAlpha: true, normalized: false, thumbUrl: url };
    }

    /* WebP → 캔버스로 변환: 투명 영역이 있으면 PNG, 없으면 JPG */
    var bmpW = await getOrientedBitmap(file);
    try {
      var hasAlpha = detectAlpha(bmpW);
      var out = hasAlpha
        ? await canvasEncode(bmpW, 'image/png', undefined, false)
        : await canvasEncode(bmpW, 'image/jpeg', 0.92, true);
      URL.revokeObjectURL(url);
      var thumbW = URL.createObjectURL(new Blob([out.bytes], { type: out.mime }));
      return {
        kind: out.mime === 'image/png' ? 'png' : 'jpg',
        bytes: out.bytes,
        width: out.width,
        height: out.height,
        orientation: 1,
        hasAlpha: hasAlpha,
        normalized: true,
        thumbUrl: thumbW
      };
    } finally {
      if (bmpW && typeof bmpW.close === 'function') bmpW.close();
    }
  }

  async function addImgFiles(files) {
    if (state.img.busy) {
      showAlert(els.imgAlert, ['앞선 작업이 끝난 뒤에 다시 시도해 주세요.']);
      return;
    }
    var problems = [];
    markBusy('img', true);
    setStatus(els.imgProgress, '이미지를 준비하는 중…');
    renderImg();
    try {
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        if (state.img.items.length >= C.MAX_FILES) {
          problems.push('한 번에 최대 ' + C.MAX_FILES + '장까지 넣을 수 있습니다.');
          break;
        }
        var v = C.validateImageFile({ name: file.name, type: file.type, size: file.size });
        if (!v.ok) {
          problems.push(file.name + ' — ' + v.message);
          continue;
        }
        setStatus(els.imgProgress, file.name + ' 준비 중…');
        try {
          var prepared = await prepareImage(file, v.mime);
          state.img.items.push({
            id: ++state.img.seq,
            name: file.name,
            size: file.size,
            mime: v.mime,
            kind: prepared.kind,
            bytes: prepared.bytes,
            width: prepared.width,
            height: prepared.height,
            orientation: prepared.orientation,
            hasAlpha: prepared.hasAlpha,
            normalized: prepared.normalized,
            thumbUrl: prepared.thumbUrl
          });
        } catch (e) {
          problems.push(file.name + ' — ' + (e && e.message ? e.message : '이미지를 읽지 못했습니다.'));
        }
      }
    } finally {
      markBusy('img', false);
      setStatus(els.imgProgress, '');
      showAlert(els.imgAlert, problems);
      renderImg();
    }
  }

  function moveImgItem(index, dir) {
    if (state.img.busy) return;
    var items = state.img.items;
    var target = index + dir;
    if (target < 0 || target >= items.length) return;
    var tmp = items[index];
    items[index] = items[target];
    items[target] = tmp;
    renderImg();
  }

  function removeImgItem(id) {
    if (state.img.busy) return;
    var removed = null;
    state.img.items = state.img.items.filter(function (it) {
      if (it.id === id) { removed = it; return false; }
      return true;
    });
    if (removed && removed.thumbUrl) {
      try { URL.revokeObjectURL(removed.thumbUrl); } catch (e) { /* 무시 */ }
    }
    renderImg();
  }

  function clearImg() {
    if (state.img.busy) return;
    state.img.items.forEach(function (it) {
      if (it.thumbUrl) { try { URL.revokeObjectURL(it.thumbUrl); } catch (e) { /* 무시 */ } }
    });
    state.img.items = [];
    showAlert(els.imgAlert, []);
    setStatus(els.imgProgress, '');
    delete document.documentElement.dataset.imgStatus;
    renderImg();
  }

  function updateImgHint() {
    var mode = els.imgPageSize.value;
    var marginMm = Number(els.imgMargin.value) || 0;
    var marginText = marginMm === 0 ? '여백 없음(0mm)' : ('여백 ' + marginMm + 'mm');
    var baseText;
    if (mode === 'a4-landscape') baseText = 'A4 가로(297×210mm)에 이미지를 비율 그대로 꽉 차게 맞춥니다.';
    else if (mode === 'original') baseText = '원본 이미지에 맞춤: 이미지 픽셀 크기를 96dpi 기준(1px = 0.75pt)으로 그대로 페이지로 만듭니다.';
    else baseText = 'A4 세로(210×297mm)에 이미지를 비율 그대로 꽉 차게 맞춥니다.';
    if (els.imgPageHint) els.imgPageHint.textContent = baseText + ' ' + marginText + '입니다.';
  }

  function renderImg() {
    var items = state.img.items;
    var totalSize = items.reduce(function (s, it) { return s + it.size; }, 0);
    els.imgSummary.textContent = items.length
      ? ('이미지 ' + items.length + '장 · 원본 합계 ' + C.formatBytes(totalSize) + ' — 위에서부터 순서대로 한 개의 PDF로 만듭니다.')
      : '아직 추가된 이미지가 없습니다.';
    els.imgEmpty.hidden = items.length > 0;
    els.imgRun.disabled = items.length === 0 || state.img.busy;
    els.imgClear.disabled = items.length === 0 || state.img.busy;

    var list = els.imgList;
    clearNode(list);
    items.forEach(function (item, idx) {
      var li = el('li', 'file-item');
      li.dataset.id = String(item.id);

      var thumb = el('div', 'thumb');
      var imgEl = document.createElement('img');
      imgEl.alt = '';
      imgEl.src = item.thumbUrl;
      thumb.appendChild(imgEl);
      li.appendChild(thumb);

      var main = el('div', 'file-main');
      var top = el('div', 'file-top');
      var headRow = el('div', 'file-head-row');
      headRow.appendChild(el('span', 'file-index' + (idx === 0 ? ' is-next' : ''), String(idx + 1)));
      var nameEl = el('p', 'file-name', item.name);
      nameEl.title = item.name;
      headRow.appendChild(nameEl);
      top.appendChild(headRow);

      var delBtn = el('button', 'btn icon-btn order-btn remove remove-item', '삭제');
      delBtn.type = 'button';
      delBtn.setAttribute('aria-label', item.name + ' 삭제');
      delBtn.disabled = state.img.busy;
      delBtn.addEventListener('click', function () { removeImgItem(item.id); });
      top.appendChild(delBtn);
      main.appendChild(top);

      var badges = el('div', 'badges');
      badges.appendChild(el('span', 'badge', C.imageMimeLabel(item.mime)));
      badges.appendChild(el('span', 'badge', item.width + ' × ' + item.height + 'px'));
      badges.appendChild(el('span', 'badge', C.formatBytes(item.size)));
      if (item.normalized && item.orientation > 1) {
        badges.appendChild(el('span', 'badge ok', 'EXIF 방향 보정'));
      }
      if (item.hasAlpha && item.mime === 'image/webp') {
        badges.appendChild(el('span', 'badge info', '투명 배경 유지'));
      }
      main.appendChild(badges);

      var orderRow = el('div', 'order-row');
      var up = el('button', 'btn order-btn move-up', '▲ 위로');
      up.type = 'button';
      up.disabled = idx === 0 || state.img.busy;
      up.setAttribute('aria-label', item.name + ' 위로 이동');
      up.addEventListener('click', function () { moveImgItem(idx, -1); });
      var down = el('button', 'btn order-btn move-down', '▼ 아래로');
      down.type = 'button';
      down.disabled = idx === items.length - 1 || state.img.busy;
      down.setAttribute('aria-label', item.name + ' 아래로 이동');
      down.addEventListener('click', function () { moveImgItem(idx, 1); });
      orderRow.appendChild(up);
      orderRow.appendChild(down);
      main.appendChild(orderRow);

      li.appendChild(main);
      list.appendChild(li);
    });
    updateImgHint();
  }

  function imagePageModeLabel(mode, marginMm) {
    var base = mode === 'a4-landscape' ? 'A4 가로' : (mode === 'original' ? '원본 크기 맞춤' : 'A4 세로');
    return base + ' · 여백 ' + (Number(marginMm) || 0) + 'mm';
  }

  async function runImagePdf() {
    if (state.img.busy || !state.img.items.length) return;
    var lib = window.PDFLib;
    if (!lib) { showAlert(els.imgAlert, [LIB_MISSING]); return; }
    var mode = els.imgPageSize.value;
    var marginMm = Number(els.imgMargin.value) || 0;
    showAlert(els.imgAlert, []);
    markBusy('img', true);
    renderImg();
    setStatus(els.imgProgress, 'PDF로 만드는 중…');
    document.documentElement.dataset.imgStatus = 'working';
    try {
      var out = await lib.PDFDocument.create();
      for (var i = 0; i < state.img.items.length; i++) {
        var item = state.img.items[i];
        var placed = null;
        if (item.kind === 'jpg') placed = await out.embedJpg(item.bytes);
        else placed = await out.embedPng(item.bytes);
        var place = C.computeImagePlacement({
          imgWidth: item.width,
          imgHeight: item.height,
          pageMode: mode,
          marginMm: marginMm
        });
        var page = out.addPage([place.pageWidth, place.pageHeight]);
        page.drawImage(placed, { x: place.x, y: place.y, width: place.width, height: place.height });
      }
      var bytes = await out.save();
      var blob = new Blob([bytes], { type: 'application/pdf' });
      var filename = state.img.items.length === 1
        ? C.buildPdfFilename(state.img.items[0].name, '-to-pdf', 'image')
        : ('modudot-images-' + C.stamp() + '.pdf');
      triggerDownload(blob, filename);
      setStatus(els.imgProgress, '✅ 이미지 ' + state.img.items.length + '장을 ' + imagePageModeLabel(mode, marginMm) + ' PDF로 만들었습니다 → ' + filename + ' (' + C.formatBytes(blob.size) + ')');
      document.documentElement.dataset.imgStatus = 'done';
    } catch (err) {
      setStatus(els.imgProgress, C.decodePdfError(err).message, true);
      document.documentElement.dataset.imgStatus = 'error';
    } finally {
      markBusy('img', false);
      renderImg();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 초기화                                                               */
  /* ------------------------------------------------------------------ */

  function bindEvents() {
    bindTabs();

    wireDropzone({ dropzone: els.mergeDropzone, pickBtn: els.mergePick, input: els.mergeInput, onFiles: addMergeFiles });
    wireDropzone({ dropzone: els.splitDropzone, pickBtn: els.splitPick, input: els.splitInput, onFiles: addSplitFile });
    wireDropzone({ dropzone: els.rotateDropzone, pickBtn: els.rotatePick, input: els.rotateInput, onFiles: addRotateFile });
    wireDropzone({ dropzone: els.imgDropzone, pickBtn: els.imgPick, input: els.imgInput, onFiles: addImgFiles });

    /* 합치기 */
    els.mergeRun.addEventListener('click', runMerge);
    els.mergeClear.addEventListener('click', clearMerge);

    /* 나누기 */
    els.splitMode.addEventListener('change', updateSplitUI);
    els.splitRange.addEventListener('input', updateSplitUI);
    els.splitAll.addEventListener('click', function () {
      if (!state.split.doc) return;
      var n = state.split.doc.pageCount;
      els.splitRange.value = n > 1 ? ('1-' + n) : '1';
      updateSplitUI();
    });
    els.splitRun.addEventListener('click', runSplit);
    els.splitZipBtn.addEventListener('click', downloadSplitZip);
    els.splitClear.addEventListener('click', clearSplitResults);

    /* 회전 */
    els.rotateTargetRadios.forEach(function (r) { r.addEventListener('change', updateRotateUI); });
    els.rotateAngleRadios.forEach(function (r) { r.addEventListener('change', updateRotateUI); });
    els.rotateRange.addEventListener('input', updateRotateUI);
    els.rotateRun.addEventListener('click', runRotate);

    /* 이미지 → PDF */
    els.imgPageSize.addEventListener('change', updateImgHint);
    els.imgMargin.addEventListener('change', updateImgHint);
    els.imgRun.addEventListener('click', runImagePdf);
    els.imgClear.addEventListener('click', clearImg);

    window.addEventListener('pagehide', function () {
      state.img.items.forEach(function (it) {
        if (it.thumbUrl) { try { URL.revokeObjectURL(it.thumbUrl); } catch (e) { /* 무시 */ } }
      });
    });
  }

  function init() {
    state.merge.busy = false;
    state.split.busy = false;
    state.rotate.busy = false;
    state.img.busy = false;

    bindEvents();

    var hashMap = { '#merge': 'merge', '#split': 'split', '#rotate': 'rotate', '#img2pdf': 'img', '#img': 'img' };
    var initial = hashMap[String(window.location.hash || '').toLowerCase()] || 'merge';
    selectTab(initial);

    renderMerge();
    renderSplitResults();
    updateSplitUI();
    updateRotateUI();
    renderImg();

    if (!window.PDFLib) {
      [els.mergeAlert, els.splitAlert, els.rotateAlert, els.imgAlert].forEach(function (node) {
        showAlert(node, [LIB_MISSING]);
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
