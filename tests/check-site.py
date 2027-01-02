#!/usr/bin/env python3
"""PDF 툴 정적 검사 — 메타·SEO·보안 위생·FAQ 구조화 데이터 일치·로컬 번들 확인."""
import hashlib
import html
import json
import pathlib
import re
import sys
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[1]
DOMAIN = "https://pdftool.modudot.com/"
VENDOR_SHA256 = "0f9a5cad07941f0826586c94e089d89b918c46e5c17cf2d5a3c6f666e3bc694f"
VENDOR_PDFJS_SHA256 = "44ec6f011027ee77791386b66c14876a5fc29e20bf0433c07c6726fff7212b72"
VENDOR_PDFJS_WORKER_SHA256 = "bd88805178a26c729db8c0107a5b630cb900ec070f4d8c7529a3e45530afd41d"
VENDOR_QPDF_JS_SHA256 = "c0e8fe62e0c3385dd8cb5d6b613f74d87a4138a3a3343e2add45a067a14d0884"
VENDOR_QPDF_WASM_SHA256 = "69a17eecb26ef73e6b853487500802b18523c7b453382de0063bb2d387edb6bd"
LEAK_EMAIL_PART = "tgseyeeulb"[::-1]
errors = []
checks = 0


def check(cond, label):
    global checks
    checks += 1
    if cond:
        print("  ✓", label)
    else:
        errors.append(label)
        print("  ✗", label)


def js_code(src):
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    return re.sub(r"(?m)^\s*//.*$", "", src)


def norm(s):
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def extract_div(text, open_re):
    """open_re 로 찾은 <div ...> 부터 중첩 <div> 를 균형 있게 잘라낸다."""
    m = re.search(open_re, text)
    if not m:
        return ""
    i = m.start()
    depth = 0
    for tok in re.finditer(r"<div\b[^>]*>|</div>", text[i:]):
        depth += -1 if tok.group(0).startswith("</") else 1
        if depth == 0:
            return text[i:i + tok.end()]
    return ""


