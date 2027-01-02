# 📄 PDF 생성·편집기 (pdf-tool)

`https://pdftool.modudot.com/` — PDF를 서버로 보내지 않고 **브라우저 안에서만** 합치기·나누기(페이지 추출)·회전·이미지→PDF 변환을 처리하고, 견적서·거래명세서·일반 문서를 만들어 A4 PDF로 저장하고, 투명 전자도장·직인을 만들어 견적서에 바로 적용하며, 관공서·은행 제출용 스캔 PDF·대출·전세·증여·퇴사 서류 체크리스트·이사·전세 입주 하자 기록지 PDF에 더해 **PDF 압축(용량 줄이기)**, **PDF → JPG·PNG 이미지 변환**, **PDF 비밀번호 걸기·풀기(AES-256)**, **PDF 페이지 정리(삭제·순서 재배열)**, **PDF 워터마크(한글·투명도·회전·반복)**, **PDF 페이지 번호(하단 중앙·우측·시작 번호)**, **관공서·은행 제출 서류 원스톱 패키징(순서 정렬·용량 자동 맞춤·파일명)**까지 제공하는 무료 정적 웹앱입니다. 빌드 도구·프레임워크 없이 HTML/CSS/바닐라 JS + 로컬 번들 `pdf-lib`·`PDF.js`·`qpdf WASM`으로 동작하며, GitHub Pages에 그대로 배포할 수 있습니다.

- 페이지 전환 탭(상단, 13개): **PDF 정리·합치기**(`index.html`) · **PDF 페이지 정리**(`organize.html`) · **PDF 워터마크**(`watermark.html`) · **PDF 페이지 번호**(`page-number.html`) · **제출 서류 원스톱 패키징**(`pack.html`) · **문서·견적서 PDF 생성**(`invoice.html`) · **전자도장·직인 생성**(`stamp.html`) · **관공서·은행 제출용 스캔 PDF**(`scan-pdf.html`) · **대출·전세·증여·퇴사 서류 체크리스트**(`checklist.html`) · **이사·전세 입주 하자 기록지 PDF**(`move-in-report.html`) · **PDF 압축**(`compress.html`) · **PDF → JPG·PNG 변환**(`pdf-to-image.html`) · **PDF 비밀번호 걸기·풀기**(`protect.html`). 모바일(760px 이하)에서는 1줄 가로 스크롤 칩 바(44px), 데스크톱(1100px 이상)에서는 아이콘·설명 없이 2줄(7+6 가운데 정렬) 컴팩트 칩 바, 태블릿(761~1099px)에서는 4열 그리드로 표시합니다.
- 광고 슬롯: 정책 3종(`about`·`privacy`·`terms`)과 404를 제외한 전 콘텐츠 페이지 15곳에 표준 `.ad-slot` 2개씩 예약(총 30개). 승인 전에는 `:empty{display:none}`으로 완전히 숨고, 승인 후 광고를 넣으면 상단 `"광고"` 라벨·예약 높이(모바일 90px·768px 이상 250px)·28px 여백이 적용됩니다.
- 상단 `모두닷 서비스` 드롭다운(딥 네이비 `#0b2545`): 3그룹 7개 — 💰 생활·금융(생활·금융 계산기) / 📁 문서·이미지(이미지 편집기 · PDF 생성·편집기 · 엑셀·CSV 변환기) / 💼 비즈니스(QR 생성기 · SEO·마케팅 도구 · 네트워크·보안 도구).
- 가독성: 본문·폼 UI 보조 글씨 최소 13px(13.12px = 0.82rem, A4 미리보기 내부 축소 문서 제외), FAQ가 많은 `index.html`(10개)·`invoice.html`(7개)은 처음 5개·4개만 노출하고 나머지는 `<details class="faq-more">` "질문 더 보기"로 접힘(DOM·텍스트 유지).

