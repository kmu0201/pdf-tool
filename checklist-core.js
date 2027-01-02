/*
 * modudot PDF 생성·편집기 — 대출·전세·증여·퇴사 서류 체크리스트 코어 (순수 함수)
 * ------------------------------------------------------------------
 *  · 카테고리 5종(전세대출 / 주택담보대출 / 증여세 신고 / 퇴사·실업급여 / 프리랜서 3.3% 환급)
 *  · 항목 데이터: 제목 · 준비 팁 1줄 · 발급처 공식 링크(HTTP 200 확인된 공식 주소만)
 *  · 체크 상태·메모 저장 구조 검증(sanitizeState)과 진행률 계산
 *  · 체크리스트 A4 PDF 모델·파일명 생성
 *
 *  모든 함수는 브라우저 안에서만 동작하며 입력값을 어떤 서버로도 보내지 않습니다.
 *  브라우저(globalThis.PdfChecklistCore)와 테스트에서 함께 씁니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdfChecklistCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var BASE_DATE = '2026-12-28';
  var DISCLAIMER = '은행·지점·개인 상황에 따라 추가 서류가 필요할 수 있습니다.';
  var NOTICE = '참고용 체크리스트입니다. 실제 제출 서류와 발급 요건은 기관·은행 안내를 확인하세요.';
  var STORAGE_KEY = 'modudot.checklist.v1';
  var MEMO_MAX = 600;

  /* 발급처 공식 주소 — 모두 실제 HTTP 200을 확인한 주소만 둔다 (2026-12-28 확인) */
  var ISSUERS = {
    gov24: { name: '정부24', url: 'https://www.gov.kr/' },
    hometax: { name: '국세청 홈택스', url: 'https://www.hometax.go.kr/' },
    nts: { name: '국세청', url: 'https://www.nts.go.kr/' },
    work24: { name: '고용24', url: 'https://www.work24.go.kr/' },
    nhis: { name: '국민건강보험', url: 'https://www.nhis.or.kr/' },
    iros: { name: '대법원 인터넷등기소', url: 'https://www.iros.go.kr/' },
    hf: { name: '한국주택금융공사', url: 'https://www.hf.go.kr/' },
    nps: { name: '국민연금', url: 'https://www.nps.or.kr/' },
    insure4: { name: '4대보험 정보연계센터', url: 'https://www.4insure.or.kr/' },
    efamily: { name: '대법원 전자가족관계등록시스템', url: 'https://efamily.scourt.go.kr/' },
    fss: { name: '금융감독원', url: 'https://www.fss.or.kr/' }
  };

  var CATEGORIES = [
    {
      id: 'jeonse',
      name: '전세대출',
      emoji: '🏠',
      desc: '전세자금대출·보증 심사에 공통으로 쓰는 서류입니다. 계약 직후 확정일자를 받아 두고 아래 서류를 모아 두세요.',
      calc: { label: '전월세 전환율 계산기', note: '전세↔월세 전환과 법정 상한 5.25% 확인', url: 'https://calculator.modudot.com/jeonse.html' },
      items: [
        { id: 'jeonse-01', title: '임대차계약서 사본(확정일자 포함)', issuer: 'gov24', tip: '계약금·잔금·전입 조건을 확인하고 확정일자를 받은 사본을 준비하세요.' },
        { id: 'jeonse-02', title: '주민등록등본', issuer: 'gov24', tip: '세대원 전원과 전입일이 드러나도록 발급하세요.' },
        { id: 'jeonse-03', title: '주민등록초본(주소 변동 이력)', issuer: 'gov24', tip: '최근 5년 주소 변동 이력을 포함해 발급하세요.' },
        { id: 'jeonse-04', title: '가족관계증명서(상세)', issuer: 'efamily', tip: '미혼·부부 여부 등 세대 구성을 증명할 때 씁니다.' },
        { id: 'jeonse-05', title: '소득금액증명원', issuer: 'hometax', tip: '최근 1년 소득 확인용 — 제출용으로 발급하세요.' },
        { id: 'jeonse-06', title: '원천징수영수증', issuer: 'hometax', tip: '재직 중이면 회사 급여 담당자에게 미리 요청하세요.' },
        { id: 'jeonse-07', title: '건강보험 자격득실확인서', issuer: 'nhis', tip: '재직 기간과 직장 이력을 확인합니다.' },
        { id: 'jeonse-08', title: '국민연금 가입내역확인서', issuer: 'nps', tip: '재직·소득 이력을 보완하는 서류입니다.' },
        { id: 'jeonse-09', title: '건물 등기사항전부증명서', issuer: 'iros', tip: '임대인의 소유권과 근저당 설정 여부를 확인하세요.' },
        { id: 'jeonse-10', title: '국세·지방세 납세증명서', issuer: 'gov24', tip: '체납이 없으면 온라인에서 바로 발급됩니다.' },
        { id: 'jeonse-11', title: '보증기관 보증 가능 여부 확인', issuer: 'hf', tip: '보증 가능 금액과 주택 구분은 HF·HUG에서 먼저 확인하세요.' }
      ]
    },
    {
      id: 'mortgage',
      name: '주택담보대출',
      emoji: '🏦',
      desc: '주택 구입·생활안정자금 담보대출 심사에 쓰는 서류입니다. 소득 증빙과 담보 주택 권리관계 확인이 핵심입니다.',
      calc: { label: '스트레스 DSR·주담대 한도 계산기', note: '2026년 기준 대출 한도와 스트레스 DSR 확인', url: 'https://calculator.modudot.com/dsr.html' },
      items: [
        { id: 'mortgage-01', title: '주민등록등본', issuer: 'gov24', tip: '세대 구성과 전입일을 확인합니다.' },
        { id: 'mortgage-02', title: '가족관계증명서', issuer: 'efamily', tip: '배우자·직계존비속 관계를 증명합니다.' },
        { id: 'mortgage-03', title: '소득금액증명원', issuer: 'hometax', tip: '근로·사업 소득을 합산해 확인합니다.' },
        { id: 'mortgage-04', title: '원천징수영수증', issuer: 'hometax', tip: '최근 1~2년 급여 내역을 준비하세요.' },
        { id: 'mortgage-05', title: '건강보험 자격득실확인서', issuer: 'nhis', tip: '재직·이직 이력을 확인합니다.' },
        { id: 'mortgage-06', title: '사업자등록증명(자영업자)', issuer: 'gov24', tip: '개인사업자라면 발급해 소득 증빙을 보완하세요.' },
        { id: 'mortgage-07', title: '부가가치세 과세표준증명', issuer: 'hometax', tip: '자영업자의 매출 규모를 확인합니다.' },
        { id: 'mortgage-08', title: '등기사항전부증명서', issuer: 'iros', tip: '담보로 잡을 주택의 권리관계를 확인하세요.' },
        { id: 'mortgage-09', title: '국세·지방세 납세증명서', issuer: 'gov24', tip: '세금 체납 여부를 확인합니다.' },
        { id: 'mortgage-10', title: '보증기관 보증 확인', issuer: 'hf', tip: '보증부 대출은 보증 한도부터 확인하세요.' },
        { id: 'mortgage-11', title: 'LTV·DSR 규제 확인', issuer: 'fss', tip: '지역·주택 수에 따라 대출 한도가 달라집니다.' }
      ]
    },
    {
      id: 'gift',
      name: '증여세 신고',
      emoji: '🎁',
      desc: '증여일이 속한 달의 말일부터 3개월 안에 신고할 때 챙기는 서류입니다. 가족관계와 재산 평가 자료를 함께 준비하세요.',
      calc: { label: '증여세·면제한도 계산기', note: '관계별 공제·세율·혼인출산 공제 확인', url: 'https://calculator.modudot.com/gift-tax.html' },
      items: [
        { id: 'gift-01', title: '증여세 과세표준 신고서·부표', issuer: 'hometax', tip: '신고기한은 증여일이 속한 달의 말일부터 3개월 이내입니다.' },
        { id: 'gift-02', title: '증여계약서·금전 이체 내역', issuer: 'hometax', tip: '금액·일자·당사자가 드러나는 이체 기록을 함께 보관하세요.' },
        { id: 'gift-03', title: '가족관계증명서', issuer: 'efamily', tip: '증여자·수증자의 관계(직계존비속·배우자)를 증명합니다.' },
        { id: 'gift-04', title: '주민등록등본', issuer: 'gov24', tip: '증여자와 수증자의 주소를 확인합니다.' },
        { id: 'gift-05', title: '주민등록초본(주소 변동 이력)', issuer: 'gov24', tip: '동거·별거 이력이 보이도록 변동 이력을 포함하세요.' },
        { id: 'gift-06', title: '등기사항전부증명서(증여 부동산)', issuer: 'iros', tip: '증여할 부동산의 소유권·권리관계를 확인하세요.' },
        { id: 'gift-07', title: '증여재산 평가자료', issuer: 'nts', tip: '부동산·주식은 평가 방법에 따라 과세가액이 달라집니다.' },
        { id: 'gift-08', title: '국세 납세증명서', issuer: 'hometax', tip: '증여세 납부 후 발급되며 잔금대출·매도 때 증빙으로 씁니다.' },
        { id: 'gift-09', title: '증여세 신고 상담·모의계산', issuer: 'nts', tip: '고가 재산은 세무사 검토를 함께 받아 보세요.' }
      ]
    },
    {
      id: 'leave',
      name: '퇴사·실업급여',
      emoji: '🚪',
      desc: '퇴사 직후 챙겨야 할 실업급여 신청과 보험 정리 서류입니다. 이직확인서 제출 여부를 가장 먼저 확인하세요.',
      calc: { label: '실업급여 계산기', note: '2026년 구직급여 1일 상·하한과 수급일수 확인', url: 'https://calculator.modudot.com/unemployment.html' },
      items: [
        { id: 'leave-01', title: '이직확인서', issuer: 'work24', tip: '회사가 고용24로 제출하며, 퇴사 후 10일 이내 제출 여부를 확인하세요.' },
        { id: 'leave-02', title: '실업급여(구직급여) 수급자격 신청', issuer: 'work24', tip: '퇴사 다음 날부터 12개월이 지나면 신청할 수 없습니다.' },
        { id: 'leave-03', title: '신분증·본인 명의 통장', issuer: 'work24', tip: '실업급여는 본인 명의 계좌로만 입금됩니다.' },
        { id: 'leave-04', title: '근로계약서·급여명세서', issuer: 'work24', tip: '계약만료·권고사직 등을 확인받을 때 증빙으로 씁니다.' },
        { id: 'leave-05', title: '고용보험 피보험자격 이력 확인', issuer: 'work24', tip: '이직확인서 제출이 끝나면 자격 이력에 반영됩니다.' },
        { id: 'leave-06', title: '건강보험 자격득실확인서', issuer: 'nhis', tip: '재직·퇴직 기간이 정확한지 확인하세요.' },
        { id: 'leave-07', title: '국민연금 가입내역확인서', issuer: 'nps', tip: '퇴사 후 연금 가입 이력을 확인합니다.' },
        { id: 'leave-08', title: '실업크레딧 신청', issuer: 'nps', tip: '구직급여 수급 중이면 연금 보험료 75%를 지원받을 수 있습니다.' },
        { id: 'leave-09', title: '건강보험 피부양자 등록·임의계속가입', issuer: 'nhis', tip: '소득이 없으면 가족 피부양자 등록으로 보험료를 줄이세요.' },
        { id: 'leave-10', title: '4대보험 상실 여부 확인', issuer: 'insure4', tip: '퇴사 후 상실 처리 여부를 확인하세요.' }
      ]
    },
    {
      id: 'freelance',
      name: '프리랜서 3.3% 환급',
      emoji: '🧾',
      desc: '사업소득에서 3.3%를 원천징수당한 프리랜서가 종합소득세 신고로 돌려받기 위해 챙기는 서류입니다.',
      calc: { label: '프리랜서 3.3% 환급·종합소득세 계산기', note: '단순경비율 적용 환급액 확인', url: 'https://calculator.modudot.com/freelance-tax.html' },
      items: [
        { id: 'freelance-01', title: '원천징수영수증(3.3%)', issuer: 'hometax', tip: '거래처에서 받은 3.3% 원천징수 영수증을 모아 두세요.' },
        { id: 'freelance-02', title: '종합소득세 과세표준 확정신고서', issuer: 'hometax', tip: '다음 해 5월 1일~5월 31일에 신고합니다.' },
        { id: 'freelance-03', title: '지급명세서·소득금액증명원', issuer: 'hometax', tip: '거래처가 지급명세서를 제출했는지 홈택스에서 확인하세요.' },
        { id: 'freelance-04', title: '경비 증빙(세금계산서·카드내역)', issuer: 'hometax', tip: '사업 관련 지출 영수증을 모으면 과세소득을 줄일 수 있습니다.' },
        { id: 'freelance-05', title: '사업자등록증명', issuer: 'gov24', tip: '사업자등록이 있으면 단순경비율 판단에 활용됩니다.' },
        { id: 'freelance-06', title: '건강보험·국민연금 가입내역', issuer: 'nhis', tip: '소득에 따른 보험료 부과 내역을 함께 확인하세요.' },
        { id: 'freelance-07', title: '부가가치세 신고 안내', issuer: 'nts', tip: '환급·납부 의무가 있는 과세 유형인지 먼저 확인하세요.' },
        { id: 'freelance-08', title: '납세증명서', issuer: 'hometax', tip: '종합소득세 납부 후 채용·제출용으로 발급받을 수 있습니다.' },
        { id: 'freelance-09', title: '종합소득세 모의계산', issuer: 'nts', tip: '환급액은 실제 소득·경비에 따라 달라집니다.' },
        { id: 'freelance-10', title: '소득세 환급금 조회', issuer: 'hometax', tip: '신고 후 홈택스에서 환급금 지급 상태를 확인하세요.' }
      ]
    }
  ];

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function categoryById(id) {
    for (var i = 0; i < CATEGORIES.length; i++) {
      if (CATEGORIES[i].id === id) return CATEGORIES[i];
    }
    return null;
  }

  function itemById(cat, itemId) {
    if (!cat) return null;
    for (var i = 0; i < cat.items.length; i++) {
      if (cat.items[i].id === itemId) return cat.items[i];
    }
    return null;
  }

  function issuerOf(item) {
    if (!item) return null;
    return ISSUERS[item.issuer] || null;
  }

  function cleanMemo(text) {
    var s = String(text === undefined || text === null ? '' : text);
    s = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (s.length > MEMO_MAX) s = s.slice(0, MEMO_MAX);
    return s;
  }

  function emptyCategoryState() {
    return { checked: [], memo: '' };
  }

  function defaultState() {
    var cats = {};
    CATEGORIES.forEach(function (c) { cats[c.id] = emptyCategoryState(); });
    return { active: CATEGORIES[0].id, cats: cats };
  }

  /* localStorage에서 읽은 아무 값이나 안전한 상태 구조로 정리한다 */
  function sanitizeState(raw) {
    var out = defaultState();
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.active === 'string' && categoryById(raw.active)) out.active = raw.active;
    var cats = raw.cats && typeof raw.cats === 'object' ? raw.cats : {};
    CATEGORIES.forEach(function (c) {
      var src = cats[c.id];
      if (!src || typeof src !== 'object') return;
      var seen = {};
      var list = Array.isArray(src.checked) ? src.checked : [];
      var valid = [];
      list.forEach(function (id) {
        if (seen[id]) return;
        if (itemById(c, id)) { seen[id] = true; valid.push(id); }
      });
      out.cats[c.id] = { checked: valid, memo: cleanMemo(src.memo) };
    });
    return out;
  }

  function cloneState(state) {
    var src = state && typeof state === 'object' ? state : defaultState();
    var cats = {};
    CATEGORIES.forEach(function (c) {
      var cur = src.cats && src.cats[c.id] ? src.cats[c.id] : emptyCategoryState();
      cats[c.id] = {
        checked: Array.isArray(cur.checked) ? cur.checked.slice() : [],
        memo: typeof cur.memo === 'string' ? cur.memo : ''
      };
    });
    var active = src.active && categoryById(src.active) ? src.active : CATEGORIES[0].id;
    return { active: active, cats: cats };
  }

  function setActive(state, catId) {
    var next = cloneState(state);
    if (categoryById(catId)) next.active = catId;
    return next;
  }

  function isChecked(state, catId, itemId) {
    var cats = state && state.cats ? state.cats : {};
    var cur = cats[catId];
    return !!(cur && Array.isArray(cur.checked) && cur.checked.indexOf(itemId) >= 0);
  }

  function toggleItem(state, catId, itemId) {
    var next = cloneState(state);
    var cat = categoryById(catId);
    if (!cat || !itemById(cat, itemId)) return next;
    var cur = next.cats[catId];
    var at = cur.checked.indexOf(itemId);
    if (at >= 0) cur.checked.splice(at, 1);
    else cur.checked.push(itemId);
    return next;
  }

  function setMemo(state, catId, memo) {
    var next = cloneState(state);
    if (categoryById(catId)) next.cats[catId].memo = cleanMemo(memo);
    return next;
  }

  function resetCategory(state, catId) {
    var next = cloneState(state);
    if (categoryById(catId)) next.cats[catId] = emptyCategoryState();
    return next;
  }

  function resetAll(state) {
    var next = defaultState();
    next.active = cloneState(state).active;
    return next;
  }

  function countChecked(state, catId) {
    var cat = categoryById(catId);
    if (!cat) return 0;
    var cur = state && state.cats ? state.cats[catId] : null;
    if (!cur) return 0;
    var n = 0;
    cat.items.forEach(function (it) {
      if (cur.checked.indexOf(it.id) >= 0) n++;
    });
    return n;
  }

  function progressInfo(state, catId) {
    var cat = categoryById(catId);
    var total = cat ? cat.items.length : 0;
    var done = countChecked(state, catId);
    var percent = total ? Math.round((done / total) * 100) : 0;
    return { done: done, total: total, percent: percent };
  }

  function safeFilePart(text) {
    return String(text || '')
      .replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e]/g, '')
      .replace(/\s+/g, '_')
      .replace(/_{2,}/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || '체크리스트';
  }

  function buildChecklistFilename(catId, dateStr) {
    var cat = categoryById(catId);
    var name = cat ? cat.name : '서류';
    var d = dateStr || BASE_DATE;
    return '체크리스트_' + safeFilePart(name) + '_' + d + '.pdf';
  }

  /* 캔버스 PDF 렌더러가 그대로 쓰는 문서 모델 (카테고리 순서대로 정렬) */
  function buildPdfModel(state, catId, dateStr) {
    var cur = sanitizeState(state);
    var cat = categoryById(catId) || categoryById(cur.active) || CATEGORIES[0];
    var cs = cur.cats[cat.id];
    var rows = cat.items.map(function (it) {
      var iss = issuerOf(it);
      return {
        id: it.id,
        checked: cs.checked.indexOf(it.id) >= 0,
        title: it.title,
        tip: it.tip,
        issuerName: iss ? iss.name : '',
        issuerUrl: iss ? iss.url : ''
      };
    });
    var prog = progressInfo(cur, cat.id);
    return {
      categoryId: cat.id,
      categoryName: cat.name,
      emoji: cat.emoji,
      desc: cat.desc,
      date: dateStr || BASE_DATE,
      baseDate: BASE_DATE,
      done: prog.done,
      total: prog.total,
      percent: prog.percent,
      memo: cs.memo,
      rows: rows,
      disclaimer: DISCLAIMER,
      notice: NOTICE,
      calcLabel: cat.calc ? cat.calc.label : ''
    };
  }

  return {
    BASE_DATE: BASE_DATE,
    DISCLAIMER: DISCLAIMER,
    NOTICE: NOTICE,
    STORAGE_KEY: STORAGE_KEY,
    MEMO_MAX: MEMO_MAX,
    ISSUERS: ISSUERS,
    CATEGORIES: CATEGORIES,
    categoryById: categoryById,
    itemById: itemById,
    issuerOf: issuerOf,
    cleanMemo: cleanMemo,
    defaultState: defaultState,
    sanitizeState: sanitizeState,
    cloneState: cloneState,
    setActive: setActive,
    isChecked: isChecked,
    toggleItem: toggleItem,
    setMemo: setMemo,
    resetCategory: resetCategory,
    resetAll: resetAll,
    countChecked: countChecked,
    progressInfo: progressInfo,
    buildChecklistFilename: buildChecklistFilename,
    buildPdfModel: buildPdfModel
  };
});
