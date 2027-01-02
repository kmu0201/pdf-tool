/*
 * modudot PDF 생성·편집기 — 관공서·은행 제출용 스캔 PDF 화면 동작
 * ------------------------------------------------------------------
 *  · 스마트폰 서류 사진 여러 장(JPG·PNG·WebP) 추가 → EXIF 방향 자동 보정
 *  · 순서 드래그/위아래 이동 · 90° 회전 · 삭제
 *  · 보정 모드(원본 / 흑백 스캔풍 / 선명한 컬러)를 Canvas 픽셀에 직접 적용
 *  · 제출 용량 제한(제한 없음 / 2MB / 5MB / 10MB)에 맞춰 해상도·JPEG 품질 자동 하향
 *  · 로컬 pdf-lib으로 A4 한 장씩 담아 하나의 PDF로 즉시 다운로드
 *
 *  사진과 결과 PDF는 어떤 서버로도 전송되지 않습니다.
 */
(function () {
  'use strict';

  var S = window.PdfScanCore;
  if (!S) return;

  var $ = function (id) { return document.getElementById(id); };
  var LIB_MISSING = 'PDF 처리 라이브러리를 불러오지 못했습니다. 페이지를 새로 고침한 뒤 다시 시도해 주세요.';

  var els = {
    dropzone: $('scan-dropzone'), pick: $('scan-pick'), input: $('scan-input'), alert: $('scan-alert'),
    summary: $('scan-summary'), clear: $('scan-clear'), empty: $('scan-empty'), list: $('scan-list'),
    run: $('scan-run'), progress: $('scan-progress'), result: $('scan-result'),
    resultTitle: $('scan-result-title'), resultText: $('scan-result-text'),
    modeRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="scan-mode"]')),
    limitRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="scan-limit"]')),
    modeHint: $('scan-mode-hint')
  };

  var state = { items: [], seq: 0, busy: false };
  var dragFrom = -1;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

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

  function getRadioValue(list, fallback) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].checked) return list[i].value;
    }
    return fallback;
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

  function markBusy(flag) {
    state.busy = flag;
    document.documentElement.dataset.scanBusy = flag ? 'true' : 'false';
    els.run.disabled = flag || state.items.length === 0;
    els.clear.disabled = flag || state.items.length === 0;
    els.pick.disabled = flag;
  }

  function loadImageElement(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('사진을 열지 못했습니다. 파일이 손상되었거나 이미지가 아닐 수 있습니다.')); };
      img.src = url;
    });
  }

  /* EXIF 방향 정보를 반영해 바로 세운 비트맵(또는 <img>)을 돌려준다 */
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
      return await loadImageElement(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function bitmapSize(bmp) {
    return { width: bmp.width || bmp.naturalWidth || 0, height: bmp.height || bmp.naturalHeight || 0 };
  }

  async function addFiles(files) {
    if (state.busy) return;
    if (!files || !files.length) return;
    var problems = [];
    setStatus(els.progress, '사진을 준비하는 중…');
    document.documentElement.dataset.scanStatus = 'adding';
    try {
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        if (state.items.length >= S.MAX_FILES) {
          problems.push('한 번에 최대 ' + S.MAX_FILES + '장까지 넣을 수 있습니다.');
          break;
        }
        var v = S.validateScanFile({ name: file.name, type: file.type, size: file.size });
        if (!v.ok) {
          problems.push(file.name + ' — ' + v.message);
          continue;
        }
        try {
          var bytes = new Uint8Array(await file.arrayBuffer());
          var orientation = v.mime === 'image/jpeg' ? S.readJpegOrientation(bytes) : 1;
          var bmp = await getOrientedBitmap(file);
          var dim = bitmapSize(bmp);
          if (!dim.width || !dim.height) throw new Error('사진 크기를 읽지 못했습니다.');
          state.items.push({
            id: ++state.seq,
            name: file.name,
            size: file.size,
            mime: v.mime,
            orientation: orientation,
            width: dim.width,
            height: dim.height,
            rotation: 0,
            bitmap: bmp,
            thumbUrl: URL.createObjectURL(file)
          });
        } catch (e) {
          problems.push(file.name + ' — ' + (e && e.message ? e.message : '사진을 읽지 못했습니다.'));
        }
      }
    } finally {
      setStatus(els.progress, '');
      showAlert(problems);
      render();
    }
  }

  function moveItem(index, dir) {
    if (state.busy) return;
    var target = index + dir;
    if (target < 0 || target >= state.items.length) return;
    var tmp = state.items[index];
    state.items[index] = state.items[target];
    state.items[target] = tmp;
    render();
  }

  function reorder(from, to) {
    if (state.busy || from < 0 || to < 0 || from === to || from >= state.items.length || to >= state.items.length) return;
    var moved = state.items.splice(from, 1)[0];
    state.items.splice(to, 0, moved);
    render();
  }

  function rotateItem(id) {
    if (state.busy) return;
    state.items.forEach(function (it) {
      if (it.id === id) it.rotation = S.normalizeRotation(it.rotation + 90);
    });
    render();
  }

  function disposeItem(item) {
    if (!item) return;
    if (item.thumbUrl) { try { URL.revokeObjectURL(item.thumbUrl); } catch (e) { /* 무시 */ } }
    if (item.bitmap && typeof item.bitmap.close === 'function') { try { item.bitmap.close(); } catch (e) { /* 무시 */ } }
  }

  function removeItem(id) {
    if (state.busy) return;
    state.items = state.items.filter(function (it) {
      if (it.id === id) { disposeItem(it); return false; }
      return true;
    });
    render();
  }

  function clearAll() {
    if (state.busy) return;
    state.items.forEach(disposeItem);
    state.items = [];
    showAlert([]);
    setStatus(els.progress, '');
    els.result.hidden = true;
    delete document.documentElement.dataset.scanStatus;
    delete document.documentElement.dataset.scanPass;
    delete document.documentElement.dataset.scanBytes;
    delete document.documentElement.dataset.scanPages;
    render();
  }

  function mimeLabel(mime) {
    if (mime === 'image/jpeg') return 'JPG';
    if (mime === 'image/png') return 'PNG';
    if (mime === 'image/webp') return 'WebP';
    return mime;
  }

  function render() {
    var items = state.items;
    var total = items.reduce(function (s, it) { return s + it.size; }, 0);
    els.summary.textContent = items.length
      ? ('사진 ' + items.length + '장 · 원본 합계 ' + S.formatSize(total) + ' — 위에서부터 순서대로 A4 한 장씩 PDF에 담습니다.')
      : '아직 추가된 사진이 없습니다.';
    els.empty.hidden = items.length > 0;
    els.run.disabled = state.busy || items.length === 0;
    els.clear.disabled = state.busy || items.length === 0;

    clearNode(els.list);
    items.forEach(function (item, idx) {
      var li = el('li', 'file-item scan-item');
      li.dataset.id = String(item.id);
      li.draggable = !state.busy;

      li.addEventListener('dragstart', function (e) {
        dragFrom = idx;
        li.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          try { e.dataTransfer.setData('text/plain', String(item.id)); } catch (err) { /* 무시 */ }
        }
      });
      li.addEventListener('dragover', function (e) {
        if (dragFrom < 0) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        li.classList.add('is-drag-over');
      });
      li.addEventListener('dragleave', function () { li.classList.remove('is-drag-over'); });
      li.addEventListener('drop', function (e) {
        e.preventDefault();
        li.classList.remove('is-drag-over');
        if (dragFrom >= 0 && dragFrom !== idx) reorder(dragFrom, idx);
        dragFrom = -1;
      });
      li.addEventListener('dragend', function () {
        li.classList.remove('is-dragging');
        dragFrom = -1;
        var over = els.list.querySelectorAll('.is-drag-over');
        Array.prototype.forEach.call(over, function (n) { n.classList.remove('is-drag-over'); });
      });

      var thumb = el('div', 'thumb');
      var imgEl = document.createElement('img');
      imgEl.alt = '';
      imgEl.src = item.thumbUrl;
      imgEl.style.transform = 'rotate(' + item.rotation + 'deg)';
      thumb.appendChild(imgEl);
      li.appendChild(thumb);

      var main = el('div', 'file-main');
      var top = el('div', 'file-top');
      var headRow = el('div', 'file-head-row');
      headRow.appendChild(el('span', 'file-index' + (idx === 0 ? ' is-next' : ''), String(idx + 1)));
      headRow.appendChild(el('span', 'scan-drag-handle', '⠿'));
      var nameEl = el('p', 'file-name', item.name);
      nameEl.title = item.name;
      headRow.appendChild(nameEl);
      top.appendChild(headRow);

      var delBtn = el('button', 'btn icon-btn order-btn remove remove-item', '삭제');
      delBtn.type = 'button';
      delBtn.setAttribute('aria-label', item.name + ' 삭제');
      delBtn.disabled = state.busy;
      delBtn.addEventListener('click', function () { removeItem(item.id); });
      top.appendChild(delBtn);
      main.appendChild(top);

      var badges = el('div', 'badges');
      badges.appendChild(el('span', 'badge', mimeLabel(item.mime)));
      badges.appendChild(el('span', 'badge', item.width + ' × ' + item.height + 'px'));
      badges.appendChild(el('span', 'badge', S.formatSize(item.size)));
      if (item.orientation > 1) badges.appendChild(el('span', 'badge ok', 'EXIF 방향 보정'));
      if (item.rotation) badges.appendChild(el('span', 'badge info', '회전 ' + item.rotation + '°'));
      main.appendChild(badges);

      var orderRow = el('div', 'order-row');
      var up = el('button', 'btn order-btn move-up', '▲ 위로');
      up.type = 'button';
      up.disabled = idx === 0 || state.busy;
      up.setAttribute('aria-label', item.name + ' 위로 이동');
      up.addEventListener('click', function () { moveItem(idx, -1); });
      var down = el('button', 'btn order-btn move-down', '▼ 아래로');
      down.type = 'button';
      down.disabled = idx === items.length - 1 || state.busy;
      down.setAttribute('aria-label', item.name + ' 아래로 이동');
      down.addEventListener('click', function () { moveItem(idx, 1); });
      var rot = el('button', 'btn order-btn rotate-item', '↻ 90° 회전');
      rot.type = 'button';
      rot.disabled = state.busy;
      rot.setAttribute('aria-label', item.name + ' 90도 회전');
      rot.addEventListener('click', function () { rotateItem(item.id); });
      orderRow.appendChild(up);
      orderRow.appendChild(down);
      orderRow.appendChild(rot);
      main.appendChild(orderRow);
      main.appendChild(el('p', 'file-note', '목록을 끌어다 놓아도 순서를 바꿀 수 있습니다.'));

      li.appendChild(main);
      els.list.appendChild(li);
    });

    updateModeHint();
  }

  function updateModeHint() {
    if (!els.modeHint) return;
    var mode = S.modeById(getRadioValue(els.modeRadios, 'original'));
    els.modeHint.textContent = mode.hint;
  }

  /* 사진 1장을 회전·해상도 조정해 캔버스에 그리고, 보정 모드를 픽셀에 적용한다 */
  function drawScanCanvas(item, mode, maxSide) {
    var rot = S.normalizeRotation(item.rotation);
    var dims = S.rotateDimensions(item.width, item.height, rot);
    var fit = S.fitDimensions(dims.width, dims.height, maxSide);
    var canvas = document.createElement('canvas');
    canvas.width = fit.width;
    canvas.height = fit.height;
    var ctx = canvas.getContext('2d', { willReadFrequently: mode !== 'original' });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    var s = fit.width / dims.width;
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(rot * Math.PI / 180);
    ctx.drawImage(item.bitmap, -item.width * s / 2, -item.height * s / 2, item.width * s, item.height * s);
    ctx.restore();
    if (mode !== 'original') {
      var imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      S.applyScanFilter(imageData.data, mode);
      ctx.putImageData(imageData, 0, 0);
    }
    return canvas;
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(new Error('사진을 변환하지 못했습니다.'));
        }, type || 'image/jpeg', quality);
      } else {
        try {
          var data = canvas.toDataURL(type || 'image/jpeg', quality);
          var bin = atob(data.split(',')[1]);
          var arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          resolve(new Blob([arr], { type: type || 'image/jpeg' }));
        } catch (e) {
          reject(e);
        }
      }
    });
  }

  async function encodeAll(items, mode, setting) {
    var encoded = [];
    for (var i = 0; i < items.length; i++) {
      var canvas = drawScanCanvas(items[i], mode, setting.maxSide);
      var blob = await canvasToBlob(canvas, 'image/jpeg', setting.quality);
      var bytes = new Uint8Array(await blob.arrayBuffer());
      encoded.push({ bytes: bytes, width: canvas.width, height: canvas.height });
    }
    return encoded;
  }

  async function assemblePdf(encoded) {
    var lib = window.PDFLib;
    var pdfDoc = await lib.PDFDocument.create();
    for (var i = 0; i < encoded.length; i++) {
      var img = await pdfDoc.embedJpg(encoded[i].bytes);
      var place = S.computePagePlacement(encoded[i].width, encoded[i].height);
      var page = pdfDoc.addPage([place.pageWidth, place.pageHeight]);
      page.drawImage(img, { x: place.x, y: place.y, width: place.width, height: place.height });
    }
    pdfDoc.setTitle('관공서·은행 제출용 스캔 PDF');
    pdfDoc.setCreator('modudot PDF 생성·편집기');
    pdfDoc.setProducer('modudot');
    pdfDoc.setCreationDate(new Date());
    var bytes = await pdfDoc.save();
    return bytes;
  }

  function showResult(ok, title, text) {
    els.result.hidden = false;
    els.result.classList.toggle('is-fail', !ok);
    els.resultTitle.textContent = title;
    els.resultText.textContent = text;
  }

  async function runScan() {
    if (state.busy || !state.items.length) return;
    if (!window.PDFLib || !window.PDFLib.PDFDocument) { showAlert([LIB_MISSING]); return; }
    var mode = S.modeById(getRadioValue(els.modeRadios, 'original'));
    var limit = S.limitById(getRadioValue(els.limitRadios, 'none'));
    var items = state.items.slice();
    showAlert([]);
    els.result.hidden = true;
    markBusy(true);
    document.documentElement.dataset.scanStatus = 'working';
    delete document.documentElement.dataset.scanPass;
    setStatus(els.progress, '스캔 PDF를 준비하는 중…');
    try {
      var ladder = S.buildLadder(limit.bytes);
      var finalRes = null;
      for (var step = 0; step < ladder.length; step++) {
        var setting = ladder[step];
        setStatus(els.progress, '사진 ' + items.length + '장 보정·변환 중… (' + (step + 1) + '/' + ladder.length + ' · ' + setting.maxSide + 'px · 품질 ' + setting.quality.toFixed(2) + ')');
        var encoded = await encodeAll(items, mode.id, setting);
        var totalJpeg = encoded.reduce(function (s, e) { return s + e.bytes.length; }, 0);
        var estimate = S.estimatePdfBytes(encoded.map(function (e) { return e.bytes.length; }));
        if (limit.bytes > 0 && estimate > limit.bytes && step < ladder.length - 1) {
          continue;
        }
        setStatus(els.progress, 'PDF로 묶는 중…');
        var pdfBytes = await assemblePdf(encoded);
        finalRes = { bytes: pdfBytes, setting: setting, step: step, encoded: encoded, jpegTotal: totalJpeg };
        if (limit.bytes > 0 && pdfBytes.length > limit.bytes && step < ladder.length - 1) {
          continue;
        }
        break;
      }
      if (!finalRes) throw new Error('스캔 PDF를 만들지 못했습니다.');
      var filename = S.buildScanFilename(new Date());
      triggerDownload(new Blob([finalRes.bytes], { type: 'application/pdf' }), filename);
      var check = S.checkSizeText(finalRes.bytes.length, limit.bytes);
      var dims = finalRes.encoded[0];
      var detail = items.length + '페이지 · ' + check.text + ' · ' + dims.width + '×' + dims.height + 'px · 품질 ' + finalRes.setting.quality.toFixed(2) + ' (' + mode.short + ')';
      document.documentElement.dataset.scanStatus = check.ok ? 'done' : 'over';
      document.documentElement.dataset.scanPass = check.ok ? 'true' : 'false';
      document.documentElement.dataset.scanBytes = String(finalRes.bytes.length);
      document.documentElement.dataset.scanPages = String(items.length);
      document.documentElement.dataset.scanSteps = String(finalRes.step + 1);
      if (check.ok) {
        var adjusted = finalRes.step > 0 ? ' — 용량에 맞추려고 해상도·품질을 자동으로 낮췄습니다.' : '';
        showResult(true, '✅ 스캔 PDF를 만들었습니다 — ' + filename, detail + adjusted);
        setStatus(els.progress, '저장 완료 — ' + filename + ' (' + check.text + ')');
      } else {
        showResult(false, '⚠️ 제출 용량 제한을 맞추지 못했습니다 — ' + check.text, detail +
          ' — 가장 작은 설정(' + finalRes.setting.maxSide + 'px · 품질 ' + finalRes.setting.quality.toFixed(2) + ')까지 낮췄지만 ' +
          limit.label + '를 넘습니다. 사진 장수를 줄이거나 보정 모드를 "흑백 스캔풍"으로 바꿔 다시 시도해 주세요.');
        setStatus(els.progress, '저장 완료(용량 초과) — ' + filename + ' (' + check.text + ')', true);
      }
    } catch (err) {
      document.documentElement.dataset.scanStatus = 'error';
      setStatus(els.progress, '스캔 PDF 생성에 실패했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'), true);
    } finally {
      markBusy(false);
      render();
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
      if (files.length) addFiles(files);
    });
    ['dragenter', 'dragover'].forEach(function (evName) {
      dz.addEventListener(evName, function (e) {
        e.preventDefault();
        dz.classList.add('is-dragover');
      });
    });
    ['dragleave', 'dragend'].forEach(function (evName) {
      dz.addEventListener(evName, function () { dz.classList.remove('is-dragover'); });
    });
    dz.addEventListener('drop', function (e) {
      e.preventDefault();
      dz.classList.remove('is-dragover');
      var files = e.dataTransfer ? Array.prototype.slice.call(e.dataTransfer.files || []) : [];
      if (files.length) addFiles(files);
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  function bindEvents() {
    wireDropzone();
    els.modeRadios.forEach(function (r) { r.addEventListener('change', updateModeHint); });
    els.run.addEventListener('click', runScan);
    els.clear.addEventListener('click', clearAll);
  }

  function init() {
    bindEvents();
    render();
    document.documentElement.dataset.scanReady = 'true';
  }

  window.PdfScanApp = {
    getState: function () {
      return {
        items: state.items.map(function (it) {
          return { id: it.id, name: it.name, width: it.width, height: it.height, orientation: it.orientation, rotation: it.rotation };
        }),
        busy: state.busy
      };
    },
    addFiles: addFiles,
    clearAll: clearAll,
    buildCanvas: drawScanCanvas
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