- 배포 주소(예정): <https://pdftool.modudot.com/>
- 저장소: <https://github.com/kmu0201/pdf-tool>
- 기준일: 2027-01-02
- 레이아웃(2027-01-01 개선): 컨테이너 `--max: clamp(1040px, 90vw, 1360px)`로 QHD·4K에서 확장(`≥2400px` 1440px 중앙 정렬, `≥1800px` 17px · `≥2800px` 18px 글자). 데스크톱(≥681px) 히어로·도구 머리·드롭존을 가로 한 줄로 압축해 **1280×800·1366×768 첫 화면 안에 `PDF 선택` 버튼**이 들어오고, `pdf-to-image.html`은 핵심 옵션(형식·품질·DPI·범위)을 2열 그리드로 묶고 예상 용량·변환 버튼을 한 줄에 두며 안내문(정부24·홈택스·개인정보)은 접이식 `details.note-details`로 정리해 **변환 버튼이 첫 화면(y≈774/759)에** 보입니다. `compress.html`·`protect.html`도 설정을 컴팩트하게(비밀번호·확인 2열) 다듬고 주의·개인정보 안내를 접었습니다.

## 주요 기능

| 탭 | 내용 |
| --- | --- |
| 🧩 **PDF 합치기** (기본 탭) | 여러 PDF 드래그 앤 드롭·선택, 파일별 페이지 수·용량 표시, ▲ 위로 · ▼ 아래로 순서 변경, 삭제, 원클릭 합치기 → `modudot-merged-날짜-시각.pdf` |
| ✂️ **나누기·페이지 추출** | PDF 1개에 `1-3, 5, 7-9` 같은 범위 입력 → ① 고른 페이지를 한 PDF로 ② 쉼표 범위마다 개별 PDF ③ 전체 1페이지씩 분리. 결과가 여러 개면 개별 다운로드 + 자체 구현 무압축(STORE) ZIP 일괄 다운로드 |
| 🔄 **회전** | 전체 또는 선택 페이지(범위 입력)를 90° · 180° · 270° 회전. 페이지별 현재 각도·바뀔 각도 미리보기, 기존 회전 각도에 누적 → `원본이름-rotated.pdf` |
| 🖼️ **이미지 → PDF** | JPG · PNG · WebP 여러 장, 순서 변경·삭제, 페이지 크기 A4 세로 / A4 가로 / 원본 맞춤, 여백 0 · 10 · 20mm, EXIF 방향 보정, WebP 투명 여부에 따라 PNG/JPG 변환 |
| 안전 · 신뢰 | 상단 `🔒 100% 기기 내부 처리 — 문서가 서버로 전송되지 않습니다` 배지, 암호화·손상 PDF 한국어 안내, 사용 가이드·FAQ(3,400자 이상), `FAQPage` JSON-LD, CSP meta |
| 🧾 **문서·견적서 PDF 생성** (`invoice.html`) | **문서 유형 3종(견적서 / 거래명세서 / 일반 문서)**. 견적서·거래명세서: 문서번호 자동 생성, 작성일·유효기간/납기일·결제조건·비고, 공급자/공급받는 자 정보(사업자등록번호·전화 자동 하이픈), 품목 테이블(추가/삭제/위아래 이동), **부가세 3모드(별도 10% 가산 / 포함 역산 / 면세 0%)**, 공급가액·부가세·총합계와 **한글 금액 표기(일금 … 원정)**, **도장·서명 이미지 업로드(크기 40~160px)**. 일반 문서: 제목·부제/문서번호·작성일·작성자·수신자·여러 줄 본문(줄바꿈 유지)·선택형 항목/메모 표·하단 각주. 공급자 정보는 **명시적으로 저장할 때만** 이 브라우저 localStorage에 임시 저장(체크박스 기본 꺼짐·저장/삭제 버튼) |
| A4 미리보기 · 저장 | 794×1123px 실제 A4 비율 실시간 HTML 미리보기(`createElement`+`textContent`), **PDF 다운로드**(2배 해상도 1588×2246 Canvas → PNG → 로컬 pdf-lib, 한글 시스템 폰트), **인쇄 / PDF 저장**(`@media print` + `window.print()`), **PNG 저장**, 여러 페이지 자동 분할 |
| 🔴 **전자도장·직인 생성기** (`stamp.html`) | 이름/상호(한글 2~6자) · 모양 3종(원형 개인 막도장 / 타원형 개인 인감 / 사각 회사·상호 직인) · 접미사(없음 / 인(印) / 의 인(之印) 자동 줄바꿈) · 색상 4종(인주 빨강 `#c81e1e`·진한 주홍 `#d9381e`·파랑 `#1d4ed8`·검정 `#111827`) + 직접 선택 · 테두리 굵기 · 빈티지 인주 질감 토글 · 해상도 512/1024px. Canvas 2D 실시간 투명 체크무늬 미리보기, **투명 PNG**(`stamp-이름.png`)·**흰 배경 PNG**(`stamp-이름-흰배경.png`) 다운로드, **견적서·거래명세서에 바로 쓰기**(만든 도장을 같은 탭 sessionStorage에만 잠깐 담아 `invoice.html#tool` 도장 칸에 자동 적용, 적용 직후 삭제·교체·지우기 가능). 법적 효력 안내·실전 사용법·FAQ 4개(FAQPage JSON-LD) |
| 📷 **관공서·은행 제출용 스캔 PDF** (`scan-pdf.html`) | 서류 사진 여러 장(JPG·PNG·WebP, 장당 50MB·최대 50장) 추가, **EXIF 방향 자동 보정**, 목록 드래그·▲▼ 순서 변경·↻ 90° 회전·삭제, **보정 모드 3종(원본 / 흑백 스캔풍 — 밝기 2%·98% 기준 대비·밝기 보정 / 선명한 컬러 — 채널별 대비 + 채도 16%)**, **제출 용량 제한(제한 없음 / 2MB / 5MB / 10MB 이하)** — 초과 시 JPEG 품질·해상도(2200 → 640px) 자동 하향, 로컬 pdf-lib으로 A4 한 장에 사진 한 장씩 담아 하나의 PDF로 즉시 다운로드, 결과에 `1.74MB / 제한 2MB 통과` 형식 판정 표시 |
| ✅ **대출·전세·증여·퇴사 서류 체크리스트** (`checklist.html`) | 카테고리 5종(**전세대출 / 주택담보대출 / 증여세 신고 / 퇴사·실업급여 / 프리랜서 3.3% 환급**), 항목별 체크박스(localStorage `modudot.checklist.v1` 자동 저장, 카테고리별 초기화)·진행률·메모, **발급처 공식 링크만 사용(2026-12-28 HTTP 200 확인: gov.kr·hometax.go.kr·nts.go.kr·work24.go.kr·nhis.or.kr·iros.go.kr·hf.go.kr·nps.or.kr·4insure.or.kr·efamily.scourt.go.kr·fss.or.kr)**, 준비 팁 1줄, 관련 계산기 역링크(jeonse·dsr·gift-tax·unemployment·freelance-tax), **현재 카테고리·체크 상태·메모를 A4 한글 PDF로 저장**(미리보기와 같은 렌더러), 기준일 2026-12-28·면책 안내 |
| 🏠 **이사·전세 입주 하자 기록지 PDF** (`move-in-report.html`) | 주소·호수, 점검일, 작성자, 수신자(집주인 / 중개사 / 집주인·중개사), 하자 항목 여러 개(최대 30개) — 공간 6종(현관·거실 / 주방 / 안방·침실 / 욕실 / 베란다·창호 / 기타), 상태 설명, 촬영일시·위치 메모, **사진 1~2장 첨부(Canvas 리사이즈 1200px·JPEG 0.82 자동 압축, EXIF 방향 보정)**, **표지 정보 + 번호별 사진·설명 카드 + 확인 문구·서명 칸(임차인·임대인·중개인)** A4 한글 PDF 저장·실시간 미리보기, 참고용 면책 안내 |
| 📉 **PDF 압축** (`compress.html`) | PDF 1개(최대 100MB·50페이지) 선택 → 페이지 수·첫 페이지 미리보기·크기 확인, **화질 3단계**(`가볍게 · 고화질` 1600px·JPEG 0.82 / `보통 · 권장` 1200px·0.72 / `최소 용량 · 문서 확인용` 900px·0.55), PDF.js(로컬 워커·`isEvalSupported:false`)로 각 페이지를 캔버스에 그려 JPEG로 바꾸고 pdf-lib으로 원본과 같은 페이지 크기(pt)의 새 PDF에 재배치, **압축 전 → 후 용량·절감률(%)·페이지 수** 표시, 작아지면 즉시 다운로드(`modudot-compress-날짜-시각.pdf`), **원본보다 커지면 자동 저장하지 않고 솔직하게 안내**(수동 내려받기 버튼 — 글자만 있는 PDF 주의), 비밀번호 걸린 PDF는 풀기 페이지로 안내 |
| 🖼️ **PDF → JPG·PNG 변환** (`pdf-to-image.html`) | PDF 1개(최대 100MB·100페이지) 선택 → 파일 크기·페이지 수·첫 페이지 미리보기, **출력 형식 JPG(용량 절약, 품질 슬라이더 60~95%, 기본 85%) / PNG(글자 선명·무손실)**, **해상도 3종**(`보통 150 DPI, 웹·민원 제출용` 1240×1754px / `선명 200 DPI, 인쇄·계약서용` 1654×2339px / `가볍게 100 DPI, 용량 최소화` 827×1169px), **변환 범위 전체 또는 지정 페이지**(`1-3, 5`, 페이지 칩 표시), PDF.js(로컬 모듈 워커·`isEvalSupported:false`)로 각 페이지를 캔버스에 그려 `toBlob`으로 JPG·PNG 인코딩, **페이지별 미리보기·실제 용량·파일명(`원본이름_p1.jpg`) 카드**, 개별 다운로드 + **전체 ZIP 다운로드**(`modudot-pdf-images-날짜-시각.zip`, `core.js`의 STORE ZIP 재사용), 1페이지짜리 PDF는 변환 즉시 자동 저장, 예상 용량 실시간 표시(방식·DPI·품질·범위 변경 시 갱신), 정부24·홈택스·채용 사이트 **"이미지만 첨부 가능" 안내**, `compress.html`·`protect.html`·`guide-pdf-size.html` 상호 링크, 비밀번호 걸린 PDF는 풀기 페이지로 안내 |
| 🔐 **PDF 비밀번호 걸기·풀기** (`protect.html`) | 🔒 **비밀번호 걸기**: qpdf WASM으로 PDF 2.0 표준 **AES-256(V5·R6·AESV3)** 암호화(열기 비밀번호, 4자 이상·확인 입력, 표시 토글) → `modudot-lock-날짜-시각.pdf`. 🔓 **비밀번호 풀기**: 알고 있는 비밀번호로 **AES-256·AES-128(V4·AESV2)·RC4 128·RC4 40** 잠금 해제, 인쇄·복사 제한만 걸린 PDF는 빈 비밀번호로 해제, 잘못된 비밀번호는 내용을 건드리지 않고 오류 안내 → `modudot-unlock-날짜-시각.pdf`. PDF 안 `/Encrypt` 사전 탐지로 걸기/풀기 가능 여부 안내, 해제한 잠금 방식(AES-256/AES-128/RC4) 결과 표시, 한글 비밀번호 지원, 100% 브라우저 내부 처리(qpdf 로그는 콘솔 대신 직접 수집) |
| 🧩 **PDF 페이지 정리** (`organize.html`) | PDF 1개(최대 100MB·200페이지)의 페이지를 썸네일 격자로 보여 주고, ▲ 위로 · ▼ 아래로로 순서를 바꾸고 삭제/되돌리기로 남길 페이지를 고른 뒤 pdf-lib으로 원본 페이지를 그대로 복사해 `modudot-organized-날짜-시각.pdf`로 저장 |
| 💧 **PDF 워터마크** (`watermark.html`) | 한글·영문 1~40자 문구를 기기 글꼴로 그린 PNG로 만들어 pdf-lib으로 전 페이지에 배치. 투명도 5~100%, 회전 -45°·0°·45°·90°, 위치 가운데·전체 반복(타일)·좌상단·우하단, 크기 3단계, 색상 4종, 첫 페이지 미리보기 → `modudot-watermark-날짜-시각.pdf` |
| 🔢 **PDF 페이지 번호** (`page-number.html`) | 형식 4종(1 / 1 / 10 / - 1 - / Page 1 of 10), 위치 하단 중앙·우측·좌측, 시작 번호 1~9999, 글자 크기 9·11·14pt를 정해 pdf-lib Helvetica로 전 페이지 하단에 번호를 벡터로 그림 · 미리보기 → `modudot-page-numbers-날짜-시각.pdf` |
| 📦 **제출 서류 원스톱 패키징** (`pack.html`) | PDF·JPG·PNG·WebP 여러 개(최대 30개·100페이지)를 한 번에 올려 ▲▼ 순서 정렬·삭제, 제출 용량 제한(제한 없음·2MB·5MB·10MB) 선택 시 넘칠 때만 페이지 해상도·JPEG 품질을 단계적으로 낮춰 자동 압축·병합, 제출용 파일명 정리·지정(확장자 .pdf 자동) 후 원클릭 통합 PDF 다운로드 |
| SEO | `CNAME`(pdftool.modudot.com), `robots.txt`, `sitemap.xml`(18 URL, lastmod 2027-01-02·2027-01-01·2026-12-26), `ads.txt`, canonical·OG, `404.html`, `about.html`, `privacy.html`, `terms.html` |

