/*
 * modudot PDF 생성·편집기 — PDF 비밀번호 걸기·풀기 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 모드 2종(🔒 비밀번호 걸기 / 🔓 비밀번호 풀기)과 입력 검증
 *  · PDF 안의 /Encrypt 표시 탐지, PDF 서명(%PDF) 확인
 *  · qpdf --show-encryption 출력에서 암호화 방식(AES-256 / AES-128 / RC4) 해석
 *  · qpdf에 넘길 인자 구성과 안전한 결과 파일명(modudot-lock-… / modudot-unlock-…)
 *
 *  모든 함수는 브라우저 안에서만 동작하며 PDF와 비밀번호는 어떤 서버로도 보내지 않습니다.
 *  브라우저(globalThis.PdfProtectCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfProtectCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_BYTES = 100 * 1024 * 1024;
  var MIN_PASSWORD = 4;
  var MAX_PASSWORD = 128;
  var IN_PATH = '/in.pdf';
  var OUT_PATH = '/out.pdf';

  var MODES = [
    {
      id: 'lock', emoji: '🔒', label: '비밀번호 걸기', short: '비밀번호 걸기',
      button: '🔒 비밀번호 걸기',
      hint: 'PDF를 열 때 비밀번호를 물어보도록 AES-256으로 암호화합니다. 비밀번호는 이 브라우저 안에서만 쓰이고 어디에도 저장·전송되지 않습니다.'
    },
    {
      id: 'unlock', emoji: '🔓', label: '비밀번호 풀기', short: '비밀번호 풀기',
      button: '🔓 비밀번호 풀기',
      hint: '알고 있는 비밀번호로 잠긴 PDF의 암호화를 제거해 비밀번호 없이 열리게 합니다. 열기 비밀번호·인쇄/복사 제한(소유자 비밀번호) 모두 풀 수 있습니다.'
    }
  ];

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function modeById(id) {
    for (var i = 0; i < MODES.length; i++) {
      if (MODES[i].id === String(id)) return MODES[i];
    }
    return MODES[0];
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

  /* 파일 앞부분에서 %PDF 서명 확인(앞에 잡문자가 있어도 최대 1024바이트까지 허용) */
  function hasPdfHeader(bytes) {
    var b = bytes || [];
    var limit = Math.min(b.length - 4, 1024);
    for (var i = 0; i <= limit; i++) {
      if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46) return true;
    }
    return false;
  }

  /* PDF 안에 암호화 사전(/Encrypt)이 있는지 바이트에서 직접 찾기 */
  function containsEncryptMarker(bytes) {
    var b = bytes || [];
    var n = b.length;
    var pat = [0x2F, 0x45, 0x6E, 0x63, 0x72, 0x79, 0x70, 0x74]; // "/Encrypt"
    var plen = pat.length;
    if (n < plen) return false;
    var first = pat[0];
    var last = n - plen;
    for (var i = 0; i <= last; i++) {
      if (b[i] !== first) continue;
      var ok = true;
      for (var j = 1; j < plen; j++) {
        if (b[i + j] !== pat[j]) { ok = false; break; }
      }
      if (ok) {
        var next = b[i + plen];
        // 이름의 끝이어야 함(공백·구분자·EOF 등)
        if (next === undefined || next <= 0x20 || next === 0x2F || next === 0x3E || next === 0x5B || next === 0x28) return true;
      }
    }
    return false;
  }

  function validateLock(input) {
    var o = input || {};
    var pw = String(o.password || '');
    var confirm = String(o.confirm || '');
    var errors = [];
    if (!pw) {
      errors.push('새 비밀번호를 입력해 주세요.');
    } else {
      if (pw.length < MIN_PASSWORD) errors.push('비밀번호는 ' + MIN_PASSWORD + '자 이상으로 정해 주세요.');
      if (pw.length > MAX_PASSWORD) errors.push('비밀번호는 ' + MAX_PASSWORD + '자 이하로 정해 주세요.');
      if (confirm !== pw) errors.push('두 비밀번호가 서로 다릅니다. 한 번 더 확인해 주세요.');
    }
    return { ok: errors.length === 0, errors: errors };
  }

  function validateUnlock(input) {
    var o = input || {};
    var pw = String(o.password || '');
    var errors = [];
    if (pw.length > MAX_PASSWORD) errors.push('비밀번호는 ' + MAX_PASSWORD + '자 이하로 입력해 주세요.');
    return { ok: errors.length === 0, errors: errors };
  }

  /* qpdf --show-encryption 출력(줄 배열)을 암호화 방식 이름으로 해석 */
  function describeEncryption(lines) {
    var text = Array.isArray(lines) ? lines.join('\n') : String(lines || '');
    if (!text) return null;
    var mr = text.match(/^\s*R\s*=\s*(\d+)\s*$/m);
    if (!mr) return null;
    var r = parseInt(mr[1], 10);
    var mm = text.match(/stream encryption method:\s*([A-Za-z0-9]+)/i) || text.match(/file encryption method:\s*([A-Za-z0-9]+)/i);
    var method = mm ? mm[1] : '';
    if (r >= 5 || /AESv3/i.test(method)) return { label: 'AES-256', bits: 256, revision: r, detail: 'AES-256 (R' + r + ')' };
    if (/AESv2/i.test(method)) return { label: 'AES-128', bits: 128, revision: r, detail: 'AES-128 (AESV2)' };
    if (r === 2) return { label: 'RC4 40비트', bits: 40, revision: r, detail: 'RC4 40비트 (R2)' };
    if (r === 4) return { label: 'RC4 128비트', bits: 128, revision: r, detail: 'RC4 128비트 (R4)' };
    return { label: 'RC4 128비트', bits: 128, revision: r, detail: 'RC4 128비트 (R' + r + ')' };
  }

  /* qpdf 인자: 걸기 = AES-256(V5·R6), 사용자·소유자 비밀번호를 같은 값으로 */
  function buildLockArgs(password) {
    var pw = String(password || '');
    return ['--encrypt', pw, pw, '256', '--', IN_PATH, OUT_PATH];
  }

  /* qpdf 인자: 풀기 = 비밀번호가 있으면 --password=, 없으면 빈 열기 비밀번호(권한 제한 PDF)로 시도 */
  function buildUnlockArgs(password) {
    var pw = String(password || '');
    var args = ['--decrypt'];
    if (pw) args.push('--password=' + pw);
    args.push(IN_PATH, OUT_PATH);
    return args;
  }

  function buildShowEncryptionArgs(password) {
    var pw = String(password || '');
    var args = ['--show-encryption'];
    if (pw) args.push('--password=' + pw);
    args.push(IN_PATH);
    return args;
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

  function buildProtectFilename(mode, dateObj) {
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    var m = modeById(mode).id === 'unlock' ? 'unlock' : 'lock';
    return 'modudot-' + m + '-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '.pdf';
  }

  /* 결과 안내 문구 */
  function buildResultText(mode, info) {
    var o = info || {};
    var filename = String(o.filename || '');
    var sizeText = formatSize(o.bytes);
    if (modeById(mode).id === 'unlock') {
      var enc = o.encryption && o.encryption.detail ? o.encryption.detail : (o.encryptionLabel || '');
      var title = '🔓 비밀번호 잠금을 풀었습니다 — ' + filename;
      var text = (enc ? enc + ' 잠금을 제거했습니다. ' : 'PDF의 암호화를 제거했습니다. ') +
        '이제 비밀번호 없이 열립니다. (' + sizeText + ')';
      return { title: title, text: text };
    }
    return {
      title: '🔒 비밀번호를 걸었습니다 — ' + filename,
      text: '이제 이 PDF를 열 때 비밀번호가 필요합니다. (AES-256 암호화 · ' + sizeText + ') ' +
        '비밀번호를 잊으면 복구할 수 없으니 안전한 곳에 보관하세요.'
    };
  }

  return {
    MAX_BYTES: MAX_BYTES,
    MIN_PASSWORD: MIN_PASSWORD,
    MAX_PASSWORD: MAX_PASSWORD,
    IN_PATH: IN_PATH,
    OUT_PATH: OUT_PATH,
    MODES: MODES,
    modeById: modeById,
    validatePdfFile: validatePdfFile,
    hasPdfHeader: hasPdfHeader,
    containsEncryptMarker: containsEncryptMarker,
    validateLock: validateLock,
    validateUnlock: validateUnlock,
    describeEncryption: describeEncryption,
    buildLockArgs: buildLockArgs,
    buildUnlockArgs: buildUnlockArgs,
    buildShowEncryptionArgs: buildShowEncryptionArgs,
    formatSize: formatSize,
    buildProtectFilename: buildProtectFilename,
    buildResultText: buildResultText
  };
});
