/*
 * modudot PDF 생성·편집기 — 이사·전세 입주 하자 기록지 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 하자 공간 6종(현관·거실 / 주방 / 안방·침실 / 욕실 / 베란다·창호 / 기타)
 *  · 수신자 3종(집주인 / 중개사 / 집주인·중개사), 점검일 검증
 *  · 하자 항목·사진(최대 2장) 정리, 사진 맞춤 배치 계산
 *  · 확인 문구·서명 칸이 포함된 PDF 모델과 안전한 파일명
 *
 *  모든 함수는 브라우저 안에서만 동작하며 입력값과 사진을 어떤 서버로도 보내지 않습니다.
 *  브라우저(globalThis.PdfReportCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfReportCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var BASE_DATE = '2026-12-28';
  var MAX_PHOTOS = 2;
  var MAX_DEFECTS = 30;
  var DESC_MAX = 600;
  var MEMO_MAX = 200;

  var SPACES = [
    { id: 'living', label: '현관·거실' },
    { id: 'kitchen', label: '주방' },
    { id: 'bedroom', label: '안방·침실' },
    { id: 'bath', label: '욕실' },
    { id: 'balcony', label: '베란다·창호' },
    { id: 'etc', label: '기타' }
  ];

  var RECIPIENTS = [
    { id: 'landlord', label: '집주인' },
    { id: 'agent', label: '중개사' },
    { id: 'both', label: '집주인·중개사' }
  ];

  var CONFIRM_TEXT = '위 기록은 입주(이사) 시점에 확인한 하자 상태를 정리한 것입니다. 임대인·중개인·임차인은 위 내용을 확인하였으며, 하자에 대한 보수·수리와 비용 부담은 임대차계약 내용과 당사자 협의에 따릅니다.';
  var DISCLAIMER = '이 기록지는 참고용이며 법적 효력과 보수 책임은 계약·당사자 협의에 따릅니다.';
  var PHOTO_NOTE = '사진은 브라우저에서만 축소·압축해 PDF에 담았으며 서버로 전송되지 않았습니다.';

  function clampText(text, max) {
    var s = String(text === undefined || text === null ? '' : text);
    s = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (s.length > max) s = s.slice(0, max);
    return s;
  }

  function spaceById(id) {
    for (var i = 0; i < SPACES.length; i++) {
      if (SPACES[i].id === id) return SPACES[i];
    }
    return SPACES[SPACES.length - 1];
  }

  function recipientById(id) {
    for (var i = 0; i < RECIPIENTS.length; i++) {
      if (RECIPIENTS[i].id === id) return RECIPIENTS[i];
    }
    return RECIPIENTS[0];
  }

  function isValidDateString(str) {
    if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
    var parts = str.split('-');
    var y = Number(parts[0]), m = Number(parts[1]), d = Number(parts[2]);
    if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    var dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function normalizeDate(str) {
    var s = String(str || '').trim();
    return isValidDateString(s) ? s : '';
  }

  function validateInfo(info) {
    var f = info || {};
    var errors = [];
    var address = clampText(f.address || '', 160).trim();
    if (!address) errors.push('주소·호수를 입력해 주세요.');
    var date = normalizeDate(f.date);
    if (!date) errors.push('점검일을 YYYY-MM-DD 형식으로 입력해 주세요.');
    return { ok: errors.length === 0, errors: errors, address: address, date: date };
  }

  function sanitizePhoto(photo) {
    var p = photo || {};
    var url = typeof p.dataUrl === 'string' ? p.dataUrl : '';
    if (!/^data:image\/(jpeg|png|webp);base64,/i.test(url)) return null;
    var w = Number(p.width) || 0;
    var h = Number(p.height) || 0;
    if (w <= 0 || h <= 0) return null;
    return { dataUrl: url, width: w, height: h, name: clampText(p.name || '사진', 80) };
  }

  function sanitizePhotos(list) {
    var out = [];
    var src = Array.isArray(list) ? list : [];
    for (var i = 0; i < src.length && out.length < MAX_PHOTOS; i++) {
      var s = sanitizePhoto(src[i]);
      if (s) out.push(s);
    }
    return out;
  }

  function sanitizeDefect(defect) {
    var d = defect || {};
    var photos = sanitizePhotos(d.photos);
    return {
      space: spaceById(d.space).id,
      desc: clampText(d.desc || '', DESC_MAX),
      memo: clampText(d.memo || '', MEMO_MAX).trim(),
      photos: photos
    };
  }

  function sanitizeDefects(list) {
    var out = [];
    var src = Array.isArray(list) ? list : [];
    for (var i = 0; i < src.length && out.length < MAX_DEFECTS; i++) {
      out.push(sanitizeDefect(src[i]));
    }
    return out;
  }

  /* 이미지 비율을 유지하며 boxW×boxH 안에 가운데로 맞춘다 */
  function fitInto(imgWidth, imgHeight, boxW, boxH) {
    var w0 = Number(imgWidth) || 0;
    var h0 = Number(imgHeight) || 0;
    var bw = Number(boxW) || 0;
    var bh = Number(boxH) || 0;
    if (w0 <= 0 || h0 <= 0 || bw <= 0 || bh <= 0) return { width: 0, height: 0, x: 0, y: 0 };
    var scale = Math.min(bw / w0, bh / h0);
    var w = w0 * scale;
    var h = h0 * scale;
    return {
      width: Math.round(w * 100) / 100,
      height: Math.round(h * 100) / 100,
      x: Math.round(((bw - w) / 2) * 100) / 100,
      y: Math.round(((bh - h) / 2) * 100) / 100
    };
  }

  function safeFilePart(text) {
    return String(text || '')
      .replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e]/g, '')
      .replace(/\s+/g, '')
      .slice(0, 40);
  }

  function buildReportFilename(dateStr) {
    var d = normalizeDate(dateStr) || BASE_DATE;
    return '입주하자기록지_' + safeFilePart(d) + '.pdf';
  }

  function summarize(report) {
    var defects = sanitizeDefects(report && report.defects);
    var photoCount = 0;
    var spaces = {};
    defects.forEach(function (d) {
      photoCount += d.photos.length;
      spaces[d.space] = (spaces[d.space] || 0) + 1;
    });
    return { defectCount: defects.length, photoCount: photoCount, spaces: spaces };
  }

  /* 캔버스 PDF 렌더러와 화면이 함께 쓰는 문서 모델 */
  function buildReportModel(report) {
    var r = report || {};
    var defects = sanitizeDefects(r.defects);
    var recipient = recipientById(r.recipient);
    var date = normalizeDate(r.date) || BASE_DATE;
    var rows = defects.map(function (d, i) {
      return {
        no: i + 1,
        space: d.space,
        spaceLabel: spaceById(d.space).label,
        desc: d.desc,
        memo: d.memo,
        photos: d.photos
      };
    });
    var summary = summarize(r);
    return {
      title: '이사·전세 입주 하자 기록지',
      subtitle: '입주 시점의 시설·내부 상태 확인 기록',
      address: clampText(r.address || '', 160).trim() || '(주소 미입력)',
      date: date,
      author: clampText(r.author || '', 60).trim() || '임차인',
      recipient: recipient.id,
      recipientLabel: recipient.label,
      defects: rows,
      defectCount: rows.length,
      photoCount: summary.photoCount,
      confirmText: CONFIRM_TEXT,
      disclaimer: DISCLAIMER,
      photoNote: PHOTO_NOTE,
      baseDate: BASE_DATE,
      signatures: [
        { role: '임차인(작성자)', name: clampText(r.author || '', 60).trim() || '' },
        { role: '임대인', name: '' },
        { role: '중개인', name: '' }
      ]
    };
  }

  return {
    BASE_DATE: BASE_DATE,
    MAX_PHOTOS: MAX_PHOTOS,
    MAX_DEFECTS: MAX_DEFECTS,
    DESC_MAX: DESC_MAX,
    MEMO_MAX: MEMO_MAX,
    SPACES: SPACES,
    RECIPIENTS: RECIPIENTS,
    CONFIRM_TEXT: CONFIRM_TEXT,
    DISCLAIMER: DISCLAIMER,
    PHOTO_NOTE: PHOTO_NOTE,
    spaceById: spaceById,
    recipientById: recipientById,
    isValidDateString: isValidDateString,
    normalizeDate: normalizeDate,
    validateInfo: validateInfo,
    sanitizePhoto: sanitizePhoto,
    sanitizePhotos: sanitizePhotos,
    sanitizeDefect: sanitizeDefect,
    sanitizeDefects: sanitizeDefects,
    fitInto: fitInto,
    buildReportFilename: buildReportFilename,
    summarize: summarize,
    buildReportModel: buildReportModel
  };
});