## 구성

```
index.html            메인 도구(4개 탭) + 상단 페이지 전환 탭 + 사용 가이드 + FAQ(FAQPage JSON-LD) + CSP meta
invoice.html          견적서·거래명세서·일반 문서 PDF 생성기 + 사용 가이드 + FAQ(FAQPage JSON-LD) + CSP meta + 전자도장 생성기 연동
stamp.html            투명 전자도장·직인 생성기(원형·타원형·사각 직인 → 투명/흰 배경 PNG, 견적서 바로 적용) + 실전 사용법 + FAQ 4개(FAQPage JSON-LD)
scan-pdf.html         관공서·은행 제출용 스캔 PDF(사진 여러 장 보정·용량 제한·A4 PDF) + 사용 가이드 + FAQ 4개(FAQPage JSON-LD)
checklist.html        대출·전세·증여·퇴사 서류 체크리스트(5개 카테고리·localStorage 자동 저장·A4 PDF) + 사용 가이드 + FAQ 4개(FAQPage JSON-LD)
move-in-report.html   이사·전세 입주 하자 기록지 PDF(하자 카드·사진 1~2장·확인 문구·서명) + 사용 가이드 + FAQ 4개(FAQPage JSON-LD)
compress.html         PDF 압축(화질 3단계·PDF.js 캔버스 렌더→JPEG·pdf-lib 재조립·전후 용량/절감률) + 사용 가이드 + FAQ 6개(FAQPage JSON-LD)
pdf-to-image.html     PDF → JPG·PNG 변환(형식 2종·품질 60~95%·DPI 3종·페이지 범위·페이지별 미리보기/용량·개별/ZIP 다운로드) + 사용 가이드 + FAQ 7개(FAQPage JSON-LD)
protect.html          PDF 비밀번호 걸기·풀기(qpdf WASM·AES-256 잠금·AES-256/AES-128/RC4 해제) + 사용 가이드 + FAQ 6개(FAQPage JSON-LD) + CSP wasm-unsafe-eval
about.html            사이트 소개
privacy.html          개인정보 처리방침 (문서 미전송·공급자 정보 선택 저장(localStorage)·AdSense 쿠키 안내)
terms.html            이용약관 및 면책 고지
404.html              GitHub Pages 404
styles.css            공통 스타일 (화이트 + 네이비 + 에메랄드, 320px~4K 반응형 + 탭 UI + A4 문서 + @media print)
core.js               순수 함수 코어 (파일 검증·파일명 정리, 페이지 범위 해석, 회전 각도, A4/원본 배치 계산, JPEG EXIF 방향 판독, CRC32·ZIP STORE, pdf-lib 오류→한국어 안내)
app.js                화면 동작 (탭, 드롭존, 합치기·나누기·회전·이미지→PDF, 다운로드)
invoice-core.js       문서 코어 (한글 금액 표기, 부가세 별도/포함/면세 계산, 자동 하이픈, 날짜·문서번호, A4 레이아웃·페이지 나눔, 도장 검증)
invoice.js            문서 화면 동작 (문서 유형 전환, 품목 편집, 실시간 A4 미리보기, Canvas→pdf-lib PDF, PNG, 인쇄, 도장, 공급자 정보 선택 저장, 전자도장 핸드오프 적용)
stamp-core.js         전자도장 코어 (한글 2~6자 검증, 접미사 자동 줄바꿈, 도장 내접 영역, PNG 파일명, 핸드오프 검증 — 순수 함수)
stamp.js              전자도장 화면 동작 (Canvas 2D 도장 렌더링, 자동 글자 크기, 빈티지 인주 질감, 투명/흰 배경 PNG, 견적서로 바로 쓰기)
scan-core.js          스캔 PDF 코어 (보정 모드·용량 제한·품질/해상도 단계, EXIF 방향 판독, 픽셀 보정, 용량 판정·A4 배치 — 순수 함수)
scan-pdf.js           스캔 PDF 화면 동작 (사진 추가·EXIF 보정·드래그/버튼 순서·90° 회전, Canvas 보정·JPEG 변환, 용량 맞춤 반복, pdf-lib A4 PDF)
checklist-core.js     체크리스트 코어 (카테고리 5종·항목 51개·발급처 공식 URL, 상태 검증·진행률, PDF 모델·파일명 — 순수 함수)
checklist.js          체크리스트 화면 동작 (탭·체크박스·메모 localStorage, Canvas 2D A4 렌더러, 미리보기, pdf-lib PDF)
report-core.js        하자 기록지 코어 (공간 6종·수신자·점검일 검증, 사진 1~2장 정리, 사진 맞춤 계산, PDF 모델·파일명 — 순수 함수)
move-in-report.js     하자 기록지 화면 동작 (하자 카드 폼·사진 압축, Canvas 2D A4 렌더러 페이지 나눔, 미리보기, pdf-lib PDF)
compress-core.js      PDF 압축 코어 (프리셋 3종·렌더 배율/픽셀 계산·전후 용량/절감률·요약 문구·파일명 — 순수 함수)
compress.js           PDF 압축 화면 동작 (파일 선택·미리보기, PDF.js 페이지 렌더→JPEG, pdf-lib 재조립, 자동/수동 다운로드)
pdf-to-image-core.js  PDF 이미지 변환 코어 (형식 2종·DPI 3종·품질 60~95 정리·픽셀 크기/24MP 상한·예상 용량·파일명·요약 — 순수 함수)
pdf-to-image.js       PDF 이미지 변환 화면 동작 (파일 선택·미리보기, PDF.js 페이지 렌더→JPG/PNG, 결과 카드, 개별·ZIP 다운로드, 예상 용량)
protect-core.js       PDF 비밀번호 코어 (모드 2종·비밀번호 검증·/Encrypt 탐지·qpdf 인자·암호화 방식 해석·파일명 — 순수 함수)
protect.js            PDF 비밀번호 화면 동작 (모드 전환, qpdf WASM 지연 로드·가상 FS 처리, 오류 안내, 다운로드)
vendor/pdf-lib.min.js pdf-lib 1.17.1 공식 배포 번들(로컬 포함, 수정 없음, MIT)
vendor/pdf-lib.LICENSE.md · vendor/README.md  라이선스·출처·SHA-256 기록
vendor/pdf.min.mjs · vendor/pdf.worker.min.mjs  PDF.js 4.10.38 legacy ESM 빌드(로컬 포함, 수정 없음, Apache-2.0 · pdfjs.LICENSE.txt)
vendor/qpdf.js · vendor/qpdf.wasm  qpdf WASM(@neslinesli93/qpdf-wasm 0.3.1, 래퍼 ISC · qpdf Apache-2.0 · qpdf-wasm.LICENSE.txt)
favicon.svg
sw.js / pwa.js    오프라인 캐시 서비스 워커·등록 스크립트 (앱 설치는 모두닷 통합 앱)
icon-192.png · icon-512.png · icon-maskable-*.png · apple-touch-icon.png    홈 화면 앱 아이콘
CNAME robots.txt sitemap.xml ads.txt _config.yml   (Jekyll exclude: tests·README.md·*.py·vendor/README.md 배포 제외)
tests/
  make-test-pdfs.py   reportlab·pypdf·Pillow로 샘플 PDF(3p·2p·1p, 회전본, RC4·AES-128·AES-256 암호화, 권한 제한본, 손상본, 압축용 heavy.pdf)와 이미지·도장(stamp.png) 픽스처 생성
  check-site.py       메타·SEO·FAQ JSON-LD 일치·CSP·보안 위생·로컬 번들 해시(PDF.js·qpdf 포함)·invoice.html·stamp.html·서류 준비 6종·pdf-to-image.html·3그룹 메뉴·FAQ 더보기·가독성 CSS 정적 검사 (1332항목)
  browser-check.py    Playwright Chromium 실제 업로드·합치기·추출·회전·이미지→PDF·암호화 PDF·견적서/거래명세서/일반 문서 PDF·한글 렌더·전자도장 3종·스캔 PDF(흑백·용량 제한 자동 하향)·체크리스트 PDF·입주 하자 기록지 PDF·PDF 압축(3단계 프리셋·전후 용량·증가 안내)·PDF 비밀번호(AES-256 잠금·AES-256/AES-128/RC4/권한 제한 해제·한글 비밀번호·PDF.js 열기 검증)·PDF → JPG·PNG 변환(JPG/PNG·100/150/200 DPI·지정 범위·개별/ZIP 다운로드·1페이지 자동 저장)·XSS·모바일 검사·9개 페이지 390/1280 가독성 실측 (850항목)
```

