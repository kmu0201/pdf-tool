# vendor — 로컬 번들 라이브러리

외부 CDN 대신 저장소에 직접 포함한 서드파티 파일입니다. 페이지는 이 파일만 `./vendor/`에서 불러오며, 어떤 문서 내용도 서버나 외부로 전송하지 않습니다.

## pdf-lib.min.js

| 항목 | 내용 |
| --- | --- |
| 라이브러리 | [pdf-lib](https://pdf-lib.js.org/) 1.17.1 (PDF 생성·병합·회전) |
| 원본 출처 | npm tarball `https://registry.npmjs.org/pdf-lib/-/pdf-lib-1.17.1.tgz` → `package/dist/pdf-lib.min.js` (unpkg `https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js`와 바이트 동일) |
| SHA-256 | `0f9a5cad07941f0826586c94e089d89b918c46e5c17cf2d5a3c6f666e3bc694f` |
| 크기 | 525,099 바이트 |
| 라이선스 | MIT (`pdf-lib.LICENSE.md`) — 번들 안에 포함된 Microsoft tslib의 Apache-2.0 고지도 함께 유지 |

`pdf-lib.min.js`는 원본 배포 파일을 한 바이트도 고치지 않고 그대로 넣었습니다. 파일 끝의 `//# sourceMappingURL=pdf-lib.min.js.map` 주석은 개발자 도구를 열었을 때만 쓰이는 참고 주석이며, `.map` 파일은 저장소에 넣지 않았습니다(개발자 도구를 열지 않는 일반 이용에는 요청되지 않습니다).

번들 안에는 `eval`, `new Function`, `fetch`, `XMLHttpRequest`, `document.write`, `localStorage` 호출이 없습니다(정적 검사로 확인).

## pdf.min.mjs · pdf.worker.min.mjs (PDF.js)

`compress.html`(PDF 압축)과 `pdf-to-image.html`(PDF → JPG·PNG 변환)에서 PDF 페이지를 캔버스에 그릴 때 씁니다.

| 항목 | 내용 |
| --- | --- |
| 라이브러리 | [Mozilla PDF.js](https://mozilla.github.io/pdf.js/) 4.10.38 (legacy ESM 빌드, `.mjs` 모듈) |
| 원본 출처 | npm tarball `https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-4.10.38.tgz` → `package/legacy/build/pdf.min.mjs`, `package/legacy/build/pdf.worker.min.mjs` |
| SHA-256 | `pdf.min.mjs` = `44ec6f011027ee77791386b66c14876a5fc29e20bf0433c07c6726fff7212b72` · `pdf.worker.min.mjs` = `bd88805178a26c729db8c0107a5b630cb900ec070f4d8c7529a3e45530afd41d` |
| 크기 | `pdf.min.mjs` 398,237 바이트 · `pdf.worker.min.mjs` 1,417,586 바이트 |
| 라이선스 | Apache-2.0 (`pdfjs.LICENSE.txt`) |

- 3.11.174에서 4.10.38로 올려 CVE-2024-4367(임의 JavaScript 실행, < 4.2.67)의 영향 버전을 벗어났습니다. 4.x 최신 안정판이며 5.6.83~6.2.107에 영향하는 CVE-2026-16633(2026-08 공개)에는 해당하지 않습니다.
- 배포 파일을 한 바이트도 고치지 않고 그대로 넣었습니다. `.map` 파일(소스맵)은 저장소에 넣지 않았습니다.
- PDF.js 4.x는 ESM(`.mjs`) 번들만 배포하므로, 클래식 스크립트인 `compress.js`·`pdf-to-image.js`에서 동적 `import('./vendor/pdf.min.mjs')`로 불러와 `window.pdfjsLib`에 연결합니다. 구형 브라우저 호환을 위해 `legacy/build` 빌드를 씁니다(모던 빌드와 기능은 같고 폴리필이 포함됨).
- `isEvalSupported: false` 옵션으로 문서를 열어, 글꼴 경로를 `new Function`으로 컴파일하는 선택 기능을 끕니다. 사이트 CSP(`unsafe-eval` 없음)에서도 콘솔 오류 없이 동작합니다.
- 작업 워커는 같은 출처의 `./vendor/pdf.worker.min.mjs`를 모듈 워커(`new Worker(src, { type: 'module' })`)로 불러옵니다(`worker-src 'self' blob:`). PDF 데이터는 워커와 페이지만 오가며 네트워크로 나가지 않습니다.
- 번들 안의 `new Function` 문자열은 `isEvalSupported` 기능 감지(실패 시 `try/catch`로 false)와 글꼴 경로(옵션을 끄면 실행되지 않음)에만 쓰입니다.

## qpdf.js · qpdf.wasm (qpdf WASM)

`protect.html`(PDF 비밀번호 걸기·풀기)에서만 씁니다. PDF 표준 보안 처리기(Standard Security Handler)의 AES-256(V5·R6)·AES-128(V4·AESV2)·RC4 40/128을 모두 다루는 qpdf를 WebAssembly로 컴파일한 빌드입니다.

| 항목 | 내용 |
| --- | --- |
| 라이브러리 | [qpdf](https://qpdf.readthedocs.io/) WASM 빌드 — npm `@neslinesli93/qpdf-wasm` 0.3.1 (내장 qpdf 12 계열) |
| 원본 출처 | npm tarball `https://registry.npmjs.org/@neslinesli93/qpdf-wasm/-/qpdf-wasm-0.3.1.tgz` → `package/dist/qpdf.js`, `package/dist/qpdf.wasm` |
| SHA-256 | `qpdf.js` = `c0e8fe62e0c3385dd8cb5d6b613f74d87a4138a3a3343e2add45a067a14d0884` · `qpdf.wasm` = `69a17eecb26ef73e6b853487500802b18523c7b453382de0063bb2d387edb6bd` |
| 크기 | `qpdf.js` 43,376 바이트 · `qpdf.wasm` 1,334,286 바이트 |
| 라이선스 | 래퍼 ISC (`qpdf-wasm.LICENSE.txt`), 내장 qpdf는 Apache-2.0 |

- 배포 파일을 한 바이트도 고치지 않고 그대로 넣었습니다.
- WebAssembly 컴파일을 위해 `protect.html`의 CSP `script-src`에만 `'wasm-unsafe-eval'`을 둡니다. 다른 페이지의 CSP는 바뀌지 않습니다.
- `qpdf.wasm`은 같은 출처의 `./vendor/qpdf.wasm`을 `fetch`로 읽습니다(`connect-src 'self'`). PDF 데이터와 비밀번호는 이 브라우저(가상 파일 시스템) 안에서만 처리되고 어떤 서버로도 전송·저장되지 않습니다.
- qpdf가 표준 출력·표준 오류로 내보내는 메시지는 페이지가 콘솔 대신 직접 받아 처리합니다(비밀번호 오류 안내 등).
- 파일을 가상 메모리(`/in.pdf` → `/out.pdf`)로 주고받은 뒤 사용이 끝나면 즉시 삭제합니다.
