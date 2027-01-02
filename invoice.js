/*
 * modudot PDF 생성·편집기 — 견적서 · 거래명세서 · 일반 문서 화면 동작
 * ------------------------------------------------------------------
 *  · 문서 유형(견적서 / 거래명세서 / 일반 문서) 전환, 공급자·공급받는 자·품목 입력
 *  · 부가세 3모드(별도/포함/면세) 실시간 계산 · 한글 금액 표기
 *  · A4 HTML 미리보기 (createElement + textContent만 사용해 문자열 HTML 주입 없음)
 *  · A4 PDF 다운로드: 2배 해상도 Canvas → PNG → 로컬 pdf-lib (한글 시스템 폰트 그대로)
 *  · 인쇄용 @media print CSS로 브라우저 인쇄/PDF 저장(window.print())
 *  · 도장/서명 이미지 업로드(선택) · 공급자 정보는 명시적으로 저장할 때만 이 브라우저에 보관
 *
 *  입력한 정보와 문서는 어떤 서버로도 전송하지 않습니다.
 */
(function () {
  'use strict';

  var C = window.PdfInvoiceCore;
  if (!C) return;

  var $ = function (id) { return document.getElementById(id); };

  var FONT_STACK = '"Pretendard", "Pretendard Variable", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", "맑은 고딕", "Noto Sans KR", "Noto Sans CJK KR", "NanumGothic", "WenQuanYi Zen Hei", sans-serif';

  var COLORS = {
    navy: '#0b2545', navySoft: '#123a66', text: '#101828', text2: '#344054',
    muted: '#667085', line: '#cbd5e1', lineStrong: '#94a3b8',
    soft: '#f4f7fb', zebra: '#f8fafc', lightBlue: '#eef4fb', white: '#ffffff'
  };

  var STORAGE_KEY = 'modudot.invoice.supplier.v1';

  var supplierFieldMap = {
    name: 'sup-name', bizNumber: 'sup-bizno', ceo: 'sup-ceo', address: 'sup-address',
    bizType: 'sup-biztype', bizItem: 'sup-bizitem', phone: 'sup-phone', email: 'sup-email'
  };
  var customerFieldMap = {
    name: 'cus-name', bizNumber: 'cus-bizno', ceo: 'cus-ceo', address: 'cus-address',
    phone: 'cus-phone', email: 'cus-email'
  };

  var stampState = { dataUrl: null, name: '', size: C.STAMP_DEFAULT };
  var pdfBusy = false;

  /* ---------------- DOM 도우미 ---------------- */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function place(node, x, y, w, h) {
    node.style.position = 'absolute';
    node.style.left = x + 'px';
    node.style.top = y + 'px';
    if (w !== null && w !== undefined) node.style.width = w + 'px';
    if (h !== null && h !== undefined) node.style.height = h + 'px';
    return node;
  }

  function appendLines(parent, lines, cls) {
    var arr = (lines && lines.length) ? lines : [''];
    for (var i = 0; i < arr.length; i++) {
      var s = document.createElement('span');
      s.className = cls || 'doc-line';
      s.textContent = (arr[i] === '' || arr[i] === undefined || arr[i] === null) ? '\u00a0' : String(arr[i]);
      parent.appendChild(s);
    }
    return parent;
  }

  function setStatus(msg, isError) {
    var node = $('invoice-status');
    if (!node) return;
    node.textContent = msg || '';
    if (isError) node.classList.add('is-error');
    else node.classList.remove('is-error');
  }

  function setSupplierStatus(msg) {
    var node = $('supplier-save-status');
    if (node) node.textContent = msg;
  }

  function setStampAlert(msg) {
    var node = $('stamp-alert');
    if (!node) return;
    if (msg) { node.textContent = msg; node.hidden = false; }
    else { node.textContent = ''; node.hidden = true; }
  }

  /* ---------------- 글자 폭 측정 (캔버스 = 미리보기 공용) ---------------- */
  var mCanvas = null;
  var mCtx = null;
  function measureText(text, size, weight) {
    if (!mCtx) {
      mCanvas = document.createElement('canvas');
      mCtx = mCanvas.getContext('2d');
    }
    mCtx.font = (weight === 'bold' ? 'bold ' : '') + size + 'px ' + FONT_STACK;
    return mCtx.measureText(String(text)).width;
  }

  /* ---------------- 상태 읽기 ---------------- */
  function getDocType() {
    var checked = document.querySelector('input[name="doctype"]:checked');
    return checked ? checked.value : 'quote';
  }

  function getVatMode() {
    var checked = document.querySelector('input[name="vat-mode"]:checked');
    return checked ? checked.value : 'excluded';
  }

  function setRadio(name, value) {
    var list = document.querySelectorAll('input[name="' + name + '"]');
    for (var i = 0; i < list.length; i++) list[i].checked = (list[i].value === value);
  }

  function readFieldMap(map) {
    var out = {};
    Object.keys(map).forEach(function (key) { out[key] = $(map[key]) ? $(map[key]).value : ''; });
    return out;
  }

  function readItems() {
    var rows = document.querySelectorAll('#item-rows .item-row');
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      out.push({
        name: rows[i].querySelector('.in-name').value,
        spec: rows[i].querySelector('.in-spec').value,
        qty: rows[i].querySelector('.in-qty').value,
        unitPrice: rows[i].querySelector('.in-price').value,
        note: rows[i].querySelector('.in-note').value
      });
    }
    return out;
  }

  function readGenRows() {
    var rows = document.querySelectorAll('#gen-rows .gen-row');
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      out.push({
        label: rows[i].querySelector('.gen-row-label').value,
        value: rows[i].querySelector('.gen-row-value').value
      });
    }
    return out;
  }

  function readDocModel() {
    var docType = getDocType();
    var stamp = stampState.dataUrl ? { dataUrl: stampState.dataUrl, size: stampState.size } : null;
    if (docType === 'general') {
      return {
        docType: 'general',
        stamp: stamp,
        general: {
          title: $('gen-title').value,
          subtitle: $('gen-subtitle').value,
          date: $('gen-date').value,
          author: $('gen-author').value,
          recipient: $('gen-recipient').value,
          body: $('gen-body').value,
          rows: readGenRows(),
          footer: $('gen-footer').value
        }
      };
    }
    return {
      docType: docType,
      stamp: stamp,
      meta: {
        docNumber: $('doc-number').value,
        date: $('doc-date').value,
        date2: $('doc-date2').value,
        paymentTerms: $('payment-terms').value,
        notes: $('doc-notes').value
      },
      supplier: readFieldMap(supplierFieldMap),
      customer: readFieldMap(customerFieldMap),
      items: readItems(),
      vatMode: getVatMode()
    };
  }

  /* ---------------- HTML A4 미리보기 (createElement + textContent) ---------------- */
  function buildInvoiceSheet(model, page) {
    var P = C.PAGE;
    var sheet = el('article', 'doc-sheet doc-sheet-invoice');
    sheet.dataset.page = String(page.pageNo);
    sheet.dataset.docType = 'invoice';

    if (page.showTop) {
      var title = el('h3', 'doc-title', model.title);
      title.style.fontSize = '32px';
      title.style.lineHeight = P.invTitleH + 'px';
      place(title, P.padX, P.invTitleTop, P.contentW, P.invTitleH);
      sheet.appendChild(title);

      var metaRow = el('div', 'doc-meta');
      place(metaRow, P.padX, P.invMetaTop, P.contentW, P.invMetaH);
      metaRow.appendChild(el('span', 'doc-meta-left', '문서번호: ' + (model.docNumber || '-')));
      metaRow.appendChild(el('span', 'doc-meta-center', '작성일: ' + (model.dateText || '-')));
      metaRow.appendChild(el('span', 'doc-meta-right', model.date2Label + ': ' + (model.date2Text || '-')));
      sheet.appendChild(metaRow);

      var rec = el('p', 'doc-recipient');
      place(rec, P.padX, P.invRecipientTop, P.contentW, P.invRecipientH);
      rec.appendChild(document.createTextNode('수신: '));
      rec.appendChild(el('strong', null, model.recipientName || '공급받는 자'));
      rec.appendChild(document.createTextNode(' 귀하'));
      sheet.appendChild(rec);
    } else {
      var chead = el('div', 'doc-cont-head');
      place(chead, P.padX, P.contHeaderTop, P.contentW, P.contHeaderH);
      chead.appendChild(el('strong', null, model.typeMeta.name + ' (계속)'));
      chead.appendChild(el('span', null, '문서번호: ' + (model.docNumber || '-')));
      sheet.appendChild(chead);
      var crule = el('div', 'doc-rule');
      place(crule, P.padX, P.contHeaderTop + P.contHeaderH + 2, P.contentW, 2);
      sheet.appendChild(crule);
    }

    if (page.showParty) {
      var party = el('section', 'doc-party');
      place(party, P.padX, P.invPartyTop, P.contentW, model.party.height);
      ['supplier', 'customer'].forEach(function (key) {
        var side = el('div', 'party-side party-' + key);
        side.appendChild(el('div', 'party-head', key === 'supplier' ? '공급자' : '공급받는 자'));
        model.party[key].forEach(function (row) {
          var r = el('div', 'party-row');
          r.style.height = row.h + 'px';
          r.appendChild(el('span', 'party-label', row.label));
          var val = el('span', 'party-value');
          val.style.fontSize = row.size + 'px';
          if (row.weight === 'bold') val.style.fontWeight = '800';
          appendLines(val, row.lines, 'doc-line');
          r.appendChild(val);
          side.appendChild(r);
        });
        party.appendChild(side);
      });
      sheet.appendChild(party);

      if (model.stamp && model.stampBox) {
        var stampImg = el('img', 'doc-stamp');
        stampImg.alt = '공급자 도장';
        stampImg.src = model.stamp.dataUrl;
        place(stampImg, model.stampBox.x, model.stampBox.y, model.stampBox.w, model.stampBox.w);
        sheet.appendChild(stampImg);
      }
    }

    var table = el('table', 'doc-items');
    place(table, P.padX, page.tableTop, P.contentW, P.tableHeadH + page.rowsH);
    var colgroup = document.createElement('colgroup');
    P.tableCols.forEach(function (w) {
      var col = document.createElement('col');
      col.style.width = w + 'px';
      colgroup.appendChild(col);
    });
    table.appendChild(colgroup);
    var thead = document.createElement('thead');
    var htr = document.createElement('tr');
    ['No.', '품목명', '규격/단위', '수량', '단가', '금액', '비고'].forEach(function (t) {
      htr.appendChild(el('th', null, t));
    });
    thead.appendChild(htr);
    table.appendChild(thead);
    var tbody = document.createElement('tbody');
    page.rows.forEach(function (row) {
      var tr = document.createElement('tr');
      tr.style.height = row.h + 'px';
      if (row.placeholder) {
        var ptd = el('td', 'doc-placeholder');
        ptd.colSpan = 7;
        ptd.appendChild(el('span', 'doc-line', row.nameLines[0]));
        tr.appendChild(ptd);
      } else {
        var cells = [
          { cls: 'doc-num', lines: [row.no] },
          { cls: 'doc-left doc-item-name', lines: row.nameLines },
          { cls: 'doc-left', lines: row.specLines },
          { cls: 'doc-num', lines: row.qtyLines },
          { cls: 'doc-right', lines: row.priceLines },
          { cls: 'doc-right doc-amount', lines: row.amountLines },
          { cls: 'doc-left', lines: row.noteLines }
        ];
        cells.forEach(function (c) {
          var td = el('td', c.cls);
          appendLines(td, c.lines, 'doc-line');
          tr.appendChild(td);
        });
      }
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    sheet.appendChild(table);

    if (page.showTotals) {
      var totals = el('section', 'doc-totals');
      place(totals, P.padX, page.totalsTop, P.contentW, P.totalsH);
      var t = model.totals;
      var tCells = [
        { label: '공급가액', value: t.supplyText },
        { label: t.vatLabel, value: t.vatText },
        { label: '총합계', value: t.totalText, grand: true }
      ];
      tCells.forEach(function (c) {
        var cell = el('div', 'total-cell' + (c.grand ? ' total-grand' : ''));
        cell.appendChild(el('span', 'total-label', c.label));
        cell.appendChild(el('strong', 'total-value', c.value));
        totals.appendChild(cell);
      });
      sheet.appendChild(totals);

      var kor = el('div', 'doc-korean-amount', t.korean);
      place(kor, P.padX, page.korTop, P.contentW, P.korH);
      sheet.appendChild(kor);

      var infoEl = el('div', 'doc-info');
      place(infoEl, P.padX, page.infoTop, P.contentW, model.info.height);
      var cy = 0;
      if (model.info.paymentLines.length) {
        var pr = el('div', 'doc-info-row');
        pr.style.top = cy + 'px';
        var plabel = el('span', 'doc-info-label', '결제조건');
        plabel.style.width = '54px';
        pr.appendChild(plabel);
        var plines = el('div', 'doc-info-lines');
        appendLines(plines, model.info.paymentLines, 'doc-line');
        pr.appendChild(plines);
        infoEl.appendChild(pr);
        cy += model.info.paymentLines.length * 17 + 4;
      }
      if (model.info.noteLines.length) {
        var nr = el('div', 'doc-info-row');
        nr.style.top = cy + 'px';
        var nlabel = el('span', 'doc-info-label', '비고');
        nlabel.style.width = '32px';
        nr.appendChild(nlabel);
        var nlines = el('div', 'doc-info-lines');
        appendLines(nlines, model.info.noteLines, 'doc-line');
        nr.appendChild(nlines);
        infoEl.appendChild(nr);
        cy += model.info.noteLines.length * 17 + 4;
      }
      var closing = el('p', 'doc-closing', model.info.closing);
      closing.style.top = cy + 'px';
      infoEl.appendChild(closing);
      sheet.appendChild(infoEl);
    }

    if (page.pageCount > 1) {
      var pn = el('div', 'doc-page-no', page.pageNo + ' / ' + page.pageCount);
      place(pn, 0, P.pageNoTop, P.w, 16);
      sheet.appendChild(pn);
    }
    return sheet;
  }

  function buildGeneralSheet(model, page) {
    var P = C.PAGE;
    var sheet = el('article', 'doc-sheet doc-sheet-general');
    sheet.dataset.page = String(page.pageNo);
    sheet.dataset.docType = 'general';

    if (page.showHead) {
      var title = el('h3', 'doc-title gen-title' + (page.titlePlaceholder ? ' is-placeholder' : ''));
      title.style.fontSize = '28px';
      title.style.lineHeight = '38px';
      place(title, P.padX, page.titleTop, P.contentW, page.titleH);
      appendLines(title, page.titleLines, 'doc-line');
      sheet.appendChild(title);

      if (page.subLines.length) {
        var sub = el('p', 'gen-subtitle');
        place(sub, P.padX, page.subTop, P.contentW, 20);
        appendLines(sub, page.subLines, 'doc-line');
        sheet.appendChild(sub);
      }

      var meta = el('div', 'gen-meta');
      place(meta, P.padX, page.metaTop, P.contentW, 24);
      meta.appendChild(el('span', 'gen-meta-left', '수신: ' + (page.recipient || '-')));
      meta.appendChild(el('span', 'gen-meta-center', '작성자: ' + (page.author || '-')));
      meta.appendChild(el('span', 'gen-meta-right', '작성일: ' + (page.dateText || '-')));
      sheet.appendChild(meta);

      var rule = el('div', 'gen-rule');
      place(rule, P.padX, page.ruleTop, P.contentW, 2);
      sheet.appendChild(rule);
    } else {
      var chead = el('div', 'gen-cont-head');
      place(chead, P.padX, 40, P.contentW, 26);
      chead.appendChild(el('strong', null, (page.titleLines[0] || '') + ' (계속)'));
      chead.appendChild(el('span', null, '작성일: ' + (page.dateText || '-')));
      sheet.appendChild(chead);
      var crule = el('div', 'gen-rule');
      place(crule, P.padX, page.contRuleTop, P.contentW, 2);
      sheet.appendChild(crule);
    }

    page.blocks.forEach(function (b) {
      if (b.type === 'para') {
        var para = el('div', 'gen-para');
        place(para, P.padX, b.top, P.contentW, b.lines.length * b.lineH);
        appendLines(para, b.lines, 'doc-line');
        sheet.appendChild(para);
      } else if (b.type === 'tableHead') {
        var head = el('div', 'gen-tr gen-thead');
        place(head, P.padX, b.top, P.contentW, b.h);
        head.appendChild(el('span', 'gen-td gen-td-label', b.label));
        head.appendChild(el('span', 'gen-td gen-td-value', b.value));
        sheet.appendChild(head);
      } else if (b.type === 'tableRow') {
        var row = el('div', 'gen-tr');
        place(row, P.padX, b.top, P.contentW, b.h);
        var lc = el('span', 'gen-td gen-td-label');
        appendLines(lc, b.labelLines, 'doc-line');
        row.appendChild(lc);
        var vc = el('span', 'gen-td gen-td-value');
        appendLines(vc, b.valueLines, 'doc-line');
        row.appendChild(vc);
        sheet.appendChild(row);
      }
    });

    if (page.empty) {
      var ph = el('div', 'gen-placeholder', '본문 내용을 입력하면 이곳에 표시됩니다.');
      place(ph, P.padX, page.contentTop + 34, P.contentW, 30);
      sheet.appendChild(ph);
    }

    if (page.footerLines.length) {
      var footer = el('div', 'gen-footer');
      place(footer, P.padX, page.footerTop, P.contentW, page.footerLines.length * 14);
      appendLines(footer, page.footerLines, 'doc-line');
      sheet.appendChild(footer);
    }

    if (page.showPageNo) {
      var pn = el('div', 'doc-page-no', page.pageNo + ' / ' + page.pageCount);
      place(pn, 0, P.pageNoTop, P.w, 16);
      sheet.appendChild(pn);
    }

    if (page.stampBox && model.stamp) {
      var stampImg = el('img', 'doc-stamp');
      stampImg.alt = '작성자 도장·서명';
      stampImg.src = model.stamp.dataUrl;
      place(stampImg, page.stampBox.x, page.stampBox.y, page.stampBox.w, page.stampBox.w);
      sheet.appendChild(stampImg);
    }
    return sheet;
  }

  var lastModel = null;

  function applyScale() {
    var stage = $('preview-stage');
    var scaler = $('preview-scaler');
    var sheets = $('preview-sheets');
    var count = sheets.children.length;
    if (!count) return;
    var w = stage.clientWidth || C.PAGE.w;
    var s = Math.min(1, w / C.PAGE.w);
    var naturalH = count * C.PAGE.h + (count - 1) * 18;
    scaler.style.transform = 'scale(' + s + ')';
    scaler.style.width = C.PAGE.w + 'px';
    scaler.style.height = naturalH + 'px';
    stage.style.height = Math.round(naturalH * s) + 'px';
    document.documentElement.dataset.previewScale = s.toFixed(4);
  }

  function renderPreview(doc) {
    var model = C.layoutDocument(doc, measureText);
    lastModel = model;
    var sheets = $('preview-sheets');
    while (sheets.firstChild) sheets.removeChild(sheets.firstChild);
    model.pages.forEach(function (page) {
      sheets.appendChild(model.kind === 'general' ? buildGeneralSheet(model, page) : buildInvoiceSheet(model, page));
    });
    $('preview-pages').textContent = model.pages.length + '페이지';
    document.documentElement.dataset.invoicePages = String(model.pages.length);
    applyScale();
  }

  function update() {
    var doc = readDocModel();
    if (doc.docType !== 'general') {
      var totals = C.computeTotals(doc.items, doc.vatMode);
      $('sum-supply').textContent = totals.supplyText;
      $('sum-vat').textContent = totals.vatText;
      $('sum-total').textContent = totals.totalText;
      $('sum-korean').textContent = totals.korean;
      $('vat-help').textContent = (C.VAT_MODES[doc.vatMode] || C.VAT_MODES.excluded).help;
      var rows = document.querySelectorAll('#item-rows .item-row');
      for (var i = 0; i < rows.length; i++) {
        var out = rows[i].querySelector('.in-amount');
        if (out) out.textContent = C.formatWon(totals.amounts[i] || 0);
      }
    }
    renderPreview(doc);
    document.documentElement.dataset.invoiceReady = 'true';
    document.documentElement.dataset.invoiceType = doc.docType;
  }

  /* ---------------- 캔버스 렌더링 (2배 해상도 PDF의 원본) ---------------- */
  function font(weight, size) {
    return (weight === 'bold' ? 'bold ' : '') + size + 'px ' + FONT_STACK;
  }

  function drawLine(ctx, x1, y1, x2, y2, color, lw) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lw || 1;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  }

  function drawStamp(ctx, box, img) {
    var iw = img.naturalWidth || img.width;
    var ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    var sc = Math.min(box.w / iw, box.w / ih);
    var dw = iw * sc;
    var dh = ih * sc;
    var dx = box.x + (box.w - dw) / 2;
    var dy = box.y + (box.w - dh) / 2;
    ctx.drawImage(img, dx, dy, dw, dh);
  }

  function drawInvoiceParty(ctx, model) {
    var P = C.PAGE;
    var x0 = P.padX;
    var y0 = P.invPartyTop;
    var half = P.partyHalfW;
    var headH = P.partyHeadH;
    var labelW = P.partyLabelW;
    var sides = [model.party.supplier, model.party.customer];

    ctx.save();
    ctx.fillStyle = COLORS.navy;
    ctx.fillRect(x0, y0, half, headH);
    ctx.fillRect(x0 + half, y0, half, headH);
    ctx.font = font('bold', 12.5);
    ctx.fillStyle = COLORS.white;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('공급자', x0 + half / 2, y0 + headH / 2);
    ctx.fillText('공급받는 자', x0 + half * 1.5, y0 + headH / 2);

    for (var s = 0; s < 2; s++) {
      var sx = x0 + s * half;
      var yy = y0 + headH;
      ctx.fillStyle = COLORS.soft;
      for (var r = 0; r < sides[s].length; r++) {
        ctx.fillRect(sx + 1, yy + 1, labelW - 1, sides[s][r].h - 1);
        yy += sides[s][r].h;
      }
    }

    ctx.strokeStyle = COLORS.lineStrong;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, P.contentW - 1, model.party.height - 1);
    drawLine(ctx, x0 + half, y0, x0 + half, y0 + model.party.height, COLORS.lineStrong, 1);

    for (var s2 = 0; s2 < 2; s2++) {
      var sx2 = x0 + s2 * half;
      var y2 = y0 + headH;
      drawLine(ctx, sx2 + labelW, y2, sx2 + labelW, y0 + model.party.height, COLORS.line, 1);
      for (var r2 = 0; r2 < sides[s2].length; r2++) {
        y2 += sides[s2][r2].h;
        if (r2 < sides[s2].length - 1) drawLine(ctx, sx2, y2, sx2 + half, y2, COLORS.line, 1);
      }
    }

    for (var s3 = 0; s3 < 2; s3++) {
      var sx3 = x0 + s3 * half;
      var yy3 = y0 + headH;
      for (var r3 = 0; r3 < sides[s3].length; r3++) {
        var row = sides[s3][r3];
        ctx.font = font('normal', 9.5);
        ctx.fillStyle = COLORS.muted;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(row.label, sx3 + 6, yy3 + row.h / 2);

        ctx.font = font(row.weight === 'bold' ? 'bold' : 'normal', row.size);
        ctx.fillStyle = COLORS.text;
        var lh = 16;
        var lines = row.lines && row.lines.length ? row.lines : [''];
        var startY = yy3 + (row.h - lines.length * lh) / 2 + lh / 2;
        for (var k = 0; k < lines.length; k++) {
          ctx.fillText(lines[k] || '', sx3 + labelW + 8, startY + k * lh);
        }
        yy3 += row.h;
      }
    }
    ctx.restore();
  }

  function drawInvoiceTable(ctx, model, page) {
    var P = C.PAGE;
    var cols = P.tableCols;
    var x0 = P.padX;
    var top = page.tableTop;
    var w = P.contentW;
    var headH = P.tableHeadH;
    var rowH = P.rowH;
    var totalH = headH + page.rowsH;

    ctx.save();
    ctx.fillStyle = COLORS.navy;
    ctx.fillRect(x0, top, w, headH);
    var heads = ['No.', '품목명', '규격/단위', '수량', '단가', '금액', '비고'];
    ctx.font = font('bold', 11.5);
    ctx.fillStyle = COLORS.white;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    var cx = x0;
    for (var i = 0; i < cols.length; i++) {
      ctx.fillText(heads[i], cx + cols[i] / 2, top + headH / 2);
      cx += cols[i];
    }

    if (page.rows.length === 1 && page.rows[0].placeholder) {
      ctx.font = font('normal', 12);
      ctx.fillStyle = '#98a2b3';
      ctx.textAlign = 'center';
      ctx.fillText(page.rows[0].nameLines[0], x0 + w / 2, top + headH + rowH / 2);
    } else {
      var ry = top + headH;
      var xs = [0];
      for (var c0 = 0; c0 < cols.length; c0++) xs.push(xs[c0] + cols[c0]);
      for (var r = 0; r < page.rows.length; r++) {
        var row = page.rows[r];
        var cells = [
          { idx: 0, lines: [row.no], size: 11.5, weight: 'normal', align: 'center', color: COLORS.text2 },
          { idx: 1, lines: row.nameLines, size: 12, weight: 'bold', align: 'left', color: COLORS.navy },
          { idx: 2, lines: row.specLines, size: 11.5, weight: 'normal', align: 'left', color: COLORS.text2 },
          { idx: 3, lines: row.qtyLines, size: 11.5, weight: 'normal', align: 'center', color: COLORS.text2 },
          { idx: 4, lines: row.priceLines, size: 11.5, weight: 'normal', align: 'right', color: COLORS.text2 },
          { idx: 5, lines: row.amountLines, size: 12, weight: 'bold', align: 'right', color: COLORS.navy },
          { idx: 6, lines: row.noteLines, size: 11, weight: 'normal', align: 'left', color: COLORS.muted }
        ];
        var lh = 15;
        for (var c = 0; c < cells.length; c++) {
          var cell = cells[c];
          var cellX = x0 + xs[cell.idx];
          var cellW = cols[cell.idx];
          ctx.font = font(cell.weight === 'bold' ? 'bold' : 'normal', cell.size);
          ctx.fillStyle = cell.color;
          ctx.textBaseline = 'middle';
          var lines = cell.lines && cell.lines.length ? cell.lines : [''];
          var startY = ry + (rowH - lines.length * lh) / 2 + lh / 2;
          for (var k = 0; k < lines.length; k++) {
            var tx;
            if (cell.align === 'center') { ctx.textAlign = 'center'; tx = cellX + cellW / 2; }
            else if (cell.align === 'right') { ctx.textAlign = 'right'; tx = cellX + cellW - 8; }
            else { ctx.textAlign = 'left'; tx = cellX + 8; }
            ctx.fillText(lines[k] || '', tx, startY + k * lh);
          }
        }
        ry += rowH;
      }
    }

    var hy = top + headH;
    drawLine(ctx, x0, hy, x0 + w, hy, COLORS.lineStrong, 1);
    for (var rr = 0; rr < page.rows.length; rr++) {
      hy += page.rows[rr].h;
      drawLine(ctx, x0, hy, x0 + w, hy, COLORS.line, 1);
    }
    ctx.strokeStyle = COLORS.lineStrong;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, top + 0.5, w - 1, totalH - 1);
    var vx = x0;
    for (var v = 0; v < cols.length - 1; v++) {
      vx += cols[v];
      drawLine(ctx, vx, top, vx, top + totalH, COLORS.line, 1);
    }
    ctx.restore();
  }

  function drawInvoiceTotals(ctx, model, page) {
    var P = C.PAGE;
    var x0 = P.padX;
    var y0 = page.totalsTop;
    var w = P.contentW;
    var h = P.totalsH;
    var colW = [235, 235, 236];
    var t = model.totals;
    var cells = [
      { label: '공급가액', value: t.supplyText, bg: COLORS.zebra, grand: false },
      { label: t.vatLabel, value: t.vatText, bg: COLORS.zebra, grand: false },
      { label: '총합계', value: t.totalText, bg: COLORS.lightBlue, grand: true }
    ];
    ctx.save();
    var cx = x0;
    for (var i = 0; i < 3; i++) {
      ctx.fillStyle = cells[i].bg;
      ctx.fillRect(cx, y0, colW[i], h);
      ctx.font = font('normal', 10.5);
      ctx.fillStyle = COLORS.muted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(cells[i].label, cx + 14, y0 + 9);
      ctx.font = font('bold', cells[i].grand ? 16.5 : 14);
      ctx.fillStyle = COLORS.navy;
      ctx.fillText(cells[i].value, cx + 14, y0 + 26);
      cx += colW[i];
    }
    ctx.strokeStyle = COLORS.lineStrong;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1);
    drawLine(ctx, x0 + colW[0], y0, x0 + colW[0], y0 + h, COLORS.lineStrong, 1);
    drawLine(ctx, x0 + colW[0] + colW[1], y0, x0 + colW[0] + colW[1], y0 + h, COLORS.lineStrong, 1);

    var ky = page.korTop;
    ctx.fillStyle = COLORS.zebra;
    ctx.fillRect(x0, ky, w, P.korH);
    ctx.strokeStyle = COLORS.lineStrong;
    ctx.strokeRect(x0 + 0.5, ky + 0.5, w - 1, P.korH - 1);
    ctx.font = font('bold', 13.5);
    ctx.fillStyle = COLORS.navy;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(t.korean, x0 + 14, ky + P.korH / 2);
    ctx.restore();
  }

  function drawInvoiceInfo(ctx, model, page) {
    var P = C.PAGE;
    var x0 = P.padX;
    var y = page.infoTop;
    var info = model.info;
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    if (info.paymentLines.length) {
      ctx.font = font('bold', 11.5);
      ctx.fillStyle = COLORS.navy;
      ctx.fillText('결제조건', x0, y + 8.5);
      ctx.font = font('normal', 11.5);
      ctx.fillStyle = COLORS.text2;
      for (var i = 0; i < info.paymentLines.length; i++) ctx.fillText(info.paymentLines[i] || '', x0 + 54, y + 8.5 + i * 17);
      y += info.paymentLines.length * 17 + 4;
    }
    if (info.noteLines.length) {
      ctx.font = font('bold', 11.5);
      ctx.fillStyle = COLORS.navy;
      ctx.fillText('비고', x0, y + 8.5);
      ctx.font = font('normal', 11.5);
      ctx.fillStyle = COLORS.text2;
      for (var j = 0; j < info.noteLines.length; j++) ctx.fillText(info.noteLines[j] || '', x0 + 32, y + 8.5 + j * 17);
      y += info.noteLines.length * 17 + 4;
    }
    ctx.font = font('bold', 12.5);
    ctx.fillStyle = COLORS.navy;
    ctx.fillText(info.closing, x0, y + 9);
    ctx.restore();
  }

  function drawInvoicePage(ctx, model, page, stampImg) {
    var P = C.PAGE;
    if (page.showTop) {
      ctx.save();
      ctx.font = font('bold', 32);
      ctx.fillStyle = COLORS.navy;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(model.title, P.w / 2, P.invTitleTop + P.invTitleH / 2);

      ctx.font = font('normal', 12);
      ctx.fillStyle = COLORS.muted;
      var my = P.invMetaTop + P.invMetaH / 2;
      ctx.textAlign = 'left';
      ctx.fillText('문서번호: ' + (model.docNumber || '-'), P.padX, my);
      ctx.textAlign = 'center';
      ctx.fillText('작성일: ' + (model.dateText || '-'), P.w / 2, my);
      ctx.textAlign = 'right';
      ctx.fillText(model.date2Label + ': ' + (model.date2Text || '-'), P.padX + P.contentW, my);

      var ry = P.invRecipientTop + P.invRecipientH / 2;
      var rx = P.padX;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = font('normal', 16.5);
      ctx.fillStyle = COLORS.text2;
      var pre = '수신: ';
      ctx.fillText(pre, rx, ry);
      rx += ctx.measureText(pre).width;
      ctx.font = font('bold', 16.5);
      ctx.fillStyle = COLORS.navy;
      var name = model.recipientName || '공급받는 자';
      ctx.fillText(name, rx, ry);
      rx += ctx.measureText(name).width;
      ctx.font = font('normal', 16.5);
      ctx.fillStyle = COLORS.text2;
      ctx.fillText(' 귀하', rx, ry);
      ctx.restore();
    } else {
      ctx.save();
      ctx.font = font('bold', 13);
      ctx.fillStyle = COLORS.navy;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(model.typeMeta.name + ' (계속)', P.padX, P.contHeaderTop + P.contHeaderH / 2);
      ctx.font = font('normal', 11.5);
      ctx.fillStyle = COLORS.muted;
      ctx.textAlign = 'right';
      ctx.fillText('문서번호: ' + (model.docNumber || '-'), P.padX + P.contentW, P.contHeaderTop + P.contHeaderH / 2);
      ctx.fillStyle = COLORS.navy;
      ctx.fillRect(P.padX, P.contHeaderTop + P.contHeaderH + 2, P.contentW, 2);
      ctx.restore();
    }

    if (page.showParty) drawInvoiceParty(ctx, model);
    drawInvoiceTable(ctx, model, page);
    if (page.showTotals) {
      drawInvoiceTotals(ctx, model, page);
      drawInvoiceInfo(ctx, model, page);
    }
    if (page.pageCount > 1) {
      ctx.save();
      ctx.font = font('normal', 10.5);
      ctx.fillStyle = '#98a2b3';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(page.pageNo + ' / ' + page.pageCount, P.w / 2, P.pageNoTop);
      ctx.restore();
    }
    if (page.showParty && model.stamp && model.stampBox && stampImg) drawStamp(ctx, model.stampBox, stampImg);
  }

  function drawGeneralPage(ctx, model, page, stampImg) {
    var P = C.PAGE;
    var x0 = P.padX;
    var w = P.contentW;
    ctx.save();

    if (page.showHead) {
      for (var i = 0; i < page.titleLines.length; i++) {
        ctx.font = font('bold', 28);
        ctx.fillStyle = page.titlePlaceholder ? '#98a2b3' : COLORS.navy;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(page.titleLines[i] || '', P.w / 2, page.titleTop + i * 38 + 19);
      }
      if (page.subLines.length) {
        ctx.font = font('normal', 12.5);
        ctx.fillStyle = COLORS.muted;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(page.subLines[0] || '', P.w / 2, page.subTop + 10);
      }
      var my = page.metaTop + 12;
      ctx.font = font('normal', 12);
      ctx.fillStyle = COLORS.text2;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText('수신: ' + (page.recipient || '-'), x0, my);
      ctx.textAlign = 'center';
      ctx.fillText('작성자: ' + (page.author || '-'), P.w / 2, my);
      ctx.textAlign = 'right';
      ctx.fillText('작성일: ' + (page.dateText || '-'), x0 + w, my);
      ctx.fillStyle = COLORS.navy;
      ctx.fillRect(x0, page.ruleTop, w, 2);
    } else {
      ctx.font = font('bold', 12.5);
      ctx.fillStyle = COLORS.navy;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText((page.titleLines[0] || '') + ' (계속)', x0, 40 + 13);
      ctx.font = font('normal', 11);
      ctx.fillStyle = COLORS.muted;
      ctx.textAlign = 'right';
      ctx.fillText('작성일: ' + (page.dateText || '-'), x0 + w, 40 + 13);
      ctx.fillStyle = COLORS.navy;
      ctx.fillRect(x0, page.contRuleTop, w, 2);
    }

    page.blocks.forEach(function (b) {
      if (b.type === 'para') {
        ctx.font = font('normal', P.bodyFont);
        ctx.fillStyle = '#1f2937';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        for (var i = 0; i < b.lines.length; i++) {
          ctx.fillText(b.lines[i] || '', x0, b.top + i * b.lineH + b.lineH / 2);
        }
      } else if (b.type === 'tableHead') {
        ctx.fillStyle = COLORS.lightBlue;
        ctx.fillRect(x0, b.top, w, b.h);
        drawLine(ctx, x0, b.top, x0 + w, b.top, COLORS.line, 1);
        drawLine(ctx, x0, b.top + b.h, x0 + w, b.top + b.h, COLORS.line, 1);
        drawLine(ctx, x0 + 0.5, b.top, x0 + 0.5, b.top + b.h, COLORS.line, 1);
        drawLine(ctx, x0 + w - 0.5, b.top, x0 + w - 0.5, b.top + b.h, COLORS.line, 1);
        drawLine(ctx, x0 + P.genTableLabelW, b.top, x0 + P.genTableLabelW, b.top + b.h, COLORS.line, 1);
        ctx.font = font('bold', 11.5);
        ctx.fillStyle = COLORS.navy;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(b.label, x0 + 10, b.top + b.h / 2);
        ctx.fillText(b.value, x0 + P.genTableLabelW + 10, b.top + b.h / 2);
      } else if (b.type === 'tableRow') {
        ctx.fillStyle = COLORS.zebra;
        ctx.fillRect(x0, b.top, P.genTableLabelW, b.h);
        drawLine(ctx, x0, b.top + b.h, x0 + w, b.top + b.h, COLORS.line, 1);
        drawLine(ctx, x0 + 0.5, b.top, x0 + 0.5, b.top + b.h, COLORS.line, 1);
        drawLine(ctx, x0 + w - 0.5, b.top, x0 + w - 0.5, b.top + b.h, COLORS.line, 1);
        drawLine(ctx, x0 + P.genTableLabelW, b.top, x0 + P.genTableLabelW, b.top + b.h, COLORS.line, 1);
        var lh = P.genTableLineH;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = font('bold', 12);
        ctx.fillStyle = COLORS.navy;
        for (var l = 0; l < b.labelLines.length; l++) {
          ctx.fillText(b.labelLines[l] || '', x0 + 10, b.top + 6 + l * lh + lh / 2);
        }
        ctx.font = font('normal', 12);
        ctx.fillStyle = '#1f2937';
        for (var v = 0; v < b.valueLines.length; v++) {
          ctx.fillText(b.valueLines[v] || '', x0 + P.genTableLabelW + 10, b.top + 6 + v * lh + lh / 2);
        }
      }
    });

    if (page.empty) {
      ctx.font = font('normal', 13);
      ctx.fillStyle = '#98a2b3';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('본문 내용을 입력하면 이곳에 표시됩니다.', P.w / 2, page.contentTop + 48);
    }

    if (page.footerLines.length) {
      ctx.font = font('normal', 10.5);
      ctx.fillStyle = '#98a2b3';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      for (var f = 0; f < page.footerLines.length; f++) {
        ctx.fillText(page.footerLines[f] || '', x0, page.footerTop + f * 14);
      }
    }
    if (page.showPageNo) {
      ctx.font = font('normal', 10.5);
      ctx.fillStyle = '#98a2b3';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(page.pageNo + ' / ' + page.pageCount, P.w / 2, P.pageNoTop);
    }
    if (page.stampBox && model.stamp && stampImg) drawStamp(ctx, page.stampBox, stampImg);
    ctx.restore();
  }

  function buildPageCanvas(doc, model, pageIndex, scale, stampImg) {
    var canvas = document.createElement('canvas');
    canvas.width = Math.round(C.PAGE.w * scale);
    canvas.height = Math.round(C.PAGE.h * scale);
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.scale(scale, scale);
    if (model.kind === 'general') drawGeneralPage(ctx, model, model.pages[pageIndex], stampImg);
    else drawInvoicePage(ctx, model, model.pages[pageIndex], stampImg);
    ctx.restore();
    return canvas;
  }

  /* ---------------- 이미지 · 다운로드 도우미 ---------------- */
  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('도장·서명 이미지를 읽지 못했습니다.')); };
      img.src = src;
    });
  }

  function canvasToBlob(canvas, type) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(new Error('이미지를 만들지 못했습니다.'));
        }, type || 'image/png');
      } else {
        try {
          var data = canvas.toDataURL(type || 'image/png');
          var bin = atob(data.split(',')[1]);
          var arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          resolve(new Blob([arr], { type: type || 'image/png' }));
        } catch (e) {
          reject(e);
        }
      }
    });
  }

  function triggerDownload(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = C.safeFileName(filename, 'document.pdf');
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 20000);
  }

  function documentTitle(doc) {
    if (doc.docType === 'general') return (doc.general.title || '').trim() || '일반 문서';
    var t = C.DOC_TYPES[doc.docType];
    var num = (doc.meta.docNumber || '').trim();
    return t.name + (num ? ' ' + num : '');
  }

  function pdfFileName(doc) {
    if (doc.docType === 'general') {
      var base = C.safeFileName((doc.general.title || '').trim() || '문서', '문서');
      return base + '_' + (doc.general.date || C.todayISO()) + '.pdf';
    }
    var t = C.DOC_TYPES[doc.docType];
    var tag = (doc.meta.docNumber || '').trim() || (doc.meta.date || C.todayISO());
    return C.safeFileName(t.filename + '_' + tag, 'document') + '.pdf';
  }

  function pngFileName(doc, pageNo) {
    var base = pdfFileName(doc).replace(/\.pdf$/i, '');
    return base + '_p' + pageNo + '.png';
  }

  async function loadStampImage(doc) {
    if (!doc.stamp || !doc.stamp.dataUrl) return null;
    try { return await loadImage(doc.stamp.dataUrl); } catch (e) { return null; }
  }

  /* ---------------- PDF · PNG 만들기 ---------------- */
  async function buildPdf() {
    if (!window.PDFLib || !window.PDFLib.PDFDocument) {
      throw new Error('PDF 처리 라이브러리를 불러오지 못했습니다. 페이지를 새로 고침한 뒤 다시 시도해 주세요.');
    }
    var doc = readDocModel();
    var model = C.layoutDocument(doc, measureText);
    var stampImg = await loadStampImage(doc);
    var pdfDoc = await window.PDFLib.PDFDocument.create();
    for (var i = 0; i < model.pages.length; i++) {
      var canvas = buildPageCanvas(doc, model, i, C.PDF_SCALE, stampImg);
      var blob = await canvasToBlob(canvas, 'image/png');
      var bytes = new Uint8Array(await blob.arrayBuffer());
      var png = await pdfDoc.embedPng(bytes);
      var page = pdfDoc.addPage([C.PDF_A4.w, C.PDF_A4.h]);
      page.drawImage(png, { x: 0, y: 0, width: C.PDF_A4.w, height: C.PDF_A4.h });
    }
    pdfDoc.setTitle(documentTitle(doc));
    pdfDoc.setCreator('modudot PDF 생성·편집기');
    pdfDoc.setProducer('modudot');
    pdfDoc.setCreationDate(new Date());
    var out = await pdfDoc.save();
    return { bytes: out, pageCount: model.pages.length, fileName: pdfFileName(doc), canvasW: Math.round(C.PAGE.w * C.PDF_SCALE), canvasH: Math.round(C.PAGE.h * C.PDF_SCALE) };
  }

  async function downloadPdf() {
    if (pdfBusy) return;
    pdfBusy = true;
    document.documentElement.dataset.pdfBusy = 'true';
    setStatus('고해상도 PDF를 만드는 중입니다…');
    try {
      var res = await buildPdf();
      triggerDownload(new Blob([res.bytes], { type: 'application/pdf' }), res.fileName);
      setStatus('PDF를 저장했습니다 — ' + res.fileName + ' (' + res.pageCount + '페이지, 이 기기 안에서 생성)');
    } catch (err) {
      setStatus('PDF 생성에 실패했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'), true);
    } finally {
      pdfBusy = false;
      document.documentElement.dataset.pdfBusy = 'false';
    }
  }

  async function downloadPng() {
    if (pdfBusy) return;
    pdfBusy = true;
    document.documentElement.dataset.pdfBusy = 'true';
    setStatus('고해상도 PNG를 만드는 중입니다…');
    try {
      var doc = readDocModel();
      var model = C.layoutDocument(doc, measureText);
      var stampImg = await loadStampImage(doc);
      var canvas = buildPageCanvas(doc, model, 0, C.PDF_SCALE, stampImg);
      var blob = await canvasToBlob(canvas, 'image/png');
      var name = pngFileName(doc, 1);
      triggerDownload(blob, name);
      var extra = model.pages.length > 1 ? ' — PNG는 1페이지 기준입니다(전체 페이지는 PDF로 저장하세요).' : '';
      setStatus('PNG를 저장했습니다 — ' + name + ' (' + C.PDF_SCALE + '배 해상도 ' + canvas.width + '×' + canvas.height + ')' + extra);
    } catch (err) {
      setStatus('PNG 생성에 실패했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'), true);
    } finally {
      pdfBusy = false;
      document.documentElement.dataset.pdfBusy = 'false';
    }
  }

  /* ---------------- 품목 · 일반 문서 표 행 관리 ---------------- */
  function makeInput(cls, value, maxLength, placeholder, inputMode) {
    var inp = document.createElement('input');
    inp.type = 'text';
    inp.className = cls;
    inp.value = value === undefined || value === null ? '' : String(value);
    if (maxLength) inp.maxLength = maxLength;
    if (placeholder) inp.placeholder = placeholder;
    if (inputMode) inp.setAttribute('inputmode', inputMode);
    inp.autocomplete = 'off';
    return inp;
  }

  function createItemRow(item) {
    var it = item || {};
    var row = el('div', 'item-row');
    var head = el('div', 'item-row-head');
    head.appendChild(el('span', 'item-no', '품목'));
    var tools = el('div', 'item-tools');
    var up = el('button', 'btn tiny order-btn item-up', '▲');
    up.type = 'button'; up.title = '위로 이동'; up.setAttribute('aria-label', '품목 위로 이동');
    var down = el('button', 'btn tiny order-btn item-down', '▼');
    down.type = 'button'; down.title = '아래로 이동'; down.setAttribute('aria-label', '품목 아래로 이동');
    var rm = el('button', 'btn tiny order-btn item-remove remove', '✕');
    rm.type = 'button'; rm.title = '삭제'; rm.setAttribute('aria-label', '품목 삭제');
    tools.appendChild(up); tools.appendChild(down); tools.appendChild(rm);
    head.appendChild(tools);
    row.appendChild(head);

    var grid = el('div', 'item-grid');
    function field(cls, labelText, input) {
      var wrap = el('label', 'item-field ' + cls);
      wrap.appendChild(el('span', 'item-field-label', labelText));
      wrap.appendChild(input);
      return wrap;
    }
    var nameIn = makeInput('in-name', it.name, 70, '예: 정보보안 컨설팅 용역');
    var specIn = makeInput('in-spec', it.spec, 30, '예: 식 / EA');
    var qtyIn = makeInput('in-qty', it.qty, 10, '1', 'decimal');
    var priceVal = (it.unitPrice === undefined || it.unitPrice === null || String(it.unitPrice).trim() === '')
      ? '' : C.formatInt(C.parseNumberInput(it.unitPrice));
    var priceIn = makeInput('in-price', priceVal, 15, '0', 'numeric');
    var noteIn = makeInput('in-note', it.note, 40, '비고');
    var amountOut = document.createElement('output');
    amountOut.className = 'in-amount';
    amountOut.textContent = '0원';
    amountOut.setAttribute('for', '');
    var amountWrap = el('div', 'item-field item-amount');
    amountWrap.appendChild(el('span', 'item-field-label', '금액'));
    amountWrap.appendChild(amountOut);

    grid.appendChild(field('item-name', '품목명', nameIn));
    grid.appendChild(field('item-spec', '규격/단위', specIn));
    grid.appendChild(field('item-qty', '수량', qtyIn));
    grid.appendChild(field('item-price', '단가', priceIn));
    grid.appendChild(amountWrap);
    grid.appendChild(field('item-note', '비고', noteIn));
    row.appendChild(grid);

    qtyIn.addEventListener('input', function () {
      var v = qtyIn.value.replace(/[^\d.]/g, '');
      var parts = v.split('.');
      if (parts.length > 2) v = parts[0] + '.' + parts.slice(1).join('');
      if (v !== qtyIn.value) qtyIn.value = v;
      update();
    });
    priceIn.addEventListener('input', function () {
      var d = C.digitsOnly(priceIn.value).slice(0, 12);
      if (d !== priceIn.value) priceIn.value = d;
      update();
    });
    priceIn.addEventListener('blur', function () {
      if (priceIn.value !== '') priceIn.value = C.formatInt(C.parseNumberInput(priceIn.value));
      update();
    });
    [nameIn, specIn, noteIn].forEach(function (inp) {
      inp.addEventListener('input', update);
    });

    up.addEventListener('click', function () { moveItem(row, -1); });
    down.addEventListener('click', function () { moveItem(row, 1); });
    rm.addEventListener('click', function () { removeItem(row); });
    return row;
  }

  function renumberItems() {
    var rows = Array.prototype.slice.call(document.querySelectorAll('#item-rows .item-row'));
    rows.forEach(function (row, i) {
      row.querySelector('.item-no').textContent = '품목 ' + (i + 1);
      var up = row.querySelector('.item-up');
      var down = row.querySelector('.item-down');
      if (up) up.disabled = (i === 0);
      if (down) down.disabled = (i === rows.length - 1);
    });
  }

  function setItemRows(items) {
    var list = $('item-rows');
    while (list.firstChild) list.removeChild(list.firstChild);
    var arr = Array.isArray(items) ? items : [];
    if (!arr.length) arr = [null];
    arr.forEach(function (it) { list.appendChild(createItemRow(it)); });
    renumberItems();
  }

  function moveItem(row, dir) {
    var list = $('item-rows');
    var rows = Array.prototype.slice.call(list.children);
    var idx = rows.indexOf(row);
    var target = idx + dir;
    if (idx < 0 || target < 0 || target >= rows.length) return;
    if (dir < 0) list.insertBefore(row, rows[target]);
    else list.insertBefore(rows[target], row);
    renumberItems();
    update();
    var btn = row.querySelector(dir < 0 ? '.item-up' : '.item-down');
    if (btn && !btn.disabled) btn.focus();
  }

  function removeItem(row) {
    var list = $('item-rows');
    if (list.children.length <= 1) {
      var inputs = row.querySelectorAll('input');
      for (var i = 0; i < inputs.length; i++) inputs[i].value = '';
    } else {
      row.remove();
    }
    renumberItems();
    update();
  }

  function addItem() {
    var list = $('item-rows');
    var row = createItemRow(null);
    list.appendChild(row);
    renumberItems();
    update();
    var nameIn = row.querySelector('.in-name');
    if (nameIn) nameIn.focus();
  }

  function createGenRow(r) {
    var row = el('div', 'gen-row');
    var label = makeInput('gen-row-label', r && r.label, 30, '항목 (예: 변경 기간)');
    var value = makeInput('gen-row-value', r && r.value, 120, '내용');
    var rm = el('button', 'btn tiny order-btn remove gen-row-remove', '✕');
    rm.type = 'button'; rm.title = '항목 삭제'; rm.setAttribute('aria-label', '표 항목 삭제');
    row.appendChild(label);
    row.appendChild(value);
    row.appendChild(rm);
    label.addEventListener('input', update);
    value.addEventListener('input', update);
    rm.addEventListener('click', function () { row.remove(); update(); });
    return row;
  }

  function setGenRows(rows) {
    var list = $('gen-rows');
    while (list.firstChild) list.removeChild(list.firstChild);
    var arr = Array.isArray(rows) ? rows : [];
    if (!arr.length) arr = [null];
    arr.forEach(function (r) { list.appendChild(createGenRow(r)); });
  }

  function addGenRow() {
    var list = $('gen-rows');
    var row = createGenRow(null);
    list.appendChild(row);
    update();
    var inp = row.querySelector('.gen-row-label');
    if (inp) inp.focus();
  }

  /* ---------------- 샘플 · 초기화 ---------------- */
  function sampleFor(docType) {
    var date = C.todayISO();
    if (docType === 'general') {
      return {
        title: '사무실 출입 통제 시간 변경 안내',
        subtitle: '문서번호: MOD-2026-1226 · 운영지원팀',
        date: date,
        author: '운영지원팀',
        recipient: '전 직원',
        body: [
          '안녕하세요. 운영지원팀입니다.',
          '',
          '연말 보안 점검에 따라 사무실 출입 통제 시간을 아래와 같이 변경하오니 업무에 참고해 주시기 바랍니다.',
          '',
          '· 변경 기간: 2026년 12월 29일(월) ~ 12월 31일(수)',
          '· 출입 가능 시간: 오전 8시 ~ 오후 8시',
          '· 야간 및 휴일 출입이 필요한 경우 사전에 운영지원팀으로 연락해 주세요.',
          '',
          '문의 사항은 운영지원팀(내선 1234)으로 연락 주시기 바랍니다.',
          '감사합니다.'
        ].join('\n'),
        rows: [
          { label: '변경 기간', value: '2026. 12. 29. ~ 12. 31.' },
          { label: '출입 시간', value: '08:00 ~ 20:00' },
          { label: '문의', value: '운영지원팀 내선 1234' }
        ],
        footer: '본 문서는 내부 안내용으로 외부 유출을 금합니다. · 모두테크 운영지원팀'
      };
    }
    var isQuote = docType === 'quote';
    return {
      docNumber: C.generateDocNumber(docType),
      date: date,
      date2: C.addDaysISO(date, isQuote ? 30 : 7),
      paymentTerms: isQuote ? '계약금 30% 선지급, 잔금 70%는 검수 완료 후 14일 이내' : '월말 마감 후 익월 10일 입금',
      notes: isQuote ? '본 견적은 부가가치세 별도이며, 유효기간 내 발주 시 동일 조건이 적용됩니다.' : '납품 완료 후 전자세금계산서를 발행합니다.',
      supplier: {
        name: '주식회사 모두테크', bizNumber: '123-45-67890', ceo: '홍길동',
        address: '대전광역시 서구 둔산로 123, 4층', bizType: '정보통신업', bizItem: '소프트웨어 개발·정보보안',
        phone: '042-123-4567', email: 'sales@example.com'
      },
      customer: {
        name: '주식회사 미래솔루션', bizNumber: '987-65-43210', ceo: '김철수',
        address: '서울특별시 강남구 테헤란로 456, 10층', phone: '02-987-6543', email: 'purchase@example.com'
      },
      items: [
        { name: '정보보안 컨설팅 용역', spec: '식', qty: '1', unitPrice: '5000000', note: '착수 후 4주' },
        { name: '방화벽 정책 점검', spec: '건', qty: '2', unitPrice: '800000', note: '' },
        { name: '보안 점검 보고서 작성', spec: '식', qty: '1', unitPrice: '1200000', note: '한글·PDF 제출' }
      ],
      vatMode: 'excluded'
    };
  }

  function writeFieldMap(map, values) {
    Object.keys(map).forEach(function (key) {
      var node = $(map[key]);
      if (node) node.value = (values && values[key] !== undefined && values[key] !== null) ? String(values[key]) : '';
    });
  }

  function fillSample() {
    var type = getDocType();
    var s = sampleFor(type);
    if (type === 'general') {
      $('gen-title').value = s.title;
      $('gen-subtitle').value = s.subtitle;
      $('gen-date').value = s.date;
      $('gen-author').value = s.author;
      $('gen-recipient').value = s.recipient;
      $('gen-body').value = s.body;
      $('gen-footer').value = s.footer;
      setGenRows(s.rows);
    } else {
      $('doc-number').value = s.docNumber;
      $('doc-date').value = s.date;
      $('doc-date2').value = s.date2;
      $('payment-terms').value = s.paymentTerms;
      $('doc-notes').value = s.notes;
      writeFieldMap(supplierFieldMap, s.supplier);
      writeFieldMap(customerFieldMap, s.customer);
      setItemRows(s.items);
      setRadio('vat-mode', s.vatMode);
    }
    update();
    setStatus(C.DOC_TYPES[type].name + ' 샘플 데이터를 채웠습니다. 자유롭게 수정해 보세요.');
  }

  function resetAll() {
    var type = getDocType();
    if (type === 'general') {
      ['gen-title', 'gen-subtitle', 'gen-author', 'gen-recipient', 'gen-body', 'gen-footer'].forEach(function (id) { $(id).value = ''; });
      $('gen-date').value = C.todayISO();
      setGenRows([]);
    } else {
      ['doc-number', 'doc-date2', 'payment-terms', 'doc-notes'].forEach(function (id) { $(id).value = ''; });
      $('doc-date').value = C.todayISO();
      writeFieldMap(supplierFieldMap, null);
      writeFieldMap(customerFieldMap, null);
      setItemRows([]);
      setRadio('vat-mode', 'excluded');
    }
    clearStamp();
    update();
    setStatus('모든 입력을 초기화했습니다.');
  }

  /* ---------------- 도장/서명 이미지 ---------------- */
  function updateStampUi() {
    var has = !!stampState.dataUrl;
    $('stamp-preview-wrap').hidden = !has;
    $('stamp-clear').disabled = !has;
    $('stamp-size').disabled = !has;
    $('stamp-size-value').textContent = stampState.size + 'px';
    $('stamp-size').value = String(stampState.size);
    if (has) {
      $('stamp-preview').src = stampState.dataUrl;
      $('stamp-name').textContent = stampState.name || '도장 이미지';
    } else {
      $('stamp-preview').removeAttribute('src');
      $('stamp-name').textContent = '';
    }
  }

  function clearStamp() {
    stampState = { dataUrl: null, name: '', size: C.STAMP_DEFAULT };
    var inp = $('stamp-input');
    if (inp) inp.value = '';
    updateStampUi();
  }

  function handleStampFile(file) {
    setStampAlert('');
    if (!file) return;
    var check = C.validateStampFile(file);
    if (!check.ok) {
      setStampAlert(check.reason);
      $('stamp-input').value = '';
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      stampState.dataUrl = String(reader.result || '');
      stampState.name = file.name;
      updateStampUi();
      update();
      setStatus('도장·서명 이미지를 올렸습니다. 이 이미지도 기기 밖으로 전송되지 않습니다.');
    };
    reader.onerror = function () {
      setStampAlert('이미지 파일을 읽지 못했습니다. 다른 파일로 다시 시도해 주세요.');
      $('stamp-input').value = '';
    };
    reader.readAsDataURL(file);
  }

  /* ---------------- 전자도장 생성기에서 넘어온 도장 적용 (같은 탭 sessionStorage, 1회용) ---------------- */
  var STAMP_HANDOFF_KEY = 'modudot.stamp.handoff.v1';
  var STAMP_HANDOFF_MAX = 3 * 1024 * 1024;
  function applyStampHandoff() {
    var raw = null;
    try { raw = window.sessionStorage.getItem(STAMP_HANDOFF_KEY); } catch (e) { return false; }
    if (!raw) return false;
    try { window.sessionStorage.removeItem(STAMP_HANDOFF_KEY); } catch (e) { /* 무시 */ }
    var obj = null;
    try { obj = JSON.parse(raw); } catch (e) { obj = null; }
    var url = obj && typeof obj.dataUrl === 'string' ? obj.dataUrl : '';
    if (url.slice(0, 22) !== 'data:image/png;base64,' || url.length > STAMP_HANDOFF_MAX) return false;
    var nm = obj && typeof obj.name === 'string' ? obj.name.replace(/\s+/g, '').slice(0, 6) : '';
    stampState.dataUrl = url;
    stampState.name = '무료 도장 · ' + (nm || '도장');
    stampState.size = C.STAMP_DEFAULT;
    setStampAlert('');
    updateStampUi();
    return true;
  }

  /* ---------------- 공급자 정보 임시 저장 (명시적 선택) ---------------- */
  function readSavedSupplier() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object') return null;
      var out = {};
      Object.keys(supplierFieldMap).forEach(function (k) {
        out[k] = typeof obj[k] === 'string' ? obj[k] : '';
      });
      return out;
    } catch (e) {
      return null;
    }
  }

  function writeSavedSupplier() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(readFieldMap(supplierFieldMap)));
      return true;
    } catch (e) {
      return false;
    }
  }

  function removeSavedSupplier() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
      return true;
    } catch (e) {
      return false;
    }
  }

  function saveSupplierExplicit() {
    var ok = writeSavedSupplier();
    $('save-supplier').checked = ok;
    if (ok) setSupplierStatus('공급자 정보를 이 브라우저(localStorage)에 저장했습니다. 서버로는 전송되지 않으며, 아래 버튼으로 언제든 지울 수 있습니다.');
    else setSupplierStatus('이 브라우저에서는 저장소를 사용할 수 없어 공급자 정보를 저장하지 못했습니다.');
  }

  function clearSupplierSaved() {
    removeSavedSupplier();
    $('save-supplier').checked = false;
    setSupplierStatus('저장된 공급자 정보를 삭제했습니다. 입력 중인 내용은 화면에 그대로 남아 있습니다.');
  }

  function autoSaveSupplier() {
    if (!$('save-supplier').checked) return;
    if (writeSavedSupplier()) {
      setSupplierStatus('공급자 정보가 이 브라우저(localStorage)에 자동 저장되고 있습니다. 서버로는 전송되지 않습니다.');
    }
  }

  /* ---------------- 이벤트 연결 ---------------- */
  function bindEvents() {
    var doctypes = document.querySelectorAll('input[name="doctype"]');
    for (var i = 0; i < doctypes.length; i++) {
      doctypes[i].addEventListener('change', function () {
        var type = getDocType();
        var t = C.DOC_TYPES[type];
        $('panel-invoice-fields').hidden = (type === 'general');
        $('panel-general-fields').hidden = (type !== 'general');
        $('doc-date2-label').textContent = t.date2Label || '유효기간';
        $('doctype-hint').textContent = t.hint;
        update();
      });
    }

    var vatRadios = document.querySelectorAll('input[name="vat-mode"]');
    for (var v = 0; v < vatRadios.length; v++) vatRadios[v].addEventListener('change', update);

    function bindAll(ids) {
      ids.forEach(function (id) {
        var node = $(id);
        if (node) node.addEventListener('input', update);
        if (node && node.tagName === 'INPUT' && node.type === 'date') node.addEventListener('change', update);
      });
    }
    bindAll(['doc-number', 'doc-date', 'doc-date2', 'payment-terms', 'doc-notes',
      'cus-name', 'cus-bizno', 'cus-ceo', 'cus-address', 'cus-phone', 'cus-email',
      'gen-title', 'gen-subtitle', 'gen-date', 'gen-author', 'gen-recipient', 'gen-body', 'gen-footer']);

    // 공급자 필드: 갱신 + 자동 하이픈 + (체크 시) 자동 저장
    Object.keys(supplierFieldMap).forEach(function (key) {
      var node = $(supplierFieldMap[key]);
      if (!node) return;
      node.addEventListener('input', function () {
        if (node.id === 'sup-bizno') node.value = C.formatBizNumber(node.value);
        if (node.id === 'sup-phone') node.value = C.formatPhone(node.value);
        update();
        autoSaveSupplier();
      });
    });
    Object.keys(customerFieldMap).forEach(function (key) {
      var node = $(customerFieldMap[key]);
      if (!node) return;
      node.addEventListener('input', function () {
        if (node.id === 'cus-bizno') node.value = C.formatBizNumber(node.value);
        if (node.id === 'cus-phone') node.value = C.formatPhone(node.value);
        update();
      });
    });

    $('btn-auto-number').addEventListener('click', function () {
      $('doc-number').value = C.generateDocNumber(getDocType());
      update();
    });

    $('btn-add-item').addEventListener('click', addItem);
    $('btn-add-gen-row').addEventListener('click', addGenRow);
    $('btn-sample').addEventListener('click', fillSample);
    $('btn-reset').addEventListener('click', resetAll);

    $('btn-save-supplier').addEventListener('click', saveSupplierExplicit);
    $('btn-clear-supplier').addEventListener('click', clearSupplierSaved);
    $('save-supplier').addEventListener('change', function () {
      if ($('save-supplier').checked) saveSupplierExplicit();
      else setSupplierStatus('자동 저장이 꺼져 있습니다. 이미 저장된 정보는 "저장 정보 삭제"로 지울 수 있습니다.');
    });

    $('stamp-pick').addEventListener('click', function () { $('stamp-input').click(); });
    $('stamp-input').addEventListener('change', function () {
      var file = $('stamp-input').files && $('stamp-input').files[0];
      handleStampFile(file);
    });
    $('stamp-clear').addEventListener('click', function () {
      clearStamp();
      setStampAlert('');
      update();
      setStatus('도장·서명 이미지를 지웠습니다.');
    });
    $('stamp-size').addEventListener('input', function () {
      var v = Number($('stamp-size').value);
      stampState.size = C.clampStampSize(v);
      $('stamp-size-value').textContent = stampState.size + 'px';
      update();
    });

    $('btn-download-pdf').addEventListener('click', downloadPdf);
    $('btn-download-png').addEventListener('click', downloadPng);
    $('btn-print').addEventListener('click', function () {
      setStatus('인쇄 대화상자에서 "PDF로 저장"을 고르면 벡터 텍스트 그대로 A4 PDF가 저장됩니다.');
      window.print();
    });

    window.addEventListener('resize', applyScale);
    if (typeof ResizeObserver === 'function') {
      try {
        var ro = new ResizeObserver(function () { applyScale(); });
        ro.observe($('preview-stage'));
      } catch (e) { /* 무시 */ }
    }
    window.addEventListener('beforeprint', applyScale);
    window.addEventListener('afterprint', applyScale);
  }

  /* ---------------- 초기화 ---------------- */
  function init() {
    var today = C.todayISO();
    $('doc-date').value = today;
    $('doc-date2').value = C.addDaysISO(today, 30);
    $('gen-date').value = today;
    setItemRows([]);
    setGenRows([]);
    update();
    updateStampUi();

    bindEvents();

    var saved = readSavedSupplier();
    if (saved) {
      writeFieldMap(supplierFieldMap, saved);
      $('save-supplier').checked = true;
      setSupplierStatus('이 브라우저에 저장해 둔 공급자 정보를 불러왔습니다. 서버로는 전송되지 않으며 "저장 정보 삭제"로 지울 수 있습니다.');
      update();
    } else {
      $('save-supplier').checked = false;
    }
    if (applyStampHandoff()) {
      update();
      setStatus('전자도장 생성기에서 만든 도장을 적용했습니다. 크기 조절·다른 이미지로 교체·지우기가 가능합니다.');
    }
    document.documentElement.dataset.invoiceReady = 'true';
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  /* 테스트에서 상태를 확인할 수 있도록 최소한의 API만 노출 */
  window.PdfInvoiceApp = {
    buildPdf: buildPdf,
    buildPageCanvas: function (pageIndex) {
      var doc = readDocModel();
      var model = C.layoutDocument(doc, measureText);
      return loadStampImage(doc).then(function (img) {
        return buildPageCanvas(doc, model, pageIndex || 0, C.PDF_SCALE, img);
      });
    },
    getModel: function () {
      var doc = readDocModel();
      return C.layoutDocument(doc, measureText);
    }
  };
})();