## pdf-lib 번들 방식

- **로컬 번들**: npm 공식 tarball `pdf-lib@1.17.1`의 `dist/pdf-lib.min.js`를 그대로 `vendor/pdf-lib.min.js`로 포함했습니다(525,099바이트, SHA-256 `0f9a5cad07941f0826586c94e089d89b918c46e5c17cf2d5a3c6f666e3bc694f`, unpkg 배포본과 바이트 동일).
- 외부 CDN(unpkg·jsDelivr·cdnjs) 요청이 전혀 없으며, CSP `script-src 'self'`가 로컬 스크립트만 허용합니다. 번들 안에 `eval`, `new Function`, `fetch`, `XMLHttpRequest`, `document.write`가 없음을 정적 검사로 확인합니다.
- `vendor/pdf-lib.LICENSE.md`에 MIT 라이선스 전문(및 번들 내부 Microsoft tslib의 Apache-2.0 고지)을 유지했습니다.
- **PDF.js 4.10.38**(Apache-2.0): npm 공식 tarball `pdfjs-dist@4.10.38`의 `legacy/build/pdf.min.mjs`(398,237B)·`legacy/build/pdf.worker.min.mjs`(1,417,586B)를 그대로 포함했습니다. PDF.js 4.x는 ESM(`.mjs`) 번들만 배포하므로 `compress.js`가 동적 `import('./vendor/pdf.min.mjs')`로 불러오고, 워커는 같은 출처의 모듈 워커로 실행합니다. `compress.html`·`pdf-to-image.html`에서 쓰며 `isEvalSupported: false`로 `new Function` 글꼴 컴파일을 끕니다. 3.11.174(CVE-2024-4367 영향)에서 올렸습니다. SHA-256은 `vendor/README.md`에 기록.
- **qpdf WASM**(`@neslinesli93/qpdf-wasm` 0.3.1, 래퍼 ISC · 내장 qpdf Apache-2.0): `qpdf.js`(43,376B)·`qpdf.wasm`(1,334,286B)을 그대로 포함했습니다. `protect.html`에서만 불러오며 이 페이지의 CSP에만 `'wasm-unsafe-eval'`을 허용합니다(다른 페이지 CSP는 그대로). `qpdf.js`에 `new Function`이 없음을 정적 검사로 확인하고, WASM 파일은 같은 출처 `./vendor/qpdf.wasm`만 읽습니다.

