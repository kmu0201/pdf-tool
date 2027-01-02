/*
 * modudot PDF 생성·편집기 — 이사·전세 입주 하자 기록지 화면 동작
 * ------------------------------------------------------------------
 *  · 주소·호수, 점검일, 작성자, 수신자(집주인 / 중개사 / 집주인·중개사) 입력
 *  · 하자 항목 여러 개: 공간 선택, 상태 설명, 촬영일시·위치 메모, 사진 1~2장 첨부
 *  · 사진은 브라우저 Canvas로 긴 변 1200px·JPEG 품질 0.82로 자동 리사이즈·압축
 *  · 표지 정보 + 번호별 사진·설명 카드 + 확인 문구·서명 칸이 담긴 A4 한글 PDF 저장
 *  · 같은 렌더러로 A4 미리보기를 보여 주며, 입력값과 사진은 서버로 전송하지 않는다
 */
(function () {
  'use strict';

  var R = window.PdfReportCore;
  if (!R) return;

  var $ = function (id) { return document.getElementById(id); };
  var LIB_MISSING = 'PDF 처리 라이브러리를 불러오지 못했어요. 페이지를 새로 고침한 뒤 다시 시도해 주세요.';

  var PAGE = { w: 794, h: 1123 };
  var PDF_SCALE = 2;
  var PDF_A4 = { w: 595.28, h: 841.89 };
  var M = { left: 56, right: 56, top: 46, bottom: 56 };
  var CONTENT_W = PAGE.w - M.left - M.right;
  var BODY_TOP = M.top + 20 + 16;
  var CONT_INDENT = 28;
  var CARD_PAD = 16;
  var PHOTO_W = 319;
  var PHOTO_H = 214;
  var PHOTO_GAP = 12;
  var COL = {
    navy: '#0b2545', emerald: '#0e9f6e', emeraldDark: '#0a7d57', emeraldSoft: '#e6f7f0', emeraldText: '#175c44',
    text: '#101828', text2: '#344054', muted: '#667085', placeholder: '#98a2b3',
    line: '#cbd5e1', lineStrong: '#94a3b8', lineSoft: '#e9eef5', soft: '#f4f7fb', white: '#ffffff',
    boxBg: '#f1f5fa', warnText: '#7a4a05'
  };
  var FONT = '"Pretendard", "Pretendard Variable", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", "맑은 고딕", "Noto Sans CJK KR", "Noto Sans KR", sans-serif';

  var els = {
    address: $('report-address'), date: $('report-date'), author: $('report-author'),
    recipientRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="report-recipient"]')),
    list: $('defect-list'), addBtn: $('add-defect'), alert: $('report-alert'),
    pdfBtn: $('report-pdf'), resetBtn: $('report-reset'), status: $('report-status'),
    preview: $('report-preview'), chip: $('report-summary-chip'), empty: $('report-empty')
  };

  var seq = 0;
  var state = {
    defects: []
  };
  var imgCache = {};
  var busy = false;
  var previewTimer = null;
  var previewSeq = 0;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function font(weight, size) {
    return weight + ' ' + size + 'px ' + FONT;
  }

  function rrect(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function wrapLines(ctx, text, maxWidth, maxLines) {
    var out = [];
    var paragraphs = String(text === undefined || text === null ? '' : text).split('\n');
    for (var p = 0; p < paragraphs.length; p++) {
      var line = '';
      var words = paragraphs[p].split(/\s+/);
      for (var w = 0; w < words.length; w++) {
        var word = words[w];
        if (!word) continue;
        var test = line ? line + ' ' + word : word;
        if (ctx.measureText(test).width <= maxWidth) { line = test; continue; }
        if (line) { out.push(line); line = ''; }
        if (ctx.measureText(word).width <= maxWidth) { line = word; continue; }
        var chunk = '';
        for (var ci = 0; ci < word.length; ci++) {
          var t2 = chunk + word.charAt(ci);
          if (ctx.measureText(t2).width <= maxWidth) chunk = t2;
          else { out.push(chunk); chunk = word.charAt(ci); }
        }
        line = chunk;
      }
      out.push(line);
    }
    if (maxLines && out.length > maxLines) {
      out = out.slice(0, maxLines);
      var last = out[maxLines - 1];
      while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
      out[maxLines - 1] = last + '…';
    }
    return out;
  }

  /* ---------------- 화면: 하자 항목 편집 ---------------- */

  function newDefect() {
    return { id: ++seq, space: 'living', desc: '', memo: '', photos: [] };
  }

  function findDefect(id) {
    for (var i = 0; i < state.defects.length; i++) {
      if (state.defects[i].id === id) return state.defects[i];
    }
    return null;
  }

  function getRecipient() {
    for (var i = 0; i < els.recipientRadios.length; i++) {
      if (els.recipientRadios[i].checked) return els.recipientRadios[i].value;
    }
    return 'landlord';
  }

  function showAlert(messages) {
    clearNode(els.alert);
    if (!messages || !messages.length) { els.alert.hidden = true; return; }
    messages.forEach(function (m) { els.alert.appendChild(el('p', 'alert-line', m)); });
    els.alert.hidden = false;
  }

  function setStatus(text, isError) {
    if (!els.status) return;
    els.status.textContent = text || '';
    els.status.classList.toggle('is-error', !!isError);
  }

  function updateSummary() {
    var report = readReport();
    var sum = R.summarize(report);
    if (els.chip) els.chip.textContent = '하자 ' + sum.defectCount + '건 · 사진 ' + sum.photoCount + '장';
  }

  function renderList() {
    clearNode(els.list);
    if (els.empty) els.empty.hidden = state.defects.length > 0;

    state.defects.forEach(function (d, idx) {
      var li = el('li', 'defect-card');
      li.dataset.id = String(d.id);

      var head = el('div', 'defect-head');
      head.appendChild(el('span', 'defect-no', '하자 ' + (idx + 1)));
      var tools = el('div', 'defect-tools');
      var up = el('button', 'btn order-btn move-up', '▲ 위로');
      up.type = 'button';
      up.disabled = idx === 0;
      up.setAttribute('aria-label', '하자 ' + (idx + 1) + ' 위로 이동');
      up.addEventListener('click', function () { moveDefect(idx, -1); });
      var down = el('button', 'btn order-btn move-down', '▼ 아래로');
      down.type = 'button';
      down.disabled = idx === state.defects.length - 1;
      down.setAttribute('aria-label', '하자 ' + (idx + 1) + ' 아래로 이동');
      down.addEventListener('click', function () { moveDefect(idx, 1); });
      var rm = el('button', 'btn order-btn remove remove-defect', '삭제');
      rm.type = 'button';
      rm.setAttribute('aria-label', '하자 ' + (idx + 1) + ' 삭제');
      rm.addEventListener('click', function () { removeDefect(d.id); });
      tools.appendChild(up);
      tools.appendChild(down);
      tools.appendChild(rm);
      head.appendChild(tools);
      li.appendChild(head);

      var grid = el('div', 'form-grid');
      var fSpace = el('div', 'field-group');
      var lSpace = el('label', '', '공간');
      lSpace.htmlFor = 'defect-space-' + d.id;
      fSpace.appendChild(lSpace);
      var sel = document.createElement('select');
      sel.id = 'defect-space-' + d.id;
      sel.className = 'defect-space';
      R.SPACES.forEach(function (sp) {
        var opt = document.createElement('option');
        opt.value = sp.id;
        opt.textContent = sp.label;
        if (sp.id === d.space) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener('change', function () { d.space = sel.value; schedulePreview(); });
      fSpace.appendChild(sel);
      grid.appendChild(fSpace);

      var fMemo = el('div', 'field-group');
      var lMemo = el('label', '', '촬영일시·위치 메모');
      lMemo.htmlFor = 'defect-memo-' + d.id;
      fMemo.appendChild(lMemo);
      var memo = document.createElement('input');
      memo.type = 'text';
      memo.id = 'defect-memo-' + d.id;
      memo.className = 'defect-memo';
      memo.maxLength = R.MEMO_MAX;
      memo.placeholder = '예: 2026-12-20 14:30 · 거실 창가 쪽';
      memo.value = d.memo || '';
      memo.autocomplete = 'off';
      memo.addEventListener('input', function () { d.memo = memo.value; schedulePreview(); });
      fMemo.appendChild(memo);
      grid.appendChild(fMemo);

      var fDesc = el('div', 'field-group field-span-2');
      var lDesc = el('label', '', '상태 설명');
      lDesc.htmlFor = 'defect-desc-' + d.id;
      fDesc.appendChild(lDesc);
      var desc = document.createElement('textarea');
      desc.id = 'defect-desc-' + d.id;
      desc.className = 'defect-desc';
      desc.rows = 2;
      desc.maxLength = R.DESC_MAX;
      desc.placeholder = '예: 거실 벽면 아래쪽 도배 들뜸과 곰팡이 흔적 (가로 30cm)';
      desc.value = d.desc || '';
      desc.addEventListener('input', function () { d.desc = desc.value; schedulePreview(); });
      fDesc.appendChild(desc);
      grid.appendChild(fDesc);
      li.appendChild(grid);

      /* 사진 첨부 */
      var photoField = el('div', 'defect-photo-field');
      var pLabel = el('span', 'field-label', '사진 ');
      pLabel.appendChild(el('small', '', '(최대 ' + R.MAX_PHOTOS + '장 · 자동 리사이즈·압축)'));
      photoField.appendChild(pLabel);
      var row = el('div', 'defect-photo-row');
      var thumbs = el('div', 'defect-thumbs');
      d.photos.forEach(function (ph, pi) {
        var t = el('div', 'defect-thumb');
        var img = document.createElement('img');
        img.src = ph.dataUrl;
        img.alt = '하자 ' + (idx + 1) + ' 사진 ' + (pi + 1);
        t.appendChild(img);
        t.appendChild(el('span', 'defect-thumb-no', '사진 ' + (pi + 1)));
        var x = el('button', 'defect-thumb-remove', '×');
        x.type = 'button';
        x.setAttribute('aria-label', '하자 ' + (idx + 1) + ' 사진 ' + (pi + 1) + ' 삭제');
        x.addEventListener('click', function () {
          d.photos.splice(pi, 1);
          renderList();
          schedulePreview();
        });
        t.appendChild(x);
        thumbs.appendChild(t);
      });
      row.appendChild(thumbs);

      var addPhotoLabel = el('label', 'btn ghost tiny add-photo', '📷 사진 추가');
      addPhotoLabel.htmlFor = 'defect-photo-' + d.id;
      var fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.id = 'defect-photo-' + d.id;
      fileInput.className = 'defect-photo-input';
      fileInput.accept = 'image/jpeg,image/png,image/webp';
      fileInput.multiple = true;
      fileInput.hidden = true;
      fileInput.addEventListener('change', function () {
        var files = Array.prototype.slice.call(fileInput.files || []);
        fileInput.value = '';
        if (files.length) addPhotos(d.id, files);
      });
      addPhotoLabel.addEventListener('click', function (e) {
        e.preventDefault();
        fileInput.click();
      });
      row.appendChild(addPhotoLabel);
      row.appendChild(fileInput);
      if (d.photos.length >= R.MAX_PHOTOS) addPhotoLabel.classList.add('is-disabled');
      photoField.appendChild(row);
      li.appendChild(photoField);

      els.list.appendChild(li);
    });
    updateSummary();
  }

  function moveDefect(idx, dir) {
    var to = idx + dir;
    if (to < 0 || to >= state.defects.length) return;
    var tmp = state.defects[idx];
    state.defects[idx] = state.defects[to];
    state.defects[to] = tmp;
    renderList();
    schedulePreview();
  }

  function removeDefect(id) {
    state.defects = state.defects.filter(function (d) { return d.id !== id; });
    renderList();
    schedulePreview();
  }

  function addDefect() {
    if (state.defects.length >= R.MAX_DEFECTS) {
      showAlert(['하자 항목은 최대 ' + R.MAX_DEFECTS + '개까지 추가할 수 있습니다.']);
      return;
    }
    showAlert([]);
    state.defects.push(newDefect());
    renderList();
    schedulePreview();
    var cards = els.list.querySelectorAll('.defect-card');
    var last = cards[cards.length - 1];
    if (last) {
      var desc = last.querySelector('.defect-desc');
      if (desc) desc.focus();
    }
  }

  /* 사진 읽기 → EXIF 방향 반영 → 긴 변 1200px·JPEG 0.82로 축소·압축 */
  function loadImageUrl(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('사진을 열지 못했어요.')); };
      img.src = url;
    });
  }

  async function getOrientedBitmap(blob) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
      catch (e1) {
        try { return await createImageBitmap(blob); } catch (e2) { /* <img> 폴백 */ }
      }
    }
    var url = URL.createObjectURL(blob);
    try { return await loadImageUrl(url); } finally { URL.revokeObjectURL(url); }
  }

  async function compressPhoto(file) {
    var name = String(file.name || '');
    var ext = (name.indexOf('.') >= 0 ? name.split('.').pop() : '').toLowerCase();
    var type = String(file.type || '').toLowerCase();
    var okExt = ['jpg', 'jpeg', 'jfif', 'png', 'webp'].indexOf(ext) >= 0;
    var okType = ['image/jpeg', 'image/png', 'image/webp'].indexOf(type) >= 0;
    if (!okExt && !okType) throw new Error('JPG · PNG · WebP 사진만 첨부할 수 있어요.');
    if (!file.size || file.size > 30 * 1024 * 1024) throw new Error('30MB 넘는 사진은 첨부할 수 없어요.');
    var bmp = await getOrientedBitmap(file);
    try {
      var w = bmp.width || bmp.naturalWidth || 0;
      var h = bmp.height || bmp.naturalHeight || 0;
      if (!w || !h) throw new Error('사진 크기를 읽지 못했어요.');
      var maxSide = 1200;
      var scale = Math.min(1, maxSide / Math.max(w, h));
      var cw = Math.max(1, Math.round(w * scale));
      var ch = Math.max(1, Math.round(h * scale));
      var canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(bmp, 0, 0, cw, ch);
      var dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      return { dataUrl: dataUrl, width: cw, height: ch, name: name };
    } finally {
      if (bmp && typeof bmp.close === 'function') { try { bmp.close(); } catch (e) { /* 무시 */ } }
    }
  }

  async function addPhotos(defectId, files) {
    var d = findDefect(defectId);
    if (!d) return;
    var problems = [];
    var room = R.MAX_PHOTOS - d.photos.length;
    if (room <= 0) {
      showAlert(['하자 항목당 사진은 최대 ' + R.MAX_PHOTOS + '장까지 첨부할 수 있습니다.']);
      return;
    }
    if (files.length > room) problems.push('하자 항목당 사진은 최대 ' + R.MAX_PHOTOS + '장까지라 앞의 ' + room + '장만 첨부했습니다.');
    for (var i = 0; i < files.length && i < room; i++) {
      try {
        var ph = await compressPhoto(files[i]);
        d.photos.push(ph);
      } catch (e) {
        problems.push(files[i].name + ' — ' + (e && e.message ? e.message : '사진을 읽지 못했어요.'));
      }
    }
    showAlert(problems);
    renderList();
    schedulePreview();
  }

  function readReport() {
    return {
      address: els.address ? els.address.value : '',
      date: els.date ? els.date.value : '',
      author: els.author ? els.author.value : '',
      recipient: getRecipient(),
      defects: state.defects.map(function (d) {
        return { space: d.space, desc: d.desc, memo: d.memo, photos: d.photos.slice() };
      })
    };
  }

  /* ---------------- A4 레이아웃 (plan → draw) ---------------- */

  function measureCard(ctx, defect) {
    var innerW = CONTENT_W - CARD_PAD * 2;
    ctx.font = font(500, 13);
    var descLines = defect.desc.trim()
      ? wrapLines(ctx, defect.desc.trim(), innerW, 14)
      : ['(상태 설명 없음)'];
    ctx.font = font(500, 11);
    var memoLines = defect.memo.trim()
      ? wrapLines(ctx, '촬영일시·위치: ' + defect.memo.trim(), innerW, 2)
      : [];
    var headH = 28;
    var memoH = memoLines.length ? 6 + memoLines.length * 16 : 0;
    var descH = 8 + descLines.length * 20;
    var photoH = defect.photos.length ? 12 + PHOTO_H : 0;
    var cardH = 14 + headH + memoH + descH + photoH + 14;
    return { descLines: descLines, memoLines: memoLines, cardH: cardH };
  }

  function planReport(ctx, model) {
    var pages = [];
    var bottom = PAGE.h - M.bottom - 10;
    var y = 0;

    function openPage() {
      var idx = pages.length;
      var pg = { cont: idx > 0, cards: [], confirm: null };
      pages.push(pg);
      if (idx === 0) {
        pg.titleY = BODY_TOP + 26;
        pg.subY = BODY_TOP + 26 + 24;
        var infoTop = BODY_TOP + 26 + 36;
        ctx.font = font(600, 12);
        var addrLines = wrapLines(ctx, model.address, CONTENT_W - 104 - 22, 2);
        var addrRowH = 14 + addrLines.length * 17 + 8;
        var rowB = 32;
        var rowC = 32;
        var infoH = addrRowH + rowB + rowC;
        pg.info = { y: infoTop, h: infoH, addrRowH: addrRowH, rowB: rowB, rowC: rowC, addrLines: addrLines };
        y = infoTop + infoH + 18;
        pg.sectionY = y + 15;
        pg.dividerY = y + 24;
        y = pg.dividerY + 14;
      } else {
        pg.contY = BODY_TOP + 12;
        y = BODY_TOP + CONT_INDENT;
      }
      return pg;
    }

    var page = openPage();

    if (model.defects.length === 0) {
      var emptyH = 76;
      if (y + emptyH > bottom) page = openPage();
      page.emptyBox = { y: y, h: emptyH };
      y += emptyH + 14;
    } else {
      for (var i = 0; i < model.defects.length; i++) {
        var m = measureCard(ctx, model.defects[i]);
        if (y + m.cardH > bottom && page.cards.length > 0) page = openPage();
        page.cards.push({ i: i, y: y, cardH: m.cardH, descLines: m.descLines, memoLines: m.memoLines });
        y += m.cardH + 12;
      }
    }

    /* 확인 문구 + 서명 */
    ctx.font = font(500, 12);
    var confirmLines = wrapLines(ctx, model.confirmText, CONTENT_W - 28, 4);
    var confirmBoxH = 14 + confirmLines.length * 19 + 12;
    var sigH = 86;
    var noteLines = [model.disclaimer, '점검일: ' + model.date + ' · ' + model.photoNote];
    var blockH = 24 + confirmBoxH + 14 + sigH + 16 + noteLines.length * 15;
    if (y + blockH > bottom && (page.cards.length > 0 || page.emptyBox)) page = openPage();
    page.confirm = {
      headingY: y + 14,
      boxY: y + 22,
      boxH: confirmBoxH,
      lines: confirmLines,
      sigY: y + 22 + confirmBoxH + 14,
      sigH: sigH,
      noteY: y + 22 + confirmBoxH + 14 + sigH + 18,
      noteLines: noteLines
    };

    return { pages: pages };
  }

  function drawTopLine(ctx, model) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = COL.navy;
    ctx.font = font(800, 11.5);
    ctx.fillText('modudot · 이사·전세 입주 하자 기록지', M.left, M.top + 10);
    ctx.fillStyle = COL.muted;
    ctx.font = font(600, 11);
    ctx.textAlign = 'right';
    ctx.fillText('점검일 ' + model.date, PAGE.w - M.right, M.top + 10);
    ctx.strokeStyle = COL.navy;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(M.left, M.top + 20);
    ctx.lineTo(PAGE.w - M.right, M.top + 20);
    ctx.stroke();
    ctx.textAlign = 'left';
  }

  function drawFooter(ctx, pageNo, totalPages) {
    var y = PAGE.h - 32;
    ctx.strokeStyle = COL.lineSoft;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(M.left, y - 14);
    ctx.lineTo(PAGE.w - M.right, y - 14);
    ctx.stroke();
    ctx.font = font(600, 10);
    ctx.fillStyle = COL.muted;
    ctx.textAlign = 'left';
    ctx.fillText('입주 하자 기록지 — 입주 시점 상태 확인용 · modudot', M.left, y);
    ctx.textAlign = 'right';
    ctx.fillText(pageNo + ' / ' + totalPages, PAGE.w - M.right, y);
    ctx.textAlign = 'left';
  }

  function drawInfoTable(ctx, pg, model) {
    var x = M.left;
    var w = CONTENT_W;
    var y = pg.info.y;
    var addrRowH = pg.info.addrRowH;
    var rowB = pg.info.rowB;
    var rowC = pg.info.rowC;

    ctx.fillStyle = COL.white;
    ctx.fillRect(x, y, w, pg.info.h);
    ctx.strokeStyle = COL.lineStrong;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, pg.info.h - 1);

    function labelCell(lx, ly, lw, lh, text) {
      ctx.fillStyle = COL.soft;
      ctx.fillRect(lx, ly, lw, lh);
      ctx.strokeStyle = COL.line;
      ctx.lineWidth = 1;
      ctx.strokeRect(lx, ly, lw, lh);
      ctx.font = font(800, 11);
      ctx.fillStyle = COL.navy;
      ctx.textAlign = 'left';
      ctx.fillText(text, lx + 10, ly + lh / 2 + 4);
    }
    function valueCell(vx, vy, vw, vh, text, bold) {
      ctx.strokeStyle = COL.line;
      ctx.lineWidth = 1;
      ctx.strokeRect(vx, vy, vw, vh);
      ctx.font = font(bold ? 800 : 600, 12.5);
      ctx.fillStyle = COL.text;
      ctx.textAlign = 'left';
      ctx.fillText(text, vx + 12, vy + vh / 2 + 4);
    }

    /* Row 1: 주소·호수 */
    labelCell(x, y, 104, addrRowH, '주소·호수');
    ctx.strokeStyle = COL.line;
    ctx.strokeRect(x + 104, y, w - 104, addrRowH);
    ctx.font = font(700, 12.5);
    ctx.fillStyle = COL.text;
    for (var a = 0; a < pg.info.addrLines.length; a++) {
      ctx.fillText(pg.info.addrLines[a], x + 104 + 12, y + 21 + a * 17);
    }

    /* Row 2: 점검일 | 작성자 */
    var half = w / 2;
    var y2 = y + addrRowH;
    labelCell(x, y2, 70, rowB, '점검일');
    valueCell(x + 70, y2, half - 70, rowB, model.date, true);
    labelCell(x + half, y2, 70, rowB, '작성자');
    valueCell(x + half + 70, y2, half - 70, rowB, model.author, false);

    /* Row 3: 수신자 | 하자 항목 */
    var y3 = y2 + rowB;
    labelCell(x, y3, 70, rowC, '수신자');
    valueCell(x + 70, y3, half - 70, rowC, model.recipientLabel, true);
    labelCell(x + half, y3, 70, rowC, '하자 항목');
    var countText = model.defectCount + '건' + (model.photoCount ? ' · 사진 ' + model.photoCount + '장' : '');
    valueCell(x + half + 70, y3, half - 70, rowC, countText, false);
  }

  function drawPhotoBox(ctx, boxX, boxY, photo, no) {
    ctx.fillStyle = COL.boxBg;
    rrect(ctx, boxX, boxY, PHOTO_W, PHOTO_H, 8);
    ctx.fill();
    ctx.strokeStyle = COL.line;
    ctx.lineWidth = 1;
    ctx.stroke();
    var img = imgCache[photo.dataUrl];
    if (img) {
      var fit = R.fitInto(photo.width, photo.height, PHOTO_W - 14, PHOTO_H - 14);
      try {
        ctx.drawImage(img, boxX + 7 + fit.x, boxY + 7 + fit.y, fit.width, fit.height);
      } catch (e) { /* 이미지 그리기 실패 시 빈 상자 유지 */ }
    } else {
      ctx.font = font(600, 11);
      ctx.fillStyle = COL.placeholder;
      ctx.textAlign = 'center';
      ctx.fillText('사진 ' + no, boxX + PHOTO_W / 2, boxY + PHOTO_H / 2);
      ctx.textAlign = 'left';
    }
    /* 사진 번호 라벨 */
    var label = '사진 ' + no;
    ctx.font = font(800, 10);
    var lw = ctx.measureText(label).width + 14;
    ctx.fillStyle = 'rgba(11, 37, 69, 0.78)';
    rrect(ctx, boxX + 8, boxY + 8, lw, 18, 9);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, boxX + 8 + 7, boxY + 8 + 13);
  }

  function drawCard(ctx, model, placed) {
    var d = model.defects[placed.i];
    var x = M.left;
    var y = placed.y;
    var w = CONTENT_W;

    ctx.fillStyle = COL.white;
    rrect(ctx, x, y, w, placed.cardH, 12);
    ctx.fill();
    ctx.strokeStyle = '#cfd8e6';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    /* 번호 원 + 공간 칩 */
    var cx = x + CARD_PAD + 13;
    var cy = y + 14 + 14;
    ctx.beginPath();
    ctx.arc(cx, cy, 13, 0, Math.PI * 2);
    ctx.fillStyle = COL.navy;
    ctx.fill();
    ctx.font = font(800, 12.5);
    ctx.fillStyle = COL.white;
    ctx.textAlign = 'center';
    ctx.fillText(String(d.no), cx, cy + 4.5);
    ctx.textAlign = 'left';

    ctx.font = font(800, 11.5);
    var chipText = d.spaceLabel;
    var chipW = ctx.measureText(chipText).width + 22;
    var chipX = x + CARD_PAD + 34;
    var chipY = y + 14 + 2;
    ctx.fillStyle = COL.emeraldSoft;
    rrect(ctx, chipX, chipY, chipW, 24, 12);
    ctx.fill();
    ctx.strokeStyle = '#c6ecdc';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = COL.emeraldDark;
    ctx.fillText(chipText, chipX + 11, chipY + 16.5);

    var ty = y + 14 + 28;

    /* 촬영일시·위치 메모 */
    if (placed.memoLines.length) {
      ctx.font = font(500, 11);
      ctx.fillStyle = COL.text2;
      for (var m = 0; m < placed.memoLines.length; m++) {
        ctx.fillText(placed.memoLines[m], x + CARD_PAD, ty + 11 + m * 16);
      }
      ty += placed.memoLines.length * 16 + 6;
    }

    /* 상태 설명 */
    ty += 8;
    ctx.font = font(500, 13);
    var isEmptyDesc = !d.desc.trim();
    ctx.fillStyle = isEmptyDesc ? COL.placeholder : COL.text;
    for (var l = 0; l < placed.descLines.length; l++) {
      ctx.fillText(placed.descLines[l], x + CARD_PAD, ty + 13 + l * 20);
    }
    ty += placed.descLines.length * 20;

    /* 사진 1~2장 */
    if (d.photos.length) {
      ty += 12;
      for (var p = 0; p < d.photos.length; p++) {
        drawPhotoBox(ctx, x + CARD_PAD + p * (PHOTO_W + PHOTO_GAP), ty, d.photos[p], p + 1);
      }
    }
  }

  function drawConfirm(ctx, model, pg) {
    var c = pg.confirm;
    ctx.font = font(800, 14);
    ctx.fillStyle = COL.navy;
    ctx.textAlign = 'left';
    ctx.fillText('확인 및 서명', M.left, c.headingY);

    ctx.fillStyle = COL.emeraldSoft;
    rrect(ctx, M.left, c.boxY, CONTENT_W, c.boxH, 10);
    ctx.fill();
    ctx.strokeStyle = '#c6ecdc';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.font = font(500, 12);
    ctx.fillStyle = COL.emeraldText;
    for (var i = 0; i < c.lines.length; i++) {
      ctx.fillText(c.lines[i], M.left + 14, c.boxY + 23 + i * 19);
    }

    /* 서명 칸 3개 */
    var gap = 10;
    var boxW = (CONTENT_W - gap * 2) / 3;
    model.signatures.forEach(function (sig, idx) {
      var bx = M.left + idx * (boxW + gap);
      var by = c.sigY;
      ctx.fillStyle = COL.white;
      rrect(ctx, bx, by, boxW, c.sigH, 8);
      ctx.fill();
      ctx.strokeStyle = COL.line;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = font(800, 11.5);
      ctx.fillStyle = COL.navy;
      ctx.fillText(sig.role, bx + 12, by + 22);
      ctx.font = font(500, 11);
      ctx.fillStyle = COL.text2;
      ctx.fillText('성명: ' + (sig.name || '____________'), bx + 12, by + 46);
      ctx.fillText('서명:', bx + 12, by + 72);
      ctx.strokeStyle = COL.lineStrong;
      ctx.beginPath();
      ctx.moveTo(bx + 46, by + 74);
      ctx.lineTo(bx + boxW - 12, by + 74);
      ctx.stroke();
    });

    ctx.font = font(600, 10);
    ctx.fillStyle = COL.muted;
    for (var n = 0; n < c.noteLines.length; n++) {
      ctx.fillText('※ ' + c.noteLines[n], M.left, c.noteY + n * 15);
    }
  }

  function drawReportPage(ctx, model, pg, pageNo, totalPages) {
    drawTopLine(ctx, model);
    if (!pg.cont) {
      ctx.textAlign = 'center';
      ctx.font = font(800, 27);
      ctx.fillStyle = COL.navy;
      ctx.fillText(model.title, PAGE.w / 2, pg.titleY);
      ctx.font = font(500, 12.5);
      ctx.fillStyle = COL.muted;
      ctx.fillText(model.subtitle, PAGE.w / 2, pg.subY);
      ctx.textAlign = 'left';
      drawInfoTable(ctx, pg, model);

      ctx.font = font(800, 15);
      ctx.fillStyle = COL.navy;
      ctx.fillText('하자 내역', M.left, pg.sectionY);
      ctx.font = font(600, 11);
      ctx.fillStyle = COL.muted;
      ctx.textAlign = 'right';
      ctx.fillText('총 ' + model.defectCount + '건', PAGE.w - M.right, pg.sectionY);
      ctx.textAlign = 'left';
      ctx.strokeStyle = COL.navy;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(M.left, pg.dividerY);
      ctx.lineTo(PAGE.w - M.right, pg.dividerY);
      ctx.stroke();
    } else {
      ctx.font = font(800, 15);
      ctx.fillStyle = COL.navy;
      ctx.textAlign = 'left';
      ctx.fillText('이사·전세 입주 하자 기록지 (계속)', M.left, pg.contY);
    }

    if (pg.emptyBox) {
      ctx.fillStyle = COL.soft;
      rrect(ctx, M.left, pg.emptyBox.y, CONTENT_W, pg.emptyBox.h, 10);
      ctx.fill();
      ctx.strokeStyle = COL.line;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = font(600, 12);
      ctx.fillStyle = COL.muted;
      ctx.textAlign = 'center';
      ctx.fillText('등록된 하자 항목이 없습니다. 하자를 추가하면 번호별 사진·설명 카드가 여기에 정리됩니다.', PAGE.w / 2, pg.emptyBox.y + 42);
      ctx.textAlign = 'left';
    }

    for (var i = 0; i < pg.cards.length; i++) {
      drawCard(ctx, model, pg.cards[i]);
    }

    if (pg.confirm) drawConfirm(ctx, model, pg);
    drawFooter(ctx, pageNo, totalPages);
  }

  function preloadPhotos(model) {
    var jobs = [];
    model.defects.forEach(function (d) {
      d.photos.forEach(function (ph) {
        if (!imgCache[ph.dataUrl]) {
          jobs.push(loadImageUrl(ph.dataUrl).then(function (img) {
            imgCache[ph.dataUrl] = img;
          }).catch(function () { /* 실패한 사진은 빈 상자로 */ }));
        }
      });
    });
    return Promise.all(jobs);
  }

  async function drawReportPages(model, scale) {
    await preloadPhotos(model);
    var probe = document.createElement('canvas').getContext('2d');
    var plan = planReport(probe, model);
    var canvases = [];
    for (var i = 0; i < plan.pages.length; i++) {
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(PAGE.w * scale);
      canvas.height = Math.round(PAGE.h * scale);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.scale(scale, scale);
      drawReportPage(ctx, model, plan.pages[i], i + 1, plan.pages.length);
      ctx.restore();
      canvases.push(canvas);
    }
    return canvases;
  }

  /* ---------------- 미리보기 ---------------- */

  async function renderPreviewNow() {
    var mySeq = ++previewSeq;
    var model = R.buildReportModel(readReport());
    var canvases = await drawReportPages(model, 1);
    if (mySeq !== previewSeq) return;
    clearNode(els.preview);
    canvases.forEach(function (canvas, idx) {
      var img = document.createElement('img');
      img.className = 'preview-page-img';
      img.alt = '입주 하자 기록지 미리보기 ' + (idx + 1) + '페이지';
      img.src = canvas.toDataURL('image/jpeg', 0.9);
      els.preview.appendChild(img);
    });
    document.documentElement.dataset.reportPages = String(canvases.length);
  }

  function schedulePreview() {
    updateSummary();
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(function () {
      previewTimer = null;
      renderPreviewNow().catch(function () { /* 미리보기 실패는 PDF 저장을 막지 않는다 */ });
    }, 220);
  }

  /* ---------------- PDF 저장 ---------------- */

  function canvasToBlob(canvas, type) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(new Error('페이지를 이미지로 만들지 못했어요.'));
        }, type || 'image/png');
      } else {
        try {
          var data = canvas.toDataURL(type || 'image/png');
          var bin = atob(data.split(',')[1]);
          var arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          resolve(new Blob([arr], { type: type || 'image/png' }));
        } catch (e) { reject(e); }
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

  async function buildPdf(model) {
    if (!window.PDFLib || !window.PDFLib.PDFDocument) throw new Error(LIB_MISSING);
    var canvases = await drawReportPages(model, PDF_SCALE);
    var pdfDoc = await window.PDFLib.PDFDocument.create();
    for (var i = 0; i < canvases.length; i++) {
      var blob = await canvasToBlob(canvases[i], 'image/png');
      var bytes = new Uint8Array(await blob.arrayBuffer());
      var png = await pdfDoc.embedPng(bytes);
      var page = pdfDoc.addPage([PDF_A4.w, PDF_A4.h]);
      page.drawImage(png, { x: 0, y: 0, width: PDF_A4.w, height: PDF_A4.h });
    }
    pdfDoc.setTitle(model.title + ' (' + model.date + ')');
    pdfDoc.setCreator('modudot PDF 생성·편집기');
    pdfDoc.setProducer('modudot');
    pdfDoc.setCreationDate(new Date());
    var out = await pdfDoc.save();
    return { bytes: out, pages: canvases.length, fileName: R.buildReportFilename(model.date) };
  }

  async function downloadPdf() {
    if (busy) return;
    var report = readReport();
    var info = R.validateInfo(report);
    if (!info.ok) {
      showAlert(info.errors);
      setStatus('입력 내용을 확인해 주세요: ' + info.errors.join(' '), true);
      document.documentElement.dataset.reportPdf = 'error';
      return;
    }
    showAlert([]);
    busy = true;
    els.pdfBtn.disabled = true;
    document.documentElement.dataset.reportPdf = 'working';
    setStatus('A4 한글 PDF를 만드는 중…');
    try {
      var model = R.buildReportModel(report);
      var res = await buildPdf(model);
      triggerDownload(new Blob([res.bytes], { type: 'application/pdf' }), res.fileName);
      setStatus('PDF를 저장했습니다 — ' + res.fileName + ' (' + res.pages + '페이지 · 하자 ' + model.defectCount + '건 · 사진 ' + model.photoCount + '장, 이 기기 안에서 생성)');
      document.documentElement.dataset.reportPdf = 'done';
    } catch (err) {
      setStatus('PDF 생성에 실패했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'), true);
      document.documentElement.dataset.reportPdf = 'error';
    } finally {
      busy = false;
      els.pdfBtn.disabled = false;
    }
  }

  function resetAll() {
    if (busy) return;
    if (els.address) els.address.value = '';
    if (els.date) els.date.value = R.BASE_DATE;
    if (els.author) els.author.value = '';
    els.recipientRadios.forEach(function (r, i) { r.checked = i === 0; });
    state.defects = [newDefect()];
    showAlert([]);
    setStatus('');
    renderList();
    renderPreviewNow().catch(function () {});
  }

  function init() {
    if (els.date && !els.date.value) els.date.value = R.BASE_DATE;
    state.defects = [newDefect()];
    [els.address, els.date, els.author].forEach(function (input) {
      if (!input) return;
      input.addEventListener('input', schedulePreview);
      input.addEventListener('change', schedulePreview);
    });
    els.recipientRadios.forEach(function (r) { r.addEventListener('change', schedulePreview); });
    if (els.addBtn) els.addBtn.addEventListener('click', addDefect);
    if (els.pdfBtn) els.pdfBtn.addEventListener('click', downloadPdf);
    if (els.resetBtn) els.resetBtn.addEventListener('click', resetAll);
    renderList();
    renderPreviewNow().catch(function () {});
    document.documentElement.dataset.reportReady = 'true';
  }

  window.PdfReportApp = {
    getState: function () {
      return { defects: state.defects.map(function (d) { return { id: d.id, space: d.space, desc: d.desc, memo: d.memo, photoCount: d.photos.length }; }) };
    },
    buildModel: function () { return R.buildReportModel(readReport()); },
    addDefect: addDefect,
    addPhotos: addPhotos,
    renderPreviewNow: renderPreviewNow,
    drawReportPages: drawReportPages
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
