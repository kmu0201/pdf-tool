/*
 * modudot PDF 생성·편집기 — PDF 압축 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 화질·용량 프리셋 3종(가볍게 · 고화질 / 보통 · 권장 / 최소 용량 · 문서 확인용)
 *  · 원본 페이지 크기(pt)와 프리셋으로 렌더링 배율·픽셀 크기 계산
 *  · 압축 전후 용량 비교("2.45MB → 612KB · 75% 절감")와 증가 시 안내
 *  · 안전한 결과 파일명(modudot-compress-날짜-시각.pdf)
 *
 *  모든 함수는 브라우저 안에서만 동작하며 PDF는 어떤 서버로도 보내지 않습니다.
 *  브라우저(globalThis.PdfCompressCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfCompressCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_BYTES = 100 * 1024 * 1024;
  var MAX_PAGES = 50;
  var MAX_SCALE = 3;
  var MAX_PIXELS = 12 * 1000 * 1000;

  /* 프리셋: 긴 변 기준 픽셀(maxSide)과 JPEG 품질(quality) */
  var PRESETS = [
    {
      id: 'high', label: '가볍게 · 고화질', short: '가볍게 · 고화질',
      maxSide: 1600, quality: 0.82,
      hint: '글자와 사진이 선명하게 남는 고화질입니다. A4 문서 기준 약 137dpi · JPEG 0.82 — 용량은 가장 덜 줄지만 인쇄해도 읽기 좋습니다.'
    },
    {
      id: 'balanced', label: '보통 · 권장', short: '보통 · 권장',
      maxSide: 1200, quality: 0.72,
      hint: '화면으로 보거나 메일·관공서 첨부에 내기에 알맞은 균형입니다. A4 문서 기준 약 103dpi · JPEG 0.72 — 대부분의 PDF에서 확실히 가벼워집니다.'
    },
    {
      id: 'small', label: '최소 용량 · 문서 확인용', short: '최소 용량 · 문서 확인용',
      maxSide: 900, quality: 0.55,
      hint: '용량을 가장 작게 만듭니다. A4 문서 기준 약 77dpi · JPEG 0.55 — 글씨가 작은 문서는 흐릿해질 수 있어 제출용보다는 확인·공유용으로 좋습니다.'
    }
  ];

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function presetById(id) {
    for (var i = 0; i < PRESETS.length; i++) {
      if (PRESETS[i].id === String(id)) return PRESETS[i];
    }
    return PRESETS[1];
  }

  function validatePdfFile(info) {
    var f = info || {};
    var name = String(f.name || '');
    var size = Number(f.size) || 0;
    var mime = String(f.type || '').toLowerCase();
    if (!size || size <= 0) return { ok: false, code: 'empty', message: '비어 있는 파일입니다.' };
    if (size > MAX_BYTES) return { ok: false, code: 'too_large', message: '100MB를 넘는 PDF는 처리할 수 없습니다. (최대 100MB)' };
    var ext = (name.indexOf('.') >= 0 ? name.split('.').pop() : '').toLowerCase();
    if (ext === 'pdf' || mime === 'application/pdf') return { ok: true, ext: 'pdf' };
    return { ok: false, code: 'type', message: 'PDF 파일(.pdf)만 올릴 수 있습니다.' };
  }

  /* 원본 페이지 크기(pt, 회전 반영 후)와 프리셋으로 렌더링 배율·캔버스 픽셀 계산 */
  function computeRenderParams(pageWidth, pageHeight, preset) {
    var w = Number(pageWidth) || 0;
    var h = Number(pageHeight) || 0;
    if (w <= 0 || h <= 0) return { scale: 1, width: 1, height: 1, pageWidth: w, pageHeight: h };
    var p = preset && preset.maxSide ? preset : PRESETS[1];
    var longSide = Math.max(w, h);
    var scale = Math.min(p.maxSide / longSide, MAX_SCALE);
    if (scale <= 0) scale = 0.1;
    var pxW = w * scale;
    var pxH = h * scale;
    if (pxW * pxH > MAX_PIXELS) {
      var shrink = Math.sqrt(MAX_PIXELS / (pxW * pxH));
      scale = scale * shrink;
      pxW = w * scale;
      pxH = h * scale;
    }
    var outW = Math.max(1, Math.round(pxW));
    var outH = Math.max(1, Math.round(pxH));
    return {
      scale: Math.round(scale * 10000) / 10000,
      width: outW,
      height: outH,
      pageWidth: Math.round(w * 100) / 100,
      pageHeight: Math.round(h * 100) / 100
    };
  }

  function formatSize(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return Math.round(b) + 'B';
    if (b < 1024 * 1024) {
      var kb = b / 1024;
      return (kb >= 100 ? Math.round(kb) : (kb >= 10 ? Math.round(kb * 10) / 10 : Math.round(kb * 100) / 100)) + 'KB';
    }
    return (b / (1024 * 1024)).toFixed(2) + 'MB';
  }

  /* 압축 전후 용량 비교 — 절감률·증가 여부·표시 문구 */
  function computeSavings(beforeBytes, afterBytes) {
    var before = Math.max(0, Number(beforeBytes) || 0);
    var after = Math.max(0, Number(afterBytes) || 0);
    if (before <= 0 || after <= 0) {
      return { before: before, after: after, saved: 0, percent: 0, direction: 'same', label: '비교할 수 없음', text: formatSize(before) + ' → ' + formatSize(after) };
    }
    var saved = before - after;
    var ratio = Math.abs(saved) / before;
    var percent = Math.round(ratio * 100);
    var direction = 'same';
    if (saved > 0 && ratio >= 0.005) direction = 'smaller';
    else if (saved < 0 && ratio >= 0.005) direction = 'larger';
    var label;
    if (direction === 'smaller') label = (percent >= 1 ? percent + '% 절감' : '1% 미만 절감');
    else if (direction === 'larger') {
      if (after / before >= 2) label = (Math.round((after / before) * 10) / 10) + '배 증가';
      else label = (percent >= 1 ? percent + '% 증가' : '1% 미만 증가');
    } else label = '용량 거의 그대로';
    var text = formatSize(before) + ' → ' + formatSize(after) + ' · ' + label;
    return { before: before, after: after, saved: saved, percent: percent, direction: direction, label: label, text: text };
  }

  /* 결과 요약 문구 — 예: "3페이지 · 2.45MB → 612KB · 75% 절감 · 보통 · 권장(1200px · JPEG 0.72)" */
  function summarizeCompress(info) {
    var o = info || {};
    var preset = presetById(o.presetId);
    var s = computeSavings(o.before, o.after);
    var pages = Number(o.pages) || 0;
    var detail = pages + '페이지 · ' + s.text + ' · ' + preset.short + ' (' + preset.maxSide + 'px · JPEG ' + preset.quality.toFixed(2) + ')';
    var headline;
    if (s.direction === 'smaller') {
      headline = pages + '페이지 PDF를 ' + formatSize(s.before) + ' → ' + formatSize(s.after) + '로 줄였습니다 (' + s.label + ').';
    } else if (s.direction === 'larger') {
      headline = '원본보다 ' + formatSize(Math.abs(s.saved)) + ' 커졌습니다 (' + s.text + ').';
    } else {
      headline = '용량이 원본과 거의 같습니다 (' + s.text + ').';
    }
    return { smaller: s.direction === 'smaller', direction: s.direction, savings: s, detail: detail, headline: headline };
  }

  /* 원본보다 커졌을 때 보여 줄 안내 — 텍스트 PDF는 이미지로 바뀌면 커질 수 있음 */
  function largerAdvice(presetId) {
    var preset = presetById(presetId);
    if (preset.id === 'small') {
      return '글자만 있는 PDF는 원본이 이미 수 KB로 매우 작아, 이미지로 다시 그리는 압축이 오히려 커질 수 있습니다. 용량이 작은 텍스트 PDF라면 원본을 그대로 쓰는 것이 가장 가볍습니다.';
    }
    return '글자만 있는 PDF는 이미지로 다시 그리는 과정에서 오히려 커질 수 있습니다. "최소 용량 · 문서 확인용"으로 한 번 더 시도해 보거나, 원본 크기가 작다면 원본을 그대로 쓰세요.';
  }

  function buildCompressFilename(dateObj) {
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    return 'modudot-compress-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '.pdf';
  }

  return {
    MAX_BYTES: MAX_BYTES,
    MAX_PAGES: MAX_PAGES,
    MAX_SCALE: MAX_SCALE,
    MAX_PIXELS: MAX_PIXELS,
    PRESETS: PRESETS,
    presetById: presetById,
    validatePdfFile: validatePdfFile,
    computeRenderParams: computeRenderParams,
    computeSavings: computeSavings,
    summarizeCompress: summarizeCompress,
    largerAdvice: largerAdvice,
    formatSize: formatSize,
    buildCompressFilename: buildCompressFilename,
    clamp: clamp
  };
});
