/*
 * modudot PDF 생성·편집기 — 견적서·거래명세서·일반 문서 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 금액 계산(부가세 별도/포함/면세), 한글 금액 표기(일금 … 원정)
 *  · 사업자등록번호·전화번호 자동 하이픈, 날짜·문서번호 도우미
 *  · A4 문서 레이아웃(페이지 나눔 포함) 계산 — 캔버스 PDF와 HTML 미리보기가 공유
 *  · 도장/서명 이미지 검증, 안전한 파일명
 *
 *  모든 함수는 브라우저 안에서만 동작하며 어떤 값도 서버로 보내지 않습니다.
 *  브라우저(globalThis.PdfInvoiceCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfInvoiceCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------------- 문서 유형 · 부가세 모드 ---------------- */
  var DOC_TYPES = {
    quote: {
      key: 'quote', name: '견적서', title: '견 적 서', prefix: 'Q', filename: '견적서',
      date2Label: '유효기간', closing: '위 금액을 견적합니다.', defaultDays: 30,
      hint: '견적서 — 공급자·공급받는 자 정보와 품목별 단가, 유효기간과 결제조건을 담은 제안 문서를 만듭니다.'
    },
    statement: {
      key: 'statement', name: '거래명세서', title: '거 래 명 세 서', prefix: 'S', filename: '거래명세서',
      date2Label: '납기일', closing: '위와 같이 거래 내역을 명세합니다.', defaultDays: 7,
      hint: '거래명세서 — 납품·거래한 내역을 품목별로 명세하고 공급가액·부가세·총합계를 정리합니다.'
    },
    general: {
      key: 'general', name: '일반 문서', title: '', prefix: 'G', filename: '문서',
      date2Label: '', closing: '', defaultDays: 0,
      hint: '일반 문서 — 제목·본문·표·각주를 자유롭게 구성해 안내문·공문 같은 A4 문서로 만듭니다.'
    }
  };

  var VAT_MODES = {
    excluded: { key: 'excluded', label: '별도 (10% 가산)', short: '별도', display: '부가세 (10% 별도)', help: '입력한 단가에 부가세 10%를 더해 총합계를 계산합니다.' },
    included: { key: 'included', label: '포함 (역산)', short: '포함', display: '부가세 (10% 포함)', help: '입력한 금액에 부가세가 포함된 것으로 보고 공급가액과 부가세를 역산합니다.' },
    exempt: { key: 'exempt', label: '면세 (0%)', short: '면세', display: '부가세 (면세)', help: '부가세 없이 공급가액만 계산합니다(면세 사업 등).' }
  };

  /* ---------------- A4 레이아웃 상수 (CSS px @96dpi) ---------------- */
  var PAGE = {
    w: 794, h: 1123,
    padX: 44, padTop: 40, padBottom: 40, contentW: 706,
    /* 견적서 · 거래명세서 */
    invTitleTop: 40, invTitleH: 42,
    invMetaTop: 90, invMetaH: 20,
    invRecipientTop: 118, invRecipientH: 32,
    invPartyTop: 158,
    partyHeadH: 26, partyRowH: 25, partyAddrH: 42, partyLabelW: 82, partyHalfW: 353,
    invPartyGap: 12,
    contHeaderTop: 40, contHeaderH: 26,
    tableHeadH: 32, rowH: 38,
    tableCols: [34, 190, 96, 52, 92, 100, 142],
    totalsGap: 10, totalsH: 56, korGap: 6, korH: 34,
    infoGap: 10,
    pageNoH: 16,
    /* 일반 문서 */
    bodyFont: 14.5, bodyLineH: 25, bodyBlankH: 14,
    genTableHeadH: 28, genTableLabelW: 150, genTableLineH: 21
  };
  PAGE.invPartyH = PAGE.partyHeadH + PAGE.partyRowH * 5 + PAGE.partyAddrH;      /* 193 */
  PAGE.invTableTopFirst = PAGE.invPartyTop + PAGE.invPartyH + PAGE.invPartyGap; /* 363 */
  PAGE.invContTableTop = PAGE.contHeaderTop + PAGE.contHeaderH + 2 + 16;        /* 84 */
  PAGE.pageNoTop = PAGE.h - PAGE.padBottom - 14;                                 /* 1069 */

  var PDF_SCALE = 2;                               /* 794×1123 → 1588×2246 (2배 고해상도) */
  var PDF_A4 = { w: 595.28, h: 841.89 };
  var STAMP_MIN = 40, STAMP_MAX = 160, STAMP_DEFAULT = 76;
  var MAX_STAMP_BYTES = 5 * 1024 * 1024;

  /* ---------------- 숫자 · 금액 ---------------- */
  function addCommas(intStr) {
    return String(intStr).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function parseNumberInput(raw) {
    if (typeof raw === 'number') {
      return isFinite(raw) && raw > 0 ? Math.min(raw, 999999999999999) : 0;
    }
    var s = String(raw == null ? '' : raw).replace(/[,\s₩원]/g, '');
    if (s === '') return 0;
    if (!/^\d+(\.\d+)?$/.test(s)) return 0;
    var n = Number(s);
    return isFinite(n) && n > 0 ? Math.min(n, 999999999999999) : 0;
  }

  function formatInt(n) {
    var v = Math.round(Number(n) || 0);
    if (!isFinite(v)) v = 0;
    return addCommas(String(v));
  }

  function formatWon(n) {
    return formatInt(n) + '원';
  }

  function formatQty(raw) {
    var n = parseNumberInput(raw);
    var rounded = Math.round(n * 100) / 100;
    var parts = String(rounded).split('.');
    parts[0] = addCommas(parts[0]);
    return parts.join('.');
  }

  var KO_DIGITS = ['영', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
  var KO_SMALL_UNITS = ['', '십', '백', '천'];
  var KO_BIG_UNITS = ['', '만', '억', '조', '경', '해', '자', '양', '구', '간', '정'];

  /* 숫자 → 한글 금액 표기용 어절 (예: 1100000 → 일백일십만) */
  function numberToKoreanWords(value) {
    var n = Math.floor(Math.abs(Number(value) || 0));
    if (!isFinite(n)) return '';
    if (n === 0) return '영';
    var parts = [];
    var idx = 0;
    while (n > 0) {
      if (idx >= KO_BIG_UNITS.length) return '';
      var group = n % 10000;
      if (group > 0) {
        var gs = String(group);
        while (gs.length < 4) gs = '0' + gs;
        var word = '';
        for (var i = 0; i < 4; i++) {
          var d = Number(gs.charAt(i));
          if (d) word += KO_DIGITS[d] + KO_SMALL_UNITS[3 - i];
        }
        parts.unshift(word + KO_BIG_UNITS[idx]);
      }
      n = Math.floor(n / 10000);
      idx++;
    }
    return parts.join('');
  }

  /* 숫자 → "일금 일백일십만 원정" */
  function koreanAmount(value) {
    var n = Math.floor(Math.abs(Number(value) || 0));
    var words = numberToKoreanWords(n);
    if (!words) return '일금 ' + addCommas(String(n)) + ' 원정';
    return '일금 ' + words + ' 원정';
  }

  /* ---------------- 사업자등록번호 · 전화번호 자동 하이픈 ---------------- */
  function digitsOnly(value) {
    return String(value == null ? '' : value).replace(/\D+/g, '');
  }

  function formatBizNumber(value) {
    var d = digitsOnly(value).slice(0, 10);
    if (d.length <= 3) return d;
    if (d.length <= 5) return d.slice(0, 3) + '-' + d.slice(3);
    return d.slice(0, 3) + '-' + d.slice(3, 5) + '-' + d.slice(5);
  }

  function formatPhone(value) {
    var raw = String(value == null ? '' : value).trim();
    if (raw === '') return '';
    if (/[^\d\s\-+().]/.test(raw)) return raw; /* 내선 번호 등 글자가 섞이면 그대로 둔다 */
    var d = digitsOnly(raw);
    if (d === '') return raw;
    /* 국가번호 +82 → 0 */
    if (raw.replace(/[\s\-().]/g, '').indexOf('+82') === 0) {
      d = '0' + d.replace(/^82/, '');
    }
    if (d.length > 11) d = d.slice(0, 11);

    if (d.indexOf('02') === 0) {
      if (d.length <= 2) return d;
      if (d.length <= 5) return '02-' + d.slice(2);
      if (d.length <= 9) return '02-' + d.slice(2, 5) + '-' + d.slice(5);
      return '02-' + d.slice(2, 6) + '-' + d.slice(6, 10);
    }
    if (d.charAt(0) === '1') { /* 대표번호 1588-1234 등 */
      if (d.length <= 4) return d;
      return d.slice(0, 4) + '-' + d.slice(4, 8);
    }
    if (d.length <= 3) return d;
    if (d.length <= 6) return d.slice(0, 3) + '-' + d.slice(3);
    if (d.length <= 10) return d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6, 10);
    return d.slice(0, 3) + '-' + d.slice(3, 7) + '-' + d.slice(7, 11);
  }

  /* ---------------- 날짜 · 문서번호 ---------------- */
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function toISODate(d) {
    var dt = d instanceof Date ? d : new Date(d);
    if (isNaN(dt.getTime())) return '';
    return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate());
  }

  function todayISO(now) {
    return toISODate(now instanceof Date ? now : new Date());
  }

  function isValidISODate(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return false;
    var p = iso.split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    return d.getFullYear() === Number(p[0]) && d.getMonth() === Number(p[1]) - 1 && d.getDate() === Number(p[2]);
  }

  function addDaysISO(iso, days) {
    if (!isValidISODate(iso)) return '';
    var p = iso.split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    d.setDate(d.getDate() + (Number(days) || 0));
    return toISODate(d);
  }

  /* 2026-12-26 → 2026. 12. 26. */
  function formatDateKor(iso) {
    if (!isValidISODate(iso)) return '';
    var p = iso.split('-');
    return p[0] + '. ' + p[1] + '. ' + p[2] + '.';
  }

  function generateDocNumber(docType, when) {
    var t = DOC_TYPES[docType] || DOC_TYPES.quote;
    var d = when instanceof Date ? when : (when ? new Date(when) : new Date());
    if (isNaN(d.getTime())) d = new Date();
    var ymd = '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
    var hm = pad2(d.getHours()) + pad2(d.getMinutes());
    return t.prefix + '-' + ymd + '-' + hm;
  }

  /* ---------------- 부가세 · 합계 ---------------- */
  function computeRowAmount(item) {
    var it = item || {};
    return Math.round(parseNumberInput(it.qty) * parseNumberInput(it.unitPrice));
  }

  function vatLabel(mode) {
    return (VAT_MODES[mode] || VAT_MODES.excluded).display;
  }

  function computeTotals(items, vatMode) {
    var mode = VAT_MODES[vatMode] ? vatMode : 'excluded';
    var list = Array.isArray(items) ? items : [];
    var amounts = [];
    var raw = 0;
    for (var i = 0; i < list.length; i++) {
      var a = computeRowAmount(list[i]);
      amounts.push(a);
      raw += a;
    }
    var supply, vat, total;
    if (mode === 'included') {
      total = raw;
      supply = Math.round(raw / 1.1);
      vat = total - supply;
    } else if (mode === 'exempt') {
      supply = raw;
      vat = 0;
      total = raw;
    } else {
      supply = raw;
      vat = Math.round(raw * 0.1);
      total = supply + vat;
    }
    return {
      mode: mode, amounts: amounts, rawSupply: raw,
      supply: supply, vat: vat, total: total,
      supplyText: formatWon(supply), vatText: formatWon(vat), totalText: formatWon(total),
      korean: koreanAmount(total), vatLabel: vatLabel(mode)
    };
  }

  /* ---------------- 도장/서명 이미지 · 파일명 ---------------- */
  function validateStampFile(file) {
    if (!file) return { ok: false, reason: '선택한 파일이 없습니다.' };
    var name = String(file.name || '');
    var type = String(file.type || '').toLowerCase();
    var ext = name.toLowerCase().split('.').pop();
    var isPng = type === 'image/png' || (!type && ext === 'png');
    var isJpg = type === 'image/jpeg' || type === 'image/jpg' || (!type && (ext === 'jpg' || ext === 'jpeg'));
    if (!isPng && !isJpg) return { ok: false, reason: '도장·서명 이미지는 PNG 또는 JPG 파일만 올릴 수 있습니다.' };
    var size = Number(file.size) || 0;
    if (size <= 0) return { ok: false, reason: '빈 파일은 올릴 수 없습니다.' };
    if (size > MAX_STAMP_BYTES) return { ok: false, reason: '도장·서명 이미지는 5MB 이하만 올릴 수 있습니다.' };
    return { ok: true, reason: '' };
  }

  function safeFileName(name, fallback) {
    var s = String(name == null ? '' : name)
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
      .replace(/[\\/:*?"<>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!s) s = fallback || 'document';
    if (s.length > 80) s = s.slice(0, 80).trim();
    return s;
  }

  function clampStampSize(size) {
    var n = Number(size);
    if (!isFinite(n) || n <= 0) return STAMP_DEFAULT;
    return Math.max(STAMP_MIN, Math.min(STAMP_MAX, Math.round(n)));
  }

  /* ---------------- 글자 줄바꿈 (측정 함수 주입) ---------------- */
  function defaultMeasure(text, size, weight) {
    var w = weight === 'bold' ? 0.98 : 0.94;
    return String(text == null ? '' : text).length * size * w;
  }

  function isWideChar(ch) {
    var c = ch.charCodeAt(0);
    return (c >= 0x1100 && c <= 0x11ff) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6);
  }

  function tokenizeLine(para) {
    var tokens = [];
    var i = 0;
    while (i < para.length) {
      var ch = para.charAt(i);
      if (ch === ' ') { tokens.push(' '); i++; }
      else if (isWideChar(ch)) { tokens.push(ch); i++; }
      else {
        var j = i;
        while (j < para.length && para.charAt(j) !== ' ' && !isWideChar(para.charAt(j))) j++;
        tokens.push(para.slice(i, j));
        i = j;
      }
    }
    return tokens;
  }

  function wrapText(text, maxWidth, measure) {
    var src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    var paras = src.split('\n');
    var out = [];
    for (var p = 0; p < paras.length; p++) {
      var para = paras[p];
      if (para === '') { out.push(''); continue; }
      var tokens = tokenizeLine(para);
      var line = '';
      for (var i = 0; i < tokens.length; i++) {
        var tk = tokens[i];
        if (tk === ' ' && line === '') continue;
        if (line === '') {
          if (measure(tk) > maxWidth && tk.length > 1) {
            var chars = tk.split('');
            var cur = '';
            for (var k = 0; k < chars.length; k++) {
              if (cur !== '' && measure(cur + chars[k]) > maxWidth) { out.push(cur); cur = chars[k]; }
              else cur += chars[k];
            }
            line = cur;
          } else {
            line = tk;
          }
          continue;
        }
        if (measure(line + tk) <= maxWidth) {
          line += tk;
        } else {
          out.push(line.replace(/\s+$/, ''));
          line = tk === ' ' ? '' : tk;
        }
      }
      out.push(line.replace(/\s+$/, ''));
    }
    return out;
  }

  function wrapWithLimit(text, maxWidth, maxLines, measure) {
    var lines = wrapText(text, maxWidth, measure);
    if (lines.length <= maxLines) return { lines: lines, truncated: false };
    var kept = lines.slice(0, maxLines);
    var last = kept[maxLines - 1];
    var ell = '…';
    while (last.length > 0 && measure(last + ell) > maxWidth) last = last.slice(0, -1);
    kept[maxLines - 1] = last.replace(/\s+$/, '') + ell;
    return { lines: kept, truncated: true };
  }

  function mkf(measure, size, weight) {
    return function (s) { return measure(s, size, weight); };
  }

  /* ---------------- 견적서 · 거래명세서 레이아웃 ---------------- */
  function buildInvoiceInfo(meta, typeMeta, measure) {
    var info = { paymentLines: [], noteLines: [], closing: typeMeta.closing || '', height: 0 };
    var pay = String((meta && meta.paymentTerms) || '').trim();
    if (pay) info.paymentLines = wrapWithLimit(pay, PAGE.contentW - 62, 2, mkf(measure, 11.5, 'normal')).lines;
    var notes = String((meta && meta.notes) || '').trim();
    if (notes) info.noteLines = wrapWithLimit(notes, PAGE.contentW - 40, 4, mkf(measure, 11.5, 'normal')).lines;
    var h = 0;
    if (info.paymentLines.length) h += info.paymentLines.length * 17 + 4;
    if (info.noteLines.length) h += info.noteLines.length * 17 + 4;
    h += 22;
    info.height = h;
    return info;
  }

  function layoutInvoice(doc, measure) {
    var m = typeof measure === 'function' ? measure : defaultMeasure;
    var d = doc || {};
    var typeMeta = DOC_TYPES[d.docType] || DOC_TYPES.quote;
    var meta = d.meta || {};
    var supplier = d.supplier || {};
    var customer = d.customer || {};
    var items = Array.isArray(d.items) ? d.items : [];
    var totals = computeTotals(items, d.vatMode);
    var info = buildInvoiceInfo(meta, typeMeta, m);

    var valW = PAGE.partyHalfW - PAGE.partyLabelW - 10; /* 261 */
    function l1(v, size, weight) { return wrapWithLimit(v == null ? '' : String(v), valW, 1, mkf(m, size, weight || 'normal')).lines; }
    function l2(v, size, weight) { return wrapWithLimit(v == null ? '' : String(v), valW, 2, mkf(m, size, weight || 'normal')).lines; }
    function joinNonEmpty(arr, sep) {
      return arr.map(function (x) { return String(x == null ? '' : x).trim(); }).filter(Boolean).join(sep);
    }

    var supplierRows = [
      { label: '상호', lines: l1(supplier.name, 12, 'bold'), h: PAGE.partyRowH, size: 12, weight: 'bold' },
      { label: '사업자등록번호', lines: l1(supplier.bizNumber, 11.5), h: PAGE.partyRowH, size: 11.5, weight: 'normal' },
      { label: '대표자', lines: l1(supplier.ceo, 12), h: PAGE.partyRowH, size: 12, weight: 'normal' },
      { label: '주소', lines: l2(supplier.address, 11.5), h: PAGE.partyAddrH, size: 11.5, weight: 'normal' },
      { label: '업태 / 종목', lines: l1(joinNonEmpty([supplier.bizType, supplier.bizItem], ' / '), 11), h: PAGE.partyRowH, size: 11, weight: 'normal' },
      { label: '전화 / 이메일', lines: l1(joinNonEmpty([supplier.phone, supplier.email], ' / '), 11), h: PAGE.partyRowH, size: 11, weight: 'normal' }
    ];
    var customerRows = [
      { label: '상호', lines: l1(customer.name, 12, 'bold'), h: PAGE.partyRowH, size: 12, weight: 'bold' },
      { label: '사업자등록번호', lines: l1(customer.bizNumber, 11.5), h: PAGE.partyRowH, size: 11.5, weight: 'normal' },
      { label: '대표자', lines: l1(customer.ceo, 12), h: PAGE.partyRowH, size: 12, weight: 'normal' },
      { label: '주소', lines: l2(customer.address, 11.5), h: PAGE.partyAddrH, size: 11.5, weight: 'normal' },
      { label: '전화', lines: l1(customer.phone, 11), h: PAGE.partyRowH, size: 11, weight: 'normal' },
      { label: '이메일', lines: l1(customer.email, 11), h: PAGE.partyRowH, size: 11, weight: 'normal' }
    ];

    var cols = PAGE.tableCols;
    var tableRows = items.map(function (it, idx) {
      var item = it || {};
      var qtyRaw = item.qty == null ? '' : String(item.qty).trim();
      var priceRaw = item.unitPrice == null ? '' : String(item.unitPrice).trim();
      var priceN = parseNumberInput(priceRaw);
      var amount = totals.amounts[idx];
      var blank = !String(item.name || '').trim() && !String(item.spec || '').trim() && qtyRaw === '' && priceRaw === '' && !String(item.note || '').trim();
      return {
        no: String(idx + 1),
        blank: blank,
        nameLines: wrapWithLimit(item.name || '', cols[1] - 16, 2, mkf(m, 12, 'bold')).lines,
        specLines: wrapWithLimit(item.spec || '', cols[2] - 12, 2, mkf(m, 11.5, 'normal')).lines,
        qtyLines: wrapWithLimit(qtyRaw === '' ? '' : formatQty(qtyRaw), cols[3] - 8, 2, mkf(m, 11.5, 'normal')).lines,
        priceLines: wrapWithLimit(priceRaw === '' ? '' : formatInt(priceN), cols[4] - 14, 2, mkf(m, 11.5, 'normal')).lines,
        amountLines: wrapWithLimit(blank ? '' : formatInt(amount), cols[5] - 14, 2, mkf(m, 12, 'bold')).lines,
        noteLines: wrapWithLimit(item.note || '', cols[6] - 14, 2, mkf(m, 11, 'normal')).lines,
        h: PAGE.rowH
      };
    });
    var hasRowContent = false;
    for (var ci = 0; ci < tableRows.length; ci++) {
      if (!tableRows[ci].blank) { hasRowContent = true; break; }
    }
    var displayRows = hasRowContent ? tableRows : [{
      no: '', placeholder: true, blank: true,
      nameLines: ['품목을 추가하면 이곳에 표시됩니다.'], specLines: [''], qtyLines: [''], priceLines: [''], amountLines: [''], noteLines: [''], h: PAGE.rowH
    }];

    var totalsBlockH = PAGE.totalsH + PAGE.korGap + PAGE.korH;
    function capacity(isFirst) {
      var top = isFirst ? PAGE.invTableTopFirst : PAGE.invContTableTop;
      var limit = PAGE.h - PAGE.padBottom - PAGE.pageNoH - info.height - PAGE.infoGap - totalsBlockH - PAGE.totalsGap;
      return Math.max(1, Math.floor((limit - top - PAGE.tableHeadH) / PAGE.rowH));
    }

    var pages = [];
    var start = 0;
    var firstCap = capacity(true);
    var contCap = capacity(false);
    var guard = 0;
    while (guard++ < 500) {
      var isFirst = pages.length === 0;
      var cap = isFirst ? firstCap : contCap;
      var chunk = displayRows.slice(start, start + cap);
      start += chunk.length;
      var isLast = start >= displayRows.length;
      var pageNo = pages.length + 1;
      var tableTop = isFirst ? PAGE.invTableTopFirst : PAGE.invContTableTop;
      var rowsH = chunk.length * PAGE.rowH;
      var p = {
        pageIndex: pageNo - 1, pageNo: pageNo, pageCount: 0,
        showTop: isFirst, showParty: isFirst,
        rows: chunk, rowsH: rowsH,
        tableTop: tableTop,
        showTotals: isLast, showInfo: isLast,
        totalsTop: tableTop + PAGE.tableHeadH + rowsH + PAGE.totalsGap
      };
      p.korTop = p.totalsTop + PAGE.totalsH + PAGE.korGap;
      p.infoTop = p.korTop + PAGE.korH + PAGE.infoGap;
      pages.push(p);
      if (isLast) break;
    }
    pages.forEach(function (pg) { pg.pageCount = pages.length; });

    var stamp = (d.stamp && d.stamp.dataUrl) ? { dataUrl: d.stamp.dataUrl, size: clampStampSize(d.stamp.size) } : null;
    var stampBox = null;
    if (stamp) {
      var sw = stamp.size;
      stampBox = {
        w: sw,
        x: PAGE.padX + PAGE.partyHalfW - 12 - sw,
        y: PAGE.invPartyTop + PAGE.invPartyH - 8 - sw
      };
    }

    return {
      kind: 'invoice',
      docType: typeMeta.key,
      typeMeta: typeMeta,
      title: typeMeta.title,
      docNumber: String(meta.docNumber || '').trim(),
      dateText: formatDateKor(meta.date),
      date2Label: typeMeta.date2Label,
      date2Text: formatDateKor(meta.date2),
      recipientName: wrapWithLimit(String(customer.name || '').trim() || '공급받는 자', PAGE.contentW - 130, 1, mkf(m, 16.5, 'bold')).lines[0] || '공급받는 자',
      party: {
        headH: PAGE.partyHeadH, labelW: PAGE.partyLabelW, halfW: PAGE.partyHalfW,
        height: PAGE.invPartyH, supplier: supplierRows, customer: customerRows
      },
      stamp: stamp,
      stampBox: stampBox,
      totals: {
        supply: totals.supply, vat: totals.vat, total: totals.total,
        supplyText: totals.supplyText, vatText: totals.vatText, totalText: totals.totalText,
        korean: totals.korean, vatLabel: totals.vatLabel
      },
      info: info,
      pages: pages,
      pageCount: pages.length
    };
  }

  /* ---------------- 일반 문서 레이아웃 ---------------- */
  function layoutGeneral(doc, measure) {
    var m = typeof measure === 'function' ? measure : defaultMeasure;
    var d = doc || {};
    var g = d.general || {};

    var titleRaw = String(g.title || '').trim();
    var titlePlaceholder = titleRaw === '';
    var titleLines = titlePlaceholder
      ? ['제목을 입력하세요']
      : wrapWithLimit(titleRaw, PAGE.contentW, 2, mkf(m, 28, 'bold')).lines;
    var subtitle = String(g.subtitle || '').trim();
    var subLines = subtitle ? wrapWithLimit(subtitle, PAGE.contentW, 1, mkf(m, 12.5, 'normal')).lines : [];
    var dateText = formatDateKor(g.date);
    var author = String(g.author || '').trim();
    var recipient = String(g.recipient || '').trim();
    var footerText = String(g.footer || '').trim();
    var footerLines = footerText ? wrapWithLimit(footerText, PAGE.contentW, 3, mkf(m, 10.5, 'normal')).lines : [];
    var footerH = (footerLines.length ? footerLines.length * 14 + 6 : 0) + 18;
    var contentBottom = PAGE.h - PAGE.padBottom - footerH;

    var titleTop = 44;
    var titleH = titleLines.length * 38;
    var subTop = titleTop + titleH + 2;
    var subH = subLines.length ? 20 : 0;
    var metaTop = subTop + subH + 6;
    var ruleTop = metaTop + 24;
    var contentTopFirst = ruleTop + 14;
    var contRuleTop = 68;
    var contentTopCont = contRuleTop + 14;

    var pages = [];
    var page = null;
    var y = 0;

    function startPage() {
      var idx = pages.length;
      page = {
        pageIndex: idx, pageNo: idx + 1, pageCount: 0, isFirst: idx === 0,
        contentTop: idx === 0 ? contentTopFirst : contentTopCont,
        contentBottom: contentBottom,
        footerTop: contentBottom + 6,
        pageNoTop: PAGE.pageNoTop,
        blocks: []
      };
      pages.push(page);
      y = page.contentTop;
      return page;
    }
    function room() { return contentBottom - y; }
    startPage();

    var body = typeof g.body === 'string' ? g.body.replace(/\r\n?/g, '\n') : '';
    if (body.trim() !== '') {
      body.split('\n').forEach(function (line) {
        if (line.trim() === '') {
          if (!page.blocks.length) return;
          if (room() < PAGE.bodyBlankH) { startPage(); return; }
          page.blocks.push({ type: 'gap', top: y, h: PAGE.bodyBlankH });
          y += PAGE.bodyBlankH;
          return;
        }
        var lines = wrapText(line, PAGE.contentW, mkf(m, PAGE.bodyFont, 'normal'));
        var remaining = lines.slice();
        var guard = 0;
        while (remaining.length && guard++ < 200) {
          var avail = Math.floor(room() / PAGE.bodyLineH);
          if (avail <= 0) { startPage(); continue; }
          var take = remaining.splice(0, avail);
          page.blocks.push({ type: 'para', top: y, lines: take, lineH: PAGE.bodyLineH });
          y += take.length * PAGE.bodyLineH;
        }
      });
    }

    var rows = (Array.isArray(g.rows) ? g.rows : []).map(function (r) {
      return { label: String((r && r.label) || '').trim(), value: String((r && r.value) || '').trim() };
    }).filter(function (r) { return r.label || r.value; });

    if (rows.length) {
      if (room() < 20) startPage();
      else { page.blocks.push({ type: 'gap', top: y, h: 16 }); y += 16; }
      var labelW = PAGE.genTableLabelW;
      var valW = PAGE.contentW - labelW - 20;

      function ensureHead() {
        var has = page.blocks.some(function (b) { return b.type === 'tableHead'; });
        if (has) return;
        if (room() < PAGE.genTableHeadH) startPage();
        page.blocks.push({ type: 'tableHead', top: y, h: PAGE.genTableHeadH, label: '항목', value: '내용' });
        y += PAGE.genTableHeadH;
      }

      rows.forEach(function (r) {
        var labelLines = r.label ? wrapText(r.label, labelW - 20, mkf(m, 12, 'bold')) : [''];
        var valueLines = r.value ? wrapText(r.value, valW - 20, mkf(m, 12, 'normal')) : [''];
        var firstChunk = true;
        var guard2 = 0;
        while (guard2++ < 200) {
          ensureHead();
          var maxLines = Math.floor((contentBottom - y - 12) / PAGE.genTableLineH);
          if (maxLines < 1) { startPage(); continue; }
          maxLines = Math.min(maxLines, 24);
          var chunk = valueLines.slice(0, maxLines);
          valueLines = valueLines.slice(maxLines);
          var lLines = firstChunk ? labelLines.slice(0, 5) : ['(계속)'];
          var lineCount = Math.max(lLines.length, chunk.length);
          var h = Math.max(32, lineCount * PAGE.genTableLineH + 12);
          page.blocks.push({ type: 'tableRow', top: y, h: h, labelLines: lLines, valueLines: chunk });
          y += h;
          firstChunk = false;
          if (!valueLines.length) break;
          startPage();
        }
      });
    }

    var pageCount = pages.length;
    var stamp = (d.stamp && d.stamp.dataUrl) ? { dataUrl: d.stamp.dataUrl, size: clampStampSize(d.stamp.size) } : null;
    pages.forEach(function (p, idx) {
      p.pageCount = pageCount;
      p.showHead = p.isFirst;
      p.showContHead = !p.isFirst;
      p.titleTop = titleTop;
      p.titleLines = titleLines;
      p.titlePlaceholder = titlePlaceholder;
      p.titleH = titleH;
      p.subLines = subLines;
      p.subTop = subTop;
      p.metaTop = metaTop;
      p.ruleTop = ruleTop;
      p.contRuleTop = contRuleTop;
      p.dateText = dateText;
      p.author = author;
      p.recipient = recipient;
      p.footerLines = footerLines;
      p.showPageNo = pageCount > 1;
      p.empty = p.blocks.length === 0;
      p.stampBox = (idx === pageCount - 1 && stamp) ? {
        w: stamp.size,
        x: PAGE.padX + PAGE.contentW - stamp.size - 2,
        y: contentBottom - stamp.size - 4
      } : null;
    });

    return {
      kind: 'general', docType: 'general',
      title: titleRaw || '제목 없음',
      stamp: stamp,
      pages: pages,
      pageCount: pages.length
    };
  }

  function layoutDocument(doc, measure) {
    return (doc && doc.docType === 'general') ? layoutGeneral(doc, measure) : layoutInvoice(doc, measure);
  }

  return {
    DOC_TYPES: DOC_TYPES,
    VAT_MODES: VAT_MODES,
    PAGE: PAGE,
    PDF_SCALE: PDF_SCALE,
    PDF_A4: PDF_A4,
    STAMP_MIN: STAMP_MIN,
    STAMP_MAX: STAMP_MAX,
    STAMP_DEFAULT: STAMP_DEFAULT,
    MAX_STAMP_BYTES: MAX_STAMP_BYTES,
    addCommas: addCommas,
    parseNumberInput: parseNumberInput,
    formatInt: formatInt,
    formatWon: formatWon,
    formatQty: formatQty,
    numberToKoreanWords: numberToKoreanWords,
    koreanAmount: koreanAmount,
    digitsOnly: digitsOnly,
    formatBizNumber: formatBizNumber,
    formatPhone: formatPhone,
    toISODate: toISODate,
    todayISO: todayISO,
    isValidISODate: isValidISODate,
    addDaysISO: addDaysISO,
    formatDateKor: formatDateKor,
    generateDocNumber: generateDocNumber,
    computeRowAmount: computeRowAmount,
    computeTotals: computeTotals,
    vatLabel: vatLabel,
    validateStampFile: validateStampFile,
    safeFileName: safeFileName,
    clampStampSize: clampStampSize,
    wrapText: wrapText,
    wrapWithLimit: wrapWithLimit,
    layoutInvoice: layoutInvoice,
    layoutGeneral: layoutGeneral,
    layoutDocument: layoutDocument
  };
});
