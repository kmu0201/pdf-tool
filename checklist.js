/*
 * modudot PDF 생성·편집기 — 대출·전세·증여·퇴사 서류 체크리스트 화면 동작
 * ------------------------------------------------------------------
 *  · 카테고리 5종 탭(전세대출 / 주택담보대출 / 증여세 신고 / 퇴사·실업급여 / 프리랜서 3.3% 환급)
 *  · 항목 체크박스·메모를 브라우저 localStorage에만 자동 저장, 카테고리별 초기화
 *  · 현재 카테고리·체크 상태·메모를 A4 한글 PDF(Canvas 2D → 로컬 pdf-lib)로 저장
 *  · A4 미리보기를 같은 렌더러로 그려 항상 PDF와 같은 모습을 보여 준다
 *
 *  입력값은 어떤 서버로도 전송되지 않습니다(자동 저장도 이 브라우저 안에서만).
 */
(function () {
  'use strict';

  var C = window.PdfChecklistCore;
  if (!C) return;

  var $ = function (id) { return document.getElementById(id); };
  var LIB_MISSING = 'PDF 처리 라이브러리를 불러오지 못했어요. 페이지를 새로 고침한 뒤 다시 시도해 주세요.';

  /* A4 794×1123 CSS px 레이아웃 — Canvas는 이 좌표에 그린다 */
  var PAGE = { w: 794, h: 1123 };
  var PDF_SCALE = 2;
  var PDF_A4 = { w: 595.28, h: 841.89 };
  var M = { left: 58, right: 58, top: 50, bottom: 58 };
  var CONTENT_W = PAGE.w - M.left - M.right;
  var BODY_TOP = M.top + 20 + 16;
  var CONT_INDENT = 30;
  var COLOR = {
    navy: '#0b2545', emerald: '#0e9f6e', emeraldDark: '#0a7d57', emeraldSoft: '#e6f7f0',
    text: '#101828', text2: '#344054', muted: '#667085', line: '#d5dde8', lineSoft: '#e9eef5',
    soft: '#f6f8fc', white: '#ffffff', warnSoft: '#fffaeb', warnLine: '#fedf89', warnText: '#7a4a05'
  };
  var FONT = '"Pretendard", "Pretendard Variable", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", "맑은 고딕", "Noto Sans CJK KR", "Noto Sans KR", sans-serif';

  var els = {
    tabs: $('checklist-tabs'), panelCol: $('checklist-panel-col'),
    previewPages: $('checklist-preview-pages'), previewChip: $('checklist-progress-chip'),
    pdfBtn: $('checklist-pdf'), resetBtn: $('checklist-reset'), status: $('checklist-status')
  };

  var state = C.defaultState();
  var busy = false;
  var previewTimer = null;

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

  /* ---------------- A4 레이아웃 계산 (그리기 전에 y 좌표를 모두 정한다) ---------------- */

  function measureRow(ctx, row) {
    ctx.font = font(700, 13.5);
    var titleLines = wrapLines(ctx, row.title, CONTENT_W - 44, 2);
    ctx.font = font(500, 11);
    var tipLines = wrapLines(ctx, row.tip, CONTENT_W - 44, 2);
    var textH = titleLines.length * 19 + tipLines.length * 15 + 13;
    return { titleLines: titleLines, tipLines: tipLines, rowH: Math.max(48, textH + 12) };
  }

  function planChecklist(ctx, model) {
    var pages = [];
    var bottom = PAGE.h - M.bottom - 10;
    var y = 0;

    function openPage() {
      var idx = pages.length;
      var pg = { cont: idx > 0, rows: [], memo: null, notice: null };
      pages.push(pg);
      if (idx === 0) {
        pg.titleBaseline = BODY_TOP + 20;
        ctx.font = font(500, 12);
        pg.descLines = wrapLines(ctx, model.desc, CONTENT_W, 3);
        pg.descBaseline = BODY_TOP + 34 + 12;
        var afterDesc = BODY_TOP + 34 + pg.descLines.length * 18 + 4;
        pg.progressBaseline = afterDesc + 12;
        pg.barY = afterDesc + 18;
        pg.dividerY = pg.barY + 8 + 12;
        y = pg.dividerY + 10;
      } else {
        pg.contBaseline = BODY_TOP + 12;
        y = BODY_TOP + CONT_INDENT;
      }
      return pg;
    }

    var page = openPage();

    for (var i = 0; i < model.rows.length; i++) {
      var m = measureRow(ctx, model.rows[i]);
      if (y + m.rowH > bottom && page.rows.length > 0) {
        page = openPage();
      }
      page.rows.push({ i: i, y: y, titleLines: m.titleLines, tipLines: m.tipLines, rowH: m.rowH });
      y += m.rowH;
    }

    /* 메모 */
    ctx.font = font(500, 11.5);
    var memoLines = model.memo ? wrapLines(ctx, model.memo, CONTENT_W - 24, 14) : ['(메모 없음)'];
    if (model.memo && wrapLines(ctx, model.memo, CONTENT_W - 24, 200).length > 14) memoLines[memoLines.length - 1] = memoLines[memoLines.length - 1] + ' …';
    var memoBoxH = 12 + memoLines.length * 17 + 12;
    var memoBlockH = 6 + 20 + memoBoxH + 12;
    if (y + memoBlockH > bottom && page.rows.length > 0) page = openPage();
    page.memo = { labelY: y + 6 + 12, boxY: y + 6 + 20, boxH: memoBoxH, lines: memoLines };
    y += memoBlockH;

    /* 안내 문구 */
    var noticeH = 46;
    if (y + noticeH > bottom && page.rows.length > 0) page = openPage();
    page.notice = { y: y, h: noticeH };

    return { pages: pages };
  }

  /* ---------------- 캔버스 그리기 ---------------- */

  function drawCheck(ctx, x, y, size, checked) {
    rrect(ctx, x, y, size, size, size * 0.24);
    if (checked) {
      ctx.fillStyle = COLOR.emerald;
      ctx.fill();
      ctx.strokeStyle = COLOR.white;
      ctx.lineWidth = Math.max(2, size * 0.12);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(x + size * 0.22, y + size * 0.52);
      ctx.lineTo(x + size * 0.43, y + size * 0.73);
      ctx.lineTo(x + size * 0.79, y + size * 0.28);
      ctx.stroke();
    } else {
      ctx.fillStyle = COLOR.white;
      ctx.fill();
      ctx.strokeStyle = '#b8c6d9';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  function drawTopLine(ctx, model) {
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = COLOR.navy;
    ctx.font = font(800, 11.5);
    ctx.fillText('modudot · 대출·전세·증여·퇴사 서류 체크리스트', M.left, M.top + 10);
    ctx.fillStyle = COLOR.muted;
    ctx.font = font(600, 11);
    ctx.textAlign = 'right';
    ctx.fillText('기준일 ' + model.baseDate, PAGE.w - M.right, M.top + 10);
    ctx.strokeStyle = COLOR.navy;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(M.left, M.top + 20);
    ctx.lineTo(PAGE.w - M.right, M.top + 20);
    ctx.stroke();
    ctx.textAlign = 'left';
  }

  function drawFooter(ctx, pageNo, totalPages) {
    var y = PAGE.h - 32;
    ctx.strokeStyle = COLOR.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(M.left, y - 14);
    ctx.lineTo(PAGE.w - M.right, y - 14);
    ctx.stroke();
    ctx.font = font(600, 10);
    ctx.fillStyle = COLOR.muted;
    ctx.textAlign = 'left';
    ctx.fillText(C.DISCLAIMER, M.left, y);
    ctx.textAlign = 'right';
    ctx.fillText('modudot · ' + pageNo + ' / ' + totalPages, PAGE.w - M.right, y);
    ctx.textAlign = 'left';
  }

  function drawChecklistPage(ctx, model, pg, pageNo, totalPages) {
    drawTopLine(ctx, model);
    if (!pg.cont) {
      ctx.font = font(800, 26);
      ctx.fillStyle = COLOR.navy;
      ctx.fillText(model.categoryName + ' 서류 체크리스트', M.left, pg.titleBaseline);
      ctx.font = font(500, 12);
      ctx.fillStyle = COLOR.text2;
      for (var d = 0; d < pg.descLines.length; d++) {
        ctx.fillText(pg.descLines[d], M.left, pg.descBaseline + d * 18);
      }
      ctx.font = font(800, 12);
      ctx.fillStyle = COLOR.emeraldDark;
      ctx.fillText('완료 ' + model.done + ' / ' + model.total + '개 (' + model.percent + '%)', M.left, pg.progressBaseline);
      ctx.fillStyle = '#e6ecf4';
      rrect(ctx, M.left, pg.barY, CONTENT_W, 8, 4);
      ctx.fill();
      if (model.percent > 0) {
        ctx.fillStyle = COLOR.emerald;
        rrect(ctx, M.left, pg.barY, Math.max(8, CONTENT_W * model.percent / 100), 8, 4);
        ctx.fill();
      }
      ctx.strokeStyle = COLOR.lineSoft;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(M.left, pg.dividerY);
      ctx.lineTo(PAGE.w - M.right, pg.dividerY);
      ctx.stroke();
    } else {
      ctx.font = font(800, 15);
      ctx.fillStyle = COLOR.navy;
      ctx.fillText(model.categoryName + ' 서류 체크리스트 (계속)', M.left, pg.contBaseline);
    }

    for (var r = 0; r < pg.rows.length; r++) {
      var placed = pg.rows[r];
      var row = model.rows[placed.i];
      var y = placed.y;

      drawCheck(ctx, M.left + 1, y + 2, 18, row.checked);

      var tx = M.left + 34;
      ctx.font = font(700, 13.5);
      ctx.fillStyle = row.checked ? COLOR.muted : COLOR.navy;
      var ty = y + 14;
      for (var t = 0; t < placed.titleLines.length; t++) {
        ctx.fillText(placed.titleLines[t], tx, ty);
        ty += 19;
      }
      ctx.font = font(500, 11);
      ctx.fillStyle = COLOR.muted;
      for (var p = 0; p < placed.tipLines.length; p++) {
        ctx.fillText(placed.tipLines[p], tx, ty - 2);
        ty += 15;
      }
      ctx.font = font(600, 10);
      ctx.fillStyle = COLOR.emeraldDark;
      ctx.fillText('발급처: ' + row.issuerName + ' (' + row.issuerUrl.replace(/^https?:\/\//, '').replace(/\/$/, '') + ')', tx, ty - 1);

      if (row.checked) {
        var chipW = 40;
        var chipX = PAGE.w - M.right - chipW;
        ctx.fillStyle = COLOR.emeraldSoft;
        rrect(ctx, chipX, y + 2, chipW, 18, 9);
        ctx.fill();
        ctx.font = font(800, 10);
        ctx.fillStyle = COLOR.emeraldDark;
        ctx.textAlign = 'center';
        ctx.fillText('완료', chipX + chipW / 2, y + 14.5);
        ctx.textAlign = 'left';
      }

      ctx.strokeStyle = COLOR.lineSoft;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(M.left, y + placed.rowH - 4);
      ctx.lineTo(PAGE.w - M.right, y + placed.rowH - 4);
      ctx.stroke();
    }

    if (pg.memo) {
      ctx.font = font(800, 13.5);
      ctx.fillStyle = COLOR.navy;
      ctx.fillText('메모', M.left, pg.memo.labelY);
      ctx.fillStyle = COLOR.soft;
      rrect(ctx, M.left, pg.memo.boxY, CONTENT_W, pg.memo.boxH, 10);
      ctx.fill();
      ctx.strokeStyle = COLOR.line;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = font(500, 11.5);
      ctx.fillStyle = model.memo ? COLOR.text : '#98a2b3';
      for (var ml = 0; ml < pg.memo.lines.length; ml++) {
        ctx.fillText(pg.memo.lines[ml], M.left + 12, pg.memo.boxY + 21 + ml * 17);
      }
    }

    if (pg.notice) {
      ctx.fillStyle = COLOR.warnSoft;
      rrect(ctx, M.left, pg.notice.y, CONTENT_W, pg.notice.h, 10);
      ctx.fill();
      ctx.strokeStyle = COLOR.warnLine;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = font(600, 10.5);
      ctx.fillStyle = COLOR.warnText;
      ctx.fillText('※ ' + C.DISCLAIMER, M.left + 12, pg.notice.y + 19);
      ctx.fillText('※ ' + C.NOTICE, M.left + 12, pg.notice.y + 36);
    }

    drawFooter(ctx, pageNo, totalPages);
  }

  /* 페이지 배열을 캔버스로 만든다 (scale 1 = 794×1123 미리보기, scale 2 = 1588×2246 PDF) */
  function drawPages(model, scale) {
    var probe = document.createElement('canvas').getContext('2d');
    var plan = planChecklist(probe, model);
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
      drawChecklistPage(ctx, model, plan.pages[i], i + 1, plan.pages.length);
      ctx.restore();
      canvases.push(canvas);
    }
    return canvases;
  }

  /* ---------------- 상태 저장 · 화면 ---------------- */

  function loadState() {
    try {
      var raw = window.localStorage.getItem(C.STORAGE_KEY);
      if (!raw) return C.defaultState();
      return C.sanitizeState(JSON.parse(raw));
    } catch (e) {
      return C.defaultState();
    }
  }

  function saveState() {
    try {
      window.localStorage.setItem(C.STORAGE_KEY, JSON.stringify(state));
    } catch (e) { /* 저장소를 쓸 수 없는 환경 */ }
  }

  function setStatus(text, isError) {
    if (!els.status) return;
    els.status.textContent = text || '';
    els.status.classList.toggle('is-error', !!isError);
  }

  function activeCategory() {
    return C.categoryById(state.active) || C.CATEGORIES[0];
  }

  function renderTabs() {
    clearNode(els.tabs);
    var focusId = state.active;
    C.CATEGORIES.forEach(function (cat, idx) {
      var btn = el('button', 'tab-btn checklist-tab');
      btn.type = 'button';
      btn.id = 'ctab-' + cat.id;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', 'panel-' + cat.id);
      btn.dataset.cat = cat.id;
      var selected = cat.id === state.active;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.tabIndex = selected ? 0 : -1;
      btn.appendChild(el('span', 'tab-emoji', cat.emoji));
      var label = el('span', 'tab-label');
      label.appendChild(el('strong', 'checklist-tab-name', cat.name));
      var prog = C.progressInfo(state, cat.id);
      label.appendChild(el('small', 'checklist-tab-count', prog.done + '/' + prog.total));
      btn.appendChild(label);
      btn.addEventListener('click', function () { selectCategory(cat.id); });
      btn.addEventListener('keydown', function (e) {
        var nextIdx = -1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % C.CATEGORIES.length;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + C.CATEGORIES.length) % C.CATEGORIES.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = C.CATEGORIES.length - 1;
        if (nextIdx < 0) return;
        e.preventDefault();
        var target = C.CATEGORIES[nextIdx];
        selectCategory(target.id);
        var focusBtn = document.getElementById('ctab-' + target.id);
        if (focusBtn) focusBtn.focus();
      });
      els.tabs.appendChild(btn);
    });
    var cur = document.getElementById('ctab-' + focusId);
    if (cur && document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('role') === 'tab') cur.focus();
  }

  function updateTabCounts() {
    C.CATEGORIES.forEach(function (cat) {
      var btn = document.getElementById('ctab-' + cat.id);
      if (!btn) return;
      var small = btn.querySelector('.checklist-tab-count');
      var prog = C.progressInfo(state, cat.id);
      if (small) small.textContent = prog.done + '/' + prog.total;
    });
  }

  function updateProgressUi(catId) {
    var cat = C.categoryById(catId);
    if (!cat) return;
    var prog = C.progressInfo(state, catId);
    var countEl = document.getElementById('checklist-count-' + catId);
    if (countEl) countEl.textContent = prog.done + ' / ' + prog.total + '개 완료 · ' + prog.percent + '%';
    var bar = document.getElementById('checklist-bar-' + catId);
    if (bar) bar.style.width = prog.percent + '%';
    if (els.previewChip) els.previewChip.textContent = prog.done + ' / ' + prog.total + ' 완료';
  }

  function renderPanel() {
    var cat = activeCategory();
    clearNode(els.panelCol);
    var panel = el('section', 'panel form-panel checklist-panel');
    panel.id = 'panel-' + cat.id;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', 'ctab-' + cat.id);

    var head = el('div', 'checklist-head');
    var headText = el('div');
    headText.appendChild(el('h2', 'checklist-title', cat.emoji + ' ' + cat.name));
    headText.appendChild(el('p', 'checklist-desc', cat.desc));
    head.appendChild(headText);
    var prog = C.progressInfo(state, cat.id);
    var count = el('div', 'checklist-count', prog.done + ' / ' + prog.total + '개 완료 · ' + prog.percent + '%');
    count.id = 'checklist-count-' + cat.id;
    head.appendChild(count);
    panel.appendChild(head);

    var barOuter = el('div', 'progress-bar');
    var barInner = el('span');
    barInner.id = 'checklist-bar-' + cat.id;
    barInner.style.width = prog.percent + '%';
    barOuter.appendChild(barInner);
    panel.appendChild(barOuter);

    var list = el('ul', 'checklist-items');
    var cs = state.cats[cat.id];
    cat.items.forEach(function (item) {
      var checked = cs.checked.indexOf(item.id) >= 0;
      var li = el('li', 'checklist-item' + (checked ? ' is-checked' : ''));
      li.dataset.item = item.id;

      var label = el('label', 'checklist-check');
      label.setAttribute('for', 'chk-' + item.id);
      var box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'checklist-box';
      box.id = 'chk-' + item.id;
      box.checked = checked;
      box.dataset.item = item.id;
      box.dataset.cat = cat.id;
      label.appendChild(box);

      var text = el('span', 'checklist-text');
      text.appendChild(el('strong', 'checklist-item-title', item.title));
      text.appendChild(el('small', 'checklist-tip', item.tip));
      label.appendChild(text);
      li.appendChild(label);

      var iss = C.issuerOf(item);
      if (iss) {
        var link = el('a', 'issuer-link');
        link.href = iss.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.appendChild(el('span', 'issuer-name', iss.name));
        link.appendChild(el('span', 'issuer-arrow', ' ↗'));
        link.setAttribute('aria-label', iss.name + ' 공식 사이트 열기 (새 창)');
        li.appendChild(link);
      }
      list.appendChild(li);
    });
    panel.appendChild(list);

    var memoGroup = el('div', 'field-group checklist-memo');
    var memoLabel = el('label', 'checklist-memo-label', '메모 ');
    memoLabel.htmlFor = 'memo-' + cat.id;
    memoLabel.appendChild(el('small', '', '(PDF에 함께 출력 · 최대 ' + C.MEMO_MAX + '자)'));
    memoGroup.appendChild(memoLabel);
    var memo = document.createElement('textarea');
    memo.id = 'memo-' + cat.id;
    memo.dataset.cat = cat.id;
    memo.maxLength = C.MEMO_MAX;
    memo.rows = 3;
    memo.placeholder = '예: 등본은 12/29 발급 완료, 확정일자는 계약 후 주민센터 방문';
    memo.value = cs.memo || '';
    memoGroup.appendChild(memo);
    panel.appendChild(memoGroup);

    var calc = el('p', 'checklist-calc');
    calc.appendChild(el('span', 'checklist-calc-label', '관련 계산기: '));
    var calcLink = el('a', '', cat.calc.label + ' →');
    calcLink.href = cat.calc.url;
    calcLink.target = '_blank';
    calcLink.rel = 'noopener noreferrer';
    calc.appendChild(calcLink);
    calc.appendChild(el('small', 'checklist-calc-note', ' ' + cat.calc.note));
    panel.appendChild(calc);

    els.panelCol.appendChild(panel);

    list.addEventListener('change', function (e) {
      var box = e.target;
      if (!box || !box.classList || !box.classList.contains('checklist-box')) return;
      state = C.toggleItem(state, cat.id, box.dataset.item);
      var li = box.closest ? box.closest('.checklist-item') : null;
      if (li) li.classList.toggle('is-checked', box.checked);
      saveState();
      updateTabCounts();
      updateProgressUi(cat.id);
      schedulePreview();
    });
    memo.addEventListener('input', function () {
      state = C.setMemo(state, cat.id, memo.value);
      saveState();
      schedulePreview();
    });
  }

  function selectCategory(catId) {
    if (!C.categoryById(catId)) return;
    state = C.setActive(state, catId);
    saveState();
    document.documentElement.dataset.checklistActive = catId;
    renderTabs();
    renderPanel();
    updateProgressUi(catId);
    schedulePreview();
  }

  function buildModel() {
    var cat = activeCategory();
    return C.buildPdfModel(state, cat.id, C.BASE_DATE);
  }

  /* ---------------- 미리보기 ---------------- */

  function renderPreviewNow() {
    var model = buildModel();
    var canvases = drawPages(model, 1);
    clearNode(els.previewPages);
    canvases.forEach(function (canvas, idx) {
      var img = document.createElement('img');
      img.className = 'preview-page-img';
      img.alt = model.categoryName + ' 체크리스트 미리보기 ' + (idx + 1) + '페이지';
      img.src = canvas.toDataURL('image/png');
      els.previewPages.appendChild(img);
    });
    document.documentElement.dataset.checklistPages = String(canvases.length);
  }

  function schedulePreview() {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(function () {
      previewTimer = null;
      try { renderPreviewNow(); } catch (e) { /* 미리보기 실패는 PDF 저장을 막지 않는다 */ }
    }, 180);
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

  async function buildPdf() {
    if (!window.PDFLib || !window.PDFLib.PDFDocument) throw new Error(LIB_MISSING);
    var model = buildModel();
    var canvases = drawPages(model, PDF_SCALE);
    var pdfDoc = await window.PDFLib.PDFDocument.create();
    for (var i = 0; i < canvases.length; i++) {
      var blob = await canvasToBlob(canvases[i], 'image/png');
      var bytes = new Uint8Array(await blob.arrayBuffer());
      var png = await pdfDoc.embedPng(bytes);
      var page = pdfDoc.addPage([PDF_A4.w, PDF_A4.h]);
      page.drawImage(png, { x: 0, y: 0, width: PDF_A4.w, height: PDF_A4.h });
    }
    pdfDoc.setTitle(model.categoryName + ' 서류 체크리스트 (' + model.date + ')');
    pdfDoc.setCreator('modudot PDF 생성·편집기');
    pdfDoc.setProducer('modudot');
    pdfDoc.setCreationDate(new Date());
    var out = await pdfDoc.save();
    return { bytes: out, pages: canvases.length, fileName: C.buildChecklistFilename(model.categoryId, model.date), model: model };
  }

  async function downloadPdf() {
    if (busy) return;
    busy = true;
    els.pdfBtn.disabled = true;
    document.documentElement.dataset.checklistPdf = 'working';
    setStatus('A4 한글 PDF를 만드는 중…');
    try {
      var res = await buildPdf();
      triggerDownload(new Blob([res.bytes], { type: 'application/pdf' }), res.fileName);
      setStatus('PDF를 저장했습니다 — ' + res.fileName + ' (' + res.pages + '페이지 · ' + res.model.done + ' / ' + res.model.total + '개 완료, 이 기기 안에서 생성)');
      document.documentElement.dataset.checklistPdf = 'done';
    } catch (err) {
      setStatus('PDF 생성에 실패했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'), true);
      document.documentElement.dataset.checklistPdf = 'error';
    } finally {
      busy = false;
      els.pdfBtn.disabled = false;
    }
  }

  function resetActiveCategory() {
    if (busy) return;
    var cat = activeCategory();
    state = C.resetCategory(state, cat.id);
    saveState();
    renderTabs();
    renderPanel();
    updateProgressUi(cat.id);
    renderPreviewNow();
    setStatus(cat.emoji + ' ' + cat.name + ' 체크 상태와 메모를 초기화했습니다.');
  }

  function init() {
    state = loadState();
    document.documentElement.dataset.checklistActive = state.active;
    renderTabs();
    renderPanel();
    updateProgressUi(state.active);
    els.pdfBtn.addEventListener('click', downloadPdf);
    els.resetBtn.addEventListener('click', resetActiveCategory);
    renderPreviewNow();
    document.documentElement.dataset.checklistReady = 'true';
  }

  window.PdfChecklistApp = {
    getState: function () { return C.cloneState(state); },
    selectCategory: selectCategory,
    buildModel: buildModel,
    renderPreviewNow: renderPreviewNow,
    drawPages: drawPages
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