## 보안 위생

- 사용자 입력·파일명을 문자열 HTML DOM 주입 API에 넣지 않고 `createElement` + `textContent`로만 표시합니다.
- 다운로드 파일명·ZIP 항목 이름은 경로 구분자·제어문자·양방향 제어문자·`<>:"\|?*`를 제거하고 길이를 120자로 제한합니다.
- `app.js`·`core.js`·`invoice-core.js`·`stamp-core.js`는 `localStorage`/`sessionStorage`/`fetch`/`XMLHttpRequest`/`sendBeacon`/`FormData`를 사용하지 않습니다. `invoice.js`의 `localStorage`는 이용자가 `이 브라우저에 공급자 정보 임시 저장`을 직접 체크하거나 `공급자 정보 저장`을 누른 경우에만 공급자 정보(`modudot.invoice.supplier.v1`)를 저장하며, `저장 정보 삭제`로 지울 수 있습니다. `stamp.js`가 쓰는 `sessionStorage`는 ‘견적서·거래명세서에 바로 쓰기’를 누를 때 만든 도장 PNG를 같은 탭에서 한 번만 넘기기 위한 용도(`modudot.stamp.handoff.v1`, `invoice.js`가 읽자마자 삭제)뿐입니다. `checklist.js`의 `localStorage`는 체크리스트 체크 상태와 메모(`modudot.checklist.v1`)를 이 브라우저에만 저장하며, '이 카테고리 초기화'로 지울 수 있습니다. `scan-pdf.js`·`move-in-report.js`·`compress.js`·`protect.js`는 저장소를 사용하지 않고 사진·PDF·비밀번호·입력값을 메모리에서만 처리합니다. `compress.js`는 PDF.js로 그린 캔버스와 pdf-lib으로 재조립한 결과만 쓰고, `protect.js`는 qpdf의 가상 파일 시스템(`/in.pdf`→`/out.pdf`)에만 파일과 비밀번호를 넣었다가 처리 후 즉시 지웁니다. 그 밖의 문서 내용·도장 이미지는 메모리에서만 처리되고 기기 밖으로 나가지 않습니다.
- 견적서·거래명세서·일반 문서 PDF는 A4 794×1123px 레이아웃을 2배 해상도(1588×2246) Canvas에 운영체제 한글 폰트로 그려 로컬 pdf-lib으로 A4 페이지에 넣는 래스터 방식이며, 외부 CDN 폰트를 사용하지 않습니다. `인쇄 / PDF 저장`은 `@media print` CSS로 벡터 텍스트 PDF를 만듭니다.
- `<meta http-equiv="Content-Security-Policy">`: `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`. 스크립트는 `'self'`(로컬 pdf-lib·PDF.js·qpdf·core·app)와 인라인 메뉴 스크립트, Google AdSense 도메인만 허용합니다. `protect.html`만 qpdf.wasm 컴파일을 위해 `script-src`에 `'wasm-unsafe-eval'`을 추가하며, `worker-src 'self' blob:`·`connect-src 'self'`(AdSense 제외)로 로컬만 허용합니다.
- `target="_blank"` 외부 링크에는 모두 `rel="noopener noreferrer"`를 붙였습니다.
- 암호화된 PDF는 `ignoreEncryption` 없이 `PDFDocument.load`를 호출해 차단하고, `EncryptedPDFError`·손상 파일 오류를 한국어 안내로 바꿔 표시합니다.