def main():
    print("== 파일 · 도메인 메타 ==")
    required = ["index.html", "invoice.html", "stamp.html", "scan-pdf.html", "checklist.html", "move-in-report.html",
                "compress.html", "protect.html", "pdf-to-image.html", "compress-core.js", "compress.js", "protect-core.js", "protect.js",
                "pdf-to-image-core.js", "pdf-to-image.js",
                "guide-vat.html", "about.html", "privacy.html", "terms.html", "404.html",
                "styles.css", "core.js", "app.js", "invoice-core.js", "invoice.js", "stamp-core.js", "stamp.js",
                "scan-core.js", "scan-pdf.js", "checklist-core.js", "checklist.js", "report-core.js", "move-in-report.js",
                "share.js", "favicon.svg", "CNAME", "robots.txt", "sitemap.xml", "ads.txt", "_config.yml",
                "vendor/pdf-lib.min.js", "vendor/pdf-lib.LICENSE.md", "vendor/pdf.min.mjs", "vendor/pdf.worker.min.mjs",
                "vendor/pdfjs.LICENSE.txt", "vendor/qpdf.js", "vendor/qpdf.wasm", "vendor/qpdf-wasm.LICENSE.txt", "vendor/README.md"]
    for f in required:
        check((ROOT / f).is_file(), f"{f} 존재")
    cfg = (ROOT / "_config.yml").read_text(encoding="utf-8") if (ROOT / "_config.yml").is_file() else ""
    check("exclude:" in cfg and "tests" in cfg and "README.md" in cfg, "_config.yml: tests·README.md 배포 산출물 제외")
    check(not (ROOT / ".nojekyll").exists(), ".nojekyll 없음(Jekyll exclude 적용)")
    check((ROOT / "CNAME").read_text(encoding="utf-8").strip() == "pdftool.modudot.com", "CNAME = pdftool.modudot.com")
    check((ROOT / "ads.txt").read_text(encoding="utf-8").strip() == "google.com, pub-3354868182171200, DIRECT, f08c47fec0942fa0", "ads.txt 정확히 일치")
    robots = (ROOT / "robots.txt").read_text(encoding="utf-8")
    check("User-agent: *" in robots and "Allow: /" in robots and "Sitemap: https://pdftool.modudot.com/sitemap.xml" in robots, "robots.txt 내용")
    st = ET.parse(ROOT / "sitemap.xml").getroot()
    ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    locs = [e.text.strip() for e in st.findall(".//s:loc", ns)]
    lastmods = [e.text.strip() for e in st.findall(".//s:lastmod", ns)]
    check(locs[0] == "https://pdftool.modudot.com/" and lastmods[0] == "2027-01-01", "sitemap 첫 URL·lastmod 2027-01-01")
    check(all(u.startswith(DOMAIN) for u in locs), "sitemap 모든 URL이 pdftool.modudot.com")
    check(len(locs) == 18, f"sitemap URL 18개 ({len(locs)})")
    check("https://pdftool.modudot.com/invoice.html" in locs, "sitemap에 invoice.html 포함")
    stamp_entry = [(u, m) for u, m in zip(locs, lastmods) if u == "https://pdftool.modudot.com/stamp.html"]
    check(len(stamp_entry) == 1 and stamp_entry[0][1] == "2027-01-01", "sitemap에 stamp.html (lastmod 2027-01-01) 포함")
    guide_entry = [(u, m) for u, m in zip(locs, lastmods) if u == "https://pdftool.modudot.com/guide-vat.html"]
    check(len(guide_entry) == 1 and guide_entry[0][1] == "2026-12-26", "sitemap에 guide-vat.html (lastmod 2026-12-26) 포함")
    for new_page in ["scan-pdf.html", "checklist.html", "move-in-report.html", "compress.html", "protect.html", "pdf-to-image.html"]:
        ent = [(u, m) for u, m in zip(locs, lastmods) if u == "https://pdftool.modudot.com/" + new_page]
        check(len(ent) == 1 and ent[0][1] == "2027-01-01", f"sitemap에 신규 {new_page} (lastmod 2027-01-01) 포함")
    check(all(lm in ("2026-12-26", "2026-12-28", "2026-12-31", "2027-01-01", "2027-01-02") for lm in lastmods), "sitemap lastmod는 2026-12-26·2026-12-28·2026-12-31·2027-01-01·2027-01-02만 사용")
    for new_page in ["organize.html", "watermark.html", "page-number.html", "pack.html"]:
        ent = [(u, m) for u, m in zip(locs, lastmods) if u == "https://pdftool.modudot.com/" + new_page]
        check(len(ent) == 1 and ent[0][1] == "2027-01-02", f"sitemap에 신규 {new_page} (lastmod 2027-01-02) 포함")
    pti_entry = [(u, m) for u, m in zip(locs, lastmods) if u == "https://pdftool.modudot.com/pdf-to-image.html"]
    check(len(pti_entry) == 1 and pti_entry[0][1] == "2027-01-01", "sitemap에 pdf-to-image.html (lastmod 2027-01-01) 포함")
    ps_entry = [(u, m) for u, m in zip(locs, lastmods) if u == "https://pdftool.modudot.com/guide-pdf-size.html"]
    check(len(ps_entry) == 1 and ps_entry[0][1] == "2027-01-01", "sitemap에 guide-pdf-size.html (lastmod 2027-01-01) 포함")

    print("== pdf-lib 로컬 번들 ==")
    vendor = (ROOT / "vendor/pdf-lib.min.js").read_bytes()
    digest = hashlib.sha256(vendor).hexdigest()
    check(digest == VENDOR_SHA256, f"vendor/pdf-lib.min.js SHA-256 = 공식 1.17.1 배포본 ({digest[:16]}…)")
    vtext = vendor.decode("utf-8", errors="ignore")
    check("PDFLib" in vtext and "PDFDocument" in vtext, "pdf-lib UMD 번들 내용 확인")
    for bad in ["eval(", "new Function", "XMLHttpRequest", "document.write"]:
        check(bad not in vtext, f"vendor pdf-lib에 {bad} 없음")
    lic = (ROOT / "vendor/pdf-lib.LICENSE.md").read_text(encoding="utf-8")
    check("MIT License" in lic and "Andrew Dillon" in lic, "vendor/pdf-lib.LICENSE.md MIT 라이선스 유지")
    check("1.17.1" in (ROOT / "vendor/README.md").read_text(encoding="utf-8"), "vendor/README.md 버전·출처 기록")

    print("== PDF.js · qpdf WASM 로컬 번들 ==")
    pdfjs_text = (ROOT / "vendor/pdf.min.mjs").read_bytes()
    pdfjs_worker = (ROOT / "vendor/pdf.worker.min.mjs").read_bytes()
    check(not (ROOT / "vendor/pdf.min.js").exists() and not (ROOT / "vendor/pdf.worker.min.js").exists(), "구 3.x 클래식 빌드(pdf.min.js·pdf.worker.min.js) 제거됨")
    check(hashlib.sha256(pdfjs_text).hexdigest() == VENDOR_PDFJS_SHA256, "vendor/pdf.min.mjs SHA-256 = pdfjs-dist 4.10.38 legacy 배포본")
    check(hashlib.sha256(pdfjs_worker).hexdigest() == VENDOR_PDFJS_WORKER_SHA256, "vendor/pdf.worker.min.mjs SHA-256 = pdfjs-dist 4.10.38 legacy 배포본")
    check(b"pdfjs" in pdfjs_text.lower() and b"WorkerMessageHandler" in pdfjs_worker, "PDF.js 번들 내용 확인")
    check(b'apiVersion:"4.10.38"' in pdfjs_text and b"4.10.38" in pdfjs_text and b"export{" in pdfjs_text, "PDF.js 4.10.38 ESM 번들·apiVersion 4.10.38 확인")
    pdflic = (ROOT / "vendor/pdfjs.LICENSE.txt").read_text(encoding="utf-8")
    check("Apache License" in pdflic and "Version 2.0" in pdflic, "vendor/pdfjs.LICENSE.txt Apache-2.0 유지")
    qjs = (ROOT / "vendor/qpdf.js").read_bytes()
    qwasm = (ROOT / "vendor/qpdf.wasm").read_bytes()
    check(hashlib.sha256(qjs).hexdigest() == VENDOR_QPDF_JS_SHA256, "vendor/qpdf.js SHA-256 = @neslinesli93/qpdf-wasm 0.3.1 배포본")
    check(hashlib.sha256(qwasm).hexdigest() == VENDOR_QPDF_WASM_SHA256, "vendor/qpdf.wasm SHA-256 = @neslinesli93/qpdf-wasm 0.3.1 배포본")
    check(qwasm[:4] == b"\x00asm", "vendor/qpdf.wasm WebAssembly 바이너리 매직")
    check(b"new Function" not in qjs, "vendor/qpdf.js에 new Function 없음")
    qlic = (ROOT / "vendor/qpdf-wasm.LICENSE.txt").read_text(encoding="utf-8")
    check("ISC License" in qlic, "vendor/qpdf-wasm.LICENSE.txt ISC 라이선스 유지")
    vreadme = (ROOT / "vendor/README.md").read_text(encoding="utf-8")
    check("4.10.38" in vreadme and "pdfjs-dist-4.10.38.tgz" in vreadme and "@neslinesli93/qpdf-wasm" in vreadme, "vendor/README.md PDF.js 4.10.38·qpdf 버전·출처 기록")

    index = (ROOT / "index.html").read_text(encoding="utf-8")
    print("== index.html 메타·SEO·보안 위생 ==")
    check('<html lang="ko">' in index and 'name="viewport"' in index, "한국어 문서 + viewport")
    check('<meta http-equiv="Content-Security-Policy"' in index, "CSP meta 태그 존재")
    m = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"', index)
    csp = m.group(1) if m else ""
    check("default-src 'self'" in csp and "object-src 'none'" in csp and "base-uri 'self'" in csp, "CSP: default-src self · object-src none · base-uri self")
    check("script-src 'self'" in csp and "pagead2.googlesyndication.com" in csp, "CSP script-src: 로컬 + AdSense만 허용")
    check("frame-ancestors" not in csp and "report-uri" not in csp, "CSP meta 제약 위반 지시어 없음")
    check(f'<link rel="canonical" href="{DOMAIN}">' in index, "canonical = https://pdftool.modudot.com/")
    for prop in ["og:type", "og:site_name", "og:title", "og:description", "og:url", "og:locale"]:
        check(f'property="{prop}"' in index, f"{prop} 메타 존재")
    check(f'property="og:url" content="{DOMAIN}"' in index, "og:url 일치")
    check('name="twitter:card"' in index, "twitter:card 메타")
    check("100% 기기 내부 처리 — 문서가 서버로 전송되지 않습니다" in index, "상단 기기 내부 처리 배지 문구")
    check(index.count(DOMAIN) >= 4, "도메인 메타 반영")
    check("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3354868182171200" in index, "AdSense 스크립트 포함")

    srcs = re.findall(r'<script[^>]+src="([^"]+)"', index)
    allowed = [s for s in srcs if s.startswith("https://pagead2.googlesyndication.com/") or s.startswith("./")]
    check(srcs == allowed, f"외부 스크립트는 AdSense뿐 ({srcs})")
    check("./vendor/pdf-lib.min.js?v=24" in srcs and "./core.js?v=24" in srcs and "./app.js?v=24" in srcs, "로컬 pdf-lib·core.js·app.js 로드 (?v=24)")
    check(srcs.index("./vendor/pdf-lib.min.js?v=24") < srcs.index("./core.js?v=24") < srcs.index("./app.js?v=24"), "스크립트 로드 순서 pdf-lib → core → app")
    check(not re.search(r'<link[^>]+rel="stylesheet"[^>]+href="https?://|href="https?://[^"]+"[^>]*rel="stylesheet"', index), "외부 CSS/CDN 링크 없음")
    check("cdn.jsdelivr.net" not in index and "unpkg.com" not in index and "cdnjs" not in index, "외부 CDN 주소 없음")
    check("integrity=" not in index, "CDN SRI 불필요(로컬 번들)")

    inv_html = (ROOT / "invoice.html").read_text(encoding="utf-8")
    print("== invoice.html 메타·SEO·보안 위생 ==")
    check('<html lang="ko">' in inv_html and 'name="viewport"' in inv_html, "invoice: 한국어 문서 + viewport")
    check('<meta http-equiv="Content-Security-Policy"' in inv_html, "invoice: CSP meta 태그 존재")
    m2 = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"', inv_html)
    icsp = m2.group(1) if m2 else ""
    check("default-src 'self'" in icsp and "object-src 'none'" in icsp and "base-uri 'self'" in icsp, "invoice: CSP 기본 지시어")
    check("script-src 'self'" in icsp and "pagead2.googlesyndication.com" in icsp, "invoice: CSP script-src 로컬 + AdSense")
    check(f'<link rel="canonical" href="{DOMAIN}invoice.html">' in inv_html, "invoice: canonical = https://pdftool.modudot.com/invoice.html")
    for prop in ["og:type", "og:site_name", "og:title", "og:description", "og:url", "og:locale"]:
        check(f'property="{prop}"' in inv_html, f"invoice: {prop} 메타 존재")
    check(f'property="og:url" content="{DOMAIN}invoice.html"' in inv_html, "invoice: og:url 일치")
    check('name="twitter:card"' in inv_html, "invoice: twitter:card 메타")
    check("100% 기기 내부 처리" in inv_html and "입력한 정보와 문서가 서버로 전송되지 않습니다" in inv_html, "invoice: 기기 내부 처리 배지 문구")
    check("contact@modudot.com" in inv_html and "contact@modudot.com" in index, "invoice·index 공개 이메일 contact@modudot.com")
    check("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3354868182171200" in inv_html, "invoice: AdSense 스크립트 포함")
    isrcs = re.findall(r'<script[^>]+src="([^"]+)"', inv_html)
    iallowed = [s for s in isrcs if s.startswith("https://pagead2.googlesyndication.com/") or s.startswith("./")]
    check(isrcs == iallowed, f"invoice: 외부 스크립트는 AdSense뿐 ({isrcs})")
    check([s for s in isrcs if s.startswith("./")] == ["./vendor/pdf-lib.min.js?v=24", "./invoice-core.js?v=24", "./invoice.js?v=24", "./pwa.js?v=24"], "invoice: 로컬 스크립트 로드 순서 (pdf-lib → invoice-core → invoice → pwa)")
    check(not re.search(r'<link[^>]+rel="stylesheet"[^>]+href="https?://', inv_html) and "cdn.jsdelivr.net" not in inv_html and "unpkg.com" not in inv_html and "cdnjs" not in inv_html, "invoice: 외부 CSS/CDN 링크 없음")
    check("fonts.googleapis.com" not in inv_html and "fonts.gstatic.com" not in inv_html, "invoice: Google Fonts CDN 미사용")
    check("견적서" in inv_html and "거래명세서" in inv_html and "일반 문서" in inv_html, "invoice: 문서 유형 3종 문구")
    for rid in ["doctype-quote", "doctype-statement", "doctype-general", "save-supplier", "stamp-input", "btn-sample", "btn-reset", "btn-download-pdf", "btn-download-png", "btn-print", "item-rows", "gen-rows", "preview-sheets"]:
        check(f'id="{rid}"' in inv_html, f"invoice: #{rid} 요소")
    save_cb = re.search(r'<input[^>]+type="checkbox"[^>]+id="save-supplier"[^>]*>', inv_html)
    check(save_cb is not None and "checked" not in save_cb.group(0), "invoice: 공급자 저장 체크박스 기본 꺼짐")
    check("이 브라우저에 공급자 정보 임시 저장" in inv_html and "저장 정보 삭제" in inv_html, "invoice: 공급자 정보 저장·삭제 문구")
    ild_scripts = re.findall(r'<script type="application/ld\+json">(.*?)</script>', inv_html, re.S)
    check(len(ild_scripts) == 1, "invoice: JSON-LD 스크립트 1개")
    ild = json.loads(ild_scripts[0])
    igraph = ild.get("@graph", [])
    itypes = [g.get("@type") for g in igraph]
    check("WebApplication" in itypes and "FAQPage" in itypes, "invoice: JSON-LD WebApplication·FAQPage")
    iapp_ld = next(g for g in igraph if g.get("@type") == "WebApplication")
    check(iapp_ld.get("url") == DOMAIN + "invoice.html", "invoice: WebApplication url 일치")
    ifaq_ld = next(g for g in igraph if g.get("@type") == "FAQPage")
    iqs = ifaq_ld["mainEntity"]
    check(len(iqs) >= 6, f"invoice: FAQPage 질문 {len(iqs)}개")
    ivisible_q = re.findall(r'<details class="faq-item">\s*<summary>(.*?)</summary>\s*<div class="faq-a"><p>(.*?)</p></div>', inv_html, re.S)
    check(len(ivisible_q) == len(iqs), f"invoice: 화면 FAQ 개수 == JSON-LD ({len(ivisible_q)}/{len(iqs)})")
    imatch = True
    for (vq, va), lq in zip(ivisible_q, iqs):
        if norm(vq) != lq["name"].strip() or norm(va) != lq["acceptedAnswer"]["text"].strip():
            imatch = False
            print("    불일치:", norm(vq)[:40], "|", lq["name"][:40])
    check(imatch, "invoice: 화면 FAQ 문구 == FAQPage JSON-LD 문구")
    _imore = inv_html.split('<details class="faq-more">', 1)
    _itop_seg = _imore[0].split('<div class="faq-list">', 1)[1] if len(_imore) == 2 else ""
    _imore_seg = _imore[1].split('</section>', 1)[0] if len(_imore) == 2 else ""
    check(len(_imore) == 2 and '<summary>질문 더 보기 (3)</summary>' in _imore_seg and
          _itop_seg.count('<details class="faq-item">') == 4 and _imore_seg.count('<details class="faq-item">') == 3,
          "invoice: FAQ 처음 4개 노출 + 더보기 3개 접힘 (DOM 유지 7개)")
    iguide = re.search(r'<section[^>]+id="guide".*?</section>', inv_html, re.S)
    ifaq = re.search(r'<section[^>]+id="faq".*?</section>', inv_html, re.S)
    icontent = norm((iguide.group(0) if iguide else "") + " " + (ifaq.group(0) if ifaq else ""))
    ikorean = len(re.sub(r"\s+", "", icontent))
    check(ikorean >= 1200, f"invoice: 가이드+FAQ 본문 분량 {ikorean}자 (≥1,200)")
    check('href="./invoice.html"' in index and 'href="./index.html"' in inv_html, "index ↔ invoice 상호 링크")
    check("PDF 정리·합치기" in index and "문서·견적서 PDF 생성" in index and "PDF 정리·합치기" in inv_html and "문서·견적서 PDF 생성" in inv_html, "index ↔ invoice 상단 전환 탭 라벨")
    check('href="./stamp.html"' in index, "index → stamp.html 내부 링크")
    check('href="./stamp.html"' in inv_html, "invoice → stamp.html 내부 링크")
    check('href="./invoice.html"' in inv_html and '도장이 없으신가요? 무료 투명 도장 만들기' in inv_html, "invoice 도장 칸 아래 무료 도장 만들기 링크")
    for _n, _t in [("index", index), ("invoice", inv_html), ("stamp", stamp_html := (ROOT / "stamp.html").read_text(encoding="utf-8")),
                   ("scan-pdf", (ROOT / "scan-pdf.html").read_text(encoding="utf-8")),
                   ("checklist", (ROOT / "checklist.html").read_text(encoding="utf-8")),
                   ("move-in-report", (ROOT / "move-in-report.html").read_text(encoding="utf-8")),
                   ("compress", (ROOT / "compress.html").read_text(encoding="utf-8")),
                   ("pdf-to-image", (ROOT / "pdf-to-image.html").read_text(encoding="utf-8")),
                   ("protect", (ROOT / "protect.html").read_text(encoding="utf-8"))]:
        _tabs = re.findall(r'<a class="page-switch-tab"[^>]*href="([^"]+)"', _t)
        check(_tabs == ["./index.html", "./organize.html", "./watermark.html", "./page-number.html", "./pack.html", "./invoice.html", "./stamp.html", "./scan-pdf.html", "./checklist.html", "./move-in-report.html", "./compress.html", "./pdf-to-image.html", "./protect.html"], f"{_n}: 상단 페이지 전환 탭 13개 순서 {_tabs}")
        check("PDF 페이지 정리" in _t and "PDF 워터마크" in _t and "PDF 페이지 번호" in _t and "제출 서류 원스톱 패키징" in _t and "전자도장·직인 생성" in _t and "관공서·은행 제출용 스캔 PDF" in _t and "대출·전세·증여·퇴사 서류 체크리스트" in _t and "이사·전세 입주 하자 기록지 PDF" in _t and "PDF 압축" in _t and "PDF → JPG·PNG 변환" in _t and "PDF 비밀번호 걸기·풀기" in _t, f"{_n}: 상단 페이지 전환 탭 라벨 9종")
        check(_t.count('class="page-switch-tab"') == 13 and _t.count('page-switch-tab" href') + _t.count('page-switch-tab" aria-current="page" href') >= 13, f"{_n}: 페이지 전환 탭 13개")
        _cur = re.search(r'<a class="page-switch-tab" href="([^"]+)" aria-current="page">', _t)
        check(_cur is not None, f"{_n}: 현재 페이지 탭 aria-current 표시")
    check("@media print" in (ROOT / "styles.css").read_text(encoding="utf-8"), "styles.css: 인쇄용 @media print 규칙")

    print("== stamp.html 메타·SEO·보안 위생 ==")
    stamp_html = (ROOT / "stamp.html").read_text(encoding="utf-8")
    check('<html lang="ko">' in stamp_html and 'name="viewport"' in stamp_html, "stamp: 한국어 문서 + viewport")
    check('<meta http-equiv="Content-Security-Policy"' in stamp_html, "stamp: CSP meta 태그 존재")
    ms = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"', stamp_html)
    scsp = ms.group(1) if ms else ""
    check("default-src 'self'" in scsp and "object-src 'none'" in scsp and "base-uri 'self'" in scsp, "stamp: CSP 기본 지시어")
    check("script-src 'self'" in scsp and "pagead2.googlesyndication.com" in scsp, "stamp: CSP script-src 로컬 + AdSense")
    check("adtrafficquality.google" in scsp and "adtraquality" not in scsp, "stamp: CSP frame-src AdSense 지시어 정상")
    check("frame-ancestors" not in scsp and "report-uri" not in scsp, "stamp: CSP meta 제약 위반 지시어 없음")
    check(f'<link rel="canonical" href="{DOMAIN}stamp.html">' in stamp_html, "stamp: canonical = https://pdftool.modudot.com/stamp.html")
    for prop in ["og:type", "og:site_name", "og:title", "og:description", "og:url", "og:locale"]:
        check(f'property="{prop}"' in stamp_html, f"stamp: {prop} 메타 존재")
    check(f'property="og:url" content="{DOMAIN}stamp.html"' in stamp_html, "stamp: og:url 일치")
    check('name="twitter:card"' in stamp_html, "stamp: twitter:card 메타")
    check("100% 기기 내부 처리" in stamp_html and "입력한 이름과 도장 이미지가 서버로 전송되지 않습니다" in stamp_html, "stamp: 기기 내부 처리 배지 문구")
    check("contact@modudot.com" in stamp_html, "stamp: 공개 이메일 contact@modudot.com")
    check("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3354868182171200" in stamp_html, "stamp: AdSense 스크립트 포함")
    ssrcs = re.findall(r'<script[^>]+src="([^"]+)"', stamp_html)
    sallowed = [s for s in ssrcs if s.startswith("https://pagead2.googlesyndication.com/") or s.startswith("./")]
    check(ssrcs == sallowed, f"stamp: 외부 스크립트는 AdSense뿐 ({ssrcs})")
    check([s for s in ssrcs if s.startswith("./")] == ["./stamp-core.js?v=24", "./stamp.js?v=24", "./pwa.js?v=24"], "stamp: 로컬 스크립트 로드 순서 (stamp-core → stamp → pwa)")
    check(not re.search(r'<link[^>]+rel="stylesheet"[^>]+href="https?://', stamp_html) and "cdn.jsdelivr.net" not in stamp_html and "unpkg.com" not in stamp_html and "cdnjs" not in stamp_html, "stamp: 외부 CSS/CDN 링크 없음")
    check("fonts.googleapis.com" not in stamp_html and "fonts.gstatic.com" not in stamp_html, "stamp: Google Fonts CDN 미사용")
    for phrase in ["원형", "타원형", "사각 직인", "인(印)", "의 인(之印)", "#c81e1e", "#d9381e", "#1d4ed8", "#111827", "빈티지", "512px", "1024px", "투명 PNG", "흰 배경 PNG", "견적서·거래명세서에 바로 쓰기", "stamp-"]:
        check(phrase in stamp_html or phrase in (ROOT / "stamp-core.js").read_text(encoding="utf-8"), f"stamp: 기능 문구 '{phrase}' 포함")
    for rid in ["stamp-name-input", "stamp-name-hint", "shape-circle", "shape-ellipse", "shape-square", "suffix-none", "suffix-in", "suffix-jiin", "color-red", "color-vermilion", "color-blue", "color-black", "stamp-color-custom", "stamp-border", "stamp-border-value", "stamp-vintage", "res-512", "res-1024", "stamp-canvas", "stamp-res-label", "btn-download-transparent", "btn-download-white", "btn-use-invoice", "btn-reset", "stamp-status"]:
        check(f'id="{rid}"' in stamp_html, f"stamp: #{rid} 요소")
    check("법적 인감증명서가 필요한 서류에는 효력이 다릅니다" in stamp_html, "stamp: 법적 효력 안내 문구 포함")
    sdesc = re.search(r'<meta name="description" content="([^"]+)"', stamp_html)
    check(sdesc is not None and 50 <= len(sdesc.group(1)) <= 155, f"stamp: meta description {len(sdesc.group(1)) if sdesc else 0}자 (50~155자)")
    check("./invoice.html#tool" in (ROOT / "stamp.js").read_text(encoding="utf-8") and "window.location.href" in (ROOT / "stamp.js").read_text(encoding="utf-8"), "stamp.js: 견적서 페이지 이동 경로 invoice.html#tool")
    check('href="./invoice.html"' in stamp_html and 'href="./index.html"' in stamp_html and 'href="./stamp.html" aria-current="page"' in stamp_html, "stamp: 페이지 전환 탭 3개 · 현재 페이지 표시")
    sld_scripts = re.findall(r'<script type="application/ld\+json">(.*?)</script>', stamp_html, re.S)
    check(len(sld_scripts) == 1, "stamp: JSON-LD 스크립트 1개")
    sld = json.loads(sld_scripts[0])
    sgraph = sld.get("@graph", [])
    stypes = [g.get("@type") for g in sgraph]
    check("WebApplication" in stypes and "FAQPage" in stypes, "stamp: JSON-LD WebApplication·FAQPage")
    sapp_ld = next(g for g in sgraph if g.get("@type") == "WebApplication")
    check(sapp_ld.get("url") == DOMAIN + "stamp.html", "stamp: WebApplication url 일치")
    sfaq_ld = next(g for g in sgraph if g.get("@type") == "FAQPage")
    sqs = sfaq_ld["mainEntity"]
    check(len(sqs) == 4, f"stamp: FAQPage 질문 {len(sqs)}개 (4)")
    svisible_q = re.findall(r'<details class="faq-item">\s*<summary>(.*?)</summary>\s*<div class="faq-a"><p>(.*?)</p></div>', stamp_html, re.S)
    check(len(svisible_q) == len(sqs), f"stamp: 화면 FAQ 개수 == JSON-LD ({len(svisible_q)}/{len(sqs)})")
    smatch = True
    for (vq, va), lq in zip(svisible_q, sqs):
        if norm(vq) != lq["name"].strip() or norm(va) != lq["acceptedAnswer"]["text"].strip():
            smatch = False
            print("    불일치:", norm(vq)[:40], "|", lq["name"][:40])
    check(smatch, "stamp: 화면 FAQ 문구 == FAQPage JSON-LD 문구")
    sguide = re.search(r'<section[^>]+id="guide".*?</section>', stamp_html, re.S)
    sfaq = re.search(r'<section[^>]+id="faq".*?</section>', stamp_html, re.S)
    scontent = norm((sguide.group(0) if sguide else "") + " " + (sfaq.group(0) if sfaq else ""))
    skorean = len(re.sub(r"\s+", "", scontent))
    check(skorean >= 1200, f"stamp: 실전 사용법+FAQ 본문 분량 {skorean}자 (≥1,200)")


    print("== 신규 도구 6종 페이지 공통 메타·SEO·보안 위생 ==")
    new_pages = [
        ("scan-pdf.html", "사진이 서버로 전송되지 않습니다", "2026-12-28"),
        ("checklist.html", "체크·메모가 서버로 전송되지 않습니다", "2026-12-28"),
        ("move-in-report.html", "입력 내용과 사진이 서버로 전송되지 않습니다", "2026-12-28"),
        ("compress.html", "PDF가 서버로 전송되지 않습니다", "2026-12-31"),
        ("protect.html", "PDF와 비밀번호가 서버로 전송되지 않습니다", "2026-12-31"),
        ("pdf-to-image.html", "PDF가 서버로 전송되지 않습니다", "2027-01-01"),
        ("organize.html", "PDF가 서버로 전송되지 않습니다", "2027-01-02"),
        ("watermark.html", "PDF가 서버로 전송되지 않습니다", "2027-01-02"),
        ("page-number.html", "PDF가 서버로 전송되지 않습니다", "2027-01-02"),
        ("pack.html", "PDF와 사진이 서버로 전송되지 않습니다", "2027-01-02"),
    ]
    for name, expect_badge, base_date in new_pages:
        page_html = (ROOT / name).read_text(encoding="utf-8")
        check('<html lang="ko">' in page_html and 'name="viewport"' in page_html, f"{name}: 한국어 문서 + viewport")
        check('<meta http-equiv="Content-Security-Policy"' in page_html, f"{name}: CSP meta 태그 존재")
        m = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"', page_html)
        csp = m.group(1) if m else ""
        check("default-src 'self'" in csp and "object-src 'none'" in csp and "base-uri 'self'" in csp, f"{name}: CSP 기본 지시어")
        check("script-src 'self'" in csp and "pagead2.googlesyndication.com" in csp, f"{name}: CSP script-src 로컬 + AdSense")
        check("adtrafficquality.google" in csp and "frame-ancestors" not in csp and "report-uri" not in csp, f"{name}: CSP 지시어 정상")
        desc = re.search(r'<meta name="description" content="([^"]+)"', page_html)
        check(desc is not None and 50 <= len(desc.group(1)) <= 155, f"{name}: meta description {len(desc.group(1)) if desc else 0}자 (50~155자)")
        check(f'<link rel="canonical" href="{DOMAIN}{name}">' in page_html, f"{name}: canonical = {DOMAIN}{name}")
        for prop in ["og:type", "og:site_name", "og:title", "og:description", "og:url", "og:locale"]:
            check(f'property="{prop}"' in page_html, f"{name}: {prop} 메타 존재")
        check(f'property="og:url" content="{DOMAIN}{name}"' in page_html, f"{name}: og:url 일치")
        check('name="twitter:card"' in page_html, f"{name}: twitter:card 메타")
        check("100% 기기 내부 처리" in page_html and expect_badge in page_html, f"{name}: 기기 내부 처리 배지 문구")
        check("contact@modudot.com" in page_html, f"{name}: 공개 이메일 contact@modudot.com")
        check(f"기준일 {base_date}" in page_html, f"{name}: 기준일 {base_date} 표기")
        fb = re.search(r'<div class="wrap footer-bottom">(.*?)</div>', page_html, re.S)
        check(fb is not None and f"기준일 {base_date}" in fb.group(1), f"{name}: 하단 푸터에 기준일 {base_date}")
        check("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3354868182171200" in page_html, f"{name}: AdSense 스크립트 포함")
        srcs = re.findall(r'<script[^>]+src="([^"]+)"', page_html)
        allowed = [s for s in srcs if s.startswith("https://pagead2.googlesyndication.com/") or s.startswith("./")]
        check(srcs == allowed, f"{name}: 외부 스크립트는 AdSense뿐 ({srcs})")
        check(srcs and srcs[-1] == "./pwa.js?v=24", f"{name}: pwa.js?v=24 마지막 로드")
        check(not re.search(r'<link[^>]+rel="stylesheet"[^>]+href="https?://', page_html) and "cdn.jsdelivr.net" not in page_html and "unpkg.com" not in page_html and "cdnjs" not in page_html, f"{name}: 외부 CSS/CDN 링크 없음")
        check("fonts.googleapis.com" not in page_html and "fonts.gstatic.com" not in page_html, f"{name}: Google Fonts CDN 미사용")
        check(LEAK_EMAIL_PART not in page_html.lower() and "미니게임" not in page_html, f"{name}: 개인 이메일 문자열·미니게임 문구 0건")
        blanks = re.findall(r'<a\b[^>]*target="_blank"[^>]*>', page_html)
        check(all('rel="noopener noreferrer"' in mm for mm in blanks), f"{name}: _blank 링크 {len(blanks)}개 모두 rel=noopener noreferrer")
        check('href="https://modudot.com/"' in page_html and 'href="./privacy.html"' in page_html and 'href="./terms.html"' in page_html, f"{name}: 푸터 정책 링크")
        check('href="https://pdftool.modudot.com/" aria-current="page"' in page_html, f"{name}: 모두닷 서비스 메뉴 현재 서비스 표시")
        ld_scripts = re.findall(r'<script type="application/ld\+json">(.*?)</script>', page_html, re.S)
        check(len(ld_scripts) == 1, f"{name}: JSON-LD 스크립트 1개")
        ld = json.loads(ld_scripts[0])
        graph = ld.get("@graph", [])
        types = [g.get("@type") for g in graph]
        check("WebApplication" in types and "BreadcrumbList" in types and "FAQPage" in types, f"{name}: JSON-LD WebApplication·BreadcrumbList·FAQPage")
        app_ld = next(g for g in graph if g.get("@type") == "WebApplication")
        check(app_ld.get("url") == DOMAIN + name, f"{name}: WebApplication url 일치")
        bc = next(g for g in graph if g.get("@type") == "BreadcrumbList")
        items = bc.get("itemListElement", [])
        check(len(items) == 3 and items[0]["position"] == 1 and items[-1]["item"] == DOMAIN + name, f"{name}: BreadcrumbList 3단계 · 마지막 = 현재 URL")
        faq = next(g for g in graph if g.get("@type") == "FAQPage")
        qs = faq["mainEntity"]
        check(len(qs) >= 4, f"{name}: FAQPage 질문 {len(qs)}개 (≥4)")
        visible = re.findall(r'<details class="faq-item">\s*<summary>(.*?)</summary>\s*<div class="faq-a"><p>(.*?)</p></div>', page_html, re.S)
        check(len(visible) == len(qs), f"{name}: 화면 FAQ 개수 == JSON-LD ({len(visible)}/{len(qs)})")
        ok = True
        for (vq, va), lq in zip(visible, qs):
            if norm(vq) != lq["name"].strip() or norm(va) != lq["acceptedAnswer"]["text"].strip():
                ok = False
                print("    불일치:", norm(vq)[:40], "|", lq["name"][:40])
        check(ok, f"{name}: 화면 FAQ 문구 == FAQPage JSON-LD 문구")
        gsec = re.search(r'<section[^>]+id="guide".*?</section>', page_html, re.S)
        fsec = re.search(r'<section[^>]+id="faq".*?</section>', page_html, re.S)
        content = norm((gsec.group(0) if gsec else "") + " " + (fsec.group(0) if fsec else ""))
        korean = len(re.sub(r"\s+", "", content))
        check(korean >= 1200, f"{name}: 가이드+FAQ 본문 분량 {korean}자 (≥1,200)")

    print("== scan-pdf.html — 관공서·은행 제출용 스캔 PDF ==")
    scan_html = (ROOT / "scan-pdf.html").read_text(encoding="utf-8")
    scan_js = (ROOT / "scan-pdf.js").read_text(encoding="utf-8")
    scan_core = (ROOT / "scan-core.js").read_text(encoding="utf-8")
    scan_core_code = js_code(scan_core)
    scan_js_code = js_code(scan_js)
    check([s for s in re.findall(r'<script[^>]+src="([^"]+)"', scan_html) if s.startswith("./")] == ["./vendor/pdf-lib.min.js?v=24", "./scan-core.js?v=24", "./scan-pdf.js?v=24", "./pwa.js?v=24"], "scan: 로컬 스크립트 순서 (pdf-lib → scan-core → scan-pdf → pwa)")
    for rid in ["scan-dropzone", "scan-pick", "scan-input", "scan-alert", "scan-list", "scan-summary", "scan-empty", "scan-clear",
                "scan-run", "scan-progress", "scan-result", "scan-result-title", "scan-result-text",
                "scan-mode-original", "scan-mode-bw", "scan-mode-color", "scan-limit-none", "scan-limit-2", "scan-limit-5", "scan-limit-10", "scan-mode-hint"]:
        check(f'id="{rid}"' in scan_html, f"scan: #{rid} 요소")
    for phrase in ["흑백 스캔풍", "선명한 컬러", "원본", "제한 없음", "2MB 이하", "5MB 이하", "10MB 이하", "EXIF", "A4", "JPG", "PNG", "WebP", "제한 2MB 통과"]:
        check(phrase in scan_html, f"scan: 기능 문구 '{phrase}' 포함")
    check("스캔할 서류 사진을 여기로 끌어다 놓거나" in scan_html and 'accept=".jpg,.jpeg,.jfif,.png,.webp,image/jpeg,image/png,image/webp"' in scan_html, "scan: 이미지 여러 장 드롭존·accept")
    for fn in ["applyScanFilter", "fitDimensions", "buildLadder", "checkSizeText", "computePagePlacement", "buildScanFilename", "readJpegOrientation", "rotateDimensions", "estimatePdfBytes"]:
        check(fn in scan_core, f"scan-core.js: {fn} 함수")
    check("LADDER" in scan_core and "maxSide: 640" in scan_core and "quality: 0.58" in scan_core, "scan-core.js: 품질·해상도 하향 단계 (2200→640px · 0.88→0.58)")
    check("MAX_FILES: MAX_FILES" in scan_core and "MAX_FILES = 50" in scan_core and "MODES: MODES" in scan_core, "scan-core.js: 모드 3종·최대 50장 상수")
    check("lo: lo" in scan_core and "0.02" in scan_core and "0.98" in scan_core and "Math.pow(v, 0.82)" in scan_core, "scan-core.js: 흑백 스캔풍 밝기 2%·98% 대비 보정")
    check("SAT = 1.16" in scan_core and "0.9" in scan_core, "scan-core.js: 선명한 컬러 채널 스트레치·채도 1.16")
    check("PDFDocument" in scan_js and "embedJpg" in scan_js and "drawImage" in scan_js and "pageWidth" in scan_js, "scan-pdf.js: 로컬 pdf-lib으로 A4 PDF 조립")
    check("createImageBitmap" in scan_js and "imageOrientation: 'from-image'" in scan_js, "scan-pdf.js: EXIF 방향 자동 보정(createImageBitmap from-image)")
    check("toBlob(canvas, 'image/jpeg'" in scan_js or ("toBlob" in scan_js and "'image/jpeg'" in scan_js), "scan-pdf.js: JPEG 변환(toBlob image/jpeg)")
    check("draggable" in scan_js and "dragstart" in scan_js and "drop" in scan_js and "rotateItem" in scan_js, "scan-pdf.js: 드래그 순서 변경·90° 회전")
    check("checkSizeText" in scan_js and "dataset.scanPass" in scan_js and "dataset.scanStatus" in scan_js, "scan-pdf.js: 용량 판정·상태 데이터 속성")
    check("innerHTML" not in scan_js and "innerHTML" not in scan_core and "outerHTML" not in scan_js, "scan: innerHTML 미사용")
    check("실제 제출 전 해당 기관·은행의 파일 형식·용량 기준을 반드시 확인하세요." in scan_html and 'class="stamp-legal" role="note"' in scan_html,
          "scan: 제출 전 기관·은행 형식·용량 확인 면책 문구")
    check("eval(" not in scan_js_code and "new Function" not in scan_js_code and "eval(" not in scan_core_code, "scan: eval/new Function 없음")
    check("fetch(" not in scan_js_code and "XMLHttpRequest" not in scan_js_code and "sendBeacon" not in scan_js_code and "FormData" not in scan_js_code, "scan-pdf.js: 파일 전송 API 없음")
    check("localStorage" not in scan_js_code and "sessionStorage" not in scan_js_code, "scan-pdf.js: 브라우저 저장소 미사용")
    check("fetch(" not in scan_core_code and "XMLHttpRequest" not in scan_core_code and "localStorage" not in scan_core_code and "document." not in scan_core_code and "window." not in scan_core_code, "scan-core.js: 순수 함수(네트워크·저장소·DOM 없음)")

    print("== checklist.html — 대출·전세·증여·퇴사 서류 체크리스트 ==")
    cl_html = (ROOT / "checklist.html").read_text(encoding="utf-8")
    cl_js = (ROOT / "checklist.js").read_text(encoding="utf-8")
    cl_core = (ROOT / "checklist-core.js").read_text(encoding="utf-8")
    cl_core_code = js_code(cl_core)
    cl_js_code = js_code(cl_js)
    check([s for s in re.findall(r'<script[^>]+src="([^"]+)"', cl_html) if s.startswith("./")] == ["./vendor/pdf-lib.min.js?v=24", "./checklist-core.js?v=24", "./checklist.js?v=24", "./pwa.js?v=24"], "checklist: 로컬 스크립트 순서 (pdf-lib → checklist-core → checklist → pwa)")
    for rid in ["checklist-tabs", "checklist-panel-col", "checklist-preview-pages", "checklist-progress-chip", "checklist-pdf", "checklist-reset", "checklist-status"]:
        check(f'id="{rid}"' in cl_html, f"checklist: #{rid} 요소")
    for phrase in ["전세대출", "주택담보대출", "증여세 신고", "퇴사·실업급여", "프리랜서 3.3% 환급", "은행·지점·개인 상황에 따라 추가 서류가 필요할 수 있습니다.", "체크리스트 PDF로 저장", "기준일 2026-12-28", "정부24", "홈택스", "고용24", "국민건강보험", "인터넷등기소"]:
        check(phrase in cl_html, f"checklist: 문구 '{phrase}' 포함")
    for cal in ["jeonse", "dsr", "gift-tax", "unemployment", "freelance-tax"]:
        check(f'href="https://calculator.modudot.com/{cal}.html" target="_blank" rel="noopener noreferrer"' in cl_html, f"checklist: 관련 계산기 역링크 {cal}.html")
    for cid, cname in [("jeonse", "전세대출"), ("mortgage", "주택담보대출"), ("gift", "증여세 신고"), ("leave", "퇴사·실업급여"), ("freelance", "프리랜서 3.3% 환급")]:
        check(f"id: '{cid}'," in cl_core and f"name: '{cname}'" in cl_core, f"checklist-core: 카테고리 {cid} = {cname}")
    item_ids = re.findall(r"\{ id: '((?:jeonse|mortgage|gift|leave|freelance)-\d+)', title:", cl_core)
    check(len(item_ids) == 51 and len(set(item_ids)) == 51, f"checklist-core: 항목 51개·ID 중복 없음 ({len(item_ids)}/{len(set(item_ids))})")
    for prefix, minimum in [("jeonse", 10), ("mortgage", 10), ("gift", 8), ("leave", 9), ("freelance", 9)]:
        n = len([i for i in item_ids if i.startswith(prefix + "-")])
        check(n >= minimum, f"checklist-core: {prefix} 항목 {n}개 (≥{minimum})")
    check(cl_core.count("tip: '") == len(item_ids), f"checklist-core: 항목 {len(item_ids)}개 모두 준비 팁 1줄 보유")
    check(cl_core.count("issuer: '") == len(item_ids), f"checklist-core: 항목 {len(item_ids)}개 모두 발급처 지정")
    OFFICIAL_URLS = {
        "https://www.gov.kr/", "https://www.hometax.go.kr/", "https://www.nts.go.kr/", "https://www.work24.go.kr/",
        "https://www.nhis.or.kr/", "https://www.iros.go.kr/", "https://www.hf.go.kr/", "https://www.nps.or.kr/",
        "https://www.4insure.or.kr/", "https://efamily.scourt.go.kr/", "https://www.fss.or.kr/",
    }
    all_urls = set(re.findall(r"url: '([^']+)'", cl_core))
    calc_urls = {u for u in all_urls if "calculator.modudot.com" in u}
    official = all_urls - calc_urls
    check(official == OFFICIAL_URLS, f"checklist-core: 발급처 공식 URL {len(official)}개가 200 확인 목록과 정확히 일치")
    check(calc_urls == {"https://calculator.modudot.com/" + p for p in ["jeonse.html", "dsr.html", "gift-tax.html", "unemployment.html", "freelance-tax.html"]}, "checklist-core: 계산기 역링크 5개 정확")
    check("BASE_DATE = '2026-12-28'" in cl_core and "은행·지점·개인 상황에 따라 추가 서류가 필요할 수 있습니다." in cl_core, "checklist-core: 기준일 2026-12-28 · 면책 문구")
    check("STORAGE_KEY = 'modudot.checklist.v1'" in cl_core and "localStorage" not in cl_core_code, "checklist-core: 저장 키 정의만 · 코어는 저장소 미사용")
    for fn in ["sanitizeState", "toggleItem", "setMemo", "setActive", "resetCategory", "progressInfo", "buildChecklistFilename", "buildPdfModel"]:
        check(fn in cl_core, f"checklist-core.js: {fn} 함수")
    check("window.localStorage.getItem(C.STORAGE_KEY)" in cl_js and "window.localStorage.setItem(C.STORAGE_KEY" in cl_js, "checklist.js: localStorage 자동 저장·복원")
    check(cl_js_code.count("localStorage") == 2 and "sessionStorage" not in cl_js_code, "checklist.js: localStorage 읽기·쓰기 2곳만 사용")
    check("createElement" in cl_js and "textContent" in cl_js and "innerHTML" not in cl_js, "checklist.js: createElement + textContent 사용")
    check("eval(" not in cl_js_code and "new Function" not in cl_js_code, "checklist.js: eval/new Function 없음")
    check("fetch(" not in cl_js_code and "XMLHttpRequest" not in cl_js_code and "sendBeacon" not in cl_js_code and "FormData" not in cl_js_code, "checklist.js: 파일 전송 API 없음")
    check("fetch(" not in cl_core_code and "XMLHttpRequest" not in cl_core_code and "document." not in cl_core_code and "window." not in cl_core_code, "checklist-core.js: 순수 함수(네트워크·DOM 없음)")
    check("embedPng" in cl_js and "PDFDocument.create" in cl_js and "toDataURL" in cl_js, "checklist.js: Canvas → PNG → 로컬 pdf-lib A4 PDF")
    check("PDF_SCALE = 2" in cl_js and "595.28" in cl_js and "841.89" in cl_js and "1123" in cl_js, "checklist.js: A4 794×1123 · 2배 해상도 상수")

    print("== move-in-report.html — 이사·전세 입주 하자 기록지 PDF ==")
    mr_html = (ROOT / "move-in-report.html").read_text(encoding="utf-8")
    mr_js = (ROOT / "move-in-report.js").read_text(encoding="utf-8")
    mr_core = (ROOT / "report-core.js").read_text(encoding="utf-8")
    mr_core_code = js_code(mr_core)
    mr_js_code = js_code(mr_js)
    check([s for s in re.findall(r'<script[^>]+src="([^"]+)"', mr_html) if s.startswith("./")] == ["./vendor/pdf-lib.min.js?v=24", "./report-core.js?v=24", "./move-in-report.js?v=24", "./pwa.js?v=24"], "movein: 로컬 스크립트 순서 (pdf-lib → report-core → move-in-report → pwa)")
    for rid in ["report-address", "report-date", "report-author", "recipient-landlord", "recipient-agent", "recipient-both",
                "defect-list", "report-empty", "add-defect", "report-alert", "report-pdf", "report-reset", "report-status", "report-preview", "report-summary-chip"]:
        check(f'id="{rid}"' in mr_html, f"movein: #{rid} 요소")
    for phrase in ["주소 · 호수", "점검일", "작성자", "수신자", "집주인", "중개사", "집주인·중개사", "사진 추가", "입주 하자 기록지 PDF 저장", "기준일 2026-12-28", "1200px", "0.82", "최대 2장", "법적 효력"]:
        check(phrase in mr_html, f"movein: 문구 '{phrase}' 포함")
    for sp in ["현관·거실", "주방", "안방·침실", "욕실", "베란다·창호", "기타"]:
        check(f"label: '{sp}'" in mr_core, f"report-core: 공간 '{sp}'")
    check("MAX_PHOTOS = 2" in mr_core and "MAX_DEFECTS = 30" in mr_core, "report-core: 사진 최대 2장 · 항목 최대 30개")
    check("id: 'landlord', label: '집주인'" in mr_core and "id: 'agent', label: '중개사'" in mr_core and "id: 'both', label: '집주인·중개사'" in mr_core, "report-core: 수신자 3종(집주인·중개사·둘 다)")
    for fn in ["validateInfo", "sanitizeDefects", "fitInto", "buildReportFilename", "buildReportModel", "summarize"]:
        check(fn in mr_core, f"report-core.js: {fn} 함수")
    check("CONFIRM_TEXT" in mr_core and "확인하였으며" in mr_core and "DISCLAIMER" in mr_core, "report-core: 확인 문구·면책 문구")
    check("fetch(" not in mr_core_code and "XMLHttpRequest" not in mr_core_code and "localStorage" not in mr_core_code and "document." not in mr_core_code and "window." not in mr_core_code, "report-core.js: 순수 함수(네트워크·저장소·DOM 없음)")
    check("createElement" in mr_js and "textContent" in mr_js and "innerHTML" not in mr_js, "move-in-report.js: createElement + textContent 사용")
    check("eval(" not in mr_js_code and "new Function" not in mr_js_code, "move-in-report.js: eval/new Function 없음")
    check("fetch(" not in mr_js_code and "XMLHttpRequest" not in mr_js_code and "sendBeacon" not in mr_js_code and "FormData" not in mr_js_code, "move-in-report.js: 파일 전송 API 없음")
    check("localStorage" not in mr_js_code and "sessionStorage" not in mr_js_code, "move-in-report.js: 브라우저 저장소 미사용(메모리 처리)")
    check("toDataURL('image/jpeg', 0.82)" in mr_js and "maxSide = 1200" in mr_js and "imageOrientation: 'from-image'" in mr_js, "move-in-report.js: Canvas 1200px·JPEG 0.82 압축·EXIF 방향")
    check("embedPng" in mr_js and "PDFDocument.create" in mr_js and "drawImage" in mr_js, "move-in-report.js: 로컬 pdf-lib A4 PDF·사진 그리기")
    check("PDF_SCALE = 2" in mr_js and "595.28" in mr_js and "841.89" in mr_js and "1123" in mr_js, "move-in-report.js: A4 794×1123 · 2배 해상도 상수")
    check("확인 및 서명" in mr_js and "임차인(작성자)" in mr_core and "임대인" in mr_core and "중개인" in mr_core, "movein: 확인 문구·서명 칸 3종")

    print("== compress.html — PDF 압축 ==")
    cmp_html = (ROOT / "compress.html").read_text(encoding="utf-8")
    cmp_core = (ROOT / "compress-core.js").read_text(encoding="utf-8")
    cmp_js = (ROOT / "compress.js").read_text(encoding="utf-8")
    cmp_js_code = js_code(cmp_js)
    check([s for s in re.findall(r'<script[^>]+src="([^"]+)"', cmp_html) if s.startswith("./")] ==
          ["./vendor/pdf-lib.min.js?v=24", "./compress-core.js?v=24", "./compress.js?v=24", "./pwa.js?v=24"],
          "compress: 로컬 스크립트 순서 (pdf-lib → compress-core → compress → pwa, PDF.js 4.x는 compress.js가 동적 import)")
    for rid in ["compress-dropzone", "compress-pick", "compress-input", "compress-alert", "compress-empty", "compress-file",
                "compress-file-name", "compress-file-meta", "compress-thumb", "compress-clear", "compress-preset-high",
                "compress-preset-balanced", "compress-preset-small", "compress-preset-hint", "compress-run", "compress-progress",
                "compress-result", "compress-result-title", "compress-result-text", "compress-download-again"]:
        check(f'id="{rid}"' in cmp_html, f"compress: #{rid} 요소")
    for phrase in ["가볍게 · 고화질", "보통 · 권장", "최소 용량 · 문서 확인용", "1600px", "1200px", "900px", "0.82", "0.72", "0.55",
                   "절감률", "글자만 있는 PDF", "JPEG", "PDF.js", "100MB", "50페이지"]:
        check(phrase in cmp_html, f"compress: 기능 문구 '{phrase}' 포함")
    check('accept=".pdf,application/pdf"' in cmp_html, "compress: PDF accept 속성")
    check("wasm-unsafe-eval" not in cmp_html, "compress: CSP에 wasm-unsafe-eval 없음(최소 권한)")
    for fn in ["PRESETS", "presetById", "validatePdfFile", "computeRenderParams", "computeSavings", "summarizeCompress",
               "largerAdvice", "buildCompressFilename", "formatSize"]:
        check(fn in cmp_core, f"compress-core.js: {fn} 함수·상수")
    check("maxSide: 1600" in cmp_core and "maxSide: 1200" in cmp_core and "maxSide: 900" in cmp_core and
          "quality: 0.82" in cmp_core and "quality: 0.72" in cmp_core and "quality: 0.55" in cmp_core,
          "compress-core.js: 프리셋 3종 해상도·품질(1600/1200/900px · 0.82/0.72/0.55)")
    check("MAX_PAGES = 50" in cmp_core and "MAX_BYTES = 100 * 1024 * 1024" in cmp_core, "compress-core.js: 최대 50페이지 · 100MB")
    check("modudot-compress-" in cmp_core, "compress-core.js: 파일명 modudot-compress-날짜-시각.pdf")
    check("pdfjsLib" in cmp_js and "GlobalWorkerOptions.workerSrc" in cmp_js and "getDocument" in cmp_js and
          "isEvalSupported: false" in cmp_js, "compress.js: PDF.js 로컬 워커·isEvalSupported:false")
    check("import(PDFJS_SRC)" in cmp_js and "./vendor/pdf.min.mjs" in cmp_js and "./vendor/pdf.worker.min.mjs" in cmp_js and
          "type=\"module\"" not in cmp_html, "compress.js: PDF.js 4.x ESM .mjs 동적 import·모듈 워커 경로")
    check("PDFDocument" in cmp_js and "embedJpg" in cmp_js and "addPage" in cmp_js and "drawImage" in cmp_js and
          "useObjectStreams: true" in cmp_js, "compress.js: pdf-lib으로 페이지 재구성(AES 없는 압축 PDF)")
    check("toBlob" in cmp_js and "'image/jpeg'" in cmp_js and "preset.quality" in cmp_js, "compress.js: 캔버스 → JPEG 품질 변환")
    check("PasswordException" in cmp_js and "./protect.html" in cmp_js, "compress.js: 비밀번호 PDF는 풀기 도구로 안내")
    check("dataset.compressStatus" in cmp_js and "dataset.compressBefore" in cmp_js and "dataset.compressAfter" in cmp_js and
          "dataset.compressPercent" in cmp_js, "compress.js: 상태·전후 용량 데이터 속성")
    check(cmp_js.count("innerHTML") == 0 and cmp_js.count("document.write") == 0, "compress.js: innerHTML·document.write 미사용")
    check("fetch(" not in cmp_js_code and "XMLHttpRequest" not in cmp_js_code and "sendBeacon" not in cmp_js_code and
          "FormData" not in cmp_js_code, "compress.js: 파일 전송 API 없음")
    check("localStorage" not in cmp_js_code and "sessionStorage" not in cmp_js_code, "compress.js: 브라우저 저장소 미사용")

    print("== protect.html — PDF 비밀번호 걸기·풀기 ==")
    prt_html = (ROOT / "protect.html").read_text(encoding="utf-8")
    prt_core = (ROOT / "protect-core.js").read_text(encoding="utf-8")
    prt_js = (ROOT / "protect.js").read_text(encoding="utf-8")
    prt_js_code = js_code(prt_js)
    check([s for s in re.findall(r'<script[^>]+src="([^"]+)"', prt_html) if s.startswith("./")] ==
          ["./vendor/qpdf.js?v=24", "./protect-core.js?v=24", "./protect.js?v=24", "./pwa.js?v=24"],
          "protect: 로컬 스크립트 순서 (qpdf → protect-core → protect → pwa)")
    mcsp = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"', prt_html)
    pcsp = mcsp.group(1) if mcsp else ""
    check("script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline'" in pcsp, "protect: CSP script-src에 wasm-unsafe-eval 허용(qpdf.wasm)")
    check("worker-src 'self' blob:" in pcsp and "connect-src 'self'" in pcsp, "protect: CSP worker-src·connect-src self 유지")
    for rid in ["protect-dropzone", "protect-pick", "protect-input", "protect-alert", "protect-empty", "protect-file",
                "protect-file-name", "protect-file-meta", "protect-file-state", "protect-clear", "protect-mode-lock",
                "protect-mode-unlock", "protect-mode-hint", "protect-password", "protect-password-label", "protect-password-hint",
                "protect-confirm-group", "protect-confirm", "protect-show-password", "protect-run", "protect-progress",
                "protect-result", "protect-result-title", "protect-result-text"]:
        check(f'id="{rid}"' in prt_html, f"protect: #{rid} 요소")
    for phrase in ["🔒 비밀번호 걸기", "🔓 비밀번호 풀기", "AES-256", "AES-128", "RC4", "V=5", "R=6", "비밀번호 표시",
                   "복구할 수 없", "qpdf", "100MB"]:
        check(phrase in prt_html, f"protect: 기능 문구 '{phrase}' 포함")
    check('accept=".pdf,application/pdf"' in prt_html and 'type="password"' in prt_html, "protect: PDF accept·비밀번호 입력칸")
    for fn in ["MODES", "modeById", "validatePdfFile", "hasPdfHeader", "containsEncryptMarker", "validateLock", "validateUnlock",
               "describeEncryption", "buildLockArgs", "buildUnlockArgs", "buildShowEncryptionArgs", "buildProtectFilename",
               "buildResultText"]:
        check(fn in prt_core, f"protect-core.js: {fn} 함수·상수")
    check("'--encrypt'" in prt_core and "'256'" in prt_core, "protect-core.js: 걸기 = qpdf --encrypt AES-256")
    check("'--decrypt'" in prt_core and "'--password='" in prt_core and "'--show-encryption'" in prt_core, "protect-core.js: 풀기 = --decrypt · --show-encryption")
    check("MIN_PASSWORD = 4" in prt_core and "AESv3" in prt_core and "AESv2" in prt_core, "protect-core.js: 4자 이상 · AESv3/AESv2 해석")
    check("modudot-' + m + '-'" in prt_core and "? 'unlock' : 'lock'" in prt_core, "protect-core.js: 파일명 modudot-lock/unlock-날짜-시각.pdf")
    check("window.Module" in prt_js and "locateFile" in prt_js and "'./vendor/' + name" in prt_js and "./vendor/qpdf.wasm" in prt_js,
          "protect.js: 로컬 ./vendor/qpdf.wasm을 Module.locateFile로 로드")
    check("FS.writeFile" in prt_js and "FS.readFile" in prt_js and "FS.unlink" in prt_js and "callMain" in prt_js,
          "protect.js: qpdf 가상 FS 입출력·정리")
    check("console.error = function" in prt_js and "qpdfLogs" in prt_js, "protect.js: qpdf stderr를 콘솔 대신 직접 수집")
    check("dataset.protectStatus" in prt_js and "dataset.protectBytes" in prt_js and "dataset.protectMode" in prt_js and
          "dataset.protectEncryption" in prt_js, "protect.js: 상태 데이터 속성")
    check("AES-256" in prt_js and "비밀번호가 올바르지 않습니다" in prt_js, "protect.js: AES-256 표기·잘못된 비밀번호 안내")
    check(prt_js.count("innerHTML") == 0 and prt_js.count("document.write") == 0, "protect.js: innerHTML·document.write 미사용")
    check("fetch(" not in prt_js_code and "XMLHttpRequest" not in prt_js_code and "sendBeacon" not in prt_js_code and
          "FormData" not in prt_js_code, "protect.js: 파일 전송 API 없음")
    check("localStorage" not in prt_js_code and "sessionStorage" not in prt_js_code, "protect.js: 브라우저 저장소 미사용")

    print("== pdf-to-image.html — PDF → JPG·PNG 변환 ==")
    pti_html = (ROOT / "pdf-to-image.html").read_text(encoding="utf-8")
    pti_core = (ROOT / "pdf-to-image-core.js").read_text(encoding="utf-8")
    pti_js = (ROOT / "pdf-to-image.js").read_text(encoding="utf-8")
    pti_js_code = js_code(pti_js)
    pti_core_code = js_code(pti_core)
    check([s for s in re.findall(r'<script[^>]+src="([^"]+)"', pti_html) if s.startswith("./")] ==
          ["./core.js?v=24", "./pdf-to-image-core.js?v=24", "./pdf-to-image.js?v=24", "./share.js?v=24", "./pwa.js?v=24"],
          "pdf-to-image: 로컬 스크립트 순서 (core → pdf-to-image-core → pdf-to-image → pwa, PDF.js 4.x는 동적 import)")
    for rid in ["image-dropzone", "image-pick", "image-input", "image-alert", "image-empty", "image-file",
                "image-file-name", "image-file-meta", "image-thumb", "image-clear", "image-format-jpg", "image-format-png",
                "image-format-hint", "image-quality-group", "image-quality", "image-quality-value",
                "image-dpi-light", "image-dpi-normal", "image-dpi-sharp", "image-dpi-hint",
                "image-range-all", "image-range-custom", "image-range", "image-range-chips", "image-range-hint",
                "image-estimate", "image-run", "image-progress", "image-result", "image-result-title", "image-result-text",
                "image-results-panel", "image-results-empty", "image-results", "image-results-summary",
                "image-zip-btn", "image-zip-status"]:
        check(f'id="{rid}"' in pti_html, f"pdf-to-image: #{rid} 요소")
    for phrase in ["JPG — 용량 절약", "PNG — 글자 선명 · 무손실", "보통 (150 DPI, 웹·민원 제출용)", "선명 (200 DPI, 인쇄·계약서용)",
                   "가볍게 (100 DPI, 용량 최소화)", "60~95%", "정부24", "홈택스", "채용 사이트", "이미지만 첨부", "전체 ZIP 다운로드",
                   "PDF.js", "100MB", "100페이지"]:
        check(phrase in pti_html, f"pdf-to-image: 기능 문구 '{phrase}' 포함")
    check('accept=".pdf,application/pdf"' in pti_html and 'type="range"' in pti_html and 'min="60"' in pti_html and 'max="95"' in pti_html, "pdf-to-image: PDF accept·품질 슬라이더 60~95")
    check('href="./compress.html"' in pti_html and 'href="./protect.html"' in pti_html and 'href="./guide-pdf-size.html"' in pti_html, "pdf-to-image: compress·protect·guide-pdf-size 상호 링크")
    for _p in ["compress.html", "protect.html", "guide-pdf-size.html"]:
        check('href="./pdf-to-image.html"' in (ROOT / _p).read_text(encoding="utf-8"), f"{_p} → pdf-to-image.html 역링크")
    for fn in ["DPI_PRESETS", "FORMATS", "dpiById", "formatById", "normalizeQuality", "validatePdfFile", "computePixelSize",
               "estimateBytes", "estimatePages", "estimateText", "optionLabel", "formatSize", "sanitizeBaseName",
               "buildPageFilename", "buildZipFilename", "summarizeResult"]:
        check(fn in pti_core, f"pdf-to-image-core.js: {fn} 함수·상수")
    check("dpi: 150" in pti_core and "dpi: 200" in pti_core and "dpi: 100" in pti_core, "pdf-to-image-core.js: DPI 150·200·100 3종")
    check("QUALITY_MIN = 60" in pti_core and "QUALITY_MAX = 95" in pti_core and "QUALITY_DEFAULT = 85" in pti_core, "pdf-to-image-core.js: JPG 품질 60~95 · 기본 85")
    check("MAX_PAGES = 100" in pti_core and "MAX_BYTES = 100 * 1024 * 1024" in pti_core, "pdf-to-image-core.js: 최대 100페이지 · 100MB")
    check("modudot-pdf-images-" in pti_core and "_p'" in pti_core, "pdf-to-image-core.js: 파일명 원본_p1.jpg · modudot-pdf-images-날짜-시각.zip")
    check("pdfjsLib" in pti_js and "GlobalWorkerOptions.workerSrc" in pti_js and "getDocument" in pti_js and
          "isEvalSupported: false" in pti_js, "pdf-to-image.js: PDF.js 로컬 워커·isEvalSupported:false")
    check("import(PDFJS_SRC)" in pti_js and "./vendor/pdf.min.mjs" in pti_js and "./vendor/pdf.worker.min.mjs" in pti_js and
          'type="module"' not in pti_html, "pdf-to-image.js: PDF.js 4.x ESM .mjs 동적 import·모듈 워커 경로")
    check("toBlob" in pti_js and "format.id === 'jpg'" in pti_js and "quality / 100" in pti_js and "format.mime" in pti_js,
          "pdf-to-image.js: 캔버스 → JPG 품질/PNG 무손실 변환")
    check("createZipBlob" in pti_js and "parsePageRanges" in pti_js, "pdf-to-image.js: 코어의 ZIP 생성·페이지 범위 해석 재사용")
    check("PasswordException" in pti_js and "./protect.html" in pti_js, "pdf-to-image.js: 비밀번호 PDF는 풀기 도구로 안내")
    check("dataset.imageStatus" in pti_js and "dataset.imageCount" in pti_js and "dataset.imageBytes" in pti_js and
          "dataset.imageEstimate" in pti_js and "dataset.imageZip" in pti_js, "pdf-to-image.js: 상태·결과 데이터 속성")
    check(pti_js.count("innerHTML") == 0 and pti_js.count("document.write") == 0, "pdf-to-image.js: innerHTML·document.write 미사용")
    check("fetch(" not in pti_js_code and "XMLHttpRequest" not in pti_js_code and "sendBeacon" not in pti_js_code and
          "FormData" not in pti_js_code, "pdf-to-image.js: 파일 전송 API 없음")
    check("localStorage" not in pti_js_code and "sessionStorage" not in pti_js_code, "pdf-to-image.js: 브라우저 저장소 미사용")
    check("fetch(" not in pti_core_code and "XMLHttpRequest" not in pti_core_code and "localStorage" not in pti_core_code and
          "document." not in pti_core_code and "window." not in pti_core_code, "pdf-to-image-core.js: 순수 함수(네트워크·저장소·DOM 없음)")

    print("== 서류 준비 3종 공통 위생 ==")
    for fcheck in ["scan-pdf.html", "checklist.html", "move-in-report.html", "compress.html", "protect.html", "pdf-to-image.html", "scan-core.js", "scan-pdf.js", "checklist-core.js", "checklist.js", "report-core.js", "move-in-report.js", "compress-core.js", "compress.js", "protect-core.js", "protect.js", "pdf-to-image-core.js", "pdf-to-image.js", "organize.html", "watermark.html", "page-number.html", "pack.html",
            "organize-core.js", "organize.js", "watermark-core.js", "watermark.js", "page-number-core.js", "page-number.js", "pack-core.js", "pack.js"]:
        body = (ROOT / fcheck).read_text(encoding="utf-8")
        check(LEAK_EMAIL_PART not in body.lower(), f"{fcheck}: 개인 이메일 문자열 0건")
        check("미니게임" not in body, f"{fcheck}: 미니게임 문구 0건")
        check("approval" not in body.lower() and "paypal" not in body.lower(), f"{fcheck}: 불필요한 외부 결제 문구 없음")
    index_new = (ROOT / "index.html").read_text(encoding="utf-8")
    for href in ["./scan-pdf.html", "./checklist.html", "./move-in-report.html"]:
        check(f'href="{href}"' in index_new, f"index.html → {href} 링크")
    check('class="tool-card"' in index_new or "tool-card" in index_new, "index.html: 서류 준비·PDF 마무리 도구 10종 카드")
    check(index_new.count("tool-card\" href") == 10, "index.html: 서류 준비·PDF 마무리 도구 카드 10개")
    for href in ["./organize.html", "./watermark.html", "./page-number.html", "./pack.html"]:
        check(f'href="{href}"' in index_new, f"index.html → {href} 링크")
    check('href="./compress.html"' in index_new and 'href="./protect.html"' in index_new and 'href="./pdf-to-image.html"' in index_new, "index.html → compress.html·pdf-to-image.html·protect.html 링크")
    check("미니게임" not in index_new, "index.html: 미니게임 문구 0건")

    print("== guide-vat.html 가이드 페이지 ==")
    guide_html = (ROOT / "guide-vat.html").read_text(encoding="utf-8")
    check('<link rel="canonical" href="https://pdftool.modudot.com/guide-vat.html">' in guide_html, "guide canonical = https://pdftool.modudot.com/guide-vat.html")
    check('property="og:url" content="https://pdftool.modudot.com/guide-vat.html"' in guide_html, "guide og:url 일치")
    check('property="og:type" content="article"' in guide_html, "guide og:type article")
    for prop in ["og:site_name", "og:title", "og:description", "og:locale"]:
        check(f'property="{prop}"' in guide_html, f"guide {prop} 메타 존재")
    check('name="twitter:card"' in guide_html, "guide twitter:card 메타")
    check('<meta http-equiv="Content-Security-Policy"' in guide_html, "guide CSP meta 태그 존재")
    mg = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"', guide_html)
    gcsp = mg.group(1) if mg else ""
    check("default-src 'self'" in gcsp and "object-src 'none'" in gcsp and "base-uri 'self'" in gcsp, "guide CSP 기본 지시어")
    check("script-src 'self'" in gcsp and "pagead2.googlesyndication.com" in gcsp, "guide CSP script-src 로컬 + AdSense")
    check("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3354868182171200" in guide_html, "guide AdSense 스크립트 포함")
    guide_srcs = re.findall(r'<script[^>]+src="([^"]+)"', guide_html)
    guide_allowed = [s for s in guide_srcs if s.startswith("https://pagead2.googlesyndication.com/") or s.startswith("./")]
    check(guide_srcs == guide_allowed, f"guide 외부 스크립트는 AdSense뿐 ({guide_srcs})")
    check("contact@modudot.com" in guide_html, "guide 공개 이메일 contact@modudot.com")
    check('href="./invoice.html#tool"' in guide_html, "guide → invoice.html 도구 CTA 버튼")
    check('href="./index.html#guide"' in guide_html, "guide → PDF 도구 가이드 링크")
    check('href="./guide-vat.html"' in index, "index → guide-vat.html 내부 링크")
    check('href="./guide-vat.html"' in inv_html, "invoice → guide-vat.html 내부 링크")
    gld_scripts = re.findall(r'<script type="application/ld\+json">(.*?)</script>', guide_html, re.S)
    check(len(gld_scripts) == 1, "guide: JSON-LD 스크립트 1개")
    gld = json.loads(gld_scripts[0])
    ggraph = gld.get("@graph", [])
    gtypes = [x.get("@type") for x in ggraph]
    check("Article" in gtypes and "BreadcrumbList" in gtypes and "FAQPage" in gtypes, "guide: JSON-LD Article·BreadcrumbList·FAQPage")
    gfaq = next(x for x in ggraph if x.get("@type") == "FAQPage")
    gqs = gfaq["mainEntity"]
    check(len(gqs) >= 3, f"guide: FAQPage 질문 {len(gqs)}개 (≥3)")
    check(all(q["acceptedAnswer"]["text"].strip() for q in gqs), "guide: 모든 FAQ 답변 비어 있지 않음")
    gvisible = re.findall(r'<details class="faq-item">\s*<summary>(.*?)</summary>\s*<div class="faq-a"><p>(.*?)</p></div>', guide_html, re.S)
    check(len(gvisible) == len(gqs), f"guide: 화면 FAQ 개수 == JSON-LD ({len(gvisible)}/{len(gqs)})")
    gmatch = True
    for (vq, va), lq in zip(gvisible, gqs):
        if norm(vq) != lq["name"].strip() or norm(va) != lq["acceptedAnswer"]["text"].strip():
            gmatch = False
            print("    불일치:", norm(vq)[:40], "|", lq["name"][:40])
    check(gmatch, "guide: 화면 FAQ 문구 == FAQPage JSON-LD 문구")
    garticle = re.search(r'<article class="prose">.*?</article>', guide_html, re.S)
    gkorean = len(re.sub(r"\s+", "", norm(garticle.group(0) if garticle else "")))
    check(gkorean >= 1200, f"guide: 본문 분량 {gkorean}자 (≥1,200)")
    check("10%" in guide_html or "1.1" in guide_html, "guide: 부가세 계산 공식 포함")
    check("일금" in guide_html, "guide: 한글 금액(일금 ○○ 원정) 안내 포함")
    check("기준일: 2026-12-27" in guide_html and "기준일 2026-12-27" in guide_html, "guide: 기준일 2026-12-27 표기(본문·상단)")
    check("참고하기 위한 안내이며, 실제 세무 처리·신고는" in guide_html and "세무사 등 전문가의 확인이 필요합니다" in guide_html, "guide: 참고용·세무사 확인 면책 문구")
    check('href="https://www.nts.go.kr/"' in guide_html and 'rel="noopener noreferrer"' in guide_html, "guide: 국세청(nts.go.kr) 참고 링크")

    print("== guide-pdf-size.html — 관공서·은행 제출용 PDF 용량 맞추기 가이드 ==")
    ps_html = (ROOT / "guide-pdf-size.html").read_text(encoding="utf-8")
    check('<link rel="canonical" href="https://pdftool.modudot.com/guide-pdf-size.html">' in ps_html, "pdfsize: canonical")
    check('property="og:url" content="https://pdftool.modudot.com/guide-pdf-size.html"' in ps_html, "pdfsize: og:url 일치")
    check('property="og:type" content="article"' in ps_html, "pdfsize: og:type article")
    check('property="og:site_name" content="모두닷"' in ps_html, "pdfsize: og:site_name 모두닷")
    check('name="twitter:card"' in ps_html, "pdfsize: twitter:card")
    ps_srcs = re.findall(r'<script[^>]+src="([^"]+)"', ps_html)
    check([s for s in ps_srcs if s.startswith("./")] == ["./pwa.js?v=24"], "pdfsize: 로컬 스크립트는 pwa.js?v=24만")
    check("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3354868182171200" in ps_html, "pdfsize: AdSense 스크립트 포함")
    ps_ld = re.findall(r'<script type="application/ld\+json">(.*?)</script>', ps_html, re.S)
    check(len(ps_ld) == 1, "pdfsize: JSON-LD 스크립트 1개")
    psg = json.loads(ps_ld[0]).get("@graph", [])
    pst = [x.get("@type") for x in psg]
    check("Article" in pst and "BreadcrumbList" in pst and "FAQPage" in pst, "pdfsize: JSON-LD Article·BreadcrumbList·FAQPage")
    psfaq = next(x for x in psg if x.get("@type") == "FAQPage")
    psqs = psfaq["mainEntity"]
    check(len(psqs) >= 5, f"pdfsize: FAQPage 질문 {len(psqs)}개 (≥5)")
    psvis = re.findall(r'<details class="faq-item">\s*<summary>(.*?)</summary>\s*<div class="faq-a"><p>(.*?)</p></div>', ps_html, re.S)
    check(len(psvis) == len(psqs), f"pdfsize: 화면 FAQ 개수 == JSON-LD ({len(psvis)}/{len(psqs)})")
    psok = True
    for (vq, va), lq in zip(psvis, psqs):
        if norm(vq) != lq["name"].strip() or norm(va) != lq["acceptedAnswer"]["text"].strip():
            psok = False
            print("    불일치:", norm(vq)[:40], "|", lq["name"][:40])
    check(psok, "pdfsize: 화면 FAQ 문구 == FAQPage JSON-LD 문구")
    psart = re.search(r'<article class="prose">.*?</article>', ps_html, re.S)
    psk = len(re.sub(r"\s+", "", norm(psart.group(0) if psart else "")))
    check(psk >= 2000, f"pdfsize: 본문 분량 {psk}자 (≥2,000)")
    for phrase in ["2MB", "5MB", "10MB", "PDF가 큰 이유 3가지", "이미지 PDF vs 텍스트 PDF", "1600px", "1200px", "900px", "흑백 스캔풍", "선명한 컬러", "100MB", "50페이지", "50장"]:
        check(phrase in ps_html, f"pdfsize: 문구 '{phrase}' 포함")
    check('href="./compress.html#tool"' in ps_html and 'href="./scan-pdf.html#tool"' in ps_html, "pdfsize: compress·scan-pdf CTA")
    check('href="./compress.html"' in ps_html and 'href="./scan-pdf.html"' in ps_html and 'href="./protect.html"' in ps_html, "pdfsize: 도구 바로가기 링크")
    check("기준일 2026-12-31" in ps_html or "기준일: 2026-12-31" in ps_html, "pdfsize: 기준일 2026-12-31 표기")
    check('href="./guide-pdf-size.html"' in index, "index → guide-pdf-size.html 내부 링크")
    check('href="./guide-pdf-size.html"' in (ROOT / "compress.html").read_text(encoding="utf-8"), "compress → guide-pdf-size.html 내부 링크")
    check('href="./guide-pdf-size.html"' in (ROOT / "scan-pdf.html").read_text(encoding="utf-8"), "scan-pdf → guide-pdf-size.html 내부 링크")
    prot_html = (ROOT / "protect.html").read_text(encoding="utf-8")
    mip_html = (ROOT / "move-in-report.html").read_text(encoding="utf-8")
    check("PDF 비밀번호 풀기" in prot_html and "PDF 비밀번호 풀기는 어떤 순서로 하나요?" in prot_html, "protect: 'PDF 비밀번호 풀기' FAQ 보강")
    check("입주 하자 기록지 양식" in mip_html and "입주 하자 기록지 양식은 어떻게 구성되어 있나요?" in mip_html, "move-in-report: '입주 하자 기록지 양식' FAQ 보강")
    for _p, _t in [("compress.html", (ROOT / "compress.html").read_text(encoding="utf-8")),
                   ("scan-pdf.html", (ROOT / "scan-pdf.html").read_text(encoding="utf-8")),
                   ("protect.html", prot_html), ("move-in-report.html", mip_html),
                   ("invoice.html", inv_html), ("stamp.html", (ROOT / "stamp.html").read_text(encoding="utf-8")),
                   ("checklist.html", (ROOT / "checklist.html").read_text(encoding="utf-8")),
                   ("guide-pdf-size.html", ps_html)]:
        rm = re.search(r'<section[^>]+id="related".*?</section>', _t, re.S)
        check(rm is not None and rm.group(0).count('class="related-card"') >= 4, f"{_p}: 함께 쓰면 좋은 도구 카드 ≥4")
        check(rm is not None and _t.index('id="related"') < _t.index('<footer') and re.search(r'<section[^>]+id="related".*?</section>.*</main>', _t, re.S) is not None, f"{_p}: #related가 본문 뒤·푸터 앞(main 안)")
    check('href="https://doccheck.modudot.com/employment-contract.html"' in (ROOT / "invoice.html").read_text(encoding="utf-8")
          and 'href="https://doccheck.modudot.com/freelance-contract.html"' in (ROOT / "invoice.html").read_text(encoding="utf-8")
          and 'href="https://calculator.modudot.com/freelance-tax.html"' in (ROOT / "invoice.html").read_text(encoding="utf-8"), "invoice: doccheck 근로·프리랜서 + 계산기 클러스터")
    check('href="https://pdftool.modudot.com/move-in-report.html"' in (ROOT / "checklist.html").read_text(encoding="utf-8") or 'href="./move-in-report.html"' in (ROOT / "checklist.html").read_text(encoding="utf-8"), "checklist: move-in-report 클러스터")
    check('href="https://sheettool.modudot.com/"' in (ROOT / "invoice.html").read_text(encoding="utf-8"), "invoice: sheettool 클러스터")

    print("== 기능 탭 구조 ==")
    tabs = re.findall(r'<button[^>]+role="tab"[^>]+id="(tab-[a-z0-9]+)"[^>]+data-tab="([a-z0-9]+)"[^>]+aria-selected="(true|false)"[^>]+aria-controls="(panel-[a-z0-9]+)"', index)
    check([t[1] for t in tabs] == ["merge", "split", "rotate", "img"], f"탭 4개 순서 {[t[1] for t in tabs]}")
    check(tabs and tabs[0][1] == "merge" and tabs[0][2] == "true" and tabs[0][3] == "panel-merge", "첫 번째 기본 탭 = PDF 합치기(merge)")
    check(all(t[2] == "false" for t in tabs[1:]), "나머지 탭은 비활성 상태로 시작")
    check('id="panel-merge" role="tabpanel" aria-labelledby="tab-merge">' in index, "panel-merge 표시 상태")
    for pid in ["panel-split", "panel-rotate", "panel-img"]:
        check(re.search(rf'id="{pid}"[^>]*hidden', index) is not None, f"{pid} 초기 hidden")

    print("== 모든 HTML 페이지 공통 메뉴·링크 ==")
    html_files = sorted(ROOT.glob("*.html"))
    for f in html_files:
        text = f.read_text(encoding="utf-8")
        if f.name == "404.html":
            continue
        check(text.count('href="https://calculator.modudot.com/"') >= 1 and
              text.count('href="https://networktool.modudot.com/"') >= 1 and
              text.count('href="https://imagetool.modudot.com/"') >= 1 and
              text.count('href="https://pdftool.modudot.com/"') >= 1 and
              text.count('href="https://qrtool.modudot.com/"') >= 1 and
              text.count('href="https://sheettool.modudot.com/"') >= 1 and
              text.count('href="https://seotool.modudot.com/"') >= 1 and
              text.count('href="https://doccheck.modudot.com/"') >= 1 and
              text.count('href="https://exchange.modudot.com/"') >= 1 and
              text.count("pdftool.modudot.com") >= 3,
              f"{f.name}: 모두닷 서비스 9개 링크(자기 자신 포함)")
        life_html = extract_div(text, r'<div class="nav-menu nav-menu-tools" id="modudot-menu-life"[^>]*>')
        if not life_html:
            check(False, f"{f.name}: 모두닷 서비스 메뉴 존재")
        else:
            names = re.findall(r'>([^<>]+)</a>', life_html)
            check(names == ["생활·금융 계산기", "계약·서류 점검", "오늘 환율", "이미지 편집기", "PDF 생성·편집기", "엑셀·CSV 변환기", "QR 생성기", "SEO·마케팅 도구", "네트워크·보안 도구"], f"{f.name}: 서비스 메뉴 9개 순서 {names}")
            titles = re.findall(r'<span class="modudot-menu-title"[^>]*>([^<]+)</span>', life_html)
            check(titles == ["💰 생활·금융", "📁 문서·이미지", "💼 비즈니스"] and life_html.count('class="modudot-menu-group"') == 3,
                  f"{f.name}: 서비스 메뉴 3그룹 {titles}")
        check(">PDF 편집기<" not in text and ">PDF 툴<" not in text, f"{f.name}: 옛 서비스 표기(PDF 편집기/PDF 툴) 없음")
        check(LEAK_EMAIL_PART not in text.lower(), f"{f.name}: 개인 이메일 문자열 0건")
        check(text.count('<header class="site-header">') == 1 and "modudot-bar" not in text and "modudot-toggle" not in text,
              f"{f.name}: 1줄 유리 네이비 헤더 1개 (옛 2단 헤더 없음)")
        nav_html = text.split('class="site-nav"', 1)[1].split("</nav>", 1)[0] if 'class="site-nav"' in text else ""
        order = [nav_html.find('class="pwa-install-btn" href="https://modudot.com/install"'), nav_html.find('<details class="nav-tools">'),
                 nav_html.find('class="nav-link" href="./guide-pdf-size.html"'),
                 nav_html.find('class="nav-link" href="https://modudot.com/about"'), nav_html.find('id="navMoreToggle"')]
        check(-1 not in order and order == sorted(order),
              f"{f.name}: 헤더 순서 [↓ 설치] · 전체 도구 ▾ · 가이드 · 소개 · ≡ ({order})")
        check('id="navMoreMenu"' in nav_html and 'href="./privacy.html"' in nav_html and 'href="./terms.html"' in nav_html
              and 'href="./compress.html"' in nav_html and 'href="./protect.html"' in nav_html,
              f"{f.name}: 모바일 ≡ 시트에 주요 페이지·가이드·소개·정책 연결")
        check('href="https://pdftool.modudot.com/" aria-current="page"' in text, f"{f.name}: 현재 페이지 PDF 생성·편집기 표시")
        for mm in re.finditer(r'<a\b[^>]*target="_blank"[^>]*>', text):
            check('rel="noopener noreferrer"' in mm.group(0), f"{f.name}: _blank 링크 rel=noopener noreferrer")
        check('rel="icon"' in text and 'lang="ko"' in text, f"{f.name}: lang·favicon")
        check('<meta http-equiv="Content-Security-Policy"' in text, f"{f.name}: CSP meta")
        check(text.count(f'href="https://pdftool.modudot.com/"') >= 1, f"{f.name}: pdftool 링크")

    print("== FAQ · JSON-LD · 본문 분량 ==")
    ld_scripts = re.findall(r'<script type="application/ld\+json">(.*?)</script>', index, re.S)
    check(len(ld_scripts) == 1, "JSON-LD 스크립트 1개")
    ld = json.loads(ld_scripts[0])
    graph = ld.get("@graph", [])
    types = [g.get("@type") for g in graph]
    check("WebApplication" in types and "WebSite" in types and "FAQPage" in types, "JSON-LD WebApplication·WebSite·FAQPage")
    app_ld = next(g for g in graph if g.get("@type") == "WebApplication")
    check(app_ld.get("url") == DOMAIN, "WebApplication url 일치")
    faq_ld = next(g for g in graph if g.get("@type") == "FAQPage")
    qs = faq_ld["mainEntity"]
    check(len(qs) >= 8, f"FAQPage 질문 {len(qs)}개")
    check(all(q["acceptedAnswer"]["text"].strip() for q in qs), "모든 FAQ 답변 비어 있지 않음")

    visible_q = re.findall(r'<details class="faq-item">\s*<summary>(.*?)</summary>\s*<div class="faq-a"><p>(.*?)</p></div>', index, re.S)
    check(len(visible_q) == len(qs), f"화면 FAQ 개수 == JSON-LD ({len(visible_q)}/{len(qs)})")
    match = True
    for (vq, va), lq in zip(visible_q, qs):
        if norm(vq) != lq["name"].strip() or norm(va) != lq["acceptedAnswer"]["text"].strip():
            match = False
            print("    불일치:", norm(vq)[:40], "|", lq["name"][:40])
    check(match, "화면 FAQ 문구 == FAQPage JSON-LD 문구")
    _more = index.split('<details class="faq-more">', 1)
    _top_seg = _more[0].split('<div class="faq-list">', 1)[1] if len(_more) == 2 else ""
    _more_seg = _more[1].split('</section>', 1)[0] if len(_more) == 2 else ""
    check(len(_more) == 2 and '<summary>질문 더 보기 (5)</summary>' in _more_seg and
          _top_seg.count('<details class="faq-item">') == 5 and _more_seg.count('<details class="faq-item">') == 5,
          "index: FAQ 처음 5개 노출 + 더보기 5개 접힘 (DOM 유지 10개)")

    guide = re.search(r'<section[^>]+id="guide".*?</section>', index, re.S)
    faq = re.search(r'<section[^>]+id="faq".*?</section>', index, re.S)
    content = norm((guide.group(0) if guide else "") + " " + (faq.group(0) if faq else ""))
    korean_chars = len(re.sub(r"\s+", "", content))
    check(korean_chars >= 1500, f"가이드+FAQ 본문 분량 {korean_chars}자 (≥1,500)")

    print("== JS 보안 위생 ==")
    for f in ["app.js", "core.js", "invoice-core.js", "invoice.js", "stamp-core.js", "stamp.js", "scan-core.js", "scan-pdf.js", "checklist-core.js", "checklist.js", "report-core.js", "move-in-report.js", "compress-core.js", "compress.js", "protect-core.js", "protect.js", "pdf-to-image-core.js", "pdf-to-image.js", "organize-core.js", "organize.js", "watermark-core.js", "watermark.js", "page-number-core.js", "page-number.js", "pack-core.js", "pack.js", "share.js"]:
        js = (ROOT / f).read_text(encoding="utf-8")
        check(not re.search(r"innerHTML|outerHTML|insertAdjacentHTML|document\.write", js), f"{f}: HTML 주입 API 미사용")
    icore_js = (ROOT / "invoice-core.js").read_text(encoding="utf-8")
    check("numberToKoreanWords" in icore_js and "koreanAmount" in icore_js and "computeTotals" in icore_js, "invoice-core.js: 한글 금액·부가세 계산 함수")
    check("formatBizNumber" in icore_js and "formatPhone" in icore_js and "generateDocNumber" in icore_js, "invoice-core.js: 자동 하이픈·문서번호 함수")
    check("layoutInvoice" in icore_js and "layoutGeneral" in icore_js, "invoice-core.js: 견적서·일반 문서 레이아웃")
    check("fetch(" not in icore_js and "XMLHttpRequest" not in icore_js and "sendBeacon" not in icore_js and "localStorage" not in icore_js, "invoice-core.js: 네트워크·저장소 미사용")
    check("document." not in icore_js and "window." not in icore_js, "invoice-core.js: DOM 의존 없음(순수 함수)")
    stamp_core_js = (ROOT / "stamp-core.js").read_text(encoding="utf-8")
    stamp_core_code = js_code(stamp_core_js)
    check("validateName" in stamp_core_js and "buildLines" in stamp_core_js and "stampInnerArea" in stamp_core_js, "stamp-core.js: 이름 검증·줄바꿈·도장 영역 함수")
    check("buildStampFilename" in stamp_core_js and "validateHandoff" in stamp_core_js and "makeHandoff" in stamp_core_js, "stamp-core.js: 파일명·핸드오프 함수")
    check("fetch(" not in stamp_core_code and "XMLHttpRequest" not in stamp_core_code and "sendBeacon" not in stamp_core_code and "localStorage" not in stamp_core_code and "sessionStorage" not in stamp_core_code, "stamp-core.js: 네트워크·저장소 미사용")
    check("document." not in stamp_core_code and "window." not in stamp_core_code, "stamp-core.js: DOM 의존 없음(순수 함수)")
    stamp_js = (ROOT / "stamp.js").read_text(encoding="utf-8")
    check("textContent" in stamp_js and "createElement" in stamp_js, "stamp.js: createElement + textContent 사용")
    check("eval(" not in stamp_js and "new Function" not in stamp_js, "stamp.js: eval/new Function 없음")
    check("fetch(" not in stamp_js and "XMLHttpRequest" not in stamp_js and "sendBeacon" not in stamp_js and "FormData" not in stamp_js, "stamp.js: 파일 전송 API 없음")
    check("localStorage" not in stamp_js, "stamp.js: localStorage 미사용")
    stamp_code = js_code(stamp_js)
    check(stamp_code.count("sessionStorage") == 1 and "window.sessionStorage.setItem(C.HANDOFF_KEY, payload)" in stamp_code and "modudot.stamp.handoff.v1" in stamp_core_js, "stamp.js: sessionStorage는 견적서 핸드오프 1회용 저장만 사용")
    check("fillText" in stamp_js and "strokeText" in stamp_js and "toDataURL" in stamp_js and "drawImage" in stamp_js, "stamp.js: Canvas 2D로 도장 그리기·PNG 만들기")
    inv_js = (ROOT / "invoice.js").read_text(encoding="utf-8")
    check("modudot.stamp.handoff.v1" in inv_js and "sessionStorage.getItem" in inv_js and "sessionStorage.removeItem" in inv_js, "invoice.js: 전자도장 핸드오프(1회용 sessionStorage) 적용")
    check("textContent" in inv_js and "createElement" in inv_js, "invoice.js: createElement + textContent 사용")
    check("eval(" not in inv_js and "new Function" not in inv_js, "invoice.js: eval/new Function 없음")
    check("fetch(" not in inv_js and "XMLHttpRequest" not in inv_js and "sendBeacon" not in inv_js and "FormData" not in inv_js, "invoice.js: 파일 전송 API 없음")
    check("localStorage" in inv_js and "modudot.invoice.supplier.v1" in inv_js, "invoice.js: 공급자 정보 localStorage 키(명시적 저장 전용)")
    check("localStorage.setItem" in inv_js and "localStorage.removeItem" in inv_js and "localStorage.getItem" in inv_js, "invoice.js: 저장·삭제·복원 3동작 구현")
    check("FileReader" in inv_js and "readAsDataURL" in inv_js, "invoice.js: 도장 파일은 FileReader로 로컬 읽기")
    check("pdfDoc.addPage" in inv_js and "embedPng" in inv_js and "drawImage" in inv_js, "invoice.js: Canvas PNG → pdf-lib A4 페이지")
    check("PDF_A4" in icore_js and "595.28" in icore_js and "841.89" in icore_js and "PDF_SCALE = 2" in icore_js, "invoice-core.js: A4 크기·2배 해상도 상수")
    check("window.print()" in inv_js and "@media print" in (ROOT / "styles.css").read_text(encoding="utf-8"), "invoice.js: 브라우저 인쇄/PDF 저장 경로")
    for fcheck in ["index.html", "invoice.html", "stamp.html", "scan-pdf.html", "checklist.html", "move-in-report.html", "compress.html", "protect.html", "pdf-to-image.html", "about.html", "privacy.html", "terms.html", "invoice.js", "invoice-core.js", "stamp.js", "stamp-core.js", "scan-pdf.js", "scan-core.js", "checklist.js", "checklist-core.js", "move-in-report.js", "report-core.js", "compress.js", "compress-core.js", "protect.js", "protect-core.js", "pdf-to-image.js", "pdf-to-image-core.js", "README.md"]:
        check(LEAK_EMAIL_PART not in (ROOT / fcheck).read_text(encoding="utf-8").lower(), f"{fcheck}: 개인 이메일 문자열 0건")
    app_js = (ROOT / "app.js").read_text(encoding="utf-8")
    check("textContent" in app_js and "createElement" in app_js, "app.js: createElement + textContent 사용")
    check("eval(" not in app_js and "new Function" not in app_js, "app.js: eval/new Function 없음")
    check("localStorage" not in app_js and "sessionStorage" not in app_js, "app.js: 브라우저 저장소 미사용")
    check("fetch(" not in app_js and "XMLHttpRequest" not in app_js and "sendBeacon" not in app_js, "app.js: 파일 전송 API 없음")
    check("FormData" not in app_js and "navigator.sendBeacon" not in app_js, "app.js: FormData 업로드 없음")
    core_js = (ROOT / "core.js").read_text(encoding="utf-8")
    check("innerHTML" not in core_js and "fetch(" not in core_js and "XMLHttpRequest" not in core_js, "core.js: DOM 주입·네트워크 미사용")
    check("CRC_TABLE" in core_js and "createZipBlob" in core_js, "core.js: 자체 ZIP STORE 구현")
    check("parsePageRanges" in core_js and "computeImagePlacement" in core_js and "readJpegOrientation" in core_js, "core.js: 범위 해석·배치 계산·EXIF 방향")
    check("PDFDocument.load" in app_js and "ignoreEncryption" not in app_js, "app.js: 암호화 PDF를 우회 로드하지 않음(ignoreEncryption 미사용)")
    check("localStorage" not in app_js and "localStorage" not in core_js, "app.js·core.js: localStorage 미사용 유지")
    check("text:\"아니요. 이 도구는 pdf-lib" in index or "pdf-lib 라이브러리와 JavaScript를 저장소에 함께 넣어" in index, "FAQ에 로컬 번들 설명 포함")

    print("== 결과 공유 (share.js) ==")
    share_js = (ROOT / "share.js").read_text(encoding="utf-8")
    check("navigator.share" in share_js and "navigator.clipboard" in share_js, "share.js: Web Share API + 클립보드 대체")
    check("링크와 요약을 복사했어요" in share_js, "share.js: 데스크톱 복사 토스트 문구")
    check("fetch(" not in share_js and "XMLHttpRequest" not in share_js and "localStorage" not in share_js, "share.js: 네트워크·저장소 미사용")
    check("data-share-summary" in share_js and "mask-input" not in share_js, "share.js: 결과 상자 집계 요약(data-share-summary)만 읽음")
    for slug, tool in [("pack.html", "pack"), ("organize.html", "organize"), ("watermark.html", "watermark"), ("page-number.html", "page-number"), ("pdf-to-image.html", "pdf-to-image")]:
        body = (ROOT / slug).read_text(encoding="utf-8")
        check('data-share-tool="%s"' % tool in body and "</svg> 공유</button>" in body, "%s: 공유 버튼(data-share-tool=%s)" % (slug, tool))
        check('<script src="./share.js?v=24" defer></script>' in body, "%s: share.js?v=24 로드" % slug)
    for jname in ["pack.js", "organize.js", "watermark.js", "page-number.js", "pdf-to-image.js"]:
        jtxt = (ROOT / jname).read_text(encoding="utf-8")
        check("data-share-summary" in jtxt and "removeAttribute('data-share-summary')" in jtxt, "%s: 성공 시 집계 요약 설정·실패 시 해제" % jname)
    css_share = (ROOT / "styles.css").read_text(encoding="utf-8")
    check(".share-toast {" in css_share and ".share-btn[hidden]" in css_share and ".share-row" in css_share, "CSS: 공유 버튼·토스트 스타일")

    print("== 빈 기본값 (샘플 입력값 미리 채움 없음) ==")
    m = re.search(r'<input[^>]*id="stamp-name-input"[^>]*>', (ROOT / "stamp.html").read_text(encoding="utf-8"))
    check(m is not None and "value=" not in m.group(0) and "placeholder=" in m.group(0), "stamp: 이름 입력 기본 빈 칸·placeholder 유지")
    check("name: ''" in (ROOT / "stamp-core.js").read_text(encoding="utf-8") and "name: '홍길동'" not in (ROOT / "stamp-core.js").read_text(encoding="utf-8"), "stamp-core.js: 기본 이름 ''")
    m = re.search(r'<input[^>]*id="wm-text"[^>]*>', (ROOT / "watermark.html").read_text(encoding="utf-8"))
    check(m is not None and "value=" not in m.group(0) and "placeholder=" in m.group(0), "watermark: 문구 입력 기본 빈 칸·placeholder 유지")
    wm_js_s = (ROOT / "watermark.js").read_text(encoding="utf-8")
    check("els.text.value = '대외비'" not in wm_js_s and "getElementById('wm-text')" not in wm_js_s, "watermark.js: '대외비' 자동 미리 채움 없음")
    inv_js_s = (ROOT / "invoice.js").read_text(encoding="utf-8")
    check("fillSample();" not in inv_js_s and "$('btn-sample').addEventListener('click', fillSample)" in inv_js_s, "invoice.js: 샘플 자동 채움 없음 · 샘플 버튼은 유지")
    m = re.search(r'<input[^>]*id="stamp-name-input"[^>]*>', (ROOT / "stamp.html").read_text(encoding="utf-8"))
    check("이름·상호를 입력하면" in css_share, "CSS: 도장 빈 상태 안내 문구")
    check("이름·상호를 입력하면 도장 미리보기가 나타납니다" in (ROOT / "stamp.js").read_text(encoding="utf-8"), "stamp.js: 빈 상태 안내 문구")
    inv_html_s = (ROOT / "invoice.html").read_text(encoding="utf-8")
    check(all(v not in inv_html_s for v in ['value="주식회사 모두테크"', 'value="홍길동"']), "invoice.html: 샘플 공급자·대표자 미리 채움 없음")

    print("== PWA (오프라인 캐시 · 개별 앱 설치 UI 없음) ==")
    check(not (ROOT / "manifest.json").exists(), "PWA: 개별 manifest.json 없음")
    check(all((ROOT / f).is_file() for f in ["icon-192.png", "icon-512.png", "icon-maskable-192.png", "icon-maskable-512.png", "apple-touch-icon.png"]), "PWA: 아이콘·파비콘 파일 유지")
    sw_js = (ROOT / "sw.js").read_text(encoding="utf-8") if (ROOT / "sw.js").is_file() else ""
    check("const VERSION = 'v24';" in sw_js, "PWA sw.js: VERSION v24")
    pwa_core = re.findall(r"'\./[^']*'", sw_js.split("const CORE = [")[1].split("];")[0]) if "const CORE = [" in sw_js else []
    check(len(pwa_core) >= 10 and all(c == "'./'" or (ROOT / c.strip("'").lstrip("./").split("?")[0]).exists() for c in pwa_core),
          f"PWA sw.js: 프리캐시 CORE {len(pwa_core)}개 모두 로컬 파일 존재")
    check("'./guide-vat.html'" in pwa_core, "PWA sw.js: 프리캐시 CORE에 guide-vat.html 포함")
    check("'./guide-pdf-size.html'" in pwa_core, "PWA sw.js: 프리캐시 CORE에 guide-pdf-size.html 포함")
    check("'./share.js?v=24'" in pwa_core, "PWA sw.js: 프리캐시 CORE에 share.js?v=24 포함")
    check("'./stamp.html'" in pwa_core and "'./stamp-core.js?v=24'" in pwa_core and "'./stamp.js?v=24'" in pwa_core, "PWA sw.js: 프리캐시 CORE에 stamp.html·stamp-core.js?v=24·stamp.js?v=24 포함")
    for _new in ["'./organize.html'", "'./watermark.html'", "'./page-number.html'", "'./pack.html'",
                 "'./organize-core.js?v=24'", "'./organize.js?v=24'", "'./watermark-core.js?v=24'", "'./watermark.js?v=24'",
                 "'./page-number-core.js?v=24'", "'./page-number.js?v=24'", "'./pack-core.js?v=24'", "'./pack.js?v=24'",
                 "'./scan-pdf.html'", "'./checklist.html'", "'./move-in-report.html'", "'./compress.html'", "'./protect.html'", "'./pdf-to-image.html'", "'./scan-core.js?v=24'", "'./scan-pdf.js?v=24'", "'./checklist-core.js?v=24'", "'./checklist.js?v=24'", "'./report-core.js?v=24'", "'./move-in-report.js?v=24'", "'./compress-core.js?v=24'", "'./compress.js?v=24'", "'./protect-core.js?v=24'", "'./protect.js?v=24'", "'./pdf-to-image-core.js?v=24'", "'./pdf-to-image.js?v=24'", "'./vendor/pdf.min.mjs'", "'./vendor/pdf.worker.min.mjs'", "'./vendor/qpdf.js?v=24'", "'./vendor/qpdf.wasm'"]:
        _label = _new.strip("'")
        check(_new in pwa_core, f"PWA sw.js: 프리캐시 CORE에 {_label} 포함")
    check("./manifest.json" not in sw_js and "manifest.json" not in sw_js.split("const CORE = [")[1].split("];")[0],
          "PWA sw.js: 프리캐시에 manifest.json 없음")
    check("skipWaiting" in sw_js and "clients.claim" in sw_js and "caches.delete" in sw_js,
          "PWA sw.js: skipWaiting·clients.claim·옛 캐시 삭제")
    pwa_js = (ROOT / "pwa.js").read_text(encoding="utf-8") if (ROOT / "pwa.js").is_file() else ""
    check("serviceWorker.register" in pwa_js and "sw.js" in pwa_js and "innerHTML" not in pwa_js,
          "PWA pwa.js: 서비스 워커 등록 (?v= 포함)·innerHTML 미사용")
    check(not any(t in pwa_js for t in ["beforeinstallprompt", "pwaInstallBtn", "pwaInstallTip", "appinstalled", "pwa-install-bar"]),
          "PWA pwa.js: 옛 헤더 설치 버튼 코드 없음 (설치 안내는 https://modudot.com/install 페이지 담당)")
    for pname in ['index.html', 'invoice.html', 'stamp.html', 'scan-pdf.html', 'checklist.html', 'move-in-report.html', 'compress.html', 'protect.html', 'pdf-to-image.html', 'guide-pdf-size.html', 'guide-vat.html', 'about.html', 'privacy.html', 'terms.html']:
        body = (ROOT / pname).read_text(encoding="utf-8")
        check(not ('rel="manifest"' in body or 'apple-mobile-web-app' in body or 'pwaInstallBar' in body
                   or 'pwa-install-bar' in body),
              f"PWA {pname}: 개별 manifest·설치 바 없음")
        check('<link rel="apple-touch-icon" href="./apple-touch-icon.png">' in body
              and '<script src="./pwa.js?v=24" defer></script>' in body,
              f"PWA {pname}: apple 아이콘·pwa.js?v=24 연결 유지")
        check('class="pwa-install-btn" href="https://modudot.com/install"' in body and 'pwaInstallTip' not in body and 'pwaInstallBtn' not in body,
              f"PWA {pname}: 헤더 [↓ 설치] https://modudot.com/install 고정 링크")

    # 헤더 CSS — 모두닷 홈·계산기와 같은 토큰
    css = (ROOT / "styles.css").read_text(encoding="utf-8")
    hi = css.index(".site-header {")
    hj = css.index("/* ---------------- 히어로 ---------------- */", hi)
    header_css = css[hi:hj]
    for need in ["background: rgba(11, 37, 69, 0.92);", "backdrop-filter: saturate(140%) blur(14px);",
                 "border-bottom: 1px solid rgba(255, 255, 255, 0.10);", "min-height: 60px;", "min-height: 54px;",
                 "background: rgba(255, 255, 255, 0.10);", "border: 1px solid rgba(255, 255, 255, 0.22);",
                 "border-radius: 999px;", ".nav-tools > summary", ".nav-more-toggle", ".pwa-install-btn"]:
        check(need in header_css, "CSS 헤더: %s" % need)
    for gone in ["modudot-bar", "modudot-toggle", "modudot-brand", ".pwa-install-tip", ".pwa-install-btn[hidden]"]:
        check(gone not in css, "CSS: 옛 헤더 '%s' 잔존 없음" % gone)
    check("text-decoration: none;" in header_css and '.pwa-install-btn[aria-current="page"]' in header_css,
          "CSS: [↓ 설치] 고정 링크 스타일(hover·aria-current)")
    check(".hero {\n  background: #0b2545;" in css, "CSS: 히어로 단색 #0b2545")
    check(".modudot-menu-group" in css and ".modudot-menu-title" in css,
          "styles.css: 모두닷 서비스 3그룹 드롭다운 스타일")
    check(".faq-more" in css and ".faq-more-list" in css, "styles.css: FAQ 더보기 접힘 스타일")
    check("flex-wrap: nowrap; overflow-x: auto;" in css and ".page-switch-tab small { display: none; }" in css,
          "styles.css: page-switch 모바일 1줄 가로 스크롤")
    _fh = re.search(r"\.field-hint \{[^}]*font-size: ([0-9.]+)rem", css)
    _pn = re.search(r"\.preview-note \{[^}]*font-size: ([0-9.]+)rem", css)
    check(_fh is not None and float(_fh.group(1)) >= 0.8125, f"styles.css: field-hint 글씨 13px 이상 ({_fh.group(1) if _fh else '?'}rem)")
    check(_pn is not None and float(_pn.group(1)) >= 0.8125, f"styles.css: preview-note 글씨 13px 이상 ({_pn.group(1) if _pn else '?'}rem)")

    print("== 레이아웃 개선 (2027-01-01) — QHD·4K 확장 · 데스크톱 첫 화면 컴팩트 · 설정 그리드 ==")
    check("--max: clamp(1040px, 90vw, 1360px);" in css, "styles.css: 컨테이너 --max clamp(1040px, 90vw, 1360px)")
    check("@media (min-width: 2400px)" in css and ":root { --max: 1440px; }" in css, "styles.css: ≥2400px(4K) 컨테이너 1440px")
    check("@media (min-width: 1800px) { html { font-size: 17px; } }" in css and "@media (min-width: 2800px) { html { font-size: 18px; } }" in css,
          "styles.css: 큰 화면 글자 크기 미세 상향(1800px↑ 17px · 2800px↑ 18px)")
    check("@media (min-width: 681px)" in css and "grid-template-areas: \"title badge\" \"lead lead\";" in css,
          "styles.css: 데스크톱 히어로 컴팩트(제목·배지 한 줄 + 설명)")
    check(".page-switch { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; }" in css and "flex: 0 0 calc((100% - 36px) / 7);" in css and ".page-switch-tab .ps-emoji { display: none; }" in css, "styles.css: 데스크톱 페이지 전환 13종 2줄(7+6 가운데 정렬) 컴팩트 칩 바 · 아이콘 숨김")
    check("grid-template-areas: \"icon title button\" \"icon sub button\";" in css, "styles.css: 데스크톱 드롭존 가로 한 줄")
    check(".note-details > summary" in css, "styles.css: 접이식 안내 details.note-details 스타일")
    check(".empty-state p strong { display: inline; margin-bottom: 0; }" in css, "styles.css: 빈 상태 안내문 강조어 인라인(줄바꿈 제거)")

    # pdf-to-image: 컴팩트 설정 그리드 + 접이식 안내
    check('class="pti-workspace"' in pti_html and 'class="panel form-panel pti-settings"' in pti_html, "pdf-to-image: pti-workspace·pti-settings 작업 영역")
    pti_grid = re.search(r'<div class="pti-grid">(.*?)<div class="pti-action">', pti_html, re.S)
    check(bool(pti_grid) and all(x in pti_grid.group(1) for x in ['id="image-format-jpg"', 'id="image-quality-group"', 'id="image-dpi-normal"', 'id="image-range-all"']),
          "pdf-to-image: 핵심 옵션 4종(형식·품질·DPI·범위)이 pti-grid 안에")
    check('id="image-estimate"' in pti_html and 'class="pti-action"' in pti_html and pti_html.index('class="pti-action"') < pti_html.index('id="image-run"'),
          "pdf-to-image: 예상 용량·변환 버튼이 pti-action 한 줄")
    pti_notes = re.search(r'<details class="note-details">(.*?)</details>', pti_html, re.S)
    check(bool(pti_notes) and 'class="stamp-legal"' in pti_notes.group(1) and 'class="local-note"' in pti_notes.group(1) and '정부24' in pti_notes.group(1),
          "pdf-to-image: 정부24·홈택스 안내·개인정보 안내는 접이식 note-details 안에")
    check(all(f'aria-label="{x}"' in pti_html for x in ["보통 (150 DPI, 웹·민원 제출용)", "선명 (200 DPI, 인쇄·계약서용)", "가볍게 (100 DPI, 용량 최소화)"]),
          "pdf-to-image: DPI 선택 카드에 전체 이름 aria-label 유지")
    check('aria-label="이미지로 변환할 PDF 추가 — 클릭하거나 파일을 끌어다 놓으세요"' in pti_html, "pdf-to-image: 드롭존 aria-label 유지")

    # compress·protect: 컴팩트 설정 + 접이식 안내
    check('class="invoice-workspace ws-2col"' in cmp_html and 'class="panel form-panel cmp-settings"' in cmp_html, "compress: ws-2col·cmp-settings 작업 영역")
    cmp_notes = re.search(r'<details class="note-details">(.*?)</details>', cmp_html, re.S)
    check(bool(cmp_notes) and 'class="stamp-legal"' in cmp_notes.group(1) and 'class="local-note"' in cmp_notes.group(1),
          "compress: 압축 주의·개인정보 안내는 접이식 note-details 안에")
    check('class="invoice-workspace ws-2col"' in prt_html and 'class="panel form-panel prt-settings"' in prt_html, "protect: ws-2col·prt-settings 작업 영역")
    check('class="prt-pass-row"' in prt_html and prt_html.index('class="prt-pass-row"') < prt_html.index('id="protect-password"') < prt_html.index('id="protect-confirm"'),
          "protect: 비밀번호·확인 입력칸이 prt-pass-row(2열) 안에")
    prt_notes = re.search(r'<details class="note-details">(.*?)</details>', prt_html, re.S)
    check(bool(prt_notes) and 'class="stamp-legal"' in prt_notes.group(1) and 'class="local-note"' in prt_notes.group(1),
          "protect: 권한·개인정보 안내는 접이식 note-details 안에")

    # 보존 확인: PDF.js·isEvalSupported·CSP·네이버·모두닷 표기
    check("isEvalSupported: false" in pti_js and "4.10.38" in (ROOT / "vendor/README.md").read_text(encoding="utf-8"), "보존: PDF.js 4.10.38 · isEvalSupported:false")
    check('name="naver-site-verification"' in index and 'property="og:site_name" content="모두닷"' in index, "보존: index 네이버 소유확인·og:site_name 모두닷")
    pti_csp = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)"', pti_html)
    _pcsp = pti_csp.group(1) if pti_csp else ""
    check("https://static.cloudflareinsights.com" in _pcsp and "https://cloudflareinsights.com" in _pcsp, "보존: pdf-to-image CSP Cloudflare Web Analytics 허용")
    check("모두닷(modudot)" not in index and "모두닷(modudot)" not in pti_html, "보존: 모두닷 단일 표기")


    print("== 2027-01-02 신규: 광고 슬롯 예약 · © 2027 · 새 도구 4종 ==")
    css_all = (ROOT / "styles.css").read_text(encoding="utf-8")
    check(".ad-slot { margin: 28px 0; }" in css_all and ".ad-slot:empty { display: none; }" in css_all,
          "styles.css: 광고 슬롯 기본 여백 28px · 빈 슬롯 :empty display:none (승인 전 완전히 숨김)")
    ad_not = re.search(r"\.ad-slot:not\(:empty\) \{(.*?)\}", css_all, re.S)
    ad_lbl = re.search(r"\.ad-slot:not\(:empty\)::before \{(.*?)\}", css_all, re.S)
    check(ad_not is not None and "min-height: 90px;" in ad_not.group(1) and "margin: 28px 0;" in ad_not.group(1),
          "styles.css: 승인 후 광고 삽입 시 min-height 90px · 여백 28px(≥24px)")
    check("@media (min-width: 768px)" in css_all and "min-height: 250px;" in css_all,
          "styles.css: 데스크톱 광고 예약 높이 250px")
    check(ad_lbl is not None and 'content: "광고";' in ad_lbl.group(1) and "top: 0;" in ad_lbl.group(1),
          "styles.css: 승인 후 광고 상단 '광고' 라벨")
    check("@media print { .ad-slot { display: none !important; } }" in css_all, "styles.css: 인쇄 시 광고 슬롯 숨김")
    content_pages = ["index.html", "invoice.html", "stamp.html", "scan-pdf.html", "checklist.html", "move-in-report.html",
                     "compress.html", "pdf-to-image.html", "protect.html", "guide-vat.html", "guide-pdf-size.html",
                     "organize.html", "watermark.html", "page-number.html", "pack.html"]
    for cp in content_pages:
        t = (ROOT / cp).read_text(encoding="utf-8")
        slots = re.findall(r'<div class="ad-slot" data-ad-slot="([a-z0-9\-]+)" aria-hidden="true"></div>', t)
        check(len(slots) == 2 and all(sl.startswith(cp[:-5]) for sl in slots), f"{cp}: 표준 .ad-slot 컨테이너 2개 ({slots})")
        check(t.count('class="ad-slot"') == 2 and 'data-ad-slot' in t, f"{cp}: 광고 슬롯 2개 · data-ad-slot 이름")
    for pp in ["about.html", "privacy.html", "terms.html", "404.html"]:
        t = (ROOT / pp).read_text(encoding="utf-8")
        check('class="ad-slot"' not in t and "data-ad-slot" not in t, f"{pp}: 정책·404 페이지 광고 슬롯 없음")
    for html_file in sorted(ROOT.glob("*.html")):
        t = html_file.read_text(encoding="utf-8")
        if html_file.name != "404.html":
            check("© 2027 모두닷" in t and "© 2026" not in t, f"{html_file.name}: © 2027 표기 (© 2026 없음)")
        if html_file.name != "404.html":
            for link in ["./organize.html", "./watermark.html", "./page-number.html", "./pack.html"]:
                check(link in t, f"{html_file.name}: 새 도구 링크 {link} (드롭다운·탭 등)")
    for slug, page in [("organize", "organize.html"), ("watermark", "watermark.html"), ("page-number", "page-number.html"), ("pack", "pack.html")]:
        t = (ROOT / page).read_text(encoding="utf-8")
        check(f'href="./{page}" aria-current="page"' in t, f"{page}: 페이지 전환 탭 현재 표시")
    # organize
    org_html_t = (ROOT / "organize.html").read_text(encoding="utf-8")
    org_core = (ROOT / "organize-core.js").read_text(encoding="utf-8")
    org_js = (ROOT / "organize.js").read_text(encoding="utf-8")
    for rid in ["org-dropzone", "org-input", "org-pick", "org-run", "org-grid", "org-summary", "org-result", "org-clear"]:
        check(f'id="{rid}"' in org_html_t, f"organize: #{rid} 요소")
    for fn in ["validateOrganizeFile", "initialPages", "movePage", "setRemoved", "keptCount", "keptSourceIndices", "buildOrganizeFilename"]:
        check(fn in org_core, f"organize-core.js: {fn} 함수")
    check("createElement" in org_js and "textContent" in org_js and "innerHTML" not in org_js, "organize.js: createElement + textContent (innerHTML 미사용)")
    check("fetch(" not in org_js and "XMLHttpRequest" not in org_js and "localStorage" not in org_js and "sessionStorage" not in org_js, "organize.js: 네트워크·저장소 미사용")
    check("fetch(" not in js_code(org_core) and "document." not in js_code(org_core) and "window." not in js_code(org_core), "organize-core.js: 순수 함수(DOM·네트워크 없음)")
    check("copyPages" in org_js and "modudot-organized-" in org_core, "organize.js: pdf-lib copyPages로 순서대로 복사 · 파일명")
    check([x for x in re.findall(r'<script[^>]+src="([^"]+)"', org_html_t) if x.startswith("./")] ==
          ["./vendor/pdf-lib.min.js?v=24", "./organize-core.js?v=24", "./organize.js?v=24", "./share.js?v=24", "./pwa.js?v=24"], "organize: 로컬 스크립트 순서")
    # watermark
    wm_html_t = (ROOT / "watermark.html").read_text(encoding="utf-8")
    wm_core = (ROOT / "watermark-core.js").read_text(encoding="utf-8")
    wm_js = (ROOT / "watermark.js").read_text(encoding="utf-8")
    for rid in ["wm-dropzone", "wm-input", "wm-pick", "wm-text", "wm-opacity", "wm-options-summary", "wm-preview", "wm-run", "wm-result"]:
        check(f'id="{rid}"' in wm_html_t, f"watermark: #{rid} 요소")
    for nm in ['name="wm-rotation"', 'name="wm-position"', 'name="wm-size"', 'name="wm-color"']:
        check(nm in wm_html_t, f"watermark: {nm} 선택 그룹")
    check(all(x in wm_html_t for x in ['id="wm-rotation-m45"', 'id="wm-rotation-0"', 'id="wm-rotation-45"', 'id="wm-rotation-90"']), "watermark: 회전 -45°·0°·45°·90° 4종")
    check(all(x in wm_html_t for x in ['id="wm-position-center"', 'id="wm-position-tile"', 'id="wm-position-top-left"', 'id="wm-position-bottom-right"']), "watermark: 위치 4종(가운데·전체 반복·좌상단·우하단)")
    for fn in ["validateWatermarkText", "clampOpacity", "fitFontSize", "placementCenters", "anchorForCenter", "buildWatermarkFilename"]:
        check(fn in wm_core, f"watermark-core.js: {fn} 함수")
    check("createElement" in wm_js and "textContent" in wm_js and "innerHTML" not in wm_js, "watermark.js: createElement + textContent (innerHTML 미사용)")
    check("fetch(" not in wm_js and "localStorage" not in wm_js and "sessionStorage" not in wm_js, "watermark.js: 네트워크·저장소 미사용")
    check("fetch(" not in js_code(wm_core) and "document." not in js_code(wm_core) and "window." not in js_code(wm_core), "watermark-core.js: 순수 함수(DOM·네트워크 없음)")
    check("embedPng" in wm_js and "drawImage" in wm_js and "opacity" in wm_js and "rotate" in wm_js, "watermark.js: Canvas PNG → pdf-lib embedPng · drawImage(투명도·회전)")
    check([x for x in re.findall(r'<script[^>]+src="([^"]+)"', wm_html_t) if x.startswith("./")] ==
          ["./vendor/pdf-lib.min.js?v=24", "./watermark-core.js?v=24", "./watermark.js?v=24", "./share.js?v=24", "./pwa.js?v=24"], "watermark: 로컬 스크립트 순서")
    # page-number
    pn_html_t = (ROOT / "page-number.html").read_text(encoding="utf-8")
    pn_core = (ROOT / "page-number-core.js").read_text(encoding="utf-8")
    pn_js = (ROOT / "page-number.js").read_text(encoding="utf-8")
    for rid in ["pn-dropzone", "pn-input", "pn-pick", "pn-start", "pn-run", "pn-preview", "pn-result", "pn-options-summary"]:
        check(f'id="{rid}"' in pn_html_t, f"page-number: #{rid} 요소")
    check(all(x in pn_html_t for x in ['id="pn-format-plain"', 'id="pn-format-slash"', 'id="pn-format-dash"', 'id="pn-format-pageof"']), "page-number: 번호 형식 4종")
    check(all(x in pn_html_t for x in ['id="pn-position-center"', 'id="pn-position-right"', 'id="pn-position-left"']), "page-number: 위치 하단 중앙·우측·좌측")
    for fn in ["parseStartNumber", "labelFor", "computeX", "computeY", "buildPageNumberFilename"]:
        check(fn in pn_core, f"page-number-core.js: {fn} 함수")
    check("StandardFonts.Helvetica" in pn_js and "drawText" in pn_js, "page-number.js: pdf-lib Helvetica · drawText")
    check("createElement" in pn_js and "textContent" in pn_js and "innerHTML" not in pn_js, "page-number.js: createElement + textContent (innerHTML 미사용)")
    check("fetch(" not in pn_js and "localStorage" not in pn_js and "sessionStorage" not in pn_js, "page-number.js: 네트워크·저장소 미사용")
    check("fetch(" not in js_code(pn_core) and "document." not in js_code(pn_core) and "window." not in js_code(pn_core), "page-number-core.js: 순수 함수(DOM·네트워크 없음)")
    check([x for x in re.findall(r'<script[^>]+src="([^"]+)"', pn_html_t) if x.startswith("./")] ==
          ["./vendor/pdf-lib.min.js?v=24", "./page-number-core.js?v=24", "./page-number.js?v=24", "./share.js?v=24", "./pwa.js?v=24"], "page-number: 로컬 스크립트 순서")
    # pack
    pk_html_t = (ROOT / "pack.html").read_text(encoding="utf-8")
    pk_core = (ROOT / "pack-core.js").read_text(encoding="utf-8")
    pk_js = (ROOT / "pack.js").read_text(encoding="utf-8")
    for rid in ["pack-dropzone", "pack-input", "pack-pick", "pack-limit-none", "pack-limit-2", "pack-limit-5", "pack-limit-10", "pack-name", "pack-run", "pack-list", "pack-result", "pack-alert"]:
        check(f'id="{rid}"' in pk_html_t, f"pack: #{rid} 요소")
    check('id="pack-input"' in pk_html_t and "multiple" in re.search(r'<input[^>]+id="pack-input"[^>]*>', pk_html_t).group(0), "pack: 파일 여러 개 한 번에 선택(multiple)")
    for fn in ["validatePackFile", "sanitizeFilename", "buildPackFilename", "buildLadder", "checkSizeText", "computePagePlacement", "limitById"]:
        check(fn in pk_core, f"pack-core.js: {fn} 함수")
    check("copyPages" in pk_js and "rasterizePdf" in pk_js and "createImageBitmap" in pk_js and "embedJpg" in pk_js, "pack.js: 원본 병합(copyPages) + 자동 압축(rasterizePdf) + 이미지 처리")
    check("createElement" in pk_js and "textContent" in pk_js and "innerHTML" not in pk_js, "pack.js: createElement + textContent (innerHTML 미사용)")
    check("fetch(" not in pk_js and "XMLHttpRequest" not in pk_js and "localStorage" not in pk_js and "sessionStorage" not in pk_js, "pack.js: 네트워크·저장소 미사용")
    check("fetch(" not in js_code(pk_core) and "document." not in js_code(pk_core) and "window." not in js_code(pk_core), "pack-core.js: 순수 함수(DOM·네트워크 없음)")
    check([x for x in re.findall(r'<script[^>]+src="([^"]+)"', pk_html_t) if x.startswith("./")] ==
          ["./vendor/pdf-lib.min.js?v=24", "./pack-core.js?v=24", "./pack.js?v=24", "./share.js?v=24", "./pwa.js?v=24"], "pack: 로컬 스크립트 순서")
    check("modudot-organized-" in org_core and "modudot-watermark-" in wm_core and "modudot-page-numbers-" in pn_core, "새 도구 파일명 접두어")
    check("제출서류" in pk_core and "제한 없음" in pk_core and "2MB 이하" in pk_core and "5MB 이하" in pk_core and "10MB 이하" in pk_core, "pack-core.js: 용량 제한 4종 · 기본 파일명")
    check("min-height" not in (ROOT / "organize.html").read_text(encoding="utf-8"), "organize.html: 인라인 스타일 없음")

    print(f"\n결과: {checks - len(errors)}/{checks} 통과")
    if errors:
        for e in errors:
            print(" -", e)
        sys.exit(1)


if __name__ == "__main__":
    main()
