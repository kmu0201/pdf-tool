/*
 * modudot PDF 생성·편집기 — PDF 비밀번호 걸기·풀기 화면 동작
 * ------------------------------------------------------------------
 *  · 🔒 비밀번호 걸기: qpdf(WASM, 로컬 ./vendor/qpdf.wasm)로 AES-256(V5·R6) 암호화
 *  · 🔓 비밀번호 풀기: 알고 있는 비밀번호로 암호화 제거(AES-256·AES-128·RC4 지원)
 *  · PDF와 비밀번호는 브라우저의 가상 파일 시스템 안에서만 처리 — 서버 전송·저장 없음
 *  · 잘못된 비밀번호·이미 암호화된 PDF·암호화되지 않은 PDF를 상황에 맞게 안내
 *  · qpdf.wasm(약 1.3MB)은 첫 처리 때 한 번만 불러옵니다
 */
(function () {
  'use strict';

  var P = window.PdfProtectCore;
  if (!P) return;

  var $ = function (id) { return document.getElementById(id); };
  var LIB_MISSING = '암호 처리 엔진을 불러오지 못했습니다. 인터넷 연결을 확인하고 페이지를 새로 고침한 뒤 다시 시도해 주세요.';

  var els = {
    dropzone: $('protect-dropzone'), pick: $('protect-pick'), input: $('protect-input'), alert: $('protect-alert'),
    empty: $('protect-empty'), file: $('protect-file'), fileName: $('protect-file-name'), fileMeta: $('protect-file-meta'),
    fileState: $('protect-file-state'), clear: $('protect-clear'),
    modeRadios: Array.prototype.slice.call(document.querySelectorAll('input[name="protect-mode"]')),
    modeHint: $('protect-mode-hint'),
    password: $('protect-password'), passwordLabel: $('protect-password-label'), passwordHint: $('protect-password-hint'),
    confirmGroup: $('protect-confirm-group'), confirm: $('protect-confirm'),
    showPassword: $('protect-show-password'),
    run: $('protect-run'), progress: $('protect-progress'),
    result: $('protect-result'), resultTitle: $('protect-result-title'), resultText: $('protect-result-text')
  };

  var state = {
    file: null, bytes: null, name: '', size: 0, encrypted: false,
    busy: false, status: 'idle', encryption: null
  };

  var qpdfPromise = null;
  var qpdfLogs = [];

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function showAlert(messages, link) {
    clearNode(els.alert);
    if (!messages || !messages.length) { els.alert.hidden = true; return; }
    messages.forEach(function (m) { els.alert.appendChild(el('p', 'alert-line', m)); });
    if (link && link.href) {
      var p = el('p', 'alert-line');
      var a = document.createElement('a');
      a.href = link.href;
      a.textContent = link.text;
      p.appendChild(a);
      els.alert.appendChild(p);
    }
    els.alert.hidden = false;
  }

  function setStatus(node, text, isError) {
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('is-error', !!isError);
    node.hidden = !text;
  }

  function getMode() {
    for (var i = 0; i < els.modeRadios.length; i++) {
      if (els.modeRadios[i].checked) return els.modeRadios[i].value;
    }
    return 'lock';
  }

  function setMode(mode) {
    els.modeRadios.forEach(function (r) { r.checked = r.value === mode; });
    syncModeState();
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

  function hideResult() {
    els.result.hidden = true;
    els.result.classList.remove('is-warn', 'is-error');
  }

  function showResult(kind, title, text) {
    els.result.hidden = false;
    els.result.classList.toggle('is-warn', kind === 'warn');
    els.result.classList.toggle('is-error', kind === 'error');
    els.resultTitle.textContent = title;
    els.resultText.textContent = text;
  }

  function canRun() {
    if (!state.file || state.busy) return false;
    var mode = getMode();
    if (mode === 'lock') return !state.encrypted;
    return state.encrypted;
  }

  function setDatasetState() {
    var root = document.documentElement;
    root.dataset.protectMode = getMode();
    root.dataset.protectStatus = state.status;
    root.dataset.protectInputBytes = state.file ? String(state.size) : '';
    root.dataset.protectEncrypted = state.file ? (state.encrypted ? 'true' : 'false') : '';
    root.dataset.protectEncryption = state.encryption ? state.encryption.label : '';
  }

  /* 파일 · 모드에 따라 안내 문구와 실행 버튼 활성 상태를 맞춘다 */
  function syncModeState() {
    var mode = getMode();
    var meta = P.modeById(mode);
    els.modeHint.textContent = meta.hint;
    els.run.textContent = meta.button;
    els.confirmGroup.hidden = mode !== 'lock';
    els.passwordLabel.textContent = mode === 'lock' ? '열기 비밀번호' : 'PDF 비밀번호';
    els.passwordHint.textContent = mode === 'lock'
      ? '4자 이상 권장 — 영문·숫자 조합을 추천합니다. 비밀번호는 어디에도 저장·전송되지 않습니다.'
      : '알고 있는 비밀번호를 입력하세요. 인쇄·복사 제한만 걸린 PDF라면 비워 두고 풀어 보세요.';
    els.password.placeholder = mode === 'lock' ? '새로 걸 비밀번호 (4자 이상)' : 'PDF를 열 때 쓰는 비밀번호';
    els.password.autocomplete = mode === 'lock' ? 'new-password' : 'off';

    if (!state.file) {
      els.empty.hidden = false;
      els.file.hidden = true;
      els.run.disabled = true;
      setDatasetState();
      return;
    }
    els.empty.hidden = true;
    els.file.hidden = false;
    var blocked = (mode === 'lock' && state.encrypted) || (mode === 'unlock' && !state.encrypted);
    if (mode === 'lock' && state.encrypted) {
      els.fileState.textContent = '🔒 이미 암호화된 PDF — 풀기에서 먼저 잠금을 해제하세요';
      showAlert(['이 PDF는 이미 비밀번호가 걸려 있습니다. 비밀번호를 바꾸려면 먼저 "🔓 비밀번호 풀기"에서 잠금을 해제한 뒤 다시 걸어 주세요.']);
    } else if (mode === 'unlock' && !state.encrypted) {
      els.fileState.textContent = '🔓 암호화 없음 — 풀 비밀번호가 없습니다';
      showAlert(['이 PDF는 비밀번호가 걸려 있지 않아요. 열기 비밀번호나 인쇄·복사 제한이 없습니다.']);
    } else if (state.encrypted) {
      els.fileState.textContent = '🔒 암호화된 PDF — 비밀번호를 풀 수 있음';
    } else {
      els.fileState.textContent = '🔓 암호화 없음 — 비밀번호를 걸 수 있음';
    }
    if (!blocked && state.status === 'blocked') state.status = 'ready';
    if (blocked) state.status = 'blocked';
    els.run.disabled = blocked || state.busy;
    setDatasetState();
  }

  function markBusy(flag) {
    state.busy = flag;
    document.documentElement.dataset.protectBusy = flag ? 'true' : 'false';
    els.run.disabled = flag || !canRun();
    els.pick.disabled = flag;
    if (els.clear) els.clear.disabled = flag || !state.file;
    els.password.disabled = flag;
    els.confirm.disabled = flag;
    els.modeRadios.forEach(function (r) { r.disabled = flag; });
    if (els.showPassword) els.showPassword.disabled = flag;
  }

  function resetFile() {
    state.file = null; state.bytes = null; state.name = ''; state.size = 0; state.encrypted = false;
    state.status = 'idle'; state.encryption = null;
    if (els.password) els.password.value = '';
    if (els.confirm) els.confirm.value = '';
    hideResult();
    setStatus(els.progress, '');
    showAlert([]);
    syncModeState();
    markBusy(false);
  }

  async function selectFile(file) {
    if (state.busy) return;
    resetFile();
    if (!file) return;
    var check = P.validatePdfFile({ name: file.name, size: file.size, type: file.type });
    if (!check.ok) {
      showAlert([check.message + ' (' + file.name + ')']);
      return;
    }
    var bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (e) {
      showAlert(['파일을 읽지 못했습니다. 다시 시도해 주세요.']);
      return;
    }
    if (!P.hasPdfHeader(bytes)) {
      showAlert(['PDF 파일의 서명(%PDF)이 없습니다. 올바른 PDF 파일인지 확인해 주세요. (' + file.name + ')']);
      return;
    }
    state.file = file;
    state.bytes = bytes;
    state.name = file.name;
    state.size = bytes.length;
    state.encrypted = P.containsEncryptMarker(bytes);
    state.status = 'ready';
    els.fileName.textContent = file.name;
    els.fileMeta.textContent = P.formatSize(state.size) + ' · ' + (state.encrypted ? '암호화 사전(/Encrypt) 있음' : '암호화 사전(/Encrypt) 없음');
    syncModeState();
  }

  /* qpdf WASM 모듈 준비 — qpdf가 콘솔에 직접 찍는 메시지는 콘솔 대신 qpdfLogs로 모은다 */
  function ensureQpdf() {
    if (qpdfPromise) return qpdfPromise;
    qpdfPromise = (async function () {
      if (typeof window.Module !== 'function') throw new Error(LIB_MISSING);
      var origError = console.error;
      var origLog = console.log;
      console.error = function () { qpdfLogs.push(Array.prototype.slice.call(arguments).join(' ')); };
      console.log = function () { qpdfLogs.push(Array.prototype.slice.call(arguments).join(' ')); };
      var mod;
      try {
        mod = await window.Module({ locateFile: function (name) { return './vendor/' + name; } });
      } finally {
        console.error = origError;
        console.log = origLog;
      }
      if (!mod || typeof mod.callMain !== 'function') throw new Error(LIB_MISSING);
      return mod;
    })();
    qpdfPromise.catch(function () { qpdfPromise = null; });
    return qpdfPromise;
  }

  function unlinkQuiet(qpdf, path) {
    try { qpdf.FS.unlink(path); } catch (e) { /* 없으면 무시 */ }
  }

  /* qpdf 내부 오류 원문(예: "/in.pdf: can't find startxref")은 화면에 내보내지 않고
     손상 파일·기타 오류를 구분한 한국어 안내만 보여 줍니다. */
  function friendlyQpdfError(detail, mode) {
    var d = String(detail || '');
    if (/startxref|not a pdf|damaged|corrupt|trailer|eof|unexpected|previously read|parse|syntax|recoverable/i.test(d)) {
      return 'PDF 파일이 손상되었거나 올바른 PDF 형식이 아닙니다. 원본 파일을 다시 받아 시도해 주세요.';
    }
    return mode === 'lock'
      ? 'PDF에 비밀번호를 걸지 못했습니다. 파일이 손상되지 않았는지 확인한 뒤 다시 시도해 주세요.'
      : 'PDF의 잠금을 풀지 못했습니다. 파일이 손상되지 않았는지 확인한 뒤 다시 시도해 주세요.';
  }

  function lastQpdfError() {
    for (var i = qpdfLogs.length - 1; i >= 0; i--) {
      var line = String(qpdfLogs[i] || '').replace(/^this\.program:\s*/i, '').trim();
      if (line) return line;
    }
    return '';
  }

  /* qpdf에 넘길 바이트를 복사해 둔다(가상 파일 시스템에 쓴 뒤 원본은 그대로 유지) */
  function writeInput(qpdf, bytes) {
    unlinkQuiet(qpdf, P.IN_PATH);
    unlinkQuiet(qpdf, P.OUT_PATH);
    qpdf.FS.writeFile(P.IN_PATH, bytes);
  }

  async function runProtect() {
    if (state.busy || !state.file || !state.bytes) return;
    var mode = getMode();
    var password = els.password.value || '';
    var confirm = els.confirm.value || '';
    showAlert([]);
    hideResult();

    if (!canRun()) {
      syncModeState();
      return;
    }
    var check = mode === 'lock'
      ? P.validateLock({ password: password, confirm: confirm })
      : P.validateUnlock({ password: password });
    if (!check.ok) {
      showAlert(check.errors);
      if (!password) els.password.focus();
      else if (mode === 'lock') els.confirm.focus();
      return;
    }

    markBusy(true);
    state.status = 'working';
    state.encryption = null;
    setDatasetState();
    var qpdf = null;
    try {
      setStatus(els.progress, qpdfPromise ? 'PDF를 처리하는 중…' : '암호 처리 엔진(qpdf)을 불러오는 중… (처음 한 번만, 약 1.3MB)');
      qpdf = await ensureQpdf();
      writeInput(qpdf, state.bytes);

      if (mode === 'lock') {
        qpdfLogs.length = 0;
        setStatus(els.progress, 'AES-256으로 암호화하는 중…');
        var rc = qpdf.callMain(P.buildLockArgs(password));
        var encOut = null;
        try { encOut = qpdf.FS.readFile(P.OUT_PATH); } catch (e) { encOut = null; }
        if (rc !== 0 || !encOut || !encOut.length) {
          throw new Error(friendlyQpdfError(lastQpdfError(), 'lock'));
        }
        var lockName = P.buildProtectFilename('lock', new Date());
        var lockText = P.buildResultText('lock', { filename: lockName, bytes: encOut.length });
        state.encryption = { label: 'AES-256', bits: 256, detail: 'AES-256 (V5·R6)' };
        state.status = 'done';
        setDatasetState();
        document.documentElement.dataset.protectBytes = String(encOut.length);
        triggerDownload(new Blob([encOut], { type: 'application/pdf' }), lockName);
        showResult('ok', lockText.title, lockText.text);
        setStatus(els.progress, '저장 완료 — ' + lockName + ' (AES-256 · ' + P.formatSize(encOut.length) + ')');
      } else {
        qpdfLogs.length = 0;
        setStatus(els.progress, '비밀번호를 확인하고 잠금을 푸는 중…');
        var rc2 = qpdf.callMain(P.buildUnlockArgs(password));
        var decOut = null;
        try { decOut = qpdf.FS.readFile(P.OUT_PATH); } catch (e2) { decOut = null; }
        if (rc2 !== 0 || !decOut || !decOut.length) {
          var detail2 = lastQpdfError();
          var wrong = /invalid password|비밀번호/i.test(detail2);
          throw new Error(wrong
            ? '비밀번호가 올바르지 않습니다. PDF를 열 때 쓰는 비밀번호(또는 소유자 비밀번호)를 다시 확인해 주세요.'
            : friendlyQpdfError(detail2, 'unlock'));
        }
        // 어떤 방식으로 잠겨 있었는지 qpdf에게 물어 결과 안내에 남긴다(실패해도 결과에는 영향 없음)
        qpdfLogs.length = 0;
        var rcShow = qpdf.callMain(P.buildShowEncryptionArgs(password));
        var enc = rcShow === 0 ? P.describeEncryption(qpdfLogs.slice()) : null;
        var unlockName = P.buildProtectFilename('unlock', new Date());
        var unlockText = P.buildResultText('unlock', { filename: unlockName, bytes: decOut.length, encryption: enc });
        state.encryption = enc;
        state.status = 'done';
        setDatasetState();
        document.documentElement.dataset.protectBytes = String(decOut.length);
        triggerDownload(new Blob([decOut], { type: 'application/pdf' }), unlockName);
        showResult('ok', unlockText.title, unlockText.text);
        setStatus(els.progress, '저장 완료 — ' + unlockName + (enc ? ' (' + enc.detail + ' 잠금 제거 · ' + P.formatSize(decOut.length) + ')' : ' (' + P.formatSize(decOut.length) + ')'));
      }
    } catch (err) {
      state.status = 'error';
      setDatasetState();
      var msg = err && err.message ? err.message : '알 수 없는 오류';
      showResult('error', '❌ ' + (mode === 'lock' ? '비밀번호를 걸지 못했습니다' : '잠금을 풀지 못했습니다'), msg);
      setStatus(els.progress, msg, true);
    } finally {
      if (qpdf) { unlinkQuiet(qpdf, P.IN_PATH); unlinkQuiet(qpdf, P.OUT_PATH); }
      markBusy(false);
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
      if (files.length) selectFile(files[0]);
    });
    ['dragenter', 'dragover'].forEach(function (evName) {
      dz.addEventListener(evName, function (e) {
        e.preventDefault();
        if (!state.busy) dz.classList.add('is-dragover');
      });
    });
    ['dragleave', 'dragend'].forEach(function (evName) {
      dz.addEventListener(evName, function () { dz.classList.remove('is-dragover'); });
    });
    dz.addEventListener('drop', function (e) {
      e.preventDefault();
      dz.classList.remove('is-dragover');
      if (state.busy) return;
      var files = e.dataTransfer ? Array.prototype.slice.call(e.dataTransfer.files || []) : [];
      if (files.length) selectFile(files[0]);
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  function clearSelected() {
    if (state.busy) return;
    resetFile();
  }

  function init() {
    wireDropzone();
    els.modeRadios.forEach(function (r) {
      r.addEventListener('change', function () {
        if (state.busy) return;
        showAlert([]);
        hideResult();
        setStatus(els.progress, '');
        if (state.file && state.status !== 'idle') state.status = 'ready';
        syncModeState();
      });
    });
    if (els.showPassword) {
      els.showPassword.addEventListener('change', function () {
        var type = els.showPassword.checked ? 'text' : 'password';
        els.password.type = type;
        els.confirm.type = type;
      });
    }
    els.run.addEventListener('click', runProtect);
    if (els.clear) els.clear.addEventListener('click', clearSelected);
    els.password.addEventListener('keydown', function (e) { if (e.key === 'Enter') runProtect(); });
    els.confirm.addEventListener('keydown', function (e) { if (e.key === 'Enter') runProtect(); });
    syncModeState();
    markBusy(false);
    document.documentElement.dataset.protectReady = 'true';
  }

  window.PdfProtectApp = {
    getState: function () {
      return {
        name: state.name, size: state.size, encrypted: state.encrypted, mode: getMode(),
        busy: state.busy, status: state.status, ready: !!state.file,
        encryption: state.encryption ? state.encryption.label : ''
      };
    },
    selectFile: selectFile,
    setMode: setMode,
    runProtect: runProtect
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