## 검증 실행

```bash
# 픽스처 생성 (reportlab · pypdf · Pillow 필요)
python3 tests/make-test-pdfs.py

# 정적 검사
python3 tests/check-site.py

# 로컬 서버 + Playwright 브라우저 검사
python3 -m http.server 8777 --bind 127.0.0.1 --directory . &
PLAYWRIGHT_BROWSERS_PATH=/workspace/.cache/ms-playwright \
LD_LIBRARY_PATH=/workspace/.browser-libs/usr/lib/x86_64-linux-gnu \
python3 tests/browser-check.py
```

브라우저 검사는 결과 PDF를 pypdf·PyMuPDF(fitz)로 다시 열어 페이지 수·페이지 순서·회전 각도·이미지 배치 좌표·A4/원본 크기·알파(SMask)·EXIF 회전 결과 픽셀 색까지 확인하고, 320·390·414·1280px에서 가로 넘침 0을 검사합니다. PDF 압축 결과는 3페이지 A4 유지·페이지별 이미지 1개·텍스트 제거·색 유지·원본보다 작아짐을, PDF 비밀번호는 잠근 PDF를 pypdf·PyMuPDF·PDF.js로 비밀번호 인증 후 열어 3페이지·본문 유지와 틀린 비밀번호 거부·원문 평문 부재를 확인하고, AES-256·AES-128·RC4·권한 제한·한글 비밀번호 PDF의 잠금 해제를 검증합니다.

## 배포

`main` 브랜치에 푸시한 뒤 GitHub 저장소 Settings → Pages에서 Source를 `Deploy from a branch` → `main` / `/ (root)`로 한 번 켜면 GitHub Pages가 `https://pdftool.modudot.com/`로 배포합니다. `_config.yml`(Jekyll `exclude`)이 `tests/`·`README.md`·`*.py`·`vendor/README.md`를 배포 산출물에서 제외하므로 개발 파일은 라이브로 서빙되지 않습니다(`.nojekyll`을 두면 전체가 그대로 공개되므로 두지 않습니다). `CNAME`·`sitemap.xml`·`robots.txt`·`canonical`·`og:url`의 주소를 바꿀 때는 함께 수정하세요.
