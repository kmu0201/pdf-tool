#!/usr/bin/env python3
"""로컬 HTTP 서버 + Playwright(Chromium)로 PDF 툴 전체 동작을 검증한다.

준비:
  python3 tests/make-test-pdfs.py
  python3 -m http.server 8777 --bind 127.0.0.1 --directory . &

실행:
  PLAYWRIGHT_BROWSERS_PATH=/workspace/.cache/ms-playwright \
  LD_LIBRARY_PATH=/workspace/.browser-libs/usr/lib/x86_64-linux-gnu \
  python3 tests/browser-check.py

환경변수:
  PDF_TOOL_URL   기본 http://127.0.0.1:8777
  VERIFY_DIR     스크린샷 저장 폴더(기본 /workspace/modudot-verify, 없으면 저장소 밖 임시 폴더)
"""
import base64
import io
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

import fitz  # PyMuPDF — 결과 PDF 페이지 크기·회전·이미지 배치·픽셀 검사
from PIL import Image
from pypdf import PdfReader
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
LEAK_EMAIL_PART = "tgseyeeulb"[::-1]
FIX = ROOT / "tests" / "fixtures"
BASE = os.environ.get("PDF_TOOL_URL", "http://127.0.0.1:8777")
TMP = pathlib.Path(tempfile.mkdtemp(prefix="pdftool-test-"))
VERIFY_CANDIDATE = pathlib.Path(os.environ.get("VERIFY_DIR", "/workspace/modudot-verify"))
if not VERIFY_CANDIDATE.exists():
    VERIFY_CANDIDATE = TMP / "verify"
    VERIFY_CANDIDATE.mkdir(parents=True, exist_ok=True)

if not (FIX / "sample-a.pdf").exists() or not (FIX / "stamp.png").exists():
    subprocess.run([sys.executable, str(ROOT / "tests" / "make-test-pdfs.py")], check=True)

errors = []
console_errors = []
net_requests = []
checks = 0
A4_W, A4_H = 595.28, 841.89
MM = 72 / 25.4


def check(cond, label):
    global checks
    checks += 1
    if cond:
        print("  ✓", label)
    else:
        errors.append(label)
        print("  ✗", label)


def near(a, b, tol=0.6):
    return a is not None and abs(a - b) <= tol


def attach(page, tag):
    page.on("pageerror", lambda exc: console_errors.append(f"[{tag}] pageerror: {exc}"))
    page.on(
        "console",
        lambda msg: console_errors.append(f"[{tag}] console.{msg.type}: {msg.text}")
        if msg.type == "error" and "ERR_FAILED" not in msg.text
        else None,
    )


def block_external(route):
    url = route.request.url
    if url.startswith(BASE):
        route.continue_()
    else:
        route.abort()


def wait_until(page, expr, arg=None, timeout=30000):
    page.wait_for_function(expr, arg=arg, timeout=timeout)


def wait_merge_added(page, n):
    wait_until(
        page,
        """n => document.querySelectorAll('#merge-list > li').length === n &&
                 document.documentElement.dataset.mergeBusy !== 'true'""",
        n,
    )


def wait_status(page, key, expected):
    wait_until(
        page,
        """([k, v]) => document.documentElement.dataset[k] === v""",
        [key, expected],
    )


def save_download(page, click_selector, out_name):
    with page.expect_download(timeout=40000) as dl_info:
        page.click(click_selector)
    d = dl_info.value
    path = TMP / out_name
    d.save_as(str(path))
    return d.suggested_filename, path


def read_pdf_info(path):
    """pypdf로 페이지 수·텍스트 첫 줄·회전값을 읽는다."""
    r = PdfReader(str(path))
    pages = []
    for p in r.pages:
        txt = (p.extract_text() or "").strip()
        first = txt.split("\n")[0].strip() if txt else ""
        pages.append({"text": first, "rotation": p.rotation})
    return pages


def image_bboxes(path):
    """fitz로 페이지별 (width, height, 이미지 bbox 목록, smask 유무)을 읽는다."""
    doc = fitz.open(str(path))
    out = []
    for page in doc:
        rect = page.rect
        infos = page.get_image_info()
        bboxes = [tuple(i["bbox"]) for i in infos]
        imgs = page.get_images(full=True)
        smasks = [im[1] for im in imgs]
        out.append({"w": rect.width, "h": rect.height, "bboxes": bboxes, "smasks": smasks})
    doc.close()
    return out


def render_pixel(path, page_index, x, y, dpi=72):
    doc = fitz.open(str(path))
    page = doc[page_index]
    pix = page.get_pixmap(dpi=dpi)
    scale = dpi / 72.0
    rgb = pix.pixel(int(x * scale), int(y * scale))
    doc.close()
    return rgb[:3]


def pdf_structure(path):
    """PDF 페이지 크기(pypdf)와 페이지별 삽입 이미지의 픽셀 크기(fitz)를 읽는다."""
    r = PdfReader(str(path))
    sizes = [(float(p.mediabox.width), float(p.mediabox.height)) for p in r.pages]
    doc = fitz.open(str(path))
    images = []
    for pg in doc:
        infos = pg.get_image_info()
        images.append([(int(i.get("width", 0)), int(i.get("height", 0))) for i in infos])
    doc.close()
    return sizes, images


def render_pdf_page(path, page_index, out_path, dpi=110):
    doc = fitz.open(str(path))
    pix = doc[page_index].get_pixmap(dpi=dpi)
    pix.save(str(out_path))
    size = (pix.width, pix.height)
    doc.close()
    return size


def summary_texts(page):
    return page.evaluate("() => ['sum-supply','sum-vat','sum-total','sum-korean'].map(id => document.getElementById(id).textContent)")


def dark_pixels(path, box):
    """이미지의 상대 좌표 영역(box=0~1 비율)에 있는 어두운 픽셀 수를 센다."""
    im = Image.open(path).convert("RGB")
    w, h = im.size
    x0, y0, x1, y1 = int(box[0] * w), int(box[1] * h), int(box[2] * w), int(box[3] * h)
    crop = im.crop((x0, y0, x1, y1))
    n = 0
    for r, g, b in crop.getdata():
        if r < 130 and g < 130 and b < 130:
            n += 1
    return n


def count_png_color(path, pred):
    """RGBA PNG에서 알파>40이고 pred(r,g,b)를 만족하는 픽셀 수를 센다."""
    im = Image.open(path).convert("RGBA")
    n = 0
    for r, g, b, a in im.getdata():
        if a > 40 and pred(r, g, b):
            n += 1
    return n


def count_png_red(path):
    return count_png_color(path, lambda r, g, b: r > 140 and g < 110 and b < 110)


def count_png_blue(path):
    return count_png_color(path, lambda r, g, b: b > 140 and r < 110 and g < 130)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--no-sandbox"])
        ctx = browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR", accept_downloads=True)
        page = ctx.new_page()
        attach(page, "main")
        page.route("**/*", block_external)
        page.on("request", lambda req: net_requests.append(req.url))
        page.goto(f"{BASE}/index.html", wait_until="load")
        page.wait_for_function("() => window.PDFLib && window.PDFLib.PDFDocument && window.PdfToolCore")
        page.wait_for_timeout(200)

        print("== 1. 첫 화면 · modudot 메뉴 · 보안 배지 · 기본 탭 ==")
        check("PDF 생성·편집기" in page.title(), "title에 PDF 생성·편집기 포함")
        check("100% 기기 내부 처리 — 문서가 서버로 전송되지 않습니다" in page.locator(".trust-badge").inner_text(), "상단 100% 기기 내부 처리 배지")
        check(page.locator("#modudot-menu-life a").all_text_contents() == ["생활·금융 계산기", "계약·서류 점검", "오늘 환율", "이미지 편집기", "PDF 생성·편집기", "엑셀·CSV 변환기", "QR 생성기", "SEO·마케팅 도구", "네트워크·보안 도구"], "모두닷 서비스 메뉴 9개 순서")
        check(page.locator("#modudot-menu-life").locator('a[aria-current="page"]').text_content() == "PDF 생성·편집기", "현재 페이지 PDF 생성·편집기 표시")
        check(page.locator("#modudot-menu-life .modudot-menu-title").all_text_contents() == ["💰 생활·금융", "📁 문서·이미지", "💼 비즈니스"] and page.locator("#modudot-menu-life .modudot-menu-group").count() == 3, "모두닷 서비스 메뉴 3그룹(💰 생활·금융 / 📁 문서·이미지 / 💼 비즈니스)")
        check(page.locator('.page-switch a[aria-current="page"]').inner_text().find("PDF 정리·합치기") >= 0, "상단 페이지 전환 탭: 현재 PDF 정리·합치기")
        check(page.locator('.page-switch a[href="./invoice.html"]').count() == 1, "상단 페이지 전환 탭에 문서·견적서 PDF 생성 링크")
        check("문서·견적서 PDF 생성" in page.locator('.page-switch a[href="./invoice.html"]').inner_text(), "페이지 전환 탭 라벨 = 문서·견적서 PDF 생성")
        check(page.locator(".page-switch a").count() == 13, f"상단 페이지 전환 탭 13개 ({page.locator('.page-switch a').count()})")
        for _href, _lbl in [("./scan-pdf.html", "관공서·은행 제출용 스캔 PDF"), ("./checklist.html", "대출·전세·증여·퇴사 서류 체크리스트"), ("./move-in-report.html", "이사·전세 입주 하자 기록지 PDF"), ("./compress.html", "PDF 압축"), ("./pdf-to-image.html", "PDF → JPG·PNG 변환"), ("./protect.html", "PDF 비밀번호 걸기·풀기")]:
            check(page.locator(f'.page-switch a[href="{_href}"]').count() == 1 and _lbl in page.locator(f'.page-switch a[href="{_href}"]').inner_text(), f"페이지 전환 탭에 {_lbl} 링크")
        check(page.locator('.tool-card[href="./scan-pdf.html"]').count() == 1 and page.locator('.tool-card[href="./checklist.html"]').count() == 1 and page.locator('.tool-card[href="./move-in-report.html"]').count() == 1 and page.locator('.tool-card[href="./compress.html"]').count() == 1 and page.locator('.tool-card[href="./pdf-to-image.html"]').count() == 1 and page.locator('.tool-card[href="./protect.html"]').count() == 1, "메인 서류 준비·PDF 마무리 도구 카드 6개")
        check("기준일 2026-12-28" in page.locator(".footer-bottom").inner_text(), "메인 푸터 기준일 2026-12-28")
        check(page.locator(".site-header").count() == 1 and page.locator(".nav-tools").count() == 1, "상단 이동 바 서비스 메뉴 1개만 유지")
        toggle = page.locator('.nav-tools > summary[aria-controls="modudot-menu-life"]')
        toggle.click()
        check(page.locator("#modudot-menu-life").is_visible(), "모두닷 서비스 드롭다운 열림")
        check(page.locator("#modudot-menu-life a:visible").count() == 9, "열린 드롭다운에 9개 항목 표시")
        page.keyboard.press("Escape")
        check(not page.locator("#modudot-menu-life").is_visible(), "Escape로 드롭다운 닫힘")

        check(page.locator("#tab-merge").get_attribute("aria-selected") == "true", "첫 번째 기본 탭 = PDF 합치기")
        check(page.locator("#panel-merge").is_visible(), "합치기 패널 표시")
        check(page.locator("#panel-split").is_hidden() and page.locator("#panel-rotate").is_hidden() and page.locator("#panel-img").is_hidden(), "나머지 패널 숨김")
        check(page.locator("#merge-run").is_disabled(), "파일 없을 때 합치기 버튼 비활성")
        check(page.locator("#merge-empty").is_visible(), "합치기 초기 빈 상태 안내")
        check(page.locator('meta[http-equiv="Content-Security-Policy"]').count() == 1, "CSP meta 1개")
        csp = page.locator('meta[http-equiv="Content-Security-Policy"]').get_attribute("content")
        check("default-src 'self'" in csp and "object-src 'none'" in csp, "CSP 적용 내용")
        check(page.evaluate("() => typeof window.PDFLib.PDFDocument === 'function'"), "로컬 번들 pdf-lib 로드")
        check(any("/vendor/pdf-lib.min.js" in u for u in net_requests), "pdf-lib를 로컬 경로에서 요청")

        od = page.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
        check(od["doc"] <= od["w"] and od["body"] <= od["w"], "데스크톱 1280px 가로 넘침 0")

        print("== 2. 순수 함수 코어 (검증 · 파일명 · 범위 · 회전 · 배치 · ZIP) ==")
        core = page.evaluate(
            """() => {
                const C = window.PdfToolCore;
                const r = {};
                r.pdfOk = C.validatePdfFile({name: 'a.pdf', type: 'application/pdf', size: 1000});
                r.pdfExtOnly = C.validatePdfFile({name: 'A.PDF', type: '', size: 1000});
                r.pdfTypeOnly = C.validatePdfFile({name: 'doc', type: 'application/pdf', size: 1000});
                r.pdfBig = C.validatePdfFile({name: 'big.pdf', type: 'application/pdf', size: 101 * 1024 * 1024});
                r.pdfTxt = C.validatePdfFile({name: 'note.txt', type: 'text/plain', size: 10});
                r.pdfEmpty = C.validatePdfFile({name: 'e.pdf', type: 'application/pdf', size: 0});
                r.imgJpg = C.validateImageFile({name: 'p.jpg', type: 'image/jpeg', size: 1000});
                r.imgWebp = C.validateImageFile({name: 'p.webp', type: '', size: 1000});
                r.imgGif = C.validateImageFile({name: 'p.gif', type: 'image/gif', size: 1000});
                r.imgHeic = C.validateImageFile({name: 'p.heic', type: 'image/heic', size: 1000});
                r.imgBig = C.validateImageFile({name: 'p.jpg', type: 'image/jpeg', size: 51 * 1024 * 1024});
                r.san = C.sanitizeFilename('../../etc/<img src=x>\\u202e.pdf');
                r.sanLong = C.sanitizeFilename('a'.repeat(300) + '.pdf').length;
                r.fn1 = C.buildPdfFilename('report.pdf', '-rotated');
                r.fn2 = C.buildPdfFilename('report-rotated.pdf', '-rotated');
                r.fn3 = C.buildPdfFilename('..\\\\..\\\\evil?.<pdf>.pdf', '-rotated');
                r.fn4 = C.buildPartFilename('계약서.pdf', 'p1-3');
                r.fn5 = C.buildPartFilename('..\\\\x\\u202ey.pdf', 'p1');
                r.fn6 = C.buildPdfFilename('', '-to-pdf');
                const pr = (t, n) => { const x = C.parsePageRanges(t, n); return x.ok ? {ok: true, pages: x.pages, groups: x.groups} : {ok: false, code: x.code, message: x.message}; };
                r.pr1 = pr('1-3, 5, 7-9', 9);
                r.pr2 = pr('1-2, 2-3', 3);
                r.pr3 = pr('0', 3);
                r.pr4 = pr('4', 3);
                r.pr5 = pr('3-1', 5);
                r.pr6 = pr('a-c', 5);
                r.pr7 = pr('', 5);
                r.pr8 = pr('1~2，3', 5);
                r.pr9 = pr('1-2, 2-3', 5);
                r.pr10 = pr('1 - 2 , 4', 5);
                r.label1 = C.compactRangeLabel([1, 2, 3, 5, 7, 8, 9]);
                r.label2 = C.compactRangeLabel([5]);
                r.rot1 = C.nextRotation(90, 90);
                r.rot2 = C.nextRotation(270, 90);
                r.rot3 = C.nextRotation(0, 270);
                r.rot4 = C.nextRotation(-90, 0);
                r.rot5 = C.nextRotation(180, 180);
                r.ang = [C.angleLabel(0), C.angleLabel(90), C.angleLabel(270)];
                r.pl1 = C.computeImagePlacement({imgWidth: 1600, imgHeight: 1200, pageMode: 'a4-portrait', marginMm: 0});
                r.pl2 = C.computeImagePlacement({imgWidth: 1600, imgHeight: 1200, pageMode: 'a4-portrait', marginMm: 10});
                r.pl3 = C.computeImagePlacement({imgWidth: 800, imgHeight: 600, pageMode: 'original', marginMm: 0});
                r.pl4 = C.computeImagePlacement({imgWidth: 800, imgHeight: 600, pageMode: 'original', marginMm: 10});
                r.pl5 = C.computeImagePlacement({imgWidth: 800, imgHeight: 600, pageMode: 'a4-landscape', marginMm: 10});
                r.bytes = [C.formatBytes(512), C.formatBytes(1536), C.formatBytes(2.5 * 1024 * 1024)];
                return r;
            }"""
        )
        check(core["pdfOk"]["ok"] and core["pdfExtOnly"]["ok"] and core["pdfTypeOnly"]["ok"], "PDF: 확장자·MIME 한쪽만 있어도 허용")
        check(core["pdfBig"]["ok"] is False and core["pdfBig"]["code"] == "too_large", "100MB 초과 PDF 거부")
        check(core["pdfTxt"]["ok"] is False and "PDF 파일" in core["pdfTxt"]["message"], "PDF 아닌 파일 거부 문구")
        check(core["pdfEmpty"]["ok"] is False, "빈 파일 거부")
        check(core["imgJpg"]["ok"] and core["imgWebp"]["ok"], "JPG·WebP 이미지 허용")
        check(core["imgGif"]["ok"] is False and "JPG · PNG · WebP" in core["imgGif"]["message"], "GIF 미지원 안내")
        check(core["imgHeic"]["ok"] is False, "HEIC 미지원 안내")
        check(core["imgBig"]["ok"] is False and core["imgBig"]["code"] == "too_large", "50MB 초과 이미지 거부")
        check("/" not in core["san"] and "<" not in core["san"] and "\u202e" not in core["san"], "위험 문자·경로·양방향문자 제거")
        check(core["sanLong"] <= 120, "긴 파일명 길이 제한(≤120)")
        check(core["fn1"] == "report-rotated.pdf", "회전 결과 이름 report-rotated.pdf")
        check(core["fn2"] == "report-rotated.pdf", "같은 접미사 중복 방지")
        check(core["fn3"].endswith("-rotated.pdf") and "<" not in core["fn3"] and "?" not in core["fn3"] and ".." not in core["fn3"], "위험 파일명 정리")
        check(core["fn4"] == "계약서_p1-3.pdf", "분할 결과 이름 계약서_p1-3.pdf")
        check("/" not in core["fn5"] and "\u202e" not in core["fn5"] and core["fn5"].endswith("_p1.pdf"), "분할 위험 파일명 정리")
        check(core["fn6"] == "document-to-pdf.pdf", "빈 이름 기본값")
        check(core["pr1"]["ok"] and core["pr1"]["pages"] == [0, 1, 2, 4, 6, 7, 8] and [len(g) for g in core["pr1"]["groups"]] == [3, 1, 3], "범위 1-3, 5, 7-9 → 7페이지·3그룹")
        check(core["pr2"]["ok"] and core["pr2"]["pages"] == [0, 1, 2], "겹치는 범위 1-2, 2-3 → 중복 없이 1·2·3")
        check(core["pr3"]["ok"] is False and "1부터" in core["pr3"]["message"], "0페이지 거부")
        check(core["pr4"]["ok"] is False and "전체 3페이지를 넘습니다" in core["pr4"]["message"], "범위 초과 안내 문구")
        check(core["pr5"]["ok"] is False and "시작 페이지" in core["pr5"]["message"], "거꾸로 범위 안내")
        check(core["pr6"]["ok"] is False and "a-c" in core["pr6"]["message"], "잘못된 문자 안내")
        check(core["pr7"]["ok"] is False and "입력해 주세요" in core["pr7"]["message"], "빈 범위 안내")
        check(core["pr8"]["ok"] and core["pr8"]["pages"] == [0, 1, 2], "전각 물결·쉼표 정규화")
        check(core["pr9"]["ok"] and core["pr9"]["pages"] == [0, 1, 2] and core["pr9"]["groups"] == [[0, 1], [1, 2]], "그룹별 중복 유지·전체 목록 중복 제거")
        check(core["pr10"]["ok"] and core["pr10"]["pages"] == [0, 1, 3], "하이픈 주변 공백 정규화")
        check(core["label1"] == "1-3_5_7-9" and core["label2"] == "5", "범위 라벨 축약")
        check([core["rot1"], core["rot2"], core["rot3"], core["rot4"], core["rot5"]] == [180, 0, 270, 270, 0], "회전 각도 누적·정규화")
        check(core["ang"][0] == "0° (정상)" and "90°" in core["ang"][1] and "270°" in core["ang"][2], "회전 각도 표기")
        pl1 = core["pl1"]
        check(near(pl1["pageWidth"], A4_W) and near(pl1["pageHeight"], A4_H) and near(pl1["width"], A4_W, 0.05) and near(pl1["height"], A4_W * 0.75, 0.1) and near(pl1["y"], (A4_H - A4_W * 0.75) / 2, 0.1), "A4 세로 배치 (1600×1200 → 너비에 맞춰 꽉 차게·가운데)")
        pl2 = core["pl2"]
        check(near(pl2["x"], 10 * MM, 0.05) and near(pl2["width"], A4_W - 20 * MM, 0.1) and near(pl2["height"], (A4_W - 20 * MM) * 0.75, 0.1) and near(pl2["y"], 10 * MM + (A4_H - 20 * MM - (A4_W - 20 * MM) * 0.75) / 2, 0.1), "A4 세로 + 여백 10mm 배치")
        pl3 = core["pl3"]
        check(near(pl3["pageWidth"], 600) and near(pl3["pageHeight"], 450) and pl3["x"] == 0 and pl3["y"] == 0, "원본 맞춤 (800×600 → 600×450pt)")
        pl4 = core["pl4"]
        check(near(pl4["pageWidth"], 600 + 20 * MM, 0.1) and near(pl4["pageHeight"], 450 + 20 * MM, 0.1) and near(pl4["x"], 10 * MM, 0.05), "원본 맞춤 + 여백 10mm")
        pl5 = core["pl5"]
        check(near(pl5["pageWidth"], A4_H) and near(pl5["pageHeight"], A4_W) and near(pl5["height"], A4_W - 20 * MM, 0.1) and near(pl5["width"], (A4_W - 20 * MM) * 4 / 3, 0.1), "A4 가로 + 여백 10mm 배치 (높이에 맞춰 비율 유지)")
        check(core["bytes"] == ["512 B", "1.50 KB", "2.50 MB"], "용량 표시 형식")

        zip_bytes = page.evaluate(
            """async () => {
                const C = window.PdfToolCore;
                const b1 = new TextEncoder().encode('hello modudot pdf');
                const b2 = new Uint8Array([0, 1, 2, 255]);
                const blob = C.createZipBlob([
                    {name: '한글 문서.pdf', bytes: b1},
                    {name: '한글 문서.pdf', bytes: b2},
                    {name: '../evil.pdf', bytes: new TextEncoder().encode('safe')}
                ]);
                return Array.from(new Uint8Array(await blob.arrayBuffer()));
            }"""
        )
        z = zipfile.ZipFile(io.BytesIO(bytes(zip_bytes)))
        names = z.namelist()
        check(len(names) == 3, "ZIP STORE 생성: 항목 3개")
        check(z.testzip() is None, "ZIP CRC 검증 통과")
        check(names[0] == "한글 문서.pdf" and names[1] == "한글 문서 (1).pdf", "ZIP 중복 파일명 자동 구분 + UTF-8 파일명")
        check("/" not in names[2] and ".." not in names[2], "ZIP 경로 순회 파일명 정리")
        check(z.read(names[0]) == b"hello modudot pdf" and z.read(names[1]) == bytes([0, 1, 2, 255]), "ZIP 내용 일치")

        orient = page.evaluate(
            """async () => {
                const C = window.PdfToolCore;
                const a = new Uint8Array(await (await fetch('/tests/fixtures/photo-a.jpg')).arrayBuffer());
                const e = new Uint8Array(await (await fetch('/tests/fixtures/exif-rotated.jpg')).arrayBuffer());
                const p = new Uint8Array(await (await fetch('/tests/fixtures/photo-b.png')).arrayBuffer());
                return {clean: C.readJpegOrientation(a), exif: C.readJpegOrientation(e), png: C.readJpegOrientation(p)};
            }"""
        )
        check(orient["clean"] == 1 and orient["exif"] == 6 and orient["png"] == 1, "JPEG EXIF Orientation 판독 (정상 1 · 회전 6 · PNG 1)")

        print("== 3. 잘못된 파일 · 암호화 PDF 안내 (합치기 탭) ==")
        net_before = len(net_requests)
        page.set_input_files("#merge-input", [str(FIX / "note.txt")])
        page.wait_for_timeout(250)
        a = page.locator("#merge-alert").inner_text()
        check(page.locator("#merge-alert").is_visible() and "note.txt" in a and "PDF 파일" in a, "PDF 아닌 파일 거부 안내 + 파일명")
        check(page.locator("#merge-list > li").count() == 0, "잘못된 파일은 목록에 추가하지 않음")

        page.set_input_files("#merge-input", [str(FIX / "broken.pdf")])
        page.wait_for_timeout(300)
        a = page.locator("#merge-alert").inner_text()
        check("broken.pdf" in a and "PDF 파일을 읽지 못했습니다" in a, "손상된 PDF 안내")
        check(page.locator("#merge-list > li").count() == 0, "손상된 PDF는 목록에 추가하지 않음")

        page.set_input_files("#merge-input", [str(FIX / "encrypted.pdf")])
        page.wait_for_timeout(400)
        a = page.locator("#merge-alert").inner_text()
        check("encrypted.pdf" in a and "암호화된" in a and "비밀번호" in a, "암호화 PDF 친절한 한국어 안내")
        check(page.locator("#merge-list > li").count() == 0, "암호화 PDF는 목록에 추가하지 않음(크래시 없음)")
        check(not console_errors, "암호화·손상 파일 처리 중 페이지 오류 없음: " + " | ".join(console_errors[:3]))

        print("== 4. PDF 합치기 — 추가·페이지 수·순서 변경·합치기 ==")
        net_before = len(net_requests)
        page.set_input_files("#merge-input", [str(FIX / "sample-a.pdf"), str(FIX / "sample-b.pdf")])
        wait_merge_added(page, 2)
        added_reqs = [u for u in net_requests[net_before:] if not u.startswith("blob:")]
        check(len(added_reqs) == 0, f"업로드·확인 중 추가 네트워크 요청 0건 ({added_reqs[:2]})")
        check(not page.locator("#merge-alert").is_visible(), "정상 PDF 추가 시 경고 숨김")
        check("PDF 2개" in page.locator("#merge-summary").inner_text() and "총 5페이지" in page.locator("#merge-summary").inner_text(), "요약: PDF 2개 · 총 5페이지")
        items = page.locator("#merge-list > li")
        check(items.nth(0).locator(".file-name").inner_text() == "sample-a.pdf" and "3페이지" in items.nth(0).inner_text(), "첫 항목: sample-a.pdf · 3페이지 배지")
        check(items.nth(1).locator(".file-name").inner_text() == "sample-b.pdf" and "2페이지" in items.nth(1).inner_text(), "둘째 항목: sample-b.pdf · 2페이지 배지")
        check(items.nth(0).locator(".move-up").is_disabled() and items.nth(1).locator(".move-down").is_disabled(), "첫 항목 ↑·마지막 항목 ↓ 비활성")
        check(not page.locator("#merge-run").is_disabled(), "파일 추가 후 합치기 버튼 활성")

        items.nth(1).locator(".move-up").click()
        items = page.locator("#merge-list > li")
        check(items.nth(0).locator(".file-name").inner_text() == "sample-b.pdf" and items.nth(1).locator(".file-name").inner_text() == "sample-a.pdf", "▼▲ 순서 변경: sample-b가 위로")
        check(items.nth(0).locator(".file-index").inner_text() == "1" and items.nth(1).locator(".file-index").inner_text() == "2", "순서 번호 1·2 갱신")

        net_before = len(net_requests)
        fname, out1 = save_download(page, "#merge-run", "merged-ba.pdf")
        wait_status(page, "mergeStatus", "done")
        check(re.fullmatch(r"modudot-merged-\d{8}-\d{6}\.pdf", fname) is not None, f"합치기 파일명 형식 {fname}")
        pages1 = read_pdf_info(out1)
        check(len(pages1) == 5, f"합친 PDF 페이지 수 5 (실제 {len(pages1)})")
        check([p["text"] for p in pages1] == ["B-1", "B-2", "A-1", "A-2", "A-3"], f"바꾼 순서대로 페이지 구성 {[p['text'] for p in pages1]}")
        prog = page.locator("#merge-progress").inner_text()
        check("합치기 완료" in prog and "총 5페이지" in prog, "합치기 완료 상태 문구")
        check(len([u for u in net_requests[net_before:] if not u.startswith("blob:")]) == 0, "합치는 동안 네트워크 요청 0건")

        items = page.locator("#merge-list > li")
        items.nth(0).locator(".move-down").click()
        items = page.locator("#merge-list > li")
        check(items.nth(0).locator(".file-name").inner_text() == "sample-a.pdf", "다시 원래 순서로 복원")
        fname2, out2 = save_download(page, "#merge-run", "merged-ab.pdf")
        wait_status(page, "mergeStatus", "done")
        pages2 = read_pdf_info(out2)
        check([p["text"] for p in pages2] == ["A-1", "A-2", "A-3", "B-1", "B-2"], f"원래 순서 합치기 {[p['text'] for p in pages2]}")

        page.set_input_files("#merge-input", [str(FIX / "sample-c.pdf")])
        wait_merge_added(page, 3)
        check("PDF 3개" in page.locator("#merge-summary").inner_text() and "총 6페이지" in page.locator("#merge-summary").inner_text(), "세 번째 PDF 추가: 3개 · 총 6페이지")
        items = page.locator("#merge-list > li")
        items.nth(2).locator(".remove-item").click()
        wait_merge_added(page, 2)
        check("총 5페이지" in page.locator("#merge-summary").inner_text(), "항목 삭제 후 총 5페이지로 복귀")

        page.click("#merge-clear")
        check(page.locator("#merge-list > li").count() == 0 and page.locator("#merge-empty").is_visible() and page.locator("#merge-run").is_disabled(), "전체 삭제 후 빈 상태")

        print("== 5. 파일명 XSS 안전성 ==")
        evil_name = "<img src=x onerror=window.__xss=1>.pdf"
        evil_file = TMP / evil_name
        shutil.copyfile(FIX / "sample-a.pdf", evil_file)
        page.set_input_files("#merge-input", [str(evil_file)])
        wait_merge_added(page, 1)
        check(page.evaluate("() => window.__xss === undefined"), "파일명 스크립트 주입 실행 안 됨")
        check(page.locator("#merge-list .file-name img").count() == 0, "파일명이 HTML로 해석되지 않음")
        check("<img src=x" in page.locator("#merge-list .file-name").inner_text(), "파일명 원문 그대로 텍스트 표시")
        page.click("#merge-clear")

        print("== 6. PDF 나누기 · 페이지 추출 ==")
        page.click("#tab-split")
        check(page.locator("#tab-split").get_attribute("aria-selected") == "true" and page.locator("#panel-split").is_visible(), "나누기 탭 열림")
        check(page.locator("#split-run").is_disabled(), "PDF 없을 때 추출 버튼 비활성")

        page.set_input_files("#split-input", [str(FIX / "encrypted.pdf")])
        page.wait_for_timeout(400)
        check("암호화된" in page.locator("#split-alert").inner_text(), "나누기 탭에서도 암호화 PDF 안내")

        page.set_input_files("#split-input", [str(FIX / "sample-a.pdf")])
        wait_until(page, "() => document.querySelectorAll('#split-results > li').length === 0 && document.getElementById('split-range').value === '1-3' && document.documentElement.dataset.splitBusy !== 'true'")
        info = page.locator("#split-doc-info").inner_text()
        check("sample-a.pdf" in info and "3페이지" in info, "선택한 PDF 정보(파일명·페이지 수)")
        check(page.locator("#split-range").input_value() == "1-3", "페이지 범위 기본값 1-3")
        check("총 3페이지 중 3페이지" in page.locator("#split-range-summary").inner_text(), "기본 범위 요약")
        check(page.locator("#split-range-chips .page-chip").count() == 3, "선택 페이지 칩 3개")

        page.fill("#split-range", "5")
        check("전체 3페이지를 넘습니다" in page.locator("#split-range-summary").inner_text() and page.locator("#split-run").is_disabled(), "범위 초과: 빨간 안내 + 버튼 비활성")
        page.fill("#split-range", "3-1")
        check("시작 페이지" in page.locator("#split-range-summary").inner_text() and page.locator("#split-run").is_disabled(), "거꾸로 범위 안내")
        page.fill("#split-range", "abc")
        check("올바른 페이지 범위가 아닙니다" in page.locator("#split-range-summary").inner_text(), "문자 입력 안내")
        page.click("#split-all")
        check(page.locator("#split-range").input_value() == "1-3", "전체 페이지 버튼")

        page.fill("#split-range", "1, 3")
        check(page.locator("#split-range-summary").inner_text().startswith("총 3페이지 중 2페이지"), "범위 1, 3 → 2페이지 선택")
        fname, out3 = save_download(page, "#split-run", "split-single.pdf")
        wait_status(page, "splitStatus", "done-single")
        check(fname == "sample-a_p1_3.pdf", f"단일 추출 파일명 {fname}")
        pages3 = read_pdf_info(out3)
        check(len(pages3) == 2 and [p["text"] for p in pages3] == ["A-1", "A-3"], f"추출 페이지 {[p['text'] for p in pages3]}")
        check(page.locator("#split-results > li").count() == 1, "결과 목록 1개")
        check(page.locator("#split-zip-btn").is_disabled(), "결과 1개일 때 ZIP 버튼 비활성")

        page.select_option("#split-mode", "groups")
        page.fill("#split-range", "1-2, 3")
        check("범위 2개 → 파일 2개" in page.locator("#split-range-summary").inner_text(), "범위별 분리 요약")
        page.click("#split-run")
        wait_status(page, "splitStatus", "done-multi")
        res_items = page.locator("#split-results > li")
        check(res_items.count() == 2, "범위별 분리 결과 2개")
        check(res_items.nth(0).locator(".file-name").inner_text() == "sample-a_p1-2.pdf" and res_items.nth(1).locator(".file-name").inner_text() == "sample-a_p3.pdf", "범위별 결과 파일명")
        check("2페이지" in res_items.nth(0).inner_text() and "1페이지" in res_items.nth(1).inner_text(), "결과별 페이지 수 배지")
        check(not page.locator("#split-zip-btn").is_disabled(), "결과 2개 → ZIP 버튼 활성")
        fname, out4 = save_download(page, "#split-results > li:nth-child(1) .download-split", "split-group-1.pdf")
        check(fname == "sample-a_p1-2.pdf", "개별 결과 다운로드 파일명")
        pages4 = read_pdf_info(out4)
        check([p["text"] for p in pages4] == ["A-1", "A-2"], f"그룹 1 내용 {[p['text'] for p in pages4]}")

        fname, zip1 = save_download(page, "#split-zip-btn", "split-groups.zip")
        check(re.fullmatch(r"modudot-split-\d{8}-\d{6}\.zip", fname) is not None, f"ZIP 파일명 형식 {fname}")
        zz = zipfile.ZipFile(zip1)
        check(zz.testzip() is None, "ZIP CRC 통과")
        check(sorted(zz.namelist()) == ["sample-a_p1-2.pdf", "sample-a_p3.pdf"], f"ZIP 구성 {sorted(zz.namelist())}")
        zp = read_pdf_info_bytes(zz.read("sample-a_p3.pdf"))
        check(len(zp) == 1 and zp[0]["text"] == "A-3", "ZIP 안 PDF 내용")

        page.select_option("#split-mode", "each")
        check(page.locator("#split-range").is_disabled(), "1페이지씩 모드에서 범위 입력 비활성")
        check("전체 3페이지 → 파일 3개" in page.locator("#split-range-summary").inner_text(), "전체 1페이지씩 요약")
        page.click("#split-run")
        wait_status(page, "splitStatus", "done-multi")
        res_items = page.locator("#split-results > li")
        check(res_items.count() == 3, "전체 분리 결과 3개")
        check([res_items.nth(i).locator(".file-name").inner_text() for i in range(3)] == ["sample-a_p1.pdf", "sample-a_p2.pdf", "sample-a_p3.pdf"], "1페이지씩 파일명 p1·p2·p3")
        fname, zip2 = save_download(page, "#split-zip-btn", "split-each.zip")
        zz2 = zipfile.ZipFile(zip2)
        check(zz2.testzip() is None and sorted(zz2.namelist()) == ["sample-a_p1.pdf", "sample-a_p2.pdf", "sample-a_p3.pdf"], "1페이지씩 ZIP 3개 구성")
        zp2 = read_pdf_info_bytes(zz2.read("sample-a_p2.pdf"))
        check(len(zp2) == 1 and zp2[0]["text"] == "A-2", "1페이지씩 ZIP 내부 PDF 내용")
        page.click("#split-clear")
        check(page.locator("#split-results > li").count() == 0 and page.locator("#split-empty").is_visible() and page.locator("#split-zip-btn").is_disabled(), "결과 비우기")

        print("== 7. PDF 회전 — 전체/선택 페이지 · 90/180/270 ==")
        page.click("#tab-rotate")
        check(page.locator("#tab-rotate").get_attribute("aria-selected") == "true" and page.locator("#panel-rotate").is_visible(), "회전 탭 열림")
        check(page.locator("#rotate-run").is_disabled(), "PDF 없을 때 회전 버튼 비활성")
        page.set_input_files("#rotate-input", [str(FIX / "rotate-sample.pdf")])
        wait_until(page, "() => document.querySelectorAll('#rotate-preview .rotate-chip').length === 2 && document.documentElement.dataset.rotateBusy !== 'true'")
        chips = page.locator("#rotate-preview .rotate-chip").all_inner_texts()
        check(chips[0].strip() == "1페이지 · 90° → 180°" and chips[1].strip() == "2페이지 · 0° → 90°", f"기본(전체 90°): 기존 90°에 더해 180° {chips}")
        check("전체 2페이지를 90° 시계 방향" in page.locator("#rotate-summary").inner_text(), "전체 90° 요약")
        fname, out5 = save_download(page, "#rotate-run", "rot-all90.pdf")
        wait_status(page, "rotateStatus", "done")
        check(fname == "rotate-sample-rotated.pdf", f"회전 결과 파일명 {fname}")
        p5 = read_pdf_info(out5)
        check([p["rotation"] for p in p5] == [180, 90], f"전체 90° 회전 결과 각도 {[p['rotation'] for p in p5]}")
        check("회전" in page.locator("#rotate-status").inner_text() and "2페이지" in page.locator("#rotate-status").inner_text(), "회전 완료 상태 문구")

        page.check('input[name="rotate-target"][value="selected"]')
        check(page.locator("#rotate-range-wrap").is_visible(), "선택 페이지 범위 입력 표시")
        page.fill("#rotate-range", "2")
        chips = page.locator("#rotate-preview .rotate-chip").all_inner_texts()
        check(chips[0].strip() == "1페이지 · 90°" and chips[1].strip() == "2페이지 · 0° → 90°", f"선택 페이지 2만 대상 {chips}")
        check(page.locator("#rotate-range-chips .page-chip").count() == 1, "선택 페이지 칩 1개")
        page.fill("#rotate-range", "5")
        check("전체 2페이지를 넘습니다" in page.locator("#rotate-range-summary").inner_text() and page.locator("#rotate-run").is_disabled(), "회전 범위 초과 안내 + 버튼 비활성")
        page.fill("#rotate-range", "2")
        page.check('input[name="rotate-angle"][value="270"]')
        chips = page.locator("#rotate-preview .rotate-chip").all_inner_texts()
        check(chips[0].strip() == "1페이지 · 90°" and chips[1].strip() == "2페이지 · 0° → 270°", f"270° 선택 미리보기 {chips}")
        fname, out6 = save_download(page, "#rotate-run", "rot-p2-270.pdf")
        wait_status(page, "rotateStatus", "done")
        p6 = read_pdf_info(out6)
        check([p["rotation"] for p in p6] == [90, 270], f"선택 페이지 270° 결과 각도 {[p['rotation'] for p in p6]}")
        check([p["text"] for p in p6] == ["A-1", "A-2"], "회전 후 페이지 내용 유지")

        page.check('input[name="rotate-target"][value="all"]')
        page.check('input[name="rotate-angle"][value="180"]')
        check(page.locator("#rotate-range-wrap").is_hidden(), "전체 페이지 선택 시 범위 입력 숨김")
        fname, out7 = save_download(page, "#rotate-run", "rot-all180.pdf")
        wait_status(page, "rotateStatus", "done")
        p7 = read_pdf_info(out7)
        check([p["rotation"] for p in p7] == [270, 180], f"전체 180° 결과 각도 (90+180=270, 0+180=180) {[p['rotation'] for p in p7]}")
        page.check('input[name="rotate-angle"][value="90"]')

        print("== 8. 이미지 → PDF — 순서·A4/원본·여백·EXIF 방향·투명 ==")
        page.click("#tab-img")
        check(page.locator("#tab-img").get_attribute("aria-selected") == "true" and page.locator("#panel-img").is_visible(), "이미지→PDF 탭 열림")
        check(page.locator("#img-run").is_disabled(), "이미지 없을 때 PDF 버튼 비활성")
        page.set_input_files("#img-input", [str(FIX / "note.txt")])
        page.wait_for_timeout(250)
        check("JPG · PNG · WebP" in page.locator("#img-alert").inner_text(), "이미지 아닌 파일 거부 안내")
        check(page.locator("#img-list > li").count() == 0, "거부 파일은 목록에 추가 안 함")

        net_before = len(net_requests)
        page.set_input_files("#img-input", [
            str(FIX / "photo-a.jpg"), str(FIX / "photo-b.png"), str(FIX / "photo-c.webp"),
            str(FIX / "transparent.webp"), str(FIX / "exif-rotated.jpg")
        ])
        wait_until(page, "() => document.querySelectorAll('#img-list > li').length === 5 && document.documentElement.dataset.imgBusy !== 'true'", timeout=40000)
        check(len([u for u in net_requests[net_before:] if not u.startswith("blob:")]) == 0, "이미지 준비 중 네트워크 요청 0건")
        check(not page.locator("#img-alert").is_visible(), "정상 이미지 추가 시 경고 숨김")
        check("이미지 5장" in page.locator("#img-summary").inner_text(), "요약: 이미지 5장")
        its = page.locator("#img-list > li")
        t0 = its.nth(0).inner_text()
        check("photo-a.jpg" in t0 and "JPG" in t0 and "1200 × 900px" in t0, "1번 항목: JPG · 1200×900")
        t1 = its.nth(1).inner_text()
        check("photo-b.png" in t1 and "PNG" in t1 and "800 × 600px" in t1, "2번 항목: PNG · 800×600")
        t2 = its.nth(2).inner_text()
        check("photo-c.webp" in t2 and "WebP" in t2 and "1600 × 1200px" in t2, "3번 항목: WebP · 1600×1200")
        t3 = its.nth(3).inner_text()
        check("transparent.webp" in t3 and "투명 배경 유지" in t3 and "300 × 200px" in t3, "4번 항목: 투명 WebP → PNG 유지")
        t4 = its.nth(4).inner_text()
        check("exif-rotated.jpg" in t4 and "EXIF 방향 보정" in t4 and "800 × 1200px" in t4, "5번 항목: EXIF 방향 보정 후 800×1200")
        thumbs_ok = page.evaluate(
            "() => Array.from(document.querySelectorAll('#img-list .thumb img')).every(i => i.complete && i.naturalWidth > 0)"
        )
        check(thumbs_ok, "썸네일 5장 모두 로드(blob URL)")

        its.nth(1).locator(".move-up").click()
        its = page.locator("#img-list > li")
        check("photo-b.png" in its.nth(0).inner_text() and "photo-a.jpg" in its.nth(1).inner_text(), "이미지 순서 변경: photo-b가 위로")
        its.nth(1).locator(".move-up").click()  # 원래 순서로 복원
        its = page.locator("#img-list > li")
        check("photo-a.jpg" in its.nth(0).inner_text(), "이미지 순서 복원")

        check(page.locator("#img-pagesize").input_value() == "a4-portrait" and page.locator("#img-margin").input_value() == "0", "기본 설정: A4 세로 · 여백 0mm")
        fname, out8 = save_download(page, "#img-run", "img-a4.pdf")
        wait_status(page, "imgStatus", "done")
        check(re.fullmatch(r"modudot-images-\d{8}-\d{6}\.pdf", fname) is not None, f"다중 이미지 PDF 파일명 {fname}")
        info8 = image_bboxes(out8)
        check(len(info8) == 5, f"이미지 5장 → 5페이지 ({len(info8)})")
        check(all(near(pg["w"], A4_W, 0.2) and near(pg["h"], A4_H, 0.2) for pg in info8), "모든 페이지 A4 세로 크기")
        b0 = info8[0]["bboxes"][0]
        exp_y0 = (A4_H - A4_W * 0.75) / 2
        check(near(b0[0], 0, 0.2) and near(b0[2], A4_W, 0.2) and near(b0[1], exp_y0, 0.5) and near(b0[3], exp_y0 + A4_W * 0.75, 0.5), f"1번(1200×900) A4 꽉 차게·가운데 배치 {tuple(round(v, 1) for v in b0)}")
        b2 = info8[2]["bboxes"][0]
        check(near(b2[2] - b2[0], A4_W, 0.2) and near(b2[3] - b2[1], A4_W * 0.75, 0.2), f"3번(1600×1200) 비율 유지 {round(b2[2]-b2[0],1)}×{round(b2[3]-b2[1],1)}")
        check(any(s != 0 for s in info8[3]["smasks"]) and info8[3]["smasks"], f"4번 투명 WebP → 알파(SMask) 유지 {info8[3]['smasks']}")
        b4 = info8[4]["bboxes"][0]
        check(near(b4[2] - b4[0], A4_H * (800 / 1200), 0.6) and near(b4[3] - b4[1], A4_H, 0.6), f"5번 EXIF 사진이 세로로 보정되어 A4에 세로로 채워짐 {round(b4[2]-b4[0],1)}×{round(b4[3]-b4[1],1)}")
        red_px = render_pixel(out8, 4, 480, 420)
        blue_px = render_pixel(out8, 4, 115, 420)
        check(red_px[0] > 140 and red_px[0] > red_px[2] + 40, f"EXIF 6: 회전 후 오른쪽이 빨강(저장 상단) {red_px}")
        check(blue_px[2] > 140 and blue_px[2] > blue_px[0] + 40, f"EXIF 6: 회전 후 왼쪽이 파랑(저장 하단) {blue_px}")
        prog = page.locator("#img-progress").inner_text()
        check("A4 세로" in prog and "여백 0mm" in prog and "5장" in prog, "이미지 변환 완료 문구")

        page.select_option("#img-pagesize", "a4-landscape")
        page.select_option("#img-margin", "10")
        check("A4 가로" in page.locator("#img-page-hint").inner_text() and "여백 10mm" in page.locator("#img-page-hint").inner_text(), "A4 가로 · 여백 10mm 힌트 갱신")
        fname, out9 = save_download(page, "#img-run", "img-a4-landscape-margin.pdf")
        wait_status(page, "imgStatus", "done")
        info9 = image_bboxes(out9)
        check(near(info9[0]["w"], A4_H, 0.2) and near(info9[0]["h"], A4_W, 0.2), "A4 가로 페이지 크기")
        b9 = info9[0]["bboxes"][0]
        check(near(b9[0] - 0, (A4_H - 20 * MM - (A4_W - 20 * MM) * (1200 / 900)) / 2 + 10 * MM, 1.0) or near(b9[0], 10 * MM + (A4_H - 20 * MM - (A4_W - 20 * MM) * (1200 / 900)) / 2, 1.0), f"A4 가로 여백 10mm 안쪽 가운데 배치 {tuple(round(v,1) for v in b9)}")
        check(near(b9[3] - b9[1], A4_W - 20 * MM, 0.6) and b9[0] > 10 * MM - 0.5 and b9[2] < A4_H - 10 * MM + 0.5 and b9[1] > 10 * MM - 0.5 and b9[3] < A4_W - 10 * MM + 0.5, "여백 10mm 안으로 이미지 제한")

        page.click("#img-clear")
        check(page.locator("#img-list > li").count() == 0 and page.locator("#img-empty").is_visible() and page.locator("#img-run").is_disabled(), "이미지 전체 삭제")
        page.set_input_files("#img-input", [str(FIX / "photo-b.png")])
        wait_until(page, "() => document.querySelectorAll('#img-list > li').length === 1 && document.documentElement.dataset.imgBusy !== 'true'")
        page.select_option("#img-pagesize", "original")
        page.select_option("#img-margin", "0")
        check("원본" in page.locator("#img-page-hint").inner_text() and "96dpi" in page.locator("#img-page-hint").inner_text(), "원본 맞춤 힌트")
        fname, out10 = save_download(page, "#img-run", "img-original.pdf")
        wait_status(page, "imgStatus", "done")
        check(fname == "photo-b-to-pdf.pdf", f"이미지 1장 PDF 파일명 {fname}")
        info10 = image_bboxes(out10)
        check(len(info10) == 1 and near(info10[0]["w"], 600, 0.2) and near(info10[0]["h"], 450, 0.2), f"원본 맞춤 800×600px → 600×450pt ({info10[0]['w']:.1f}×{info10[0]['h']:.1f})")
        b10 = info10[0]["bboxes"][0]
        check(near(b10[0], 0, 0.2) and near(b10[1], 0, 0.2) and near(b10[2], 600, 0.2) and near(b10[3], 450, 0.2), "원본 맞춤: 이미지가 페이지 전체 차지")
        page.click("#img-clear")

        print("== 9. 탭 접근성 · 키보드 · 빈 상태 ==")
        page.click("#tab-merge")
        page.focus("#tab-merge")
        page.keyboard.press("ArrowRight")
        check(page.locator("#tab-split").get_attribute("aria-selected") == "true", "탭 방향키 이동 → 나누기")
        page.keyboard.press("End")
        check(page.locator("#tab-img").get_attribute("aria-selected") == "true", "End 키 → 마지막 탭")
        page.keyboard.press("Home")
        check(page.locator("#tab-merge").get_attribute("aria-selected") == "true", "Home 키 → 첫 탭")
        check(page.locator("#tab-merge").get_attribute("data-tab") == "merge", "첫 탭은 합치기")

        print("== 10. 모바일·데스크톱 가로 넘침 (실제 내용 포함) ==")
        # 390 폭에서 실제 목록이 있는 상태로 검사하기 위해 PDF 2개·이미지 1장 추가
        page.set_input_files("#merge-input", [str(FIX / "sample-a.pdf"), str(FIX / "sample-b.pdf")])
        wait_merge_added(page, 2)
        page.click("#tab-img")
        page.set_input_files("#img-input", [str(FIX / "photo-a.jpg")])
        wait_until(page, "() => document.querySelectorAll('#img-list > li').length === 1 && document.documentElement.dataset.imgBusy !== 'true'")

        for w, h in [(320, 700), (390, 844), (414, 896)]:
            page.set_viewport_size({"width": w, "height": h})
            for tab in ["merge", "split", "rotate", "img"]:
                page.click(f"#tab-{tab}")
                m = page.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
                check(m["doc"] <= m["w"] and m["body"] <= m["w"], f"모바일 {w}px · {tab} 탭 가로 넘침 0 (doc={m['doc']}, w={m['w']})")
            page.click("#tab-merge")
            page.click('.nav-tools > summary[aria-controls="modudot-menu-life"]')
            links = page.locator("#modudot-menu-life a:visible").count()
            check(links == 9, f"모바일 {w}px 드롭다운 9개 항목 표시")
            page.keyboard.press("Escape")
        page.set_viewport_size({"width": 1280, "height": 900})
        page.click("#tab-merge")
        od = page.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
        check(od["doc"] <= od["w"] and od["body"] <= od["w"], "데스크톱 1280px(목록 포함) 가로 넘침 0")

        print("== 11. 스크린샷 ==")
        page.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 72); }")
        page.wait_for_timeout(150)
        desk = VERIFY_CANDIDATE / "pdftool-desktop.png"
        page.screenshot(path=str(desk))
        page.set_viewport_size({"width": 390, "height": 844})
        page.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 66); }")
        page.wait_for_timeout(150)
        mob = VERIFY_CANDIDATE / "pdftool-mobile.png"
        page.screenshot(path=str(mob))
        check(desk.exists() and desk.stat().st_size > 10000, f"데스크톱 스크린샷 {desk}")
        check(mob.exists() and mob.stat().st_size > 5000, f"모바일 스크린샷 {mob}")
        page.set_viewport_size({"width": 1280, "height": 900})

        print("== 12. PDF 생성·편집기 페이지 연결 · 문서 유형 전환 · 기본 상태 ==")
        page.click('.page-switch a[href="./invoice.html"]')
        page.wait_for_url("**/invoice.html")
        page.wait_for_function("() => window.PDFLib && window.PdfInvoiceCore && document.documentElement.dataset.invoiceReady === 'true'")
        check(page.url.endswith("/invoice.html"), "메인 상단 전환 탭 → invoice.html 이동")

        inv = ctx.new_page()
        attach(inv, "invoice")
        inv.route("**/*", block_external)
        inv_requests = []
        inv.on("request", lambda req: inv_requests.append((req.url, req.method)))
        dialogs = []
        inv.on("dialog", lambda d: (dialogs.append(d.message), d.dismiss()))
        inv.goto(f"{BASE}/invoice.html", wait_until="load")
        inv.wait_for_function("() => window.PDFLib && window.PdfInvoiceCore && document.documentElement.dataset.invoiceReady === 'true'")
        inv.wait_for_timeout(150)

        check("견적서" in inv.title() and "PDF 생성·편집기" in inv.title(), "invoice.html title에 견적서·PDF 생성·편집기 포함")
        check("100% 기기 내부 처리" in inv.locator(".trust-badge").inner_text(), "문서 페이지 100% 기기 내부 처리 배지")
        check(inv.locator("#modudot-menu-life a").all_text_contents() == ["생활·금융 계산기", "계약·서류 점검", "오늘 환율", "이미지 편집기", "PDF 생성·편집기", "엑셀·CSV 변환기", "QR 생성기", "SEO·마케팅 도구", "네트워크·보안 도구"], "문서 페이지 모두닷 서비스 메뉴 9개 순서")
        check(inv.locator("#modudot-menu-life").locator('a[aria-current="page"]').text_content() == "PDF 생성·편집기", "문서 페이지 현재 서비스 표시")
        inv.click('.nav-tools > summary[aria-controls="modudot-menu-life"]')
        check(inv.locator("#modudot-menu-life a:visible").count() == 9, "문서 페이지 드롭다운 9개 항목")
        inv.keyboard.press("Escape")
        check(not inv.locator("#modudot-menu-life").is_visible(), "문서 페이지 드롭다운 Escape 닫힘")
        check("문서·견적서 PDF 생성" in inv.locator('.page-switch a[aria-current="page"]').inner_text(), "문서 페이지 전환 탭 현재 = 문서·견적서 PDF 생성")
        switch_back = inv.locator('.page-switch a[href="./index.html"]')
        check(switch_back.count() == 1 and "PDF 정리·합치기" in switch_back.inner_text(), "문서 페이지 → PDF 정리·합치기 링크")

        check(inv.locator("#doctype-quote").is_checked(), "기본 문서 유형 = 견적서")
        check(re.sub(r"\s+", "", inv.locator(".doc-title").first.inner_text()) == "견적서", "미리보기 제목 = 견 적 서")
        check(inv.locator("#doc-date2-label").inner_text() == "유효기간", "견적서 두 번째 날짜 라벨 = 유효기간")
        check(inv.locator("#preview-sheets .doc-sheet").count() == 1, "기본 미리보기 1페이지")
        sheet_metrics = inv.evaluate("() => { const s = document.querySelector('.doc-sheet'); return {w: s.offsetWidth, h: s.offsetHeight}; }")
        check(sheet_metrics["w"] == 794 and sheet_metrics["h"] == 1123, f"A4 미리보기 794×1123px ({sheet_metrics})")
        bb = inv.locator("#preview-sheets .doc-sheet").first.bounding_box()
        st = inv.locator("#preview-stage").bounding_box()
        check(bb["width"] <= st["width"] + 1 and bb["height"] <= st["height"] + 1, "미리보기가 패널 폭 안에 맞게 축소 표시")
        today_iso = inv.evaluate("() => PdfInvoiceCore.todayISO()")
        today_kor = inv.evaluate("() => PdfInvoiceCore.formatDateKor(PdfInvoiceCore.todayISO())")
        check(inv.locator("#doc-date").input_value() == today_iso, f"작성일 기본값 = 오늘 ({today_iso})")
        check(inv.locator("#doc-date2").input_value() == inv.evaluate("iso => PdfInvoiceCore.addDaysISO(iso, 30)", today_iso), "견적서 유효기간 기본값 = 오늘+30일")
        sum0 = inv.evaluate("() => ['sum-supply','sum-vat','sum-total','sum-korean'].map(id => document.getElementById(id).textContent)")
        check(sum0 == ["0원", "0원", "0원", "일금 영 원정"], f"샘플 미리 채움 없는 빈 견적 합계 0원 {sum0}")
        check(inv.locator("#sup-name").input_value() == "" and inv.locator("#doc-number").input_value() == "", "견적서 첫 화면 입력값 빈 칸(샘플 미리 채움 없음)")
        check(inv.locator(".doc-items tbody tr").count() == 1 and "품목을 추가하면" in inv.locator(".doc-items tbody").inner_text(), "빈 견적 미리보기 안내 행(품목 없음)")
        inv.click("#btn-sample")
        inv.wait_for_timeout(150)
        sum0 = inv.evaluate("() => ['sum-supply','sum-vat','sum-total','sum-korean'].map(id => document.getElementById(id).textContent)")
        check(sum0 == ["7,800,000원", "780,000원", "8,580,000원", "일금 팔백오십팔만 원정"], f"샘플 견적 자동 합계 {sum0}")
        check(inv.locator(".doc-totals .total-value").all_inner_texts() == ["7,800,000원", "780,000원", "8,580,000원"], "미리보기 합계 3칸 값 일치")
        check(inv.locator(".doc-korean-amount").inner_text() == "일금 팔백오십팔만 원정", "미리보기 한글 금액 표기")
        check(inv.locator(".doc-items tbody tr").count() == 3, "미리보기 품목 3행")
        check("정보보안 컨설팅 용역" in inv.locator(".doc-items tbody tr").first.inner_text(), "첫 품목명 미리보기 반영")
        check("주식회사 미래솔루션" in inv.locator(".doc-recipient").inner_text(), "수신(공급받는 자) 미리보기 반영")
        check("123-45-67890" in inv.locator(".doc-party").inner_text(), "공급자 사업자등록번호 미리보기 반영")
        secrets = ["미래솔루션", "모두테크", "Q-2026", "정보보안 컨설팅", "sales@example.com"]
        check(not any(any(s in u for s in secrets) for u, _m in inv_requests), "문서 입력값이 어떤 요청 URL에도 실리지 않음")
        check(all(_m == "GET" for u, _m in inv_requests if u.startswith(BASE)), "invoice 페이지는 로컬 GET 요청만 사용")

        print("== 13. 견적서 코어 함수 — 한글 금액 · 부가세 3모드 · 자동 하이픈 · 날짜/문서번호 ==")
        core = inv.evaluate("""() => {
            const C = window.PdfInvoiceCore;
            const words = [0, 1, 10, 10000, 1100000, 8580000, 1234567, 100000000, 100000001, 1000000000000].map(n => C.numberToKoreanWords(n));
            const items = [{qty: '2', unitPrice: '100000'}, {qty: '1', unitPrice: '50000'}];
            const ex = C.computeTotals(items, 'excluded');
            const inc = C.computeTotals(items, 'included');
            const exm = C.computeTotals(items, 'exempt');
            return {
                words,
                korean: C.koreanAmount(1100000),
                korean0: C.koreanAmount(0),
                biz: ['123', '1234', '1234567890', '12345678901234'].map(v => C.formatBizNumber(v)),
                phones: ['01012345678', '0212345678', '021234567', '0311234567', '03112345678', '15881234', '+82 10-1234-5678', '내선 123'].map(v => C.formatPhone(v)),
                dates: [C.formatDateKor('2026-12-26'), C.addDaysISO('2026-12-26', 30), C.addDaysISO('2026-12-26', 7), C.formatDateKor('2026-02-30')],
                docNums: ['quote', 'statement', 'general'].map(t => C.generateDocNumber(t, new Date(2026, 11, 26, 14, 38))),
                ex: {supply: ex.supply, vat: ex.vat, total: ex.total, korean: ex.korean, amounts: ex.amounts, label: ex.vatLabel},
                inc: {supply: inc.supply, vat: inc.vat, total: inc.total, label: inc.vatLabel},
                exm: {supply: exm.supply, vat: exm.vat, total: exm.total, label: exm.vatLabel},
                rounding: [C.computeTotals([{qty: '1', unitPrice: '335'}], 'excluded').vat, C.computeTotals([{qty: '1', unitPrice: '1000'}], 'included').supply],
                stampBad: [
                    C.validateStampFile({name: 'a.gif', type: 'image/gif', size: 100}).ok,
                    C.validateStampFile({name: 'a.png', type: 'image/png', size: 6 * 1024 * 1024}).ok,
                    C.validateStampFile({name: 'a.png', type: 'image/png', size: 1000}).ok
                ],
                safe: C.safeFileName('견적서/Q:2026*?.pdf')
            };
        }""")
        check(core["words"] == ["영", "일", "일십", "일만", "일백일십만", "팔백오십팔만", "일백이십삼만사천오백육십칠", "일억", "일억일", "일조"], f"한글 금액 어절 변환 {core['words']}")
        check(core["korean"] == "일금 일백일십만 원정", f"1,100,000 → {core['korean']}")
        check(core["korean0"] == "일금 영 원정", "0원 한글 표기")
        check(core["biz"] == ["123", "123-4", "123-45-67890", "123-45-67890"], f"사업자등록번호 자동 하이픈 {core['biz']}")
        check(core["phones"] == ["010-1234-5678", "02-1234-5678", "02-123-4567", "031-123-4567", "031-1234-5678", "1588-1234", "010-1234-5678", "내선 123"], f"전화번호 자동 하이픈 {core['phones']}")
        check(core["dates"] == ["2026. 12. 26.", "2027-01-25", "2027-01-02", ""], f"날짜 도우미 {core['dates']}")
        check(core["docNums"] == ["Q-20261226-1438", "S-20261226-1438", "G-20261226-1438"], f"문서번호 자동 생성 {core['docNums']}")
        ex, inc, exm = core["ex"], core["inc"], core["exm"]
        check(ex["supply"] == 250000 and ex["vat"] == 25000 and ex["total"] == 275000 and ex["amounts"] == [200000, 50000], f"부가세 별도(10% 가산) 250,000 → {ex}")
        check(ex["korean"] == "일금 이십칠만오천 원정", f"별도 모드 한글 금액 {ex['korean']}")
        check(ex["label"] == "부가세 (10% 별도)" and inc["label"] == "부가세 (10% 포함)" and exm["label"] == "부가세 (면세)", "부가세 모드별 라벨")
        check(inc["supply"] == 227273 and inc["vat"] == 22727 and inc["total"] == 250000, f"부가세 포함(역산) 250,000 → {inc}")
        check(exm["supply"] == 250000 and exm["vat"] == 0 and exm["total"] == 250000, f"부가세 면세(0%) 250,000 → {exm}")
        check(core["rounding"] == [34, 909], f"원 단위 반올림(33.5→34, 1000/1.1→909) {core['rounding']}")
        check(core["stampBad"] == [False, False, True], "도장 파일 검증(GIF 거부·5MB 초과 거부·PNG 허용)")
        check(not any(ch in core["safe"] for ch in '/:*?"<>|') and core["safe"].endswith(".pdf"), f"파일명 정리 {core['safe']!r}")

        print("== 14. 문서 유형 전환(견적서 ↔ 거래명세서 ↔ 일반 문서) · 샘플 데이터 ==")
        inv.click('label[for="doctype-statement"]')
        inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'statement'")
        check(re.sub(r"\s+", "", inv.locator(".doc-title").first.inner_text()) == "거래명세서", "거래명세서 전환: 제목")
        check(inv.locator("#doc-date2-label").inner_text() == "납기일", "거래명세서 전환: 날짜 라벨 = 납기일")
        check("위와 같이 거래 내역을 명세합니다" in inv.locator(".doc-closing").inner_text(), "거래명세서 전환: 마무리 문구")
        check(inv.locator(".doc-meta-right").inner_text().startswith("납기일:"), "거래명세서 전환: 머리 줄 라벨")
        inv.click('label[for="doctype-general"]')
        inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'general'")
        check(inv.locator("#panel-invoice-fields").is_hidden() and inv.locator("#panel-general-fields").is_visible(), "일반 문서 전환: 입력 패널 교체")
        check(inv.locator(".doc-sheet-general").count() == 1 and inv.locator(".gen-placeholder").is_visible(), "일반 문서 전환: 자유 양식 미리보기 + 빈 안내")
        check("본문 내용을 입력하면" in inv.locator(".gen-placeholder").inner_text(), "일반 문서 빈 상태 문구")
        inv.click("#btn-sample")
        inv.wait_for_function("() => document.querySelector('.gen-title') && document.querySelector('.gen-title').textContent.includes('사무실 출입 통제 시간 변경 안내')")
        check(inv.locator("#gen-title").input_value() == "사무실 출입 통제 시간 변경 안내", "일반 문서 샘플 제목 입력")
        check(inv.locator(".gen-title").inner_text() == "사무실 출입 통제 시간 변경 안내", "일반 문서 샘플 제목 미리보기")
        gtext = inv.locator(".doc-sheet-general").inner_text()
        check("연말 보안 점검" in gtext and "출입 가능 시간" in gtext and "내선 1234" in gtext, "일반 문서 샘플 본문 미리보기")
        check(inv.locator(".gen-tr").count() == 4, f"일반 문서 선택형 표 1머리+3행 ({inv.locator('.gen-tr').count()})")
        check(inv.locator(".gen-thead").inner_text().replace("\n", " ").find("항목") >= 0 and "내용" in inv.locator(".gen-thead").inner_text(), "일반 문서 표 머리글")
        gmeta = inv.locator(".gen-meta").inner_text()
        check("수신: 전 직원" in gmeta and "작성자: 운영지원팀" in gmeta and f"작성일: {today_kor}" in gmeta, "일반 문서 메타(수신·작성자·작성일)")
        check("모두테크 운영지원팀" in inv.locator(".gen-footer").inner_text(), "일반 문서 하단 각주")
        check(inv.locator(".doc-sheet-general .doc-subtitle, .doc-sheet-general .gen-subtitle").first.inner_text() == "문서번호: MOD-2026-1226 · 운영지원팀", "일반 문서 부제/문서번호")
        inv.fill("#gen-body", "첫째 줄\n\n둘째 줄")
        inv.wait_for_timeout(80)
        check(inv.locator(".gen-para .doc-line").all_inner_texts() == ["첫째 줄", "둘째 줄"], "일반 문서 본문 줄바꿈 유지")
        inv.click('label[for="doctype-quote"]')
        inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'quote'")
        check(inv.locator("#panel-invoice-fields").is_visible() and inv.locator("#panel-general-fields").is_hidden(), "견적서로 복귀: 입력 패널")
        inv.click("#btn-sample")
        inv.wait_for_timeout(80)
        check(re.match(r"^Q-\d{8}-\d{4}$", inv.locator("#doc-number").input_value()) is not None, f"견적서 샘플 문서번호 {inv.locator('#doc-number').input_value()}")
        check(inv.locator("#doc-date").input_value() == today_iso, "견적서 샘플 작성일 = 오늘")
        inv.click('label[for="doctype-statement"]')
        inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'statement'")
        inv.click("#btn-sample")
        inv.wait_for_timeout(80)
        check(re.match(r"^S-\d{8}-\d{4}$", inv.locator("#doc-number").input_value()) is not None, "거래명세서 샘플 문서번호 S-")
        check(inv.locator("#doc-date2").input_value() == inv.evaluate("iso => PdfInvoiceCore.addDaysISO(iso, 7)", today_iso), "거래명세서 샘플 납기일 = 오늘+7일")
        check(re.sub(r"\s+", "", inv.locator(".doc-title").first.inner_text()) == "거래명세서", "거래명세서 샘플 미리보기 제목")
        inv.click('label[for="doctype-quote"]')
        inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'quote'")

        print("== 15. 품목 추가·삭제·이동 · 부가세 3모드 UI · 자동 하이픈 ==")
        inv.click("#btn-reset")
        inv.wait_for_timeout(80)
        check(inv.locator("#item-rows .item-row").count() == 1, "초기화: 빈 품목 1행")
        check(summary_texts(inv) == ["0원", "0원", "0원", "일금 영 원정"], "초기화: 합계 0원")
        check("품목을 추가하면" in inv.locator(".doc-items .doc-placeholder").inner_text(), "품목 없음 미리보기 안내")
        rows = inv.locator("#item-rows .item-row")
        rows.nth(0).locator(".in-name").fill("테스트 품목")
        rows.nth(0).locator(".in-spec").fill("식")
        rows.nth(0).locator(".in-qty").fill("3")
        rows.nth(0).locator(".in-price").fill("100000")
        inv.wait_for_timeout(60)
        check(rows.nth(0).locator(".in-amount").inner_text() == "300,000원", "한 행 금액 = 수량×단가")
        check(summary_texts(inv) == ["300,000원", "30,000원", "330,000원", "일금 삼십삼만 원정"], f"한 품목 합계 {summary_texts(inv)}")
        inv.click("#btn-add-item")
        inv.wait_for_timeout(60)
        check(inv.locator("#item-rows .item-row").count() == 2, "품목 추가 → 2행")
        rows = inv.locator("#item-rows .item-row")
        rows.nth(1).locator(".in-name").fill("추가 품목")
        rows.nth(1).locator(".in-qty").fill("1")
        rows.nth(1).locator(".in-price").fill("200000")
        inv.wait_for_timeout(60)
        check(rows.nth(1).locator(".in-amount").inner_text() == "200,000원", "추가 품목 금액")
        check(summary_texts(inv) == ["500,000원", "50,000원", "550,000원", "일금 오십오만 원정"], f"두 품목 합계 {summary_texts(inv)}")
        check(inv.locator(".doc-items tbody tr").count() == 2, "미리보기 품목 2행")
        check(inv.locator(".doc-items tbody tr").nth(0).inner_text().find("테스트 품목") >= 0, "미리보기 첫 행 = 테스트 품목")
        check(inv.locator(".doc-totals .total-value").all_inner_texts() == ["500,000원", "50,000원", "550,000원"], "미리보기 합계 갱신")
        check(rows.nth(0).locator(".item-up").is_disabled() and rows.nth(1).locator(".item-down").is_disabled(), "첫 행 위로·마지막 행 아래로 버튼 비활성")
        rows.nth(1).locator(".item-up").click()
        inv.wait_for_timeout(80)
        check(inv.locator("#item-rows .in-name").evaluate_all("els => els.map(e => e.value)") == ["추가 품목", "테스트 품목"], "아래 행을 위로 이동")
        check("추가 품목" in inv.locator(".doc-items tbody tr").nth(0).inner_text() and "테스트 품목" in inv.locator(".doc-items tbody tr").nth(1).inner_text(), "이동 결과 미리보기 순서")
        inv.locator("#item-rows .item-row").nth(0).locator(".item-down").click()
        inv.wait_for_timeout(80)
        check(inv.locator("#item-rows .in-name").evaluate_all("els => els.map(e => e.value)") == ["테스트 품목", "추가 품목"], "위 행을 아래로 이동(원래 순서)")
        check(inv.locator("#item-rows .item-no").all_inner_texts() == ["품목 1", "품목 2"], "품목 번호 재정렬")
        inv.locator("#item-rows .item-row").nth(1).locator(".item-remove").click()
        inv.wait_for_timeout(80)
        check(inv.locator("#item-rows .item-row").count() == 1, "품목 삭제 → 1행")
        check(summary_texts(inv) == ["300,000원", "30,000원", "330,000원", "일금 삼십삼만 원정"], "품목 삭제 후 합계 재계산")
        inv.locator("#item-rows .item-row").nth(0).locator(".item-remove").click()
        inv.wait_for_timeout(60)
        check(inv.locator("#item-rows .item-row").count() == 1 and inv.locator("#item-rows .in-name").input_value() == "", "마지막 1행은 삭제 대신 비움")
        check(summary_texts(inv)[2] == "0원", "비운 뒤 합계 0원")

        # 부가세 3모드 UI 검증 (2행: 2×100,000 + 1×50,000 = 250,000)
        rows = inv.locator("#item-rows .item-row")
        rows.nth(0).locator(".in-name").fill("용역 A")
        rows.nth(0).locator(".in-qty").fill("2")
        rows.nth(0).locator(".in-price").fill("100000")
        inv.click("#btn-add-item")
        rows = inv.locator("#item-rows .item-row")
        rows.nth(1).locator(".in-name").fill("용역 B")
        rows.nth(1).locator(".in-qty").fill("1")
        rows.nth(1).locator(".in-price").fill("50000")
        inv.wait_for_timeout(80)
        check(inv.locator("#vat-excluded").is_checked(), "기본 부가세 모드 = 별도")
        check(summary_texts(inv) == ["250,000원", "25,000원", "275,000원", "일금 이십칠만오천 원정"], f"UI 별도 모드 {summary_texts(inv)}")
        check(inv.locator(".doc-totals .total-label").all_inner_texts() == ["공급가액", "부가세 (10% 별도)", "총합계"], "미리보기 별도 라벨")
        check("10%" in inv.locator("#vat-help").inner_text(), "부가세 도움말")
        inv.click('label[for="vat-included"]')
        inv.wait_for_timeout(80)
        check(summary_texts(inv) == ["227,273원", "22,727원", "250,000원", "일금 이십오만 원정"], f"UI 포함(역산) 모드 {summary_texts(inv)}")
        check(inv.locator(".doc-totals .total-value").all_inner_texts() == ["227,273원", "22,727원", "250,000원"], "미리보기 포함 모드 금액")
        check(inv.locator(".doc-totals .total-label").nth(1).inner_text() == "부가세 (10% 포함)", "미리보기 포함 라벨")
        inv.click('label[for="vat-exempt"]')
        inv.wait_for_timeout(80)
        check(summary_texts(inv) == ["250,000원", "0원", "250,000원", "일금 이십오만 원정"], f"UI 면세(0%) 모드 {summary_texts(inv)}")
        check(inv.locator(".doc-totals .total-label").nth(1).inner_text() == "부가세 (면세)", "미리보기 면세 라벨")

        # 한글 금액 예시: 1,100,000 → 일금 일백일십만 원정
        inv.click("#btn-reset")
        inv.wait_for_timeout(60)
        inv.locator("#item-rows .item-row").nth(0).locator(".in-name").fill("용역 C")
        inv.locator("#item-rows .item-row").nth(0).locator(".in-qty").fill("1")
        inv.locator("#item-rows .item-row").nth(0).locator(".in-price").fill("1100000")
        inv.click('label[for="vat-exempt"]')
        inv.wait_for_timeout(80)
        check(inv.locator("#sum-korean").inner_text() == "일금 일백일십만 원정", f"한글 금액 UI {inv.locator('#sum-korean').inner_text()}")
        check(inv.locator(".doc-korean-amount").inner_text() == "일금 일백일십만 원정", "한글 금액 미리보기")

        inv.fill("#sup-bizno", "1234567890")
        inv.fill("#cus-phone", "0212345678")
        inv.wait_for_timeout(80)
        check(inv.locator("#sup-bizno").input_value() == "123-45-67890", f"사업자등록번호 자동 하이픈 UI {inv.locator('#sup-bizno').input_value()}")
        check(inv.locator("#cus-phone").input_value() == "02-1234-5678", f"전화번호 자동 하이픈 UI {inv.locator('#cus-phone').input_value()}")
        check("123-45-67890" in inv.locator(".doc-party").inner_text(), "자동 하이픈 미리보기 반영")

        print("== 16. XSS 검증 — <script>·이미지 onerror 입력 ==")
        payload = '<script>window.__xss=1</script><img src=x onerror="window.__xss=2">'
        inv.evaluate("() => { window.__xss = 0; }")
        for sel in ["#sup-name", "#cus-name", "#doc-number", "#payment-terms", "#doc-notes"]:
            inv.fill(sel, payload)
        inv.locator("#item-rows .item-row").nth(0).locator(".in-name").fill(payload)
        inv.locator("#item-rows .item-row").nth(0).locator(".in-spec").fill(payload)
        inv.locator("#item-rows .item-row").nth(0).locator(".in-note").fill(payload)
        inv.wait_for_timeout(120)
        xss_info = inv.evaluate("""() => ({
            xss: window.__xss,
            scripts: document.querySelectorAll('#preview-sheets script').length,
            imgs: document.querySelectorAll('#preview-sheets img').length,
            badAttr: document.querySelectorAll('#preview-sheets [onerror]').length,
            literal: document.getElementById('preview-sheets').textContent.includes('<script>window.__xss=1</script>')
        })""")
        check(xss_info["xss"] == 0 and not dialogs, f"견적서 XSS 미실행 (xss={xss_info['xss']}, dialogs={dialogs})")
        check(xss_info["scripts"] == 0 and xss_info["imgs"] == 0 and xss_info["badAttr"] == 0, f"견적서 미리보기에 script/img 미주입 {xss_info}")
        check(xss_info["literal"], "견적서 XSS 문자열은 텍스트로만 표시")
        inv.click('label[for="doctype-general"]')
        inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'general'")
        for sel in ["#gen-title", "#gen-subtitle", "#gen-author", "#gen-recipient", "#gen-body", "#gen-footer"]:
            inv.fill(sel, payload)
        inv.locator("#gen-rows .gen-row").nth(0).locator(".gen-row-label").fill(payload)
        inv.locator("#gen-rows .gen-row").nth(0).locator(".gen-row-value").fill(payload)
        inv.wait_for_timeout(120)
        gxss = inv.evaluate("""() => ({
            xss: window.__xss,
            scripts: document.querySelectorAll('#preview-sheets script').length,
            imgs: document.querySelectorAll('#preview-sheets img').length,
            badAttr: document.querySelectorAll('#preview-sheets [onerror]').length,
            literal: document.getElementById('preview-sheets').textContent.includes('<script>window.__xss=1</script>')
        })""")
        check(gxss["xss"] == 0 and not dialogs, "일반 문서 XSS 미실행")
        check(gxss["scripts"] == 0 and gxss["imgs"] == 0 and gxss["badAttr"] == 0 and gxss["literal"], f"일반 문서 미리보기에 script/img 미주입 {gxss}")

        print("== 17. 공급자 정보 임시 저장(선택) · 도장 이미지 업로드 ==")
        inv.evaluate("() => { try { localStorage.removeItem('modudot.invoice.supplier.v1'); } catch (e) {} }")
        inv.goto(f"{BASE}/invoice.html", wait_until="load")
        inv.wait_for_function("() => window.PDFLib && window.PdfInvoiceCore && document.documentElement.dataset.invoiceReady === 'true'")
        storage = lambda: inv.evaluate("() => { try { return localStorage.getItem('modudot.invoice.supplier.v1'); } catch (e) { return null; } }")
        check(storage() is None, "처음에는 공급자 정보 저장 없음")
        check(not inv.locator("#save-supplier").is_checked(), "'공급자 정보 임시 저장' 체크 기본 꺼짐")
        check("저장하지 않음" in inv.locator("#supplier-save-status").inner_text(), "저장 상태 안내 = 저장하지 않음")
        inv.fill("#sup-name", "저장 테스트 회사")
        inv.wait_for_timeout(80)
        check(storage() is None, "체크 전 입력만으로는 localStorage에 저장되지 않음")
        inv.click("#btn-save-supplier")
        inv.wait_for_timeout(80)
        saved_raw = storage()
        check(saved_raw is not None and "저장 테스트 회사" in saved_raw, "저장 버튼 → localStorage에 공급자 정보 저장")
        check(inv.locator("#save-supplier").is_checked() and "저장했습니다" in inv.locator("#supplier-save-status").inner_text(), "저장 후 체크 표시·상태 안내")
        inv.reload(wait_until="load")
        inv.wait_for_function("() => window.PdfInvoiceCore && document.documentElement.dataset.invoiceReady === 'true'")
        check(inv.locator("#sup-name").input_value() == "저장 테스트 회사", "새로고침 후 저장된 공급자 정보 복원")
        check(inv.locator("#save-supplier").is_checked() and "불러왔습니다" in inv.locator("#supplier-save-status").inner_text(), "복원 후 자동 저장 켜짐 안내")
        inv.fill("#sup-name", "자동 저장 회사")
        inv.wait_for_timeout(80)
        check("자동 저장 회사" in (storage() or ""), "체크 상태에서 수정하면 자동 저장")
        inv.click("#btn-clear-supplier")
        inv.wait_for_timeout(80)
        check(storage() is None, "저장 정보 삭제 → localStorage 비움")
        check(not inv.locator("#save-supplier").is_checked() and "삭제했습니다" in inv.locator("#supplier-save-status").inner_text(), "삭제 후 체크 해제·안내")
        inv.reload(wait_until="load")
        inv.wait_for_function("() => window.PdfInvoiceCore && document.documentElement.dataset.invoiceReady === 'true'")
        check(inv.locator("#sup-name").input_value() == "" and storage() is None, "삭제 후 새로고침에는 빈 공급자 정보로 시작")

        inv.set_input_files("#stamp-input", str(FIX / "note.txt"))
        inv.wait_for_timeout(120)
        check(inv.locator("#stamp-alert").is_visible() and "PNG 또는 JPG" in inv.locator("#stamp-alert").inner_text(), "도장: PNG/JPG가 아닌 파일 거부 안내")
        check(inv.locator("#preview-sheets .doc-stamp").count() == 0, "도장: 잘못된 파일은 미리보기에 없음")
        inv.set_input_files("#stamp-input", str(FIX / "stamp.png"))
        inv.wait_for_function("() => { const w = document.getElementById('stamp-preview-wrap'); return w && !w.hidden && document.querySelector('#preview-sheets .doc-stamp'); }")
        check(inv.locator("#stamp-preview").get_attribute("src").startswith("data:image/png"), "도장: 업로드 미리보기 data URL")
        check(inv.locator("#preview-sheets .doc-stamp").count() == 1, "도장: A4 미리보기 공급자 칸에 배치")
        check(inv.locator("#stamp-size").is_enabled() and not inv.locator("#stamp-clear").is_disabled(), "도장: 크기 슬라이더·지우기 활성")
        check(inv.locator("#preview-sheets .doc-stamp").evaluate("el => el.offsetWidth") == 76, "도장 기본 크기 76px")
        inv.evaluate("() => { const s = document.getElementById('stamp-size'); s.value = '120'; s.dispatchEvent(new Event('input', {bubbles: true})); }")
        inv.wait_for_timeout(80)
        check(inv.locator("#stamp-size-value").inner_text() == "120px", "도장 크기 라벨 120px")
        check(inv.locator("#preview-sheets .doc-stamp").evaluate("el => el.offsetWidth") == 120, "도장 크기 조절 미리보기 반영")
        inv.click("#stamp-clear")
        inv.wait_for_timeout(80)
        check(inv.locator("#preview-sheets .doc-stamp").count() == 0 and inv.locator("#stamp-clear").is_disabled(), "도장 지우기")
        inv.set_input_files("#stamp-input", str(FIX / "stamp.png"))
        inv.wait_for_function("() => document.querySelector('#preview-sheets .doc-stamp')")
        inv.evaluate("() => { const s = document.getElementById('stamp-size'); s.value = '120'; s.dispatchEvent(new Event('input', {bubbles: true})); }")
        inv.wait_for_timeout(80)

        print("== 18. A4 PDF · PNG 생성 · 한글 렌더링 육안 검증용 이미지 · 여러 페이지 ==")
        inv.click('label[for="doctype-quote"]')
        inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'quote'")
        inv.click("#btn-sample")
        inv.wait_for_timeout(100)
        check(inv.locator("#preview-sheets .doc-stamp").count() == 1, "샘플 채운 뒤에도 도장 유지")
        fname, quote_pdf = save_download(inv, "#btn-download-pdf", "invoice-quote.pdf")
        check(re.match(r"^견적서_Q-\d{8}-\d{4}\.pdf$", fname) is not None, f"견적서 PDF 파일명 {fname}")
        check(quote_pdf.exists() and 30000 < quote_pdf.stat().st_size < 3000000, f"견적서 PDF 크기 {quote_pdf.stat().st_size:,} bytes")
        qsizes, qimages = pdf_structure(quote_pdf)
        check(len(qsizes) == 1 and near(qsizes[0][0], 595.28, 1) and near(qsizes[0][1], 841.89, 1), f"견적서 PDF 1페이지 A4 ({qsizes})")
        check(any(w == 1588 and h == 2246 for w, h in qimages[0]), f"견적서 PDF 이미지 2배 해상도 1588×2246 ({qimages[0]})")
        qrender = VERIFY_CANDIDATE / "pdf-invoice-rendered.png"
        rsize = render_pdf_page(quote_pdf, 0, qrender, dpi=110)
        check(qrender.exists() and qrender.stat().st_size > 20000, f"견적서 PDF 렌더 이미지 {qrender} ({rsize[0]}×{rsize[1]})")
        check(dark_pixels(qrender, (0.25, 0.03, 0.75, 0.08)) > 250, "PDF 렌더: 제목 영역 한글 획 검출")
        check(dark_pixels(qrender, (0.05, 0.14, 0.95, 0.46)) > 8000, "PDF 렌더: 공급자·품목 표 영역 내용 검출")
        check(dark_pixels(qrender, (0.05, 0.46, 0.95, 0.58)) > 1500, "PDF 렌더: 합계·한글 금액 영역 내용 검출")
        check("PDF를 저장했습니다" in inv.locator("#invoice-status").inner_text(), "PDF 저장 상태 안내")
        check(inv.evaluate("() => document.documentElement.dataset.pdfBusy") == "false", "PDF 생성 후 busy 해제")

        pname, quote_png = save_download(inv, "#btn-download-png", "invoice-quote.png")
        check(re.match(r"^견적서_Q-\d{8}-\d{4}_p1\.png$", pname) is not None, f"PNG 파일명 {pname}")
        pim = Image.open(quote_png)
        check(pim.size == (1588, 2246), f"PNG 2배 해상도 {pim.size}")

        inv.click('label[for="doctype-general"]')
        inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'general'")
        inv.click("#btn-sample")
        inv.wait_for_timeout(100)
        gname, gen_pdf = save_download(inv, "#btn-download-pdf", "invoice-general.pdf")
        check(re.match(r"^사무실 출입 통제 시간 변경 안내_\d{4}-\d{2}-\d{2}\.pdf$", gname) is not None, f"일반 문서 PDF 파일명 {gname}")
        gsizes, gimages = pdf_structure(gen_pdf)
        check(len(gsizes) == 1 and near(gsizes[0][0], 595.28, 1) and near(gsizes[0][1], 841.89, 1), f"일반 문서 PDF 1페이지 A4 ({gsizes})")
        check(any(w == 1588 and h == 2246 for w, h in gimages[0]), f"일반 문서 PDF 이미지 1588×2246 ({gimages[0]})")
        grender = VERIFY_CANDIDATE / "pdf-invoice-general-rendered.png"
        render_pdf_page(gen_pdf, 0, grender, dpi=110)
        check(grender.exists() and grender.stat().st_size > 15000, f"일반 문서 PDF 렌더 이미지 {grender}")
        check(dark_pixels(grender, (0.12, 0.035, 0.88, 0.08)) > 250, "일반 문서 렌더: 제목 영역 한글 검출")
        check(dark_pixels(grender, (0.04, 0.12, 0.96, 0.33)) > 2500, "일반 문서 렌더: 본문 영역 검출")
        check(dark_pixels(grender, (0.04, 0.33, 0.96, 0.46)) > 800, "일반 문서 렌더: 항목 표 영역 검출")
        check("PDF를 저장했습니다" in inv.locator("#invoice-status").inner_text(), "일반 문서 PDF 저장 상태 안내")

        inv.click('label[for="doctype-quote"]')
        inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'quote'")
        inv.click("#btn-sample")
        inv.wait_for_timeout(80)
        for i in range(12):
            inv.click("#btn-add-item")
            r = inv.locator("#item-rows .item-row").last
            r.locator(".in-name").fill(f"추가 품목 {i + 1}")
            r.locator(".in-qty").fill("1")
            r.locator(".in-price").fill("100000")
        inv.wait_for_timeout(120)
        check(inv.locator("#item-rows .item-row").count() == 15, "15개 품목 입력")
        check(inv.locator("#preview-sheets .doc-sheet").count() == 2 and inv.evaluate("() => document.documentElement.dataset.invoicePages") == "2", "15개 품목 → 미리보기 2페이지로 자동 분할")
        check("견적서 (계속)" in inv.locator("#preview-sheets .doc-sheet").nth(1).inner_text(), "2페이지 머리글 (계속)")
        check(inv.locator(".doc-page-no").all_inner_texts() == ["1 / 2", "2 / 2"], f"페이지 번호 {inv.locator('.doc-page-no').all_inner_texts()}")
        mname, multi_pdf = save_download(inv, "#btn-download-pdf", "invoice-multi.pdf")
        msizes, mimages = pdf_structure(multi_pdf)
        check(len(msizes) == 2 and all(near(w, 595.28, 1) and near(h, 841.89, 1) for w, h in msizes), f"여러 페이지 PDF 2페이지 A4 ({msizes})")
        check(all(any(w == 1588 and h == 2246 for w, h in imgs) for imgs in mimages), "여러 페이지 모두 2배 해상도")

        print("== 19. 인쇄 모드 · 모바일/데스크톱 가로 넘침 · 스크린샷 ==")
        inv.goto(f"{BASE}/invoice.html", wait_until="load")
        inv.wait_for_function("() => window.PDFLib && window.PdfInvoiceCore && document.documentElement.dataset.invoiceReady === 'true'")
        inv.emulate_media(media="print")
        pmode = inv.evaluate("""() => {
            const cs = el => el ? getComputedStyle(el).display : null;
            return {
                form: cs(document.getElementById('invoice-form-col')),
                bar: cs(document.querySelector('.site-header')),
                footer: cs(document.querySelector('.site-footer')),
                guide: cs(document.getElementById('guide')),
                sheet: cs(document.querySelector('.doc-sheet')),
                transform: getComputedStyle(document.getElementById('preview-scaler')).transform
            };
        }""")
        check(pmode["form"] == "none" and pmode["bar"] == "none" and pmode["footer"] == "none" and pmode["guide"] == "none", f"인쇄 모드: 입력 폼·상단바·푸터·가이드 숨김 {pmode}")
        check(pmode["sheet"] != "none" and pmode["transform"] in ("none", "matrix(1, 0, 0, 1, 0, 0)"), "인쇄 모드: A4 문서 원본 크기·회전 없음")
        inv.emulate_media(media="screen")

        for w, h in [(320, 700), (390, 844), (414, 896)]:
            inv.set_viewport_size({"width": w, "height": h})
            inv.wait_for_timeout(120)
            m = inv.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
            check(m["doc"] <= m["w"] and m["body"] <= m["w"], f"문서 페이지 모바일 {w}px(견적서) 가로 넘침 0 (doc={m['doc']}, w={m['w']})")
            fit = inv.evaluate("() => { const s = document.querySelector('.doc-sheet').getBoundingClientRect(); const st = document.getElementById('preview-stage').getBoundingClientRect(); return {sr: s.right, sl: s.left, str: st.right, stl: st.left}; }")
            check(fit["sr"] <= fit["str"] + 1 and fit["sl"] >= fit["stl"] - 1, f"모바일 {w}px 미리보기 시트가 패널 안에 맞음")
            inv.click('label[for="doctype-general"]')
            inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'general'")
            inv.click("#btn-sample")
            inv.wait_for_timeout(80)
            m2 = inv.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
            check(m2["doc"] <= m2["w"] and m2["body"] <= m2["w"], f"문서 페이지 모바일 {w}px(일반 문서) 가로 넘침 0")
            inv.click('label[for="doctype-quote"]')
            inv.wait_for_function("() => document.documentElement.dataset.invoiceType === 'quote'")
            inv.click("#btn-sample")
            inv.wait_for_timeout(60)
            inv.click('.nav-tools > summary[aria-controls="modudot-menu-life"]')
            check(inv.locator("#modudot-menu-life a:visible").count() == 9, f"문서 페이지 모바일 {w}px 드롭다운 9개 표시")
            inv.keyboard.press("Escape")
        inv.set_viewport_size({"width": 1280, "height": 900})
        inv.wait_for_timeout(120)
        od = inv.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
        check(od["doc"] <= od["w"] and od["body"] <= od["w"], "문서 페이지 데스크톱 1280px 가로 넘침 0")

        # 스크린샷 3장
        inv.set_input_files("#stamp-input", str(FIX / "stamp.png"))
        inv.wait_for_function("() => document.querySelector('#preview-sheets .doc-stamp')")
        inv.evaluate("() => { const t = document.querySelector('.page-switch-wrap'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 70); }")
        inv.wait_for_timeout(200)
        idesk = VERIFY_CANDIDATE / "pdf-invoice-desktop.png"
        inv.screenshot(path=str(idesk))
        inv.set_viewport_size({"width": 390, "height": 844})
        inv.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 58); }")
        inv.wait_for_timeout(200)
        imob = VERIFY_CANDIDATE / "pdf-invoice-mobile.png"
        inv.screenshot(path=str(imob))
        inv.set_viewport_size({"width": 1280, "height": 900})
        inv.wait_for_timeout(120)
        inv.evaluate("""() => {
            document.querySelector('.site-header').style.visibility = 'hidden';
            document.getElementById('preview-stage').style.width = '796px';
            window.dispatchEvent(new Event('resize'));
        }""")
        inv.wait_for_timeout(250)
        iprev = VERIFY_CANDIDATE / "pdf-invoice-preview.png"
        inv.locator("#preview-sheets .doc-sheet").first.screenshot(path=str(iprev))
        inv.evaluate("""() => {
            document.querySelector('.site-header').style.visibility = '';
            document.getElementById('preview-stage').style.width = '';
            window.dispatchEvent(new Event('resize'));
        }""")
        inv.wait_for_timeout(120)
        check(idesk.exists() and idesk.stat().st_size > 20000, f"견적서 데스크톱 스크린샷 {idesk}")
        check(imob.exists() and imob.stat().st_size > 10000, f"견적서 모바일 스크린샷 {imob}")
        check(iprev.exists() and iprev.stat().st_size > 30000, f"견적서 A4 미리보기 스크린샷 {iprev}")
        pim2 = Image.open(iprev)
        check(abs(pim2.size[0] - 794) <= 1 and abs(pim2.size[1] - 1123) <= 1, f"미리보기 스크린샷 A4 794×1123 근사 ({pim2.size})")

        print("== 20. 전자도장·직인 생성기 (stamp.html) — 검증 · 3종 모양 · PNG · 견적서 연동 ==")
        inv.set_viewport_size({"width": 1280, "height": 900})
        inv.goto(f"{BASE}/stamp.html", wait_until="load")
        inv.wait_for_function("() => window.PdfStampCore && window.PdfStampApp && document.documentElement.dataset.stampReady === 'true'")
        inv.wait_for_timeout(160)
        check("전자도장" in inv.title() and "직인" in inv.title(), f"stamp: title에 전자도장·직인 포함 ({inv.title()})")
        check(inv.locator("#modudot-menu-life a").all_text_contents() == ["생활·금융 계산기", "계약·서류 점검", "오늘 환율", "이미지 편집기", "PDF 생성·편집기", "엑셀·CSV 변환기", "QR 생성기", "SEO·마케팅 도구", "네트워크·보안 도구"], "stamp: 모두닷 서비스 메뉴 9개 순서")
        check(inv.locator("#modudot-menu-life").locator('a[aria-current="page"]').text_content() == "PDF 생성·편집기", "stamp: 현재 페이지 PDF 생성·편집기 표시")
        check(inv.locator(".site-header").count() == 1 and inv.locator(".nav-tools").count() == 1, "stamp: 상단 이동 바 서비스 메뉴 1개만 유지")
        check(inv.locator(".page-switch a").count() == 13, "stamp: 상단 페이지 전환 탭 13개")
        check("전자도장·직인 생성" in inv.locator('.page-switch a[aria-current="page"]').inner_text(), "stamp: 현재 탭 = 전자도장·직인 생성")
        check(inv.locator('.page-switch a[href="./invoice.html"]').count() == 1 and inv.locator('.page-switch a[href="./index.html"]').count() == 1, "stamp: 합치기·견적서 탭 링크 유지")
        check(inv.locator('meta[http-equiv="Content-Security-Policy"]').count() == 1, "stamp: CSP meta 1개")
        check("100% 기기 내부 처리" in inv.locator(".trust-badge").inner_text(), "stamp: 100% 기기 내부 처리 배지")
        check("법적 인감증명서" in inv.locator(".stamp-legal").inner_text(), "stamp: 법적 효력 안내 표시")
        od = inv.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
        check(od["doc"] <= od["w"] and od["body"] <= od["w"], "stamp: 데스크톱 1280px 가로 넘침 0")

        sc = inv.evaluate("""() => {
            const C = window.PdfStampCore; const r = {};
            r.v1 = C.validateName('홍길동');
            r.v2 = C.validateName('김');
            r.v3 = C.validateName('A1');
            r.v4 = C.validateName('모두닷컴컴컴컴');
            r.v5 = C.validateName(' 모두 닷 ');
            r.v6 = C.validateName('');
            r.l1 = C.buildLines('홍길동', 'in').map(x => x.text + ':' + x.role);
            r.l2 = C.buildLines('모두닷컴', 'jiin').map(x => x.text + ':' + x.role);
            r.l3 = C.buildLines('모두테크', 'none').map(x => x.text + ':' + x.role);
            r.l4 = C.buildLines('모두닷컴컴컴', 'jiin').map(x => x.text + ':' + x.role);
            r.l5 = C.buildLines('홍길동', 'in').map(x => x.text + ':' + x.role);
            r.f1 = C.buildStampFilename('홍길동', false);
            r.f2 = C.buildStampFilename('모두닷', true);
            r.f3 = C.buildStampFilename('<img src=x>', false);
            r.c1 = C.parseHexColor('#C81E1E'); r.c2 = C.parseHexColor('#abc'); r.c3 = C.parseHexColor('red');
            r.b1 = C.clampBorder(999); r.b2 = C.clampBorder(1); r.b3 = C.clampBorder('x');
            r.res1 = C.normalizeResolution(1024); r.res2 = C.normalizeResolution(999);
            r.a1 = C.stampInnerArea('circle', 18); r.a2 = C.stampInnerArea('square', 18);
            r.h1 = C.validateHandoff('not json');
            r.h2 = C.validateHandoff(JSON.stringify({dataUrl: 'javascript:alert(1)', name: 'x'}));
            r.h3 = C.validateHandoff(JSON.stringify({dataUrl: 'data:image/png;base64,AAAA', name: ' 모두닷 ', shape: 'square', resolution: 1024}));
            r.h4 = C.validateHandoff(C.makeHandoff({dataUrl: 'data:image/png;base64,AAAA', name: '홍길동', shape: 'circle', resolution: 512}));
            r.colors = C.COLORS.map(c => c.value);
            r.shapes = C.SHAPES.map(x => x.id);
            r.suffixes = C.SUFFIXES.map(x => x.id + '=' + x.text);
            return r;
        }""")
        check(sc["v1"]["ok"] and sc["v1"]["name"] == "홍길동" and not sc["v2"]["ok"] and "2자 이상" in sc["v2"]["reason"], "stamp 코어: 이름 검증(정상/1자 거부)")
        check(not sc["v3"]["ok"] and "한글만" in sc["v3"]["reason"] and not sc["v4"]["ok"] and sc["v5"]["ok"] and sc["v5"]["name"] == "모두닷" and not sc["v6"]["ok"], "stamp 코어: 한글·공백·6자 초과·빈 값 처리")
        check(sc["l1"] == ["홍길동:name", "인:suffix"] and sc["l5"] == ["홍길동:name", "인:suffix"], f"stamp 코어: 3자 이름 + 인 접미사 {sc['l1']}")
        check(sc["l3"] == ["모두:name", "테크:name"], f"stamp 코어: 4자 → 2+2 자동 줄바꿈 {sc['l3']}")
        check(sc["l2"] == ["모두닷:name", "컴:name", "의 인:suffix"] or sc["l2"] == ["모두:name", "닷컴:name", "의 인:suffix"], f"stamp 코어: 5자 + 의 인 {sc['l2']}")
        check(sc["l4"] == ["모두닷:name", "컴컴컴:name", "의 인:suffix"], f"stamp 코어: 6자 → 3+3 + 의 인 {sc['l4']}")
        check(sc["f1"] == "stamp-홍길동.png" and sc["f2"] == "stamp-모두닷-흰배경.png" and sc["f3"] == "stamp-imgsrcx.png", f"stamp 코어: PNG 파일명 {sc['f1']} / {sc['f2']} / {sc['f3']}")
        check(sc["c1"] == "#c81e1e" and sc["c2"] == "#aabbcc" and sc["c3"] is None, "stamp 코어: 색상 HEX 검증")
        check(sc["b1"] == 34 and sc["b2"] == 10 and sc["b3"] == 18 and sc["res1"] == 1024 and sc["res2"] == 512, "stamp 코어: 테두리 굵기·해상도 정규화")
        check(sc["a1"]["type"] == "ellipse" and sc["a1"]["rx"] == 470 - 18 - 12 - 3 - 22 and sc["a2"]["x0"] == 62 + 55, f"stamp 코어: 글자 영역 계산 {sc['a1']} / {sc['a2']}")
        check(not sc["h1"]["ok"] and not sc["h2"]["ok"] and sc["h3"]["ok"] and sc["h3"]["name"] == "모두닷" and sc["h3"]["resolution"] == 1024 and sc["h4"]["ok"] and sc["h4"]["dataUrl"] == "data:image/png;base64,AAAA", "stamp 코어: 핸드오프 검증(이미지 PNG만 허용·이름 정리)")
        check(sc["colors"] == ["#c81e1e", "#d9381e", "#1d4ed8", "#111827"] and sc["shapes"] == ["circle", "ellipse", "square"] and sc["suffixes"] == ["none=", "in=인", "jiin=의 인"], "stamp 코어: 색상·모양·접미사 상수")

        empty_st = inv.evaluate("""() => ({ name: window.PdfStampApp.getState().name, layout: window.PdfStampApp.getLayout(),
            input: document.getElementById('stamp-name-input').value, placeholder: document.getElementById('stamp-name-input').getAttribute('placeholder'),
            emptyClass: document.getElementById('stamp-preview-stage').classList.contains('is-empty'),
            caption: document.getElementById('stamp-preview-caption').textContent,
            dis: ['btn-download-transparent','btn-download-white','btn-use-invoice'].map(id => document.getElementById(id).disabled) })""")
        check(empty_st["name"] == "" and empty_st["input"] == "" and empty_st["layout"] is None, f"stamp: 이름 기본값 빈 칸·미리보기 없음 {empty_st['name']!r}")
        check(empty_st["emptyClass"] and "이름·상호를 입력하면" in empty_st["caption"] and empty_st["placeholder"], "stamp: 빈 상태 안내·placeholder 유지")
        check(empty_st["dis"] == [True, True, True], f"stamp: 이름 없으면 저장·견적서 연동 잠김 {empty_st['dis']}")
        inv.fill("#stamp-name-input", "홍길동")
        inv.wait_for_timeout(120)
        st = inv.evaluate("""() => {
            const app = window.PdfStampApp; const s = app.getState(); const lay = app.getLayout();
            const c = document.getElementById('stamp-canvas'); const ctx = c.getContext('2d');
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            let red = 0, opaque = 0;
            for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 40) { opaque++; if (d[i] > 140 && d[i + 1] < 110 && d[i + 2] < 110) red++; } }
            const corner = Array.from(ctx.getImageData(2, 2, 1, 1).data);
            return { state: s, font: lay.fontSize, fits: lay.fits, area: lay.area,
                items: lay.items.map(it => ({ text: it.text, role: it.role, rect: it.rect, fs: it.fontSize, baseline: it.baseline })),
                w: c.width, h: c.height, red, opaque, corner,
                chip: document.getElementById('stamp-res-label').textContent,
                caption: document.getElementById('stamp-preview-caption').textContent };
        }""")
        check(st["state"] == {"name": "홍길동", "shape": "circle", "suffix": "none", "color": "#c81e1e", "borderWidth": 18, "vintage": True, "resolution": 512}, f"stamp: 기본 상태 {st['state']}")
        check(st["w"] == 512 and st["h"] == 512 and st["chip"] == "512 × 512 px" and st["fits"] is True and st["font"] > 200, f"stamp: 기본 캔버스 512·글자 자동 크기 {st['font']:.1f}")
        check(st["red"] > 8000 and st["opaque"] == st["red"] and st["corner"][3] == 0, f"stamp: 투명 배경 위 인주 빨강 도장 렌더링 (red={st['red']}, corner alpha={st['corner'][3]})")
        it0 = st["items"][0]
        cx0 = (it0["rect"]["x0"] + it0["rect"]["x1"]) / 2
        cy0 = (it0["rect"]["y0"] + it0["rect"]["y1"]) / 2
        check(abs(cx0 - 500) < 1.5 and abs(cy0 - 500) < 1.5 and it0["text"] == "홍길동", f"stamp: 글자가 도장 중앙에 배치 (중심 {cx0:.1f}, {cy0:.1f})")
        check("원형" in st["caption"] and "홍길동" in st["caption"] and "512" in st["caption"], f"stamp: 미리보기 설명 문구 {st['caption']}")

        # 이름 검증 UI
        inv.fill("#stamp-name-input", "A1!")
        inv.wait_for_timeout(90)
        hint_cls = inv.locator("#stamp-name-hint").get_attribute("class") or ""
        check("is-error" in hint_cls and "한글만" in inv.locator("#stamp-name-hint").inner_text(), "stamp: 영문·숫자 입력 시 한글 안내")
        check(inv.evaluate("() => window.PdfStampApp.getState().name") == "홍길동" and inv.locator("#stamp-name-input").get_attribute("aria-invalid") == "true", "stamp: 잘못된 이름이면 미리보기 이름 유지·aria-invalid")
        inv.fill("#stamp-name-input", "김")
        inv.wait_for_timeout(90)
        check("2자 이상" in inv.locator("#stamp-name-hint").inner_text(), "stamp: 1자 입력 시 2자 이상 안내")
        inv.fill("#stamp-name-input", "홍길동")
        inv.wait_for_timeout(90)
        hint_cls = inv.locator("#stamp-name-hint").get_attribute("class") or ""
        check(inv.evaluate("() => window.PdfStampApp.getState().name") == "홍길동" and "is-error" not in hint_cls and inv.locator("#stamp-name-input").get_attribute("aria-invalid") is None, "stamp: 정상 이름 → 미리보기 반영·오류 해제")

        # 이름 칸 XSS — 캔버스 문자로만 그려지고 DOM 주입 없음
        inv.evaluate("""() => { window.__xss = 0; const el = document.getElementById('stamp-name-input'); el.value = '<img src=x onerror="window.__xss=2">'; el.dispatchEvent(new Event('input', {bubbles: true})); }""")
        inv.wait_for_timeout(100)
        xs = inv.evaluate("""() => ({xss: window.__xss, badAttr: document.querySelectorAll('[onerror]').length,
            err: document.getElementById('stamp-name-hint').textContent, name: window.PdfStampApp.getState().name,
            literal: document.body.textContent.includes('<img src=x')})""")
        check(xs["xss"] == 0 and xs["badAttr"] == 0 and "한글만" in xs["err"] and xs["name"] == "홍길동" and not xs["literal"], f"stamp: 이름 칸 XSS 미실행·DOM 미주입 {xs}")
        inv.fill("#stamp-name-input", "홍길동")
        inv.wait_for_timeout(90)

        # 모양 3종 × 접미사 — 자동 줄바꿈·테두리 안쪽 배치 확인
        inv.click('label[for="shape-square"]')
        inv.click('label[for="suffix-jiin"]')
        inv.fill("#stamp-name-input", "모두닷")
        inv.wait_for_timeout(120)
        sq = inv.evaluate("""() => { const lay = window.PdfStampApp.getLayout(); const C = window.PdfStampCore;
            return { shape: document.documentElement.dataset.stampShape, suffix: document.documentElement.dataset.stampSuffix,
                fits: lay.fits, lines: lay.items.map(i => i.text + ':' + i.role),
                inside: lay.items.every(it => C.rectInsideArea(lay.area, it.rect)), area: lay.area,
                rel: lay.items.map(it => Math.round(it.rect.y1 - it.rect.y0)) }; }""")
        check(sq["shape"] == "square" and sq["suffix"] == "jiin" and sq["fits"] and sq["inside"], f"stamp: 사각 직인 모두닷 의 인 — 테두리 안쪽 배치 {sq['area']}")
        check(sq["lines"] == ["모두닷:name", "의 인:suffix"], f"stamp: 사각 직인 줄 구성 {sq['lines']}")
        check(sq["rel"][1] < sq["rel"][0], f"stamp: 접미사 글자가 이름보다 작음 {sq['rel']}")

        inv.click('label[for="shape-ellipse"]')
        inv.click('label[for="suffix-in"]')
        inv.fill("#stamp-name-input", "홍길동")
        inv.wait_for_timeout(120)
        el = inv.evaluate("""() => { const lay = window.PdfStampApp.getLayout(); const C = window.PdfStampCore;
            return { shape: document.documentElement.dataset.stampShape, type: lay.area.type, fits: lay.fits,
                lines: lay.items.map(i => i.text + ':' + i.role), inside: lay.items.every(it => C.rectInsideArea(lay.area, it.rect)),
                rx: lay.area.rx, ry: lay.area.ry }; }""")
        check(el["shape"] == "ellipse" and el["type"] == "ellipse" and el["rx"] > el["ry"] and el["fits"] and el["inside"] and el["lines"] == ["홍길동:name", "인:suffix"], f"stamp: 타원형 홍길동 인 — 가로로 긴 타원 영역 {el['rx']}×{el['ry']}")

        inv.click('label[for="shape-circle"]')
        inv.click('label[for="suffix-none"]')
        inv.fill("#stamp-name-input", "모두테크")
        inv.wait_for_timeout(120)
        c4 = inv.evaluate("""() => { const lay = window.PdfStampApp.getLayout(); const C = window.PdfStampCore;
            return { lines: lay.items.map(i => i.text), fits: lay.fits, inside: lay.items.every(it => C.rectInsideArea(lay.area, it.rect)) }; }""")
        check(c4["lines"] == ["모두", "테크"] and c4["fits"] and c4["inside"], f"stamp: 원형 4자 자동 줄바꿈 {c4['lines']}")
        inv.click('label[for="shape-square"]')
        inv.click('label[for="suffix-jiin"]')
        inv.fill("#stamp-name-input", "모두닷컴컴컴")
        inv.wait_for_timeout(120)
        c6 = inv.evaluate("""() => { const lay = window.PdfStampApp.getLayout(); const C = window.PdfStampCore;
            return { lines: lay.items.map(i => i.text + ':' + i.role), fits: lay.fits, inside: lay.items.every(it => C.rectInsideArea(lay.area, it.rect)), fs: lay.fontSize }; }""")
        check(c6["lines"] == ["모두닷:name", "컴컴컴:name", "의 인:suffix"] and c6["fits"] and c6["inside"] and c6["fs"] > 100, f"stamp: 사각 직인 6자 자동 줄바꿈·축소 {c6['lines']} fs={c6['fs']:.0f}")

        # 색상 프리셋 · 직접 선택
        inv.click('label[for="color-blue"]')
        inv.wait_for_timeout(100)
        bl = inv.evaluate("""() => { const app = window.PdfStampApp; const c = document.getElementById('stamp-canvas');
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let blue = 0;
            for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 40 && d[i + 2] > 140 && d[i] < 110 && d[i + 1] < 130) blue++;
            return { color: app.getState().color, blue, hex: document.getElementById('stamp-color-hex').textContent,
                blueChecked: document.getElementById('color-blue').checked }; }""")
        check(bl["color"] == "#1d4ed8" and bl["blue"] > 5000 and bl["hex"] == "#1d4ed8" and bl["blueChecked"], f"stamp: 파랑 프리셋 적용 {bl}")
        inv.evaluate("""() => { const el = document.getElementById('stamp-color-custom'); el.value = '#0e9f6e'; el.dispatchEvent(new Event('input', {bubbles: true})); }""")
        inv.wait_for_timeout(100)
        cu = inv.evaluate("""() => ({ color: window.PdfStampApp.getState().color, hex: document.getElementById('stamp-color-hex').textContent,
            blueChecked: document.getElementById('color-blue').checked, active: document.getElementById('stamp-color-custom-wrap').classList.contains('is-active') })""")
        check(cu["color"] == "#0e9f6e" and cu["hex"] == "#0e9f6e" and not cu["blueChecked"] and cu["active"], f"stamp: 직접 색상 선택·프리셋 해제 {cu}")
        inv.click('label[for="color-red"]')
        inv.wait_for_timeout(80)
        check(inv.evaluate("() => window.PdfStampApp.getState().color") == "#c81e1e", "stamp: 인주 빨강 프리셋 복귀")

        # 테두리 굵기 · 빈티지 토글 · 해상도
        inv.evaluate("""() => { const el = document.getElementById('stamp-border'); el.value = '34'; el.dispatchEvent(new Event('input', {bubbles: true})); }""")
        inv.wait_for_timeout(100)
        check(inv.locator("#stamp-border-value").inner_text() == "34" and inv.evaluate("() => window.PdfStampApp.getState().borderWidth") == 34 and inv.evaluate("() => window.PdfStampApp.getLayout().fits"), "stamp: 테두리 굵기 34에서도 글자 영역 유지")
        inv.evaluate("""() => { const el = document.getElementById('stamp-border'); el.value = '18'; el.dispatchEvent(new Event('input', {bubbles: true})); }""")
        inv.wait_for_timeout(80)
        v_on = inv.evaluate("() => document.getElementById('stamp-canvas').toDataURL('image/png')")
        inv.click("#stamp-vintage")
        inv.wait_for_timeout(120)
        v_off = inv.evaluate("() => document.getElementById('stamp-canvas').toDataURL('image/png')")
        check(v_on != v_off and inv.evaluate("() => window.PdfStampApp.getState().vintage") is False, "stamp: 빈티지 인주 질감 끄기 → 미리보기 변화")
        inv.click("#stamp-vintage")
        inv.wait_for_timeout(120)
        v_on2 = inv.evaluate("() => document.getElementById('stamp-canvas').toDataURL('image/png')")
        check(v_on2 == v_on, "stamp: 빈티지 질감 다시 켜기 → 같은 자리 패턴(결정적)")
        inv.click('label[for="res-1024"]')
        inv.wait_for_timeout(150)
        hi = inv.evaluate("""() => ({ w: document.getElementById('stamp-canvas').width, h: document.getElementById('stamp-canvas').height,
            chip: document.getElementById('stamp-res-label').textContent, res: window.PdfStampApp.getState().resolution,
            url: document.getElementById('stamp-canvas').toDataURL('image/png').length, fits: window.PdfStampApp.getLayout().fits })""")
        check(hi["w"] == 1024 and hi["h"] == 1024 and hi["chip"] == "1024 × 1024 px" and hi["res"] == 1024 and hi["fits"], f"stamp: 1024px 해상도 전환 {hi['chip']}")
        check(hi["url"] > 100000 and hi["url"] < 3 * 1024 * 1024, f"stamp: 1024px PNG 데이터 크기 {hi['url']:,}자 (핸드오프 상한 이내)")
        inv.click('label[for="res-512"]')
        inv.wait_for_timeout(120)

        # 대표 3종 도장 PNG 추출(검증용)
        inv.click('label[for="shape-circle"]')
        inv.click('label[for="suffix-none"]')
        inv.fill("#stamp-name-input", "홍길동")
        inv.wait_for_timeout(120)
        grab = lambda p: p.write_bytes(base64.b64decode(inv.evaluate("() => document.getElementById('stamp-canvas').toDataURL('image/png')").split(",")[1]))
        p_circle = TMP / "stamp-circle.png"
        grab(p_circle)
        inv.click('label[for="shape-ellipse"]')
        inv.click('label[for="suffix-in"]')
        inv.fill("#stamp-name-input", "홍길동")
        inv.wait_for_timeout(120)
        p_ellipse = TMP / "stamp-ellipse.png"
        grab(p_ellipse)
        inv.click('label[for="shape-square"]')
        inv.click('label[for="suffix-jiin"]')
        inv.fill("#stamp-name-input", "모두닷")
        inv.wait_for_timeout(120)
        p_square = TMP / "stamp-square.png"
        grab(p_square)
        for pp, label in [(p_circle, "원형"), (p_ellipse, "타원형"), (p_square, "사각 직인")]:
            check(pp.exists() and pp.stat().st_size > 8000 and count_png_red(pp) > 8000, f"stamp: {label} 도장 PNG 렌더 검증 (red={count_png_red(pp) if pp.exists() else 0})")
        sheet = Image.new("RGB", (512 * 3 + 40 * 4, 512 + 80), (255, 255, 255))
        for idx, pp in enumerate([p_circle, p_ellipse, p_square]):
            im = Image.open(pp).convert("RGBA")
            bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
            bg.alpha_composite(im)
            sheet.paste(bg.convert("RGB"), (40 + idx * (512 + 40), 40))
        shapes_img = VERIFY_CANDIDATE / "pdftool-stamp-shapes.png"
        sheet.save(shapes_img)
        check(shapes_img.exists() and shapes_img.stat().st_size > 20000, f"stamp: 3종 모양 비교 이미지 {shapes_img}")

        # 투명 PNG · 흰 배경 PNG 다운로드
        tname, tpath = save_download(inv, "#btn-download-transparent", "stamp-transparent.png")
        check(tname == "stamp-모두닷.png", f"stamp: 투명 PNG 파일명 {tname}")
        tim = Image.open(tpath)
        check(tim.size == (512, 512) and tim.mode == "RGBA" and tim.getpixel((0, 0))[3] == 0, f"stamp: 투명 PNG 512×512·모서리 알파 0 ({tim.size}, {tim.mode}, {tim.getpixel((0, 0))})")
        check(count_png_red(tpath) > 8000, f"stamp: 투명 PNG에 도장 픽셀 포함 (red={count_png_red(tpath)})")
        wname, wpath = save_download(inv, "#btn-download-white", "stamp-white.png")
        check(wname == "stamp-모두닷-흰배경.png", f"stamp: 흰 배경 PNG 파일명 {wname}")
        wim = Image.open(wpath)
        check(wim.size == (512, 512) and wim.mode == "RGBA" and wim.getpixel((0, 0)) == (255, 255, 255, 255) and count_png_red(wpath) > 8000, f"stamp: 흰 배경 PNG 모서리 흰색 불투명 ({wim.getpixel((0, 0))})")
        check("저장했습니다" in inv.locator("#stamp-status").inner_text() and "stamp-모두닷-흰배경.png" in inv.locator("#stamp-status").inner_text(), f"stamp: 저장 상태 안내 {inv.locator('#stamp-status').inner_text()}")

        # 대표 스크린샷 (사각 직인 모두닷 의 인 · 1280px)
        inv.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 60); }")
        inv.wait_for_timeout(250)
        sdesk = VERIFY_CANDIDATE / "pdftool-stamp.png"
        inv.screenshot(path=str(sdesk))
        check(sdesk.exists() and sdesk.stat().st_size > 30000, f"stamp: 대표 데스크톱 스크린샷 {sdesk}")

        # 모바일 가로 넘침 · 드롭다운 · 미리보기 맞춤
        for w, h in [(320, 700), (390, 844), (414, 896)]:
            inv.set_viewport_size({"width": w, "height": h})
            inv.wait_for_timeout(130)
            m = inv.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
            check(m["doc"] <= m["w"] and m["body"] <= m["w"], f"stamp: 모바일 {w}px 가로 넘침 0 (doc={m['doc']}, w={m['w']})")
            fit = inv.evaluate("""() => { const c = document.getElementById('stamp-canvas').getBoundingClientRect(); const s = document.getElementById('stamp-preview-stage').getBoundingClientRect();
                return {cl: c.left, cr: c.right, sl: s.left, sr: s.right}; }""")
            check(fit["cl"] >= fit["sl"] - 1 and fit["cr"] <= fit["sr"] + 1, f"stamp: 모바일 {w}px 미리보기 캔버스가 패널 안에 맞음")
            inv.click('.nav-tools > summary[aria-controls="modudot-menu-life"]')
            check(inv.locator("#modudot-menu-life a:visible").count() == 9, f"stamp: 모바일 {w}px 드롭다운 9개 표시")
            inv.keyboard.press("Escape")
            if w == 390:
                inv.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 58); }")
                inv.wait_for_timeout(200)
                smob = VERIFY_CANDIDATE / "pdftool-stamp-mobile.png"
                inv.screenshot(path=str(smob))
                check(smob.exists() and smob.stat().st_size > 10000, f"stamp: 모바일 스크린샷 {smob}")
        inv.set_viewport_size({"width": 1280, "height": 900})
        inv.wait_for_timeout(150)

        # 견적서·거래명세서에 바로 쓰기 — sessionStorage 핸드오프 1회용
        inv.evaluate("() => { try { sessionStorage.removeItem('modudot.stamp.handoff.v1'); } catch (e) {} }")
        inv.locator("#btn-use-invoice").scroll_into_view_if_needed()
        inv.wait_for_timeout(80)
        with inv.expect_navigation(timeout=15000):
            inv.click("#btn-use-invoice")
        inv.wait_for_function("() => window.PdfInvoiceCore && document.documentElement.dataset.invoiceReady === 'true'")
        inv.wait_for_timeout(250)
        check(inv.url.endswith("/invoice.html#tool"), f"stamp: 바로 쓰기 → invoice.html#tool 이동 ({inv.url})")
        check(inv.locator("#stamp-preview-wrap").is_visible() and inv.locator("#preview-sheets .doc-stamp").count() == 1, "invoice: 넘어온 도장을 도장 칸에 자동 적용")
        check(inv.locator("#stamp-preview").get_attribute("src").startswith("data:image/png;base64,"), "invoice: 적용된 도장은 data URL PNG")
        check("무료 도장 · 모두닷" in inv.locator("#stamp-name").inner_text(), f"invoice: 도장 이름 표시 {inv.locator('#stamp-name').inner_text()}")
        check(inv.evaluate("() => sessionStorage.getItem('modudot.stamp.handoff.v1')") is None, "invoice: 핸드오프 값은 적용 직후 삭제")
        check("적용했습니다" in inv.locator("#invoice-status").inner_text(), f"invoice: 적용 상태 안내 {inv.locator('#invoice-status').inner_text()}")
        applied = inv.evaluate("""() => { const img = document.querySelector('#preview-sheets .doc-stamp');
            return {w: img.offsetWidth, complete: img.complete, nw: img.naturalWidth, nh: img.naturalHeight}; }""")
        check(applied["complete"] and applied["nw"] > 0 and applied["nw"] == applied["nh"] and applied["w"] == 76, f"invoice: 적용 도장 이미지 로드·기본 크기 76px {applied}")
        check(inv.locator("#stamp-size").is_enabled() and not inv.locator("#stamp-clear").is_disabled(), "invoice: 적용 후에도 크기 조절·지우기 가능")
        inv.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 60); }")
        inv.wait_for_timeout(250)
        to_inv = VERIFY_CANDIDATE / "pdftool-stamp-to-invoice.png"
        inv.screenshot(path=str(to_inv))
        check(to_inv.exists() and to_inv.stat().st_size > 20000, f"stamp: 견적서 자동 적용 스크린샷 {to_inv}")

        inv.evaluate("() => { const s = document.getElementById('stamp-size'); s.value = '120'; s.dispatchEvent(new Event('input', {bubbles: true})); }")
        inv.wait_for_timeout(100)
        check(inv.locator("#preview-sheets .doc-stamp").evaluate("el => el.offsetWidth") == 120, "invoice: 넘어온 도장 크기 조절 반영")
        inv.click("#stamp-clear")
        inv.wait_for_timeout(100)
        check(inv.locator("#preview-sheets .doc-stamp").count() == 0 and inv.locator("#stamp-clear").is_disabled(), "invoice: 넘어온 도장 지우기")
        inv.set_input_files("#stamp-input", str(FIX / "stamp.png"))
        inv.wait_for_function("() => document.querySelector('#preview-sheets .doc-stamp')")
        check(inv.locator("#preview-sheets .doc-stamp").count() == 1, "invoice: 다른 도장 이미지로 교체")
        inv.reload(wait_until="load")
        inv.wait_for_function("() => window.PdfInvoiceCore && document.documentElement.dataset.invoiceReady === 'true'")
        inv.wait_for_timeout(150)
        check(inv.locator("#preview-sheets .doc-stamp").count() == 0, "invoice: 새로고침 후에는 넘어온 도장이 남지 않음(1회용)")
        check("전자도장·직인 생성" in inv.locator('.page-switch a[href="./stamp.html"]').inner_text(), "invoice: 전자도장·직인 생성 탭 링크 표시")
        check(inv.locator(".stamp-maker-cta").count() == 1 and "도장이 없으신가요? 무료 투명 도장 만들기" in inv.locator(".stamp-maker-cta").inner_text() and inv.locator('.stamp-maker-cta a[href="./stamp.html"]').count() == 1, "invoice: 도장 칸 아래 무료 도장 만들기 링크 표시")


        print("== 21. 관공서·은행 제출용 스캔 PDF (scan-pdf.html) ==")
        sc = ctx.new_page()
        attach(sc, "scan")
        sc.route("**/*", block_external)
        sc_methods = []
        sc.on("request", lambda req: sc_methods.append((req.method, req.url)))
        sc.goto(f"{BASE}/scan-pdf.html", wait_until="load")
        sc.wait_for_function("() => window.PdfScanCore && window.PdfScanApp && document.documentElement.dataset.scanReady === 'true'")
        sc.wait_for_timeout(150)
        check("관공서·은행 제출용 스캔 PDF" in sc.title() and "PDF 생성·편집기" in sc.title(), f"scan: title에 관공서·은행 제출용 스캔 PDF·PDF 생성·편집기 ({sc.title()[:30]})")
        check("100% 기기 내부 처리 — 사진이 서버로 전송되지 않습니다" in sc.locator(".trust-badge").inner_text(), "scan: 100% 기기 내부 처리 배지")
        check(sc.locator("#modudot-menu-life a").all_text_contents() == ["생활·금융 계산기", "계약·서류 점검", "오늘 환율", "이미지 편집기", "PDF 생성·편집기", "엑셀·CSV 변환기", "QR 생성기", "SEO·마케팅 도구", "네트워크·보안 도구"], "scan: 모두닷 서비스 메뉴 9개 순서")
        check(sc.locator('#modudot-menu-life a[aria-current="page"]').text_content() == "PDF 생성·편집기", "scan: 현재 서비스 표시")
        navy = sc.evaluate("() => getComputedStyle(document.querySelector('.nav-tools > summary')).backgroundColor")
        check(navy == "rgba(255, 255, 255, 0.1)", f"scan: 전체 도구 버튼 무채색 유리 rgba(255,255,255,.1) ({navy})")
        check(sc.locator(".page-switch a").count() == 13 and "관공서·은행 제출용 스캔 PDF" in sc.locator('.page-switch a[aria-current="page"]').inner_text(), "scan: 상단 페이지 전환 탭 13개 · 현재 탭 = 관공서·은행 제출용 스캔 PDF")
        check("기준일 2026-12-28" in sc.locator(".footer-bottom").inner_text() and "contact@modudot.com" in sc.locator(".footer-bottom").inner_text(), "scan: 푸터 기준일 2026-12-28 · contact@modudot.com")
        check(LEAK_EMAIL_PART not in sc.content().lower() and "미니게임" not in sc.content(), "scan: 개인 이메일 문자열·미니게임 문구 0건")
        check(sc.locator("#scan-run").is_disabled() and sc.locator("#scan-empty").is_visible(), "scan: 초기 빈 상태 · 스캔 PDF 버튼 비활성")
        od = sc.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
        check(od["doc"] <= od["w"] and od["body"] <= od["w"], "scan: 데스크톱 1280px 가로 넘침 0")

        sc.set_input_files("#scan-input", [str(FIX / "note.txt")])
        sc.wait_for_timeout(250)
        check(sc.locator("#scan-alert").is_visible() and "note.txt" in sc.locator("#scan-alert").inner_text() and "JPG · PNG · WebP" in sc.locator("#scan-alert").inner_text(), "scan: 이미지 아닌 파일 거부 안내")
        check(sc.locator("#scan-list > li").count() == 0, "scan: 잘못된 파일은 목록에 추가하지 않음")

        sc.set_input_files("#scan-input", [str(FIX / "photo-a.jpg"), str(FIX / "exif-rotated.jpg")])
        wait_until(sc, "() => document.querySelectorAll('#scan-list > li').length === 2 && document.documentElement.dataset.scanBusy !== 'true'")
        st = sc.evaluate("() => window.PdfScanApp.getState()")
        check(len(st["items"]) == 2 and st["items"][0]["width"] == 1200 and st["items"][0]["height"] == 900, f"scan: photo-a.jpg 1200×900 추가")
        check(st["items"][1]["orientation"] == 6 and st["items"][1]["width"] == 800 and st["items"][1]["height"] == 1200, f"scan: EXIF 방향 6 → 800×1200 세로 보정 {st['items'][1]}")
        check("EXIF 방향 보정" in sc.locator("#scan-list > li").nth(1).inner_text(), "scan: EXIF 방향 보정 배지 표시")
        check("사진 2장" in sc.locator("#scan-summary").inner_text() and "40KB" in sc.locator("#scan-summary").inner_text(), f"scan: 요약 문구 {sc.locator('#scan-summary').inner_text()}")

        sc.locator("#scan-list > li").nth(1).locator(".move-up").click()
        order = sc.evaluate("() => window.PdfScanApp.getState().items.map(i => i.name)")
        check(order == ["exif-rotated.jpg", "photo-a.jpg"], f"scan: ▲ 위로 순서 변경 → exif-rotated.jpg 먼저 {order}")
        sc.locator("#scan-list > li").nth(0).locator(".move-down").click()
        order = sc.evaluate("() => window.PdfScanApp.getState().items.map(i => i.name)")
        check(order == ["photo-a.jpg", "exif-rotated.jpg"], f"scan: ▼ 아래로 순서 복원 {order}")

        sc.locator("#scan-list > li").nth(0).locator(".rotate-item").click()
        sc.wait_for_timeout(120)
        rot1 = sc.evaluate("() => window.PdfScanApp.getState().items[0].rotation")
        check(rot1 == 90 and "회전 90°" in sc.locator("#scan-list > li").nth(0).inner_text(), f"scan: ↻ 90° 회전 → 회전 90° 배지 (rotation={rot1})")
        for _ in range(3):
            sc.locator("#scan-list > li").nth(0).locator(".rotate-item").click()
            sc.wait_for_timeout(60)
        check(sc.evaluate("() => window.PdfScanApp.getState().items[0].rotation") == 0 and "회전 90°" not in sc.locator("#scan-list > li").nth(0).inner_text(), "scan: 4번 회전 → 0° 원복")

        sc.check("#scan-mode-bw")
        sc.wait_for_timeout(100)
        check("대비" in sc.locator("#scan-mode-hint").inner_text(), f"scan: 흑백 스캔풍 모드 설명 갱신 ({sc.locator('#scan-mode-hint').inner_text()[:24]}…)")
        sc.check("#scan-limit-2")
        sc.wait_for_timeout(120)
        with sc.expect_download(timeout=60000) as dl_info:
            sc.click("#scan-run")
        sd = dl_info.value
        scan_pdf = TMP / "scan-bw-2mb.pdf"
        sd.save_as(str(scan_pdf))
        wait_status(sc, "scanStatus", "done")
        sc.wait_for_timeout(120)
        check(re.fullmatch(r"modudot-scan-\d{8}-\d{6}\.pdf", sd.suggested_filename) is not None, f"scan: 다운로드 파일명 형식 {sd.suggested_filename}")
        scan_size = scan_pdf.stat().st_size
        check(0 < scan_size <= 2 * 1024 * 1024, f"scan: PDF 바이트 {scan_size:,} — 0 초과·2MB 이하")
        scan_pages = read_pdf_info(scan_pdf)
        check(len(scan_pages) == 2, f"scan: PDF 2페이지 ({len(scan_pages)})")
        sstruct, simgs = pdf_structure(scan_pdf)
        check(all(near(w, A4_W, 1) and near(h, A4_H, 1) for w, h in sstruct), f"scan: 두 페이지 모두 A4 세로 {sstruct}")
        check(simgs[0] and simgs[0][0] == (1200, 900) and simgs[1] and simgs[1][0] == (800, 1200), f"scan: 페이지별 사진 배치 (1: photo-a 1200×900, 2: EXIF 보정 800×1200) {simgs}")
        check(sc.evaluate("() => document.documentElement.dataset.scanPass") == "true" and sc.evaluate("() => document.documentElement.dataset.scanPages") == "2", "scan: data-scan-pass=true · data-scan-pages=2")
        res_text = sc.locator("#scan-result").inner_text()
        check("제한 2MB 통과" in res_text and "흑백 스캔풍" in res_text and "2페이지" in res_text, f"scan: 결과 표시 '{res_text.replace(chr(10), ' ')[:90]}…'")
        check("저장 완료" in sc.locator("#scan-progress").inner_text() and "제한 2MB 통과" in sc.locator("#scan-progress").inner_text(), f"scan: 진행 상태 문구 {sc.locator('#scan-progress').inner_text()}")
        scan_p1 = TMP / "scan-p1.png"
        render_pdf_page(scan_pdf, 0, scan_p1, dpi=72)
        gray = 0
        colored = 0
        im_scan = Image.open(scan_p1).convert("RGB")
        for r, g, b in im_scan.getdata():
            if max(r, g, b) - min(r, g, b) <= 8:
                gray += 1
            else:
                colored += 1
        total_px = gray + colored
        check(gray / total_px > 0.985, f"scan: 흑백 스캔풍 결과가 회색조 ({gray}/{total_px} = {gray / total_px:.3f})")
        dark_scan = dark_pixels(scan_p1, (0, 0, 1, 1))
        check(dark_scan > 1000, f"scan: 흑백 변환 후 어두운 영역 유지 (dark={dark_scan})")
        non_get = [m for m in sc_methods if m[0] != "GET"]
        check(len(non_get) == 0, f"scan: 추가·변환·저장 중 POST 등 비GET 요청 0건 ({non_get[:2]})")

        # 용량 제한 자동 하향 — 큰 노이즈 사진 2장(각 ~2.5MB) → 2MB 이하
        noise_a = TMP / "noise-a.jpg"
        noise_b = TMP / "noise-b.jpg"
        Image.effect_noise((1400, 1800), 80).convert("RGB").save(noise_a, "JPEG", quality=95)
        Image.effect_noise((1400, 1800), 95).convert("RGB").save(noise_b, "JPEG", quality=95)
        orig_total = noise_a.stat().st_size + noise_b.stat().st_size
        check(orig_total > 2 * 1024 * 1024, f"scan: 테스트용 큰 사진 2장 합계 {orig_total / 1048576:.2f}MB (>2MB)")
        sc.click("#scan-clear")
        sc.wait_for_timeout(120)
        check(sc.locator("#scan-list > li").count() == 0 and sc.locator("#scan-run").is_disabled(), "scan: 전체 삭제 → 빈 상태")
        sc.set_input_files("#scan-input", [str(noise_a), str(noise_b)])
        wait_until(sc, "() => document.querySelectorAll('#scan-list > li').length === 2 && document.documentElement.dataset.scanBusy !== 'true'")
        sc.check("#scan-mode-bw")
        sc.check("#scan-limit-2")
        with sc.expect_download(timeout=120000) as dl_info:
            sc.click("#scan-run")
        bd = dl_info.value
        big_pdf = TMP / "scan-big-2mb.pdf"
        bd.save_as(str(big_pdf))
        sc.wait_for_function("() => document.documentElement.dataset.scanStatus === 'done'", timeout=120000)
        big_size = big_pdf.stat().st_size
        big_steps = int(sc.evaluate("() => document.documentElement.dataset.scanSteps"))
        check(0 < big_size <= 2 * 1024 * 1024, f"scan: 큰 사진 2장도 2MB 이하로 자동 조정 ({big_size:,} bytes)")
        check(big_steps > 1 and sc.evaluate("() => document.documentElement.dataset.scanPass") == "true", f"scan: 품질·해상도 단계 {big_steps}회 시도 후 통과")
        big_res = sc.locator("#scan-result").inner_text()
        check("제한 2MB 통과" in big_res and "자동으로 낮췄습니다" in big_res, f"scan: 자동 조정 안내 {big_res.replace(chr(10), ' ')[:100]}…")
        bstruct, bimgs = pdf_structure(big_pdf)
        check(len(bstruct) == 2 and bimgs[0][0][0] < 1400 and bimgs[0][0][1] < 1800, f"scan: 큰 사진이 해상도 축소되어 배치 {bimgs[0]}")

        # 선명한 컬러 · 제한 없음
        sc.click("#scan-clear")
        sc.set_input_files("#scan-input", [str(FIX / "photo-a.jpg"), str(FIX / "photo-b.png")])
        wait_until(sc, "() => document.querySelectorAll('#scan-list > li').length === 2 && document.documentElement.dataset.scanBusy !== 'true'")
        sc.check("#scan-mode-color")
        sc.check("#scan-limit-none")
        sc.wait_for_timeout(120)
        with sc.expect_download(timeout=60000) as dl_info:
            sc.click("#scan-run")
        cd = dl_info.value
        color_pdf = TMP / "scan-color.pdf"
        cd.save_as(str(color_pdf))
        sc.wait_for_function("() => document.documentElement.dataset.scanStatus === 'done'", timeout=60000)
        color_res = sc.locator("#scan-result").inner_text()
        check("제한 없음" in color_res and "선명한 컬러" in color_res, f"scan: 선명한 컬러·제한 없음 결과 문구 {color_res.replace(chr(10), ' ')[:80]}…")
        cp1 = TMP / "scan-color-p1.png"
        render_pdf_page(color_pdf, 0, cp1, dpi=72)
        colored_px = 0
        im_color = Image.open(cp1).convert("RGB")
        for r, g, b in im_color.getdata():
            if max(r, g, b) - min(r, g, b) > 40:
                colored_px += 1
        check(colored_px > 20000, f"scan: 선명한 컬러 결과에 색 유지 (colored={colored_px})")

        sc.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 60); }")
        sc.wait_for_timeout(300)
        s_shot = VERIFY_CANDIDATE / "pdftool-scan.png"
        sc.screenshot(path=str(s_shot))
        check(s_shot.exists() and s_shot.stat().st_size > 30000, f"scan: 대표 데스크톱 스크린샷 {s_shot}")
        for w, h in [(320, 700), (390, 844)]:
            sc.set_viewport_size({"width": w, "height": h})
            sc.wait_for_timeout(140)
            m = sc.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
            check(m["doc"] <= m["w"] and m["body"] <= m["w"], f"scan: 모바일 {w}px 가로 넘침 0 (doc={m['doc']}, w={m['w']})")
            sc.click('.nav-tools > summary[aria-controls="modudot-menu-life"]')
            check(sc.locator("#modudot-menu-life a:visible").count() == 9, f"scan: 모바일 {w}px 드롭다운 9개 표시")
            sc.keyboard.press("Escape")
            if w == 390:
                sc.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 58); }")
                sc.wait_for_timeout(200)
                sm = VERIFY_CANDIDATE / "pdftool-scan-mobile.png"
                sc.screenshot(path=str(sm))
                check(sm.exists() and sm.stat().st_size > 10000, f"scan: 모바일 스크린샷 {sm}")
        sc.set_viewport_size({"width": 1280, "height": 900})
        sc.close()

        print("== 22. 대출·전세·증여·퇴사 서류 체크리스트 (checklist.html) ==")
        cl = ctx.new_page()
        attach(cl, "checklist")
        cl.route("**/*", block_external)
        cl.goto(f"{BASE}/checklist.html", wait_until="load")
        cl.wait_for_function("() => window.PdfChecklistCore && window.PdfChecklistApp && document.documentElement.dataset.checklistReady === 'true'")
        cl.wait_for_timeout(250)
        check("서류 체크리스트" in cl.title() and "PDF 생성·편집기" in cl.title(), f"checklist: title 확인 ({cl.title()[:30]})")
        check("100% 기기 내부 처리 — 체크·메모가 서버로 전송되지 않습니다" in cl.locator(".trust-badge").inner_text(), "checklist: 100% 기기 내부 처리 배지")
        check(cl.locator("#modudot-menu-life a").all_text_contents() == ["생활·금융 계산기", "계약·서류 점검", "오늘 환율", "이미지 편집기", "PDF 생성·편집기", "엑셀·CSV 변환기", "QR 생성기", "SEO·마케팅 도구", "네트워크·보안 도구"], "checklist: 모두닷 서비스 메뉴 9개 순서")
        navy = cl.evaluate("() => getComputedStyle(document.querySelector('.nav-tools > summary')).backgroundColor")
        check(navy == "rgba(255, 255, 255, 0.1)", f"checklist: 전체 도구 버튼 무채색 유리 rgba(255,255,255,.1) ({navy})")
        check(cl.locator(".page-switch a").count() == 13 and "대출·전세·증여·퇴사 서류 체크리스트" in cl.locator('.page-switch a[aria-current="page"]').inner_text(), "checklist: 상단 페이지 전환 탭 13개 · 현재 탭 = 대출·전세·증여·퇴사 서류 체크리스트")
        check("기준일 2026-12-28" in cl.locator(".footer-bottom").inner_text() and "contact@modudot.com" in cl.locator(".footer-bottom").inner_text(), "checklist: 푸터 기준일 2026-12-28 · contact@modudot.com")
        check(LEAK_EMAIL_PART not in cl.content().lower() and "미니게임" not in cl.content(), "checklist: 개인 이메일 문자열·미니게임 문구 0건")
        cl.evaluate("() => { try { localStorage.removeItem('modudot.checklist.v1'); } catch (e) {} }")
        cl.reload(wait_until="load")
        cl.wait_for_function("() => document.documentElement.dataset.checklistReady === 'true'")
        cl.wait_for_timeout(250)
        tabs = cl.locator("#checklist-tabs .checklist-tab")
        check(tabs.count() == 5, f"checklist: 카테고리 탭 5개 ({tabs.count()})")
        names = cl.locator("#checklist-tabs .checklist-tab-name").all_inner_texts()
        check(names == ["전세대출", "주택담보대출", "증여세 신고", "퇴사·실업급여", "프리랜서 3.3% 환급"], f"checklist: 카테고리 5종 이름 {names}")
        check(cl.locator("#ctab-jeonse").get_attribute("aria-selected") == "true" and cl.locator("#panel-jeonse").is_visible(), "checklist: 기본 탭 = 전세대출")
        check(cl.locator("#checklist-count-jeonse").inner_text().startswith("0 / 11개 완료") and cl.locator(".checklist-item").count() == 11, f"checklist: 전세대출 항목 11개 · 초기 {cl.locator('#checklist-count-jeonse').inner_text()}")
        first = cl.locator(".checklist-item").first
        flink = first.locator(".issuer-link")
        check(first.locator("input.checklist-box").count() == 1 and first.locator(".checklist-tip").inner_text().strip() != "", "checklist: 항목마다 체크박스·준비 팁 1줄")
        check(flink.get_attribute("href") == "https://www.gov.kr/" and flink.get_attribute("target") == "_blank" and flink.get_attribute("rel") == "noopener noreferrer", f"checklist: 첫 항목 발급처 공식 링크 {flink.get_attribute('href')}")
        check(cl.locator('.checklist-calc a[href="https://calculator.modudot.com/jeonse.html"]').count() == 1, "checklist: 전세대출 관련 계산기 역링크 jeonse.html")
        hrefs = cl.evaluate("() => Array.from(document.querySelectorAll('.issuer-link')).map(a => a.href)")
        allowed_hosts = {"www.gov.kr", "www.hometax.go.kr", "www.nts.go.kr", "www.work24.go.kr", "www.nhis.or.kr", "www.iros.go.kr", "www.hf.go.kr", "www.nps.or.kr", "www.4insure.or.kr", "efamily.scourt.go.kr", "www.fss.or.kr"}
        check(len(hrefs) == 11 and all(u.split("/")[2] in allowed_hosts for u in hrefs), f"checklist: 발급처 링크 11개 모두 200 확인 공식 도메인")

        cl.click("#chk-jeonse-01")
        cl.click("#chk-jeonse-02")
        cl.fill("#memo-jeonse", "등본은 12/29 발급 완료, 확정일자는 계약 후 주민센터 방문")
        cl.wait_for_timeout(500)
        check(cl.locator("#checklist-count-jeonse").inner_text() == "2 / 11개 완료 · 18%", f"checklist: 2개 체크 → 2 / 11 · 18% ({cl.locator('#checklist-count-jeonse').inner_text()})")
        check(cl.locator("#checklist-progress-chip").inner_text() == "2 / 11 완료", f"checklist: 미리보기 칩 {cl.locator('#checklist-progress-chip').inner_text()}")
        check(cl.locator("#ctab-jeonse .checklist-tab-count").inner_text() == "2/11", "checklist: 탭에 완료 개수 2/11 표시")
        saved = cl.evaluate("() => JSON.parse(localStorage.getItem('modudot.checklist.v1') || '{}')")
        jcs = saved.get("cats", {}).get("jeonse", {})
        check(saved.get("active") == "jeonse" and jcs.get("checked") == ["jeonse-01", "jeonse-02"] and "확정일자" in jcs.get("memo", ""), f"checklist: localStorage modudot.checklist.v1 자동 저장 {jcs.get('checked')}")
        check(cl.locator(".preview-pages img").count() == 1 and cl.evaluate("() => document.documentElement.dataset.checklistPages") == "1", "checklist: A4 미리보기 1페이지 렌더")
        em = cl.evaluate("""() => { const img = document.querySelector('.preview-pages img'); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; const x = c.getContext('2d'); x.drawImage(img, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) { if (d[i + 1] > 120 && d[i] < 90 && d[i + 2] > 60 && d[i + 2] < 160 && d[i + 1] > d[i] + 50) n++; } return n; }""")
        check(em > 100, f"checklist: 미리보기에 체크 표시(에메랄드) 렌더 {em}px")

        cl.fill("#memo-jeonse", '<img src=x onerror="window.__xss=1"> 메모')
        cl.wait_for_timeout(420)
        xs = cl.evaluate("""() => ({xss: window.__xss || 0, injected: document.querySelectorAll('#panel-jeonse img').length, memo: document.getElementById('memo-jeonse').value})""")
        check(xs["xss"] == 0 and xs["injected"] == 0 and xs["memo"].startswith("<img src=x"), f"checklist: 메모 XSS 미실행·DOM 미주입 {xs}")
        cl.fill("#memo-jeonse", "등본은 12/29 발급 완료, 확정일자는 계약 후 주민센터 방문")
        cl.wait_for_timeout(400)

        with cl.expect_download(timeout=60000) as dl_info:
            cl.click("#checklist-pdf")
        cd2 = dl_info.value
        cl_pdf = TMP / "checklist-jeonse.pdf"
        cd2.save_as(str(cl_pdf))
        cl.wait_for_function("() => document.documentElement.dataset.checklistPdf === 'done'")
        cl.wait_for_timeout(120)
        check(cd2.suggested_filename == "체크리스트_전세대출_2026-12-28.pdf", f"checklist: PDF 파일명 {cd2.suggested_filename}")
        cinfo = read_pdf_info(cl_pdf)
        check(len(cinfo) == 1, f"checklist: 전세대출 PDF 1페이지 ({len(cinfo)})")
        cstruct, cimgs = pdf_structure(cl_pdf)
        check(near(cstruct[0][0], A4_W, 1) and near(cstruct[0][1], A4_H, 1), f"checklist: A4 크기 {cstruct[0]}")
        check(cimgs[0] and cimgs[0][0] == (1588, 2246), f"checklist: 2배 해상도 1588×2246 페이지 이미지 {cimgs[0]}")
        cl_png = TMP / "checklist-jeonse-p1.png"
        render_pdf_page(cl_pdf, 0, cl_png, dpi=110)
        dk_head = dark_pixels(cl_png, (0.06, 0.05, 0.94, 0.17))
        dk_rows = dark_pixels(cl_png, (0.06, 0.17, 0.94, 0.72))
        em_pdf = count_png_color(cl_png, lambda r, g, b: g > 110 and r < 100 and b > 60 and b < 170 and g > r + 40)
        check(dk_head > 400, f"checklist: PDF 상단 제목·진행률 글자 렌더 {dk_head}")
        check(dk_rows > 2500, f"checklist: PDF 항목 11개 글자 렌더 {dk_rows}")
        check(em_pdf > 150, f"checklist: PDF 체크 표시·진행률 막대 에메랄드 픽셀 {em_pdf}")
        st_text = cl.locator("#checklist-status").inner_text()
        check("저장했습니다" in st_text and "2 / 11개 완료" in st_text and "체크리스트_전세대출_2026-12-28.pdf" in st_text, f"checklist: 저장 상태 안내 {st_text}")
        shutil.copy(cl_png, VERIFY_CANDIDATE / "pdftool-checklist-pdf.png")

        cl.reload(wait_until="load")
        cl.wait_for_function("() => document.documentElement.dataset.checklistReady === 'true'")
        cl.wait_for_timeout(250)
        check(cl.locator("#chk-jeonse-01").is_checked() and cl.locator("#chk-jeonse-02").is_checked() and "확정일자" in cl.locator("#memo-jeonse").input_value(), "checklist: 새로고침 후 체크 2개·메모 유지(localStorage)")
        check(cl.locator("#checklist-count-jeonse").inner_text() == "2 / 11개 완료 · 18%", "checklist: 새로고침 후 진행률 복원")

        cl.click("#ctab-mortgage")
        cl.wait_for_timeout(300)
        check(cl.locator("#panel-mortgage").is_visible() and cl.evaluate("() => document.documentElement.dataset.checklistActive") == "mortgage", "checklist: 주택담보대출 탭 전환")
        check(cl.locator('.checklist-calc a[href="https://calculator.modudot.com/dsr.html"]').count() == 1 and cl.locator(".checklist-item").count() == 11, "checklist: 주택담보대출 11개 항목 · dsr.html 계산기 역링크")
        for cid, cal, cnt in [("gift", "gift-tax", 9), ("leave", "unemployment", 10), ("freelance", "freelance-tax", 10)]:
            cl.click(f"#ctab-{cid}")
            cl.wait_for_timeout(220)
            check(cl.locator(f"#panel-{cid}").is_visible() and cl.locator(f'.checklist-calc a[href="https://calculator.modudot.com/{cal}.html"]').count() == 1 and cl.locator(".checklist-item").count() == cnt, f"checklist: {cid} 탭 전환 · 항목 {cnt}개 · {cal}.html 역링크")
        cl.click("#ctab-jeonse")
        cl.wait_for_timeout(300)
        cl.click("#checklist-reset")
        cl.wait_for_timeout(350)
        saved2 = cl.evaluate("() => JSON.parse(localStorage.getItem('modudot.checklist.v1') || '{}')")
        check(cl.locator("#checklist-count-jeonse").inner_text() == "0 / 11개 완료 · 0%" and not cl.locator("#chk-jeonse-01").is_checked() and cl.locator("#memo-jeonse").input_value() == "", "checklist: 초기화 버튼 → 전세대출 체크·메모 지움")
        check(saved2.get("cats", {}).get("jeonse", {}).get("checked") == [] and saved2.get("cats", {}).get("jeonse", {}).get("memo") == "", "checklist: 초기화 내용도 localStorage에 반영")

        cl.click("#chk-jeonse-01")
        cl.click("#chk-jeonse-02")
        cl.fill("#memo-jeonse", "등본은 12/29 발급 완료, 확정일자는 계약 후 주민센터 방문")
        cl.wait_for_timeout(450)
        cl.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 60); }")
        cl.wait_for_timeout(300)
        c_shot = VERIFY_CANDIDATE / "pdftool-checklist.png"
        cl.screenshot(path=str(c_shot))
        check(c_shot.exists() and c_shot.stat().st_size > 30000, f"checklist: 대표 데스크톱 스크린샷 {c_shot}")
        for w, h in [(320, 700), (390, 844), (414, 896)]:
            cl.set_viewport_size({"width": w, "height": h})
            cl.wait_for_timeout(150)
            m = cl.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
            check(m["doc"] <= m["w"] and m["body"] <= m["w"], f"checklist: 모바일 {w}px 가로 넘침 0 (doc={m['doc']}, w={m['w']})")
            cl.click('.nav-tools > summary[aria-controls="modudot-menu-life"]')
            check(cl.locator("#modudot-menu-life a:visible").count() == 9, f"checklist: 모바일 {w}px 드롭다운 9개 표시")
            cl.keyboard.press("Escape")
            if w == 390:
                cl.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 58); }")
                cl.wait_for_timeout(200)
                cm = VERIFY_CANDIDATE / "pdftool-checklist-mobile.png"
                cl.screenshot(path=str(cm))
                check(cm.exists() and cm.stat().st_size > 10000, f"checklist: 모바일 스크린샷 {cm}")
        cl.set_viewport_size({"width": 1280, "height": 900})
        cl.close()

        print("== 23. 이사·전세 입주 하자 기록지 PDF (move-in-report.html) ==")
        mr = ctx.new_page()
        attach(mr, "movein")
        mr.route("**/*", block_external)
        mr.goto(f"{BASE}/move-in-report.html", wait_until="load")
        mr.wait_for_function("() => window.PdfReportCore && window.PdfReportApp && document.documentElement.dataset.reportReady === 'true'")
        mr.wait_for_timeout(300)
        check("입주 하자 기록지" in mr.title() and "PDF 생성·편집기" in mr.title(), f"movein: title 확인 ({mr.title()[:30]})")
        check("100% 기기 내부 처리 — 입력 내용과 사진이 서버로 전송되지 않습니다" in mr.locator(".trust-badge").inner_text(), "movein: 100% 기기 내부 처리 배지")
        check(mr.locator("#modudot-menu-life a").all_text_contents() == ["생활·금융 계산기", "계약·서류 점검", "오늘 환율", "이미지 편집기", "PDF 생성·편집기", "엑셀·CSV 변환기", "QR 생성기", "SEO·마케팅 도구", "네트워크·보안 도구"], "movein: 모두닷 서비스 메뉴 9개 순서")
        navy = mr.evaluate("() => getComputedStyle(document.querySelector('.nav-tools > summary')).backgroundColor")
        check(navy == "rgba(255, 255, 255, 0.1)", f"movein: 전체 도구 버튼 무채색 유리 rgba(255,255,255,.1) ({navy})")
        check(mr.locator(".page-switch a").count() == 13 and "이사·전세 입주 하자 기록지 PDF" in mr.locator('.page-switch a[aria-current="page"]').inner_text(), "movein: 상단 페이지 전환 탭 13개 · 현재 탭 = 이사·전세 입주 하자 기록지 PDF")
        check("기준일 2026-12-28" in mr.locator(".footer-bottom").inner_text() and "contact@modudot.com" in mr.locator(".footer-bottom").inner_text(), "movein: 푸터 기준일 2026-12-28 · contact@modudot.com")
        check(LEAK_EMAIL_PART not in mr.content().lower() and "미니게임" not in mr.content(), "movein: 개인 이메일 문자열·미니게임 문구 0건")
        check(mr.locator("#report-date").input_value() == "2026-12-28" and mr.locator("#recipient-landlord").is_checked(), "movein: 점검일 기본값 2026-12-28 · 수신자 기본 집주인")
        check(mr.locator(".defect-card").count() == 1 and mr.locator(".preview-pages img").count() == 1, "movein: 하자 카드 1개 · 미리보기 1페이지로 시작")

        mr.click("#report-pdf")
        mr.wait_for_timeout(250)
        check(mr.locator("#report-alert").is_visible() and "주소·호수를 입력해 주세요" in mr.locator("#report-alert").inner_text() and mr.evaluate("() => document.documentElement.dataset.reportPdf") == "error", "movein: 주소·점검일 비어 있으면 저장 거부 안내")

        mr.fill("#report-address", "대전 서구 둔산동 101동 1203호")
        mr.fill("#report-date", "2026-12-28")
        mr.fill("#report-author", "홍길동 (임차인)")
        mr.click('label[for="recipient-agent"]')
        mr.wait_for_timeout(200)
        check(mr.locator("#recipient-agent").is_checked(), "movein: 수신자 라디오 중개사 선택")
        model = mr.evaluate("() => window.PdfReportApp.buildModel()")
        check(model["recipientLabel"] == "중개사" and model["address"].startswith("대전 서구") and model["author"] == "홍길동 (임차인)" and model["date"] == "2026-12-28", f"movein: 수신자 중개사·주소·작성자 모델 반영 ({model['recipientLabel']})")

        card = mr.locator(".defect-card").nth(0)
        card.locator(".defect-space").select_option("living")
        card.locator(".defect-desc").fill("거실 벽면 아래쪽 도배 들뜸과 곰팡이 흔적이 가로 30cm 정도 보입니다.")
        card.locator(".defect-memo").fill("2026-12-20 14:30 · 거실 창가 쪽 벽면")
        card.locator("input.defect-photo-input").set_input_files(str(FIX / "photo-a.jpg"))
        mr.wait_for_function("() => document.querySelectorAll('.defect-card')[0].querySelectorAll('.defect-thumb').length === 1")
        mr.click("#add-defect")
        mr.wait_for_timeout(200)
        check(mr.locator(".defect-card").count() == 2, f"movein: ＋ 하자 추가 → 카드 2개 ({mr.locator('.defect-card').count()})")
        card = mr.locator(".defect-card").nth(1)
        card.locator(".defect-space").select_option("bath")
        card.locator(".defect-desc").fill("욕실 세면대 아래 배관에서 물이 새어 바닥 타일이 젖어 있습니다.")
        card.locator(".defect-memo").fill("2026-12-20 15:10 · 욕실 세면대 하부")
        card.locator("input.defect-photo-input").set_input_files([str(FIX / "photo-b.png"), str(FIX / "photo-c.webp")])
        mr.wait_for_function("() => document.querySelectorAll('.defect-card')[1].querySelectorAll('.defect-thumb').length === 2")
        card.locator("input.defect-photo-input").set_input_files(str(FIX / "photo-a.jpg"))
        mr.wait_for_timeout(400)
        check("최대 2장" in mr.locator("#report-alert").inner_text() and mr.locator(".defect-card").nth(1).locator(".defect-thumb").count() == 2, f"movein: 사진 2장 초과 시 거부 안내")
        photo_info = mr.evaluate("() => Array.from(document.querySelectorAll('.defect-thumb img')).map(i => ({src: i.src.slice(0, 23), w: i.naturalWidth, h: i.naturalHeight}))")
        check(len(photo_info) == 3 and all(p["src"].startswith("data:image/jpeg;base64") for p in photo_info), f"movein: 사진 3장 모두 JPEG data URL 압축 {photo_info}")
        check((photo_info[0]["w"], photo_info[0]["h"]) == (1200, 900) and (photo_info[2]["w"], photo_info[2]["h"]) == (1200, 900), f"movein: photo-a 유지·1600×1200 WebP → 1200×900 자동 리사이즈 {photo_info[2]}")
        check(mr.locator("#report-summary-chip").inner_text() == "하자 2건 · 사진 3장", f"movein: 요약 칩 {mr.locator('#report-summary-chip').inner_text()}")
        check(mr.evaluate("() => document.querySelectorAll('.defect-card')[0].querySelector('.defect-space').value + '/' + document.querySelectorAll('.defect-card')[1].querySelector('.defect-space').value") == "living/bath", "movein: 공간 선택 반영 (현관·거실 / 욕실)")
        mr.wait_for_function("() => Number(document.documentElement.dataset.reportPages) >= 2", timeout=20000)
        check(mr.locator(".preview-pages img").count() >= 2, f"movein: 미리보기 {mr.locator('.preview-pages img').count()}페이지 갱신")

        with mr.expect_download(timeout=60000) as dl_info:
            mr.click("#report-pdf")
        rd = dl_info.value
        mr_pdf = TMP / "movein-report.pdf"
        rd.save_as(str(mr_pdf))
        mr.wait_for_function("() => document.documentElement.dataset.reportPdf === 'done'")
        mr.wait_for_timeout(120)
        check(rd.suggested_filename == "입주하자기록지_2026-12-28.pdf", f"movein: PDF 파일명 {rd.suggested_filename}")
        rinfo = read_pdf_info(mr_pdf)
        check(len(rinfo) >= 2, f"movein: PDF 페이지 수 {len(rinfo)} (≥2: 하자 카드 + 확인·서명)")
        rstruct, rimgs = pdf_structure(mr_pdf)
        check(all(near(w, A4_W, 1) and near(h, A4_H, 1) for w, h in rstruct), f"movein: 모든 페이지 A4 {rstruct}")
        check(all(imgs and imgs[0] == (1588, 2246) for imgs in rimgs), f"movein: 2배 해상도 페이지 이미지 {rimgs}")
        mp1 = TMP / "movein-p1.png"
        render_pdf_page(mr_pdf, 0, mp1, dpi=110)
        dk_top = dark_pixels(mp1, (0.05, 0.03, 0.95, 0.24))
        check(dk_top > 500, f"movein: 1페이지 제목·표지 정보표 글자 렌더 {dk_top}")
        red = count_png_color(mp1, lambda r, g, b: r > 170 and g < 90 and b < 90)
        green = count_png_color(mp1, lambda r, g, b: g > 130 and r < 90 and b < 120)
        blue = count_png_color(mp1, lambda r, g, b: b > 150 and r < 90 and g < 130)
        check(red > 1500 and green > 1500 and blue > 1500, f"movein: 1페이지 하자 1 사진 렌더 (red={red}, green={green}, blue={blue})")
        mp_last = TMP / "movein-last.png"
        render_pdf_page(mr_pdf, len(rinfo) - 1, mp_last, dpi=110)
        em_confirm = count_png_color(mp_last, lambda r, g, b: g > 220 and r > 190 and r < 245 and b > 210 and g > r + 8)
        dk_confirm = dark_pixels(mp_last, (0.05, 0.02, 0.95, 0.45))
        check(em_confirm > 500 and dk_confirm > 300, f"movein: 마지막 페이지 확인 문구·서명 칸 렌더 (emerald={em_confirm}, dark={dk_confirm})")
        st_text = mr.locator("#report-status").inner_text()
        check("저장했습니다" in st_text and "하자 2건" in st_text and "사진 3장" in st_text, f"movein: 저장 상태 안내 {st_text}")
        shutil.copy(mp1, VERIFY_CANDIDATE / "pdftool-movein-pdf-p1.png")
        shutil.copy(mp_last, VERIFY_CANDIDATE / "pdftool-movein-pdf-last.png")

        mr.click("#report-reset")
        mr.wait_for_timeout(450)
        check(mr.locator(".defect-card").count() == 1 and mr.locator("#report-address").input_value() == "" and mr.locator("#report-date").input_value() == "2026-12-28" and mr.locator("#recipient-landlord").is_checked(), "movein: 처음부터 다시 작성 → 기본 상태 초기화")

        mr.fill("#report-address", "대전 서구 둔산동 101동 1203호")
        mr.fill("#report-author", "홍길동 (임차인)")
        card = mr.locator(".defect-card").nth(0)
        card.locator(".defect-space").select_option("bedroom")
        card.locator(".defect-desc").fill("안방 창틀 아래 벽지 들뜸과 결로 자국이 있습니다.")
        card.locator(".defect-memo").fill("2026-12-20 16:00 · 안방 창틀 아래")
        card.locator("input.defect-photo-input").set_input_files(str(FIX / "photo-b.png"))
        mr.wait_for_function("() => document.querySelectorAll('.defect-thumb').length === 1")
        mr.wait_for_timeout(600)
        mr.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 60); }")
        mr.wait_for_timeout(300)
        m_shot = VERIFY_CANDIDATE / "pdftool-movein.png"
        mr.screenshot(path=str(m_shot))
        check(m_shot.exists() and m_shot.stat().st_size > 30000, f"movein: 대표 데스크톱 스크린샷 {m_shot}")
        for w, h in [(320, 700), (390, 844), (414, 896)]:
            mr.set_viewport_size({"width": w, "height": h})
            mr.wait_for_timeout(150)
            m = mr.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
            check(m["doc"] <= m["w"] and m["body"] <= m["w"], f"movein: 모바일 {w}px 가로 넘침 0 (doc={m['doc']}, w={m['w']})")
            mr.click('.nav-tools > summary[aria-controls="modudot-menu-life"]')
            check(mr.locator("#modudot-menu-life a:visible").count() == 9, f"movein: 모바일 {w}px 드롭다운 9개 표시")
            mr.keyboard.press("Escape")
            if w == 390:
                mr.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 58); }")
                mr.wait_for_timeout(200)
                mm_shot = VERIFY_CANDIDATE / "pdftool-movein-mobile.png"
                mr.screenshot(path=str(mm_shot))
                check(mm_shot.exists() and mm_shot.stat().st_size > 10000, f"movein: 모바일 스크린샷 {mm_shot}")
        mr.set_viewport_size({"width": 1280, "height": 900})
        mr.close()

        print("== 24. PDF 압축 (compress.html) ==")
        cp = ctx.new_page()
        attach(cp, "compress")
        cp.route("**/*", block_external)
        c_methods = []
        cp.on("request", lambda req: c_methods.append((req.method, req.url)))
        cp.goto(f"{BASE}/compress.html", wait_until="load")
        cp.wait_for_function("() => window.PdfCompressCore && window.PdfCompressApp && window.pdfjsLib && window.PDFLib && document.documentElement.dataset.compressReady === 'true'")
        cp.wait_for_timeout(150)
        check("PDF 압축" in cp.title() and "PDF 생성·편집기" in cp.title(), f"compress: title에 PDF 압축·PDF 생성·편집기 ({cp.title()[:34]})")
        check("100% 기기 내부 처리 — PDF가 서버로 전송되지 않습니다" in cp.locator(".trust-badge").inner_text(), "compress: 100% 기기 내부 처리 배지")
        check(cp.locator("#modudot-menu-life a").all_text_contents() == ["생활·금융 계산기", "계약·서류 점검", "오늘 환율", "이미지 편집기", "PDF 생성·편집기", "엑셀·CSV 변환기", "QR 생성기", "SEO·마케팅 도구", "네트워크·보안 도구"], "compress: 모두닷 서비스 메뉴 9개 순서")
        check(cp.locator('#modudot-menu-life a[aria-current="page"]').text_content() == "PDF 생성·편집기", "compress: 현재 서비스 표시")
        navy = cp.evaluate("() => getComputedStyle(document.querySelector('.nav-tools > summary')).backgroundColor")
        check(navy == "rgba(255, 255, 255, 0.1)", f"compress: 전체 도구 버튼 무채색 유리 rgba(255,255,255,.1) ({navy})")
        check(cp.locator(".page-switch a").count() == 13 and "PDF 압축" in cp.locator('.page-switch a[aria-current="page"]').inner_text(), "compress: 상단 페이지 전환 탭 13개 · 현재 탭 = PDF 압축")
        check("기준일 2026-12-31" in cp.locator(".footer-bottom").inner_text() and "contact@modudot.com" in cp.locator(".footer-bottom").inner_text(), "compress: 푸터 기준일 2026-12-31 · contact@modudot.com")
        check(cp.locator("#compress-run").is_disabled() and cp.locator("#compress-empty").is_visible() and cp.locator("#compress-result").is_hidden(), "compress: 초기 빈 상태 · 압축 버튼 비활성 · 결과 숨김")
        check(LEAK_EMAIL_PART not in cp.content().lower() and "미니게임" not in cp.content(), "compress: 개인 이메일 문자열·미니게임 문구 0건")
        cr = cp.evaluate("""() => {
            const C = window.PdfCompressCore;
            const pr = C.computeRenderParams(595.28, 841.89, C.presetById('balanced'));
            const s1 = C.computeSavings(1000000, 250000);
            const s2 = C.computeSavings(2760, 27000);
            const s3 = C.summarizeCompress({ before: 1000000, after: 250000, pages: 3, presetId: 'small' });
            const s4 = C.computeSavings(1000000, 999000);
            return {
                labels: C.PRESETS.map(p => p.label), sizes: C.PRESETS.map(p => p.maxSide), qs: C.PRESETS.map(p => p.quality),
                pr, s1, s2, s3, s4,
                fn: C.buildCompressFilename(new Date(2026, 11, 31, 9, 5, 7)),
                bad: C.validatePdfFile({ name: 'a.txt', size: 10, type: 'text/plain' }),
                ok: C.validatePdfFile({ name: 'a.pdf', size: 10, type: 'application/pdf' }),
                empty: C.validatePdfFile({ name: 'a.pdf', size: 0, type: 'application/pdf' }),
                advice: C.largerAdvice('balanced')
            };
        }""")
        check(cr["labels"] == ["가볍게 · 고화질", "보통 · 권장", "최소 용량 · 문서 확인용"] and cr["sizes"] == [1600, 1200, 900] and cr["qs"] == [0.82, 0.72, 0.55], f"compress 코어: 프리셋 3종 {cr['labels']} {cr['sizes']} {cr['qs']}")
        check(near(cr["pr"]["width"], 848.5, 2) and near(cr["pr"]["height"], 1200, 1) and near(cr["pr"]["pageWidth"], 595.28, 0.01), f"compress 코어: A4·보통 프리셋 렌더 {cr['pr']}")
        check(cr["s1"]["percent"] == 75 and cr["s1"]["label"] == "75% 절감" and cr["s1"]["direction"] == "smaller", f"compress 코어: 75% 절감 계산 {cr['s1']}")
        check(cr["s2"]["direction"] == "larger" and "배 증가" in cr["s2"]["label"], f"compress 코어: 증가 판정 {cr['s2']['label']}")
        check(cr["s4"]["direction"] == "same", f"compress 코어: 0.1% 차이는 거의 그대로 {cr['s4']['label']}")
        check(cr["s3"]["smaller"] and "3페이지" in cr["s3"]["detail"] and "900px" in cr["s3"]["detail"] and "JPEG 0.55" in cr["s3"]["detail"] and "75% 절감" in cr["s3"]["detail"], f"compress 코어: 결과 요약 '{cr['s3']['detail']}'")
        check(cr["fn"] == "modudot-compress-20261231-090507.pdf", f"compress 코어: 파일명 {cr['fn']}")
        check(cr["ok"]["ok"] and not cr["bad"]["ok"] and "PDF 파일" in cr["bad"]["message"] and not cr["empty"]["ok"], "compress 코어: PDF 파일 검증")
        check("글자만 있는 PDF" in cr["advice"], "compress 코어: 커졌을 때 안내 문구")

        cp.set_input_files("#compress-input", [str(FIX / "note.txt")])
        cp.wait_for_timeout(120)
        check(cp.locator("#compress-alert").is_visible() and "PDF 파일(.pdf)만" in cp.locator("#compress-alert").inner_text(), "compress: PDF 아닌 파일 거부 안내")
        check(cp.evaluate("() => window.PdfCompressApp.getState().ready") is False, "compress: 잘못된 파일은 선택되지 않음")

        cp.set_input_files("#compress-input", [str(FIX / "encrypted.pdf")])
        cp.wait_for_function("() => !document.getElementById('compress-alert').hidden && document.getElementById('compress-alert').innerText.includes('비밀번호가 걸린 PDF')", timeout=20000)
        check(cp.locator('#compress-alert a[href="./protect.html"]').count() == 1 and cp.locator("#compress-run").is_disabled(), "compress: 비밀번호 걸린 PDF → 풀기 링크 안내·버튼 비활성")

        cp.set_input_files("#compress-input", [str(FIX / "broken.pdf")])
        cp.wait_for_function("() => !document.getElementById('compress-alert').hidden && document.getElementById('compress-alert').innerText.includes('열지 못했습니다')", timeout=20000)
        check(cp.evaluate("() => window.PdfCompressApp.getState().ready") is False, "compress: 손상 PDF 거부 안내")

        heavy_before = (FIX / "heavy.pdf").stat().st_size
        cp.set_input_files("#compress-input", [str(FIX / "heavy.pdf")])
        cp.wait_for_function("() => window.PdfCompressApp.getState().ready === true && document.documentElement.dataset.compressBusy !== 'true'", timeout=30000)
        st = cp.evaluate("() => window.PdfCompressApp.getState()")
        check(st["pages"] == 3 and st["size"] == heavy_before, f"compress: heavy.pdf 3페이지 선택 ({st['pages']}p · {st['size']:,}B)")
        check("3페이지" in cp.locator("#compress-file-meta").inner_text() and "595×842" in cp.locator("#compress-file-meta").inner_text(), f"compress: 메타 표시 '{cp.locator('#compress-file-meta').inner_text()}'")
        thumb = cp.evaluate("() => { const c = document.getElementById('compress-thumb'); return { w: c.width, h: c.height }; }")
        check(thumb["w"] > 100 and thumb["h"] > 100, f"compress: 첫 페이지 미리보기 캔버스 {thumb}")
        check(not cp.locator("#compress-run").is_disabled(), "compress: PDF 선택 후 압축 버튼 활성")
        cp.check("#compress-preset-high")
        check("137dpi" in cp.locator("#compress-preset-hint").inner_text(), "compress: 가볍게·고화질 프리셋 설명 갱신")
        cp.check("#compress-preset-small")
        check("77dpi" in cp.locator("#compress-preset-hint").inner_text(), "compress: 최소 용량 프리셋 설명 갱신")

        with cp.expect_download(timeout=120000) as cdl:
            cp.click("#compress-run")
        cd = cdl.value
        check(re.fullmatch(r"modudot-compress-\d{8}-\d{6}\.pdf", cd.suggested_filename) is not None, f"compress: 다운로드 파일명 {cd.suggested_filename}")
        small_pdf = TMP / "compress-small.pdf"
        cd.save_as(str(small_pdf))
        wait_status(cp, "compressStatus", "done")
        small_size = small_pdf.stat().st_size
        cdoc = fitz.open(str(small_pdf))
        check(cdoc.page_count == 3, f"compress: 결과 PDF 3페이지 ({cdoc.page_count})")
        check(all(near(p.rect.width, A4_W, 1.5) and near(p.rect.height, A4_H, 1.5) for p in cdoc), f"compress: 결과 페이지 크기 A4 유지 {[(round(p.rect.width, 1), round(p.rect.height, 1)) for p in cdoc]}")
        check(all(len(p.get_images()) >= 1 for p in cdoc), "compress: 각 페이지에 JPEG 이미지 1개 이상")
        check(all(not p.get_text().strip() for p in cdoc), "compress: 페이지가 이미지로 변환(선택 텍스트 없음)")
        check(0 < small_size < heavy_before * 0.9, f"compress: 결과 {small_size:,}B < 원본 {heavy_before:,}B")
        check(cp.evaluate("() => document.documentElement.dataset.compressStatus") == "done" and cp.evaluate("() => document.documentElement.dataset.compressAfter") == str(small_size) and cp.evaluate("() => document.documentElement.dataset.compressPreset") == "small", "compress: data-compress-status=done · after=실제 크기 · preset=small")
        c_pct = int(cp.evaluate("() => document.documentElement.dataset.compressPercent"))
        check(c_pct >= 50, f"compress: 절감률 {c_pct}%")
        res_txt = cp.locator("#compress-result").inner_text()
        check("절감" in res_txt and "3페이지" in res_txt and "최소 용량" in res_txt, f"compress: 결과 문구 '{res_txt.replace(chr(10), ' ')[:110]}…'")
        check((FIX / "heavy.pdf").stat().st_size == heavy_before, "compress: 원본 파일은 바뀌지 않음")
        c_p1 = TMP / "compress-small-p1.png"
        render_pdf_page(small_pdf, 0, c_p1, dpi=60)
        cim = Image.open(c_p1).convert("RGB")
        cdata = list(cim.getdata())
        ccol = sum(1 for r, g, b in cdata if max(r, g, b) - min(r, g, b) > 25)
        check(ccol > len(cdata) * 0.2, f"compress: 결과 페이지에 이미지 내용 렌더 (colored={ccol}/{len(cdata)})")

        cp.check("#compress-preset-balanced")
        with cp.expect_download(timeout=120000) as cdl2:
            cp.click("#compress-run")
        cd2 = cdl2.value
        bal_pdf = TMP / "compress-balanced.pdf"
        cd2.save_as(str(bal_pdf))
        wait_status(cp, "compressStatus", "done")
        bal_size = bal_pdf.stat().st_size
        check(0 < bal_size < heavy_before and bal_size > small_size, f"compress: 보통({bal_size:,}B) > 최소({small_size:,}B) · 둘 다 원본({heavy_before:,}B)보다 작음")
        check(cp.evaluate("() => document.documentElement.dataset.compressPreset") == "balanced", "compress: 보통 프리셋 적용 확인")

        cp.set_input_files("#compress-input", [str(FIX / "sample-a.pdf")])
        cp.wait_for_function("() => window.PdfCompressApp.getState().name === 'sample-a.pdf' && document.documentElement.dataset.compressBusy !== 'true'", timeout=20000)
        cp.check("#compress-preset-small")
        cp.click("#compress-run")
        wait_status(cp, "compressStatus", "larger")
        larger_txt = cp.locator("#compress-result").inner_text()
        check(cp.locator("#compress-download-again").is_visible() and "커졌습니다" in larger_txt and "글자만 있는 PDF" in larger_txt, f"compress: 텍스트 PDF 증가 시 솔직한 안내·수동 내려받기 '{larger_txt.replace(chr(10), ' ')[:90]}…'")
        c_after_larger = int(cp.evaluate("() => document.documentElement.dataset.compressAfter"))
        check(c_after_larger > 2752 and cp.evaluate("() => document.documentElement.dataset.compressStatus") == "larger", f"compress: 원본(2,752B)보다 커진 결과 {c_after_larger:,}B · 자동 저장 안 함(status=larger)")
        man_name, man_pdf = save_download(cp, "#compress-download-again", "compress-larger.pdf")
        check(re.fullmatch(r"modudot-compress-\d{8}-\d{6}\.pdf", man_name) is not None and man_pdf.stat().st_size == c_after_larger, f"compress: 수동 내려받기 동작 {man_name} ({man_pdf.stat().st_size:,}B)")
        man_doc = fitz.open(str(man_pdf))
        check(man_doc.page_count == 3, "compress: 수동 내려받은 결과도 3페이지")

        cp.click("#compress-clear")
        cp.wait_for_timeout(150)
        check(cp.evaluate("() => window.PdfCompressApp.getState().ready") is False and cp.locator("#compress-empty").is_visible() and cp.locator("#compress-run").is_disabled(), "compress: 선택 해제 → 빈 상태 복귀")

        cp.set_viewport_size({"width": 1280, "height": 900})
        cp.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 60); }")
        cp.wait_for_timeout(250)
        c_shot = VERIFY_CANDIDATE / "pdftool-compress.png"
        cp.screenshot(path=str(c_shot))
        check(c_shot.exists() and c_shot.stat().st_size > 30000, f"compress: 대표 데스크톱 스크린샷 {c_shot}")
        cp.set_viewport_size({"width": 390, "height": 844})
        cp.wait_for_timeout(150)
        cm = cp.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
        check(cm["doc"] <= cm["w"] and cm["body"] <= cm["w"], f"compress: 모바일 390px 가로 넘침 0 (doc={cm['doc']}, w={cm['w']})")
        cm_shot = VERIFY_CANDIDATE / "pdftool-compress-mobile.png"
        cp.screenshot(path=str(cm_shot))
        check(cm_shot.exists() and cm_shot.stat().st_size > 10000, f"compress: 모바일 스크린샷 {cm_shot}")
        cp.set_viewport_size({"width": 1280, "height": 900})
        c_non_get = [u for u in c_methods if u[0] != "GET"]
        check(len(c_non_get) == 0, f"compress: 처리 중 POST 등 비GET 요청 0건 ({c_non_get[:2]})")
        check(all(u[1].startswith(BASE) or u[1].startswith("data:") or u[1].startswith("blob:") or
                  "googlesyndication.com" in u[1] or "doubleclick.net" in u[1] or "google.com" in u[1] or "googleadservices.com" in u[1] or "adtrafficquality.google" in u[1]
                  for u in c_methods), f"compress: 로컬 서버 밖 요청은 차단된 AdSense뿐 ({[u[1][:60] for u in c_methods if not u[1].startswith(BASE)][:2]})")
        cp.close()

        print("== 25. PDF 비밀번호 걸기·풀기 (protect.html) ==")
        p_methods = []
        pp = ctx.new_page()
        attach(pp, "protect")
        pp.route("**/*", block_external)
        pp.on("request", lambda req: p_methods.append((req.method, req.url)))
        pp.goto(f"{BASE}/protect.html", wait_until="load")
        pp.wait_for_function("() => window.PdfProtectCore && window.PdfProtectApp && document.documentElement.dataset.protectReady === 'true'")
        pp.wait_for_timeout(150)
        check("PDF 비밀번호 걸기·풀기" in pp.title() and "PDF 생성·편집기" in pp.title(), f"protect: title에 PDF 비밀번호 걸기·풀기·PDF 생성·편집기 ({pp.title()[:36]})")
        check("100% 기기 내부 처리 — PDF와 비밀번호가 서버로 전송되지 않습니다" in pp.locator(".trust-badge").inner_text(), "protect: 100% 기기 내부 처리 배지")
        check(pp.locator("#modudot-menu-life a").all_text_contents() == ["생활·금융 계산기", "계약·서류 점검", "오늘 환율", "이미지 편집기", "PDF 생성·편집기", "엑셀·CSV 변환기", "QR 생성기", "SEO·마케팅 도구", "네트워크·보안 도구"], "protect: 모두닷 서비스 메뉴 9개 순서")
        check(pp.locator('#modudot-menu-life a[aria-current="page"]').text_content() == "PDF 생성·편집기", "protect: 현재 서비스 표시")
        navy = pp.evaluate("() => getComputedStyle(document.querySelector('.nav-tools > summary')).backgroundColor")
        check(navy == "rgba(255, 255, 255, 0.1)", f"protect: 전체 도구 버튼 무채색 유리 rgba(255,255,255,.1) ({navy})")
        check(pp.locator(".page-switch a").count() == 13 and "PDF 비밀번호 걸기·풀기" in pp.locator('.page-switch a[aria-current="page"]').inner_text(), "protect: 상단 페이지 전환 탭 13개 · 현재 탭 = PDF 비밀번호 걸기·풀기")
        check("기준일 2026-12-31" in pp.locator(".footer-bottom").inner_text() and "contact@modudot.com" in pp.locator(".footer-bottom").inner_text(), "protect: 푸터 기준일 2026-12-31 · contact@modudot.com")
        check(pp.locator("#protect-run").is_disabled() and pp.locator("#protect-empty").is_visible() and pp.locator("#protect-result").is_hidden() and pp.locator("#protect-confirm-group").is_visible(), "protect: 초기 빈 상태 · 버튼 비활성 · 걸기 모드 확인칸 표시")
        check(LEAK_EMAIL_PART not in pp.content().lower() and "미니게임" not in pp.content(), "protect: 개인 이메일 문자열·미니게임 문구 0건")
        check(pp.locator("#protect-mode-lock").is_checked() and "AES-256" in pp.locator("#protect-mode-hint").inner_text(), "protect: 기본 모드 = 🔒 비밀번호 걸기 · AES-256 안내")
        pcr = pp.evaluate("""() => {
            const P = window.PdfProtectCore;
            const enc = (s) => P.describeEncryption(s.split('\\n'));
            return {
                lockBad: P.validateLock({ password: '12', confirm: '34' }),
                lockEmpty: P.validateLock({ password: '', confirm: '' }),
                lockOk: P.validateLock({ password: 'pw123', confirm: 'pw123' }),
                unlock: P.validateUnlock({ password: '' }),
                lockArgs: P.buildLockArgs('pw123'),
                unlockArgs: P.buildUnlockArgs('pw123'),
                unlockBlank: P.buildUnlockArgs(''),
                showArgs: P.buildShowEncryptionArgs('pw123'),
                aes256: enc('R = 6\\nstream encryption method: AESv3'),
                aes128: enc('R = 4\\nstream encryption method: AESv2'),
                rc4: enc('R = 3'),
                rc4_40: enc('R = 2'),
                none: enc('not encrypted'),
                fnLock: P.buildProtectFilename('lock', new Date(2026, 11, 31, 9, 5, 7)),
                fnUnlock: P.buildProtectFilename('unlock', new Date(2026, 11, 31, 9, 5, 7)),
                markerYes: P.containsEncryptMarker(new TextEncoder().encode('<< /Encrypt 5 0 R >>')),
                markerNo: P.containsEncryptMarker(new TextEncoder().encode('<< /Type /Catalog >>')),
                headerYes: P.hasPdfHeader(new TextEncoder().encode('%PDF-1.7 body')),
                headerNo: P.hasPdfHeader(new TextEncoder().encode('hello world'))
            };
        }""")
        check(len(pcr["lockBad"]["errors"]) == 2 and any("4자 이상" in e for e in pcr["lockBad"]["errors"]) and any("서로 다릅니다" in e for e in pcr["lockBad"]["errors"]), f"protect 코어: 짧은 비밀번호·불일치 검증 {pcr['lockBad']['errors']}")
        check(not pcr["lockEmpty"]["ok"] and pcr["lockOk"]["ok"] and pcr["unlock"]["ok"], "protect 코어: 빈 비밀번호 거부 · 일치 통과 · 풀기 빈 비밀번호 허용")
        check(any("새 비밀번호를 입력해 주세요" in e for e in pcr["lockEmpty"]["errors"]) and not any("열기 비밀번호" in e for e in pcr["lockEmpty"]["errors"]), f"protect 코어: 잠금 빈 비밀번호는 '새 비밀번호' 안내 {pcr['lockEmpty']['errors']}")
        check(pcr["lockArgs"] == ["--encrypt", "pw123", "pw123", "256", "--", "/in.pdf", "/out.pdf"], f"protect 코어: 걸기 인자 {pcr['lockArgs']}")
        check(pcr["unlockArgs"] == ["--decrypt", "--password=pw123", "/in.pdf", "/out.pdf"] and pcr["unlockBlank"] == ["--decrypt", "/in.pdf", "/out.pdf"], f"protect 코어: 풀기 인자 {pcr['unlockArgs']} / {pcr['unlockBlank']}")
        check(pcr["showArgs"] == ["--show-encryption", "--password=pw123", "/in.pdf"], f"protect 코어: 암호화 방식 조회 인자 {pcr['showArgs']}")
        check(pcr["aes256"]["label"] == "AES-256" and pcr["aes128"]["label"] == "AES-128" and pcr["rc4"]["label"] == "RC4 128비트" and pcr["rc4_40"]["label"] == "RC4 40비트" and pcr["none"] is None, f"protect 코어: 암호화 방식 해석 {pcr['aes256']} / {pcr['aes128']} / {pcr['rc4']}")
        check(pcr["fnLock"] == "modudot-lock-20261231-090507.pdf" and pcr["fnUnlock"] == "modudot-unlock-20261231-090507.pdf", f"protect 코어: 파일명 {pcr['fnLock']} / {pcr['fnUnlock']}")
        check(pcr["markerYes"] and not pcr["markerNo"] and pcr["headerYes"] and not pcr["headerNo"], "protect 코어: /Encrypt 탐지·%PDF 서명 확인")

        pp.set_input_files("#protect-input", [str(FIX / "note.txt")])
        pp.wait_for_timeout(120)
        check(pp.locator("#protect-alert").is_visible() and "PDF 파일(.pdf)만" in pp.locator("#protect-alert").inner_text(), "protect: PDF 아닌 파일 거부 안내")
        check(pp.evaluate("() => window.PdfProtectApp.getState().ready") is False, "protect: 잘못된 파일은 선택되지 않음")

        pp.set_input_files("#protect-input", [str(FIX / "sample-a.pdf")])
        pp.wait_for_function("() => window.PdfProtectApp.getState().ready === true")
        pst = pp.evaluate("() => window.PdfProtectApp.getState()")
        check(pst["encrypted"] is False and pst["mode"] == "lock" and not pp.locator("#protect-run").is_disabled(), f"protect: 잠기지 않은 PDF → 걸기 가능 ({pst})")
        check("비밀번호를 걸 수 있음" in pp.locator("#protect-file-state").inner_text(), f"protect: 파일 상태 배지 '{pp.locator('#protect-file-state').inner_text()}'")

        pp.check("#protect-mode-unlock")
        pp.wait_for_timeout(100)
        check("비밀번호가 걸려 있지 않아요" in pp.locator("#protect-alert").inner_text() and pp.locator("#protect-run").is_disabled() and pp.locator("#protect-confirm-group").is_hidden(), "protect: 잠기지 않은 PDF를 풀기 모드로 → 안내·버튼 비활성·확인칸 숨김")
        pp.check("#protect-mode-lock")
        pp.wait_for_timeout(100)
        check(pp.locator("#protect-confirm-group").is_visible() and pp.locator("#protect-alert").is_hidden() and not pp.locator("#protect-run").is_disabled(), "protect: 걸기 모드 복귀 → 확인칸 표시·안내 숨김")

        pp.fill("#protect-password", "12")
        pp.fill("#protect-confirm", "34")
        pp.click("#protect-run")
        pp.wait_for_timeout(150)
        pa_txt = pp.locator("#protect-alert").inner_text()
        check("4자 이상" in pa_txt and "서로 다릅니다" in pa_txt, f"protect: 입력 검증 안내 '{pa_txt.replace(chr(10), ' | ')[:70]}'")
        check(pp.evaluate("() => document.documentElement.dataset.protectStatus") == "ready", "protect: 검증 실패 시 처리하지 않음")

        pp.fill("#protect-password", "")
        pp.fill("#protect-confirm", "")
        pp.click("#protect-run")
        pp.wait_for_timeout(150)
        pa_empty = pp.locator("#protect-alert").inner_text()
        check("새 비밀번호를 입력해 주세요" in pa_empty and "열기 비밀번호" not in pa_empty, f"protect: 잠금 모드 빈 비밀번호 → 새 비밀번호 안내 '{pa_empty.replace(chr(10), ' | ')[:70]}'")

        pp.check("#protect-show-password")
        check(pp.evaluate("() => document.getElementById('protect-password').type") == "text" and pp.evaluate("() => document.getElementById('protect-confirm').type") == "text", "protect: 비밀번호 표시 체크 → 입력칸 text 전환")
        pp.uncheck("#protect-show-password")
        check(pp.evaluate("() => document.getElementById('protect-password').type") == "password", "protect: 비밀번호 표시 해제 → password 복귀")

        pp.fill("#protect-password", "pw123")
        pp.fill("#protect-confirm", "pw123")
        with pp.expect_download(timeout=60000) as pdl:
            pp.click("#protect-run")
        pd = pdl.value
        check(re.fullmatch(r"modudot-lock-\d{8}-\d{6}\.pdf", pd.suggested_filename) is not None, f"protect: 걸기 다운로드 파일명 {pd.suggested_filename}")
        lock_pdf = TMP / "protect-locked.pdf"
        pd.save_as(str(lock_pdf))
        wait_status(pp, "protectStatus", "done")
        check(pp.evaluate("() => document.documentElement.dataset.protectEncryption") == "AES-256" and pp.evaluate("() => document.documentElement.dataset.protectBytes") == str(lock_pdf.stat().st_size), f"protect: data-protect-encryption=AES-256 · bytes=실제 크기 ({lock_pdf.stat().st_size:,}B)")
        lock_res = pp.locator("#protect-result").inner_text()
        check("비밀번호를 걸었습니다" in lock_res and "AES-256" in lock_res and "복구할 수 없" in lock_res, f"protect: 걸기 결과 문구 '{lock_res.replace(chr(10), ' ')[:100]}…'")
        lr = PdfReader(str(lock_pdf))
        check(lr.is_encrypted, "protect: 잠근 PDF is_encrypted True")
        ok_user = lr.decrypt("pw123")
        check(ok_user > 0 and len(lr.pages) == 3 and "A-1" in (lr.pages[0].extract_text() or ""), f"protect: 'pw123'으로 열면 3페이지·본문 유지 (decrypt={ok_user})")
        lr_wrong = PdfReader(str(lock_pdf))
        check(lr_wrong.decrypt("wrongpw") == 0, "protect: 틀린 비밀번호로는 열리지 않음(pypdf)")
        lraw = lock_pdf.read_bytes()
        check(b"modudot pdf-tool test page" not in lraw and b"test page 1 of 3" not in lraw and b"test page 2 of 3" not in lraw, "protect: 본문 문자열이 암호문에 평문으로 남지 않음")
        ld = fitz.open(str(lock_pdf))
        check(ld.needs_pass == 1, "protect: PyMuPDF needs_pass=1")
        check(ld.authenticate("pw123") > 0 and ld.page_count == 3 and "A-1" in ld[0].get_text(), "protect: PyMuPDF 비밀번호 인증 후 3페이지·본문 유지")
        lenc = (ld.metadata or {}).get("encryption", "")
        check("V5" in lenc and "R6" in lenc and "AES" in lenc, f"protect: PyMuPDF가 읽은 암호화 방식 '{lenc}'")
        check(ld.authenticate("wrongpw") == 0, "protect: PyMuPDF도 틀린 비밀번호 거부")

        # PDF.js(실제 뷰어 엔진)로 잠근 PDF 열기 검증 — compress.html이 PDF.js를 로드한다
        vp_page = ctx.new_page()
        attach(vp_page, "pdfjsview")
        vp_page.route("**/*", block_external)
        vp_page.goto(f"{BASE}/compress.html", wait_until="load")
        vp_page.wait_for_function("() => !!window.pdfjsLib")
        locked_b64 = base64.b64encode(lock_pdf.read_bytes()).decode()
        pj = vp_page.evaluate("""async (b64) => {
            pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
            const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
            const out = {};
            try { await pdfjsLib.getDocument({ data: bin.slice(), isEvalSupported: false }).promise; out.noPw = 'opened'; }
            catch (e) { out.noPw = e.name; }
            try { const d = await pdfjsLib.getDocument({ data: bin.slice(), password: 'pw123', isEvalSupported: false }).promise; out.pw = d.numPages; await d.destroy(); }
            catch (e) { out.pw = e.name; }
            return out;
        }""", locked_b64)
        check(pj.get("noPw") == "PasswordException" and pj.get("pw") == 3, f"protect: PDF.js가 잠근 PDF를 비밀번호 없이 거부 · 비밀번호로 열면 3페이지 {pj}")
        vp_page.close()

        # 잠근 PDF를 같은 도구로 풀기(라운드트립)
        pp.goto(f"{BASE}/protect.html", wait_until="load")
        pp.wait_for_function("() => document.documentElement.dataset.protectReady === 'true'")
        pp.check("#protect-mode-unlock")
        pp.set_input_files("#protect-input", [str(lock_pdf)])
        pp.wait_for_function("() => window.PdfProtectApp.getState().ready === true && window.PdfProtectApp.getState().mode === 'unlock'")
        pst2 = pp.evaluate("() => window.PdfProtectApp.getState()")
        check(pst2["encrypted"] is True and not pp.locator("#protect-run").is_disabled(), f"protect: 잠근 PDF 선택 → 풀기 가능 ({pst2})")
        pp.fill("#protect-password", "pw123")
        with pp.expect_download(timeout=60000) as pdl2:
            pp.click("#protect-run")
        pd2 = pdl2.value
        check(re.fullmatch(r"modudot-unlock-\d{8}-\d{6}\.pdf", pd2.suggested_filename) is not None, f"protect: 풀기 다운로드 파일명 {pd2.suggested_filename}")
        unlock_pdf = TMP / "protect-unlocked.pdf"
        pd2.save_as(str(unlock_pdf))
        wait_status(pp, "protectStatus", "done")
        check(pp.evaluate("() => document.documentElement.dataset.protectEncryption") == "AES-256", "protect: 풀기 결과 데이터에 AES-256 잠금이었음이 기록됨")
        unlock_res = pp.locator("#protect-result").inner_text()
        check("잠금을 풀었습니다" in unlock_res and "AES-256" in unlock_res, f"protect: 풀기 결과 문구 '{unlock_res.replace(chr(10), ' ')[:100]}…'")
        ur = PdfReader(str(unlock_pdf))
        check(not ur.is_encrypted and len(ur.pages) == 3 and "A-1" in (ur.pages[0].extract_text() or ""), "protect: 라운드트립 결과 is_encrypted False · 3페이지·본문 유지")
        ud = fitz.open(str(unlock_pdf))
        check(ud.needs_pass == 0 and ud.page_count == 3 and "A-1" in ud[0].get_text(), "protect: PyMuPDF도 비밀번호 없이 열림")

        # 틀린 비밀번호 → 오류 안내(콘솔 오류 없음) 후 올바른 비밀번호로 RC4 PDF 풀기
        pp.goto(f"{BASE}/protect.html", wait_until="load")
        pp.wait_for_function("() => document.documentElement.dataset.protectReady === 'true'")
        pp.check("#protect-mode-unlock")
        pp.set_input_files("#protect-input", [str(FIX / "encrypted.pdf")])
        pp.wait_for_function("() => window.PdfProtectApp.getState().ready === true")
        pp.fill("#protect-password", "nope")
        pp.click("#protect-run")
        pp.wait_for_function("() => document.documentElement.dataset.protectStatus === 'error' && document.documentElement.dataset.protectBusy !== 'true'", timeout=40000)
        wrong_txt = pp.locator("#protect-result").inner_text()
        check("비밀번호가 올바르지 않습니다" in wrong_txt and pp.locator("#protect-result.is-error").count() == 1, f"protect: 틀린 비밀번호 안내 '{wrong_txt.replace(chr(10), ' ')[:80]}…'")
        pp.fill("#protect-password", "secret")
        with pp.expect_download(timeout=60000) as pdl3:
            pp.click("#protect-run")
        pd3 = pdl3.value
        rc4_pdf = TMP / "protect-unlocked-rc4.pdf"
        pd3.save_as(str(rc4_pdf))
        wait_status(pp, "protectStatus", "done")
        check(pp.evaluate("() => document.documentElement.dataset.protectEncryption") == "RC4 128비트", f"protect: RC4 128비트 잠금 해제 인식 ({pp.evaluate('() => document.documentElement.dataset.protectEncryption')})")
        ur2 = PdfReader(str(rc4_pdf))
        check(not ur2.is_encrypted and len(ur2.pages) == 2 and "B-1" in (ur2.pages[0].extract_text() or ""), "protect: RC4 PDF 풀기 결과 is_encrypted False · 2페이지·본문 유지")
        ud2 = fitz.open(str(rc4_pdf))
        check(ud2.needs_pass == 0 and "B-1" in ud2[0].get_text(), "protect: RC4 푼 PDF를 PyMuPDF도 비밀번호 없이 열림")

        def fresh_protect(mode_value):
            pg = ctx.new_page()
            attach(pg, "protect2")
            pg.route("**/*", block_external)
            pg.on("request", lambda req: p_methods.append((req.method, req.url)))
            pg.goto(f"{BASE}/protect.html", wait_until="load")
            pg.wait_for_function("() => document.documentElement.dataset.protectReady === 'true' && window.PdfProtectApp && window.PdfProtectCore")
            if mode_value == "unlock":
                pg.check("#protect-mode-unlock")
            return pg

        def unlock_flow(pg, fname, pw, out_name):
            pg.set_input_files("#protect-input", [str(FIX / fname)])
            pg.wait_for_function("() => window.PdfProtectApp.getState().ready === true && window.PdfProtectApp.getState().busy !== true", timeout=20000)
            if pw:
                pg.fill("#protect-password", pw)
            with pg.expect_download(timeout=60000) as dli:
                pg.click("#protect-run")
            dl = dli.value
            outp = TMP / out_name
            dl.save_as(str(outp))
            pg.wait_for_function("() => document.documentElement.dataset.protectStatus === 'done' && document.documentElement.dataset.protectBusy !== 'true'", timeout=60000)
            return dl.suggested_filename, outp

        # 손상된 PDF — qpdf 내부 원문(startxref 등)을 숨기고 친화 한국어 안내만 표시
        pbr = fresh_protect("lock")
        pbr.set_input_files("#protect-input", [str(FIX / "broken.pdf")])
        pbr.wait_for_function("() => window.PdfProtectApp.getState().ready === true", timeout=20000)
        pbr.fill("#protect-password", "pw123")
        pbr.fill("#protect-confirm", "pw123")
        pbr.click("#protect-run")
        pbr.wait_for_function("() => document.documentElement.dataset.protectStatus === 'error'", timeout=60000)
        br_txt = pbr.locator("#protect-result").inner_text()
        check("손상되었거나 올바른 PDF 형식이 아닙니다" in br_txt and "startxref" not in br_txt and "/in.pdf" not in br_txt, f"protect: 손상 PDF → 친화 안내만 표시 {br_txt[:120]!r}")
        pbr.close()

        # AES-256 잠금 PDF 풀기
        p256 = fresh_protect("unlock")
        n256, f256 = unlock_flow(p256, "encrypted-aes256.pdf", "secret", "protect-unlocked-aes256.pdf")
        check(re.fullmatch(r"modudot-unlock-\d{8}-\d{6}\.pdf", n256) is not None, f"protect: AES-256 풀기 파일명 {n256}")
        r256 = PdfReader(str(f256))
        check(not r256.is_encrypted and len(r256.pages) == 2 and "A-1" in (r256.pages[0].extract_text() or ""), "protect: AES-256 PDF 풀기 → is_encrypted False · 2페이지·본문 유지")
        check(p256.evaluate("() => document.documentElement.dataset.protectEncryption") == "AES-256", "protect: AES-256(V5·R6) 잠금이었음을 인식")
        p256.close()

        # AES-128 잠금 PDF 풀기
        p128 = fresh_protect("unlock")
        n128, f128 = unlock_flow(p128, "encrypted-aes128.pdf", "secret", "protect-unlocked-aes128.pdf")
        r128 = PdfReader(str(f128))
        check(not r128.is_encrypted and len(r128.pages) == 2 and "C-1" in (r128.pages[0].extract_text() or ""), "protect: AES-128 PDF 풀기 → is_encrypted False · 2페이지·본문 유지")
        check(p128.evaluate("() => document.documentElement.dataset.protectEncryption") == "AES-128", f"protect: AES-128(V4·AESV2) 잠금이었음을 인식 ({p128.evaluate('() => document.documentElement.dataset.protectEncryption')})")
        p128.close()

        # 열기 비밀번호 없이 권한 제한만 걸린 PDF — 비밀번호 비워 두고 풀기
        pown = fresh_protect("unlock")
        nown, fown = unlock_flow(pown, "locked-owner-only.pdf", "", "protect-unlocked-owner.pdf")
        rown = PdfReader(str(fown))
        check(not rown.is_encrypted and len(rown.pages) == 2 and "B-1" in (rown.pages[0].extract_text() or ""), "protect: 권한 제한만 걸린 PDF → 빈 비밀번호로 잠금 해제")
        check(pown.evaluate("() => document.documentElement.dataset.protectStatus") == "done", "protect: 권한 제한 PDF 풀기 성공 상태")
        pown.close()

        # 한글 비밀번호 걸기 → 풀기 라운드트립
        pkr = fresh_protect("lock")
        pkr.set_input_files("#protect-input", [str(FIX / "sample-c.pdf")])
        pkr.wait_for_function("() => window.PdfProtectApp.getState().ready === true")
        pkr.fill("#protect-password", "한글비번12")
        pkr.fill("#protect-confirm", "한글비번12")
        with pkr.expect_download(timeout=60000) as kdl:
            pkr.click("#protect-run")
        kd = kdl.value
        kr_pdf = TMP / "protect-locked-korean.pdf"
        kd.save_as(str(kr_pdf))
        pkr.wait_for_function("() => document.documentElement.dataset.protectStatus === 'done' && document.documentElement.dataset.protectBusy !== 'true'", timeout=60000)
        rkr = PdfReader(str(kr_pdf))
        check(rkr.is_encrypted and rkr.decrypt("한글비번12") > 0 and "C-1" in (rkr.pages[0].extract_text() or ""), "protect: 한글 비밀번호 '한글비번12'로 AES-256 잠금 (pypdf 인증)")
        pkr.close()
        pkr2 = fresh_protect("unlock")
        pkr2.set_input_files("#protect-input", [str(kr_pdf)])
        pkr2.wait_for_function("() => window.PdfProtectApp.getState().ready === true")
        pkr2.fill("#protect-password", "한글비번12")
        with pkr2.expect_download(timeout=60000) as kdl2:
            pkr2.click("#protect-run")
        kd2 = kdl2.value
        kr_out = TMP / "protect-unlocked-korean.pdf"
        kd2.save_as(str(kr_out))
        pkr2.wait_for_function("() => document.documentElement.dataset.protectStatus === 'done' && document.documentElement.dataset.protectBusy !== 'true'", timeout=60000)
        rkr2 = PdfReader(str(kr_out))
        check(not rkr2.is_encrypted and "C-1" in (rkr2.pages[0].extract_text() or ""), "protect: 한글 비밀번호 풀기 → is_encrypted False · 본문 유지")
        pkr2.close()

        # 이미 잠긴 PDF는 걸기 모드에서 막힌다
        pblock = fresh_protect("lock")
        pblock.set_input_files("#protect-input", [str(FIX / "encrypted.pdf")])
        pblock.wait_for_function("() => window.PdfProtectApp.getState().ready === true")
        pblock.wait_for_timeout(120)
        check("이미 비밀번호가 걸려 있습니다" in pblock.locator("#protect-alert").inner_text() and pblock.locator("#protect-run").is_disabled(), "protect: 이미 잠긴 PDF를 걸기 모드로 → 안내·버튼 비활성")
        pblock.close()

        pp.set_viewport_size({"width": 1280, "height": 900})
        pp.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 60); }")
        pp.wait_for_timeout(250)
        p_shot = VERIFY_CANDIDATE / "pdftool-protect.png"
        pp.screenshot(path=str(p_shot))
        check(p_shot.exists() and p_shot.stat().st_size > 30000, f"protect: 대표 데스크톱 스크린샷 {p_shot}")
        pp.set_viewport_size({"width": 390, "height": 844})
        pp.wait_for_timeout(150)
        pm = pp.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
        check(pm["doc"] <= pm["w"] and pm["body"] <= pm["w"], f"protect: 모바일 390px 가로 넘침 0 (doc={pm['doc']}, w={pm['w']})")
        pm_shot = VERIFY_CANDIDATE / "pdftool-protect-mobile.png"
        pp.screenshot(path=str(pm_shot))
        check(pm_shot.exists() and pm_shot.stat().st_size > 10000, f"protect: 모바일 스크린샷 {pm_shot}")
        pp.set_viewport_size({"width": 1280, "height": 900})
        pp.close()
        p_non_get = [u for u in p_methods if u[0] != "GET"]
        check(len(p_non_get) == 0, f"protect: 처리 중 POST 등 비GET 요청 0건 ({p_non_get[:2]})")
        check(all(u[1].startswith(BASE) or u[1].startswith("data:") or u[1].startswith("blob:") or
                  "googlesyndication.com" in u[1] or "doubleclick.net" in u[1] or "google.com" in u[1] or "googleadservices.com" in u[1] or "adtrafficquality.google" in u[1]
                  for u in p_methods), f"protect: 로컬 서버 밖 요청은 차단된 AdSense뿐 ({[u[1][:60] for u in p_methods if not u[1].startswith(BASE)][:2]})")

        print("== 26. PDF → JPG·PNG 변환 (pdf-to-image.html) ==")
        pi_methods = []
        ip = ctx.new_page()
        attach(ip, "pdf-to-image")
        ip.route("**/*", block_external)
        ip.on("request", lambda req: pi_methods.append((req.method, req.url)))
        ip.goto(f"{BASE}/pdf-to-image.html", wait_until="load")
        ip.wait_for_function("() => window.PdfToImageCore && window.PdfToImageApp && window.PdfToolCore && window.pdfjsLib && document.documentElement.dataset.imageReady === 'true'")
        ip.wait_for_timeout(150)
        check("PDF JPG·PNG 변환" in ip.title() and "PDF 생성·편집기" in ip.title(), f"pdf-to-image: title에 PDF JPG·PNG 변환·PDF 생성·편집기 ({ip.title()[:40]})")
        check("100% 기기 내부 처리 — PDF가 서버로 전송되지 않습니다" in ip.locator(".trust-badge").inner_text(), "pdf-to-image: 100% 기기 내부 처리 배지")
        check(ip.locator("#modudot-menu-life a").all_text_contents() == ["생활·금융 계산기", "계약·서류 점검", "오늘 환율", "이미지 편집기", "PDF 생성·편집기", "엑셀·CSV 변환기", "QR 생성기", "SEO·마케팅 도구", "네트워크·보안 도구"], "pdf-to-image: 모두닷 서비스 메뉴 9개 순서")
        check(ip.locator('#modudot-menu-life a[aria-current="page"]').text_content() == "PDF 생성·편집기", "pdf-to-image: 현재 서비스 표시")
        navy = ip.evaluate("() => getComputedStyle(document.querySelector('.nav-tools > summary')).backgroundColor")
        check(navy == "rgba(255, 255, 255, 0.1)", f"pdf-to-image: 전체 도구 버튼 무채색 유리 rgba(255,255,255,.1) ({navy})")
        check(ip.locator(".page-switch a").count() == 13 and "PDF → JPG·PNG 변환" in ip.locator('.page-switch a[aria-current="page"]').inner_text(), "pdf-to-image: 상단 페이지 전환 탭 13개 · 현재 탭 = PDF → JPG·PNG 변환")
        check("기준일 2027-01-01" in ip.locator(".footer-bottom").inner_text() and "contact@modudot.com" in ip.locator(".footer-bottom").inner_text(), "pdf-to-image: 푸터 기준일 2027-01-01 · contact@modudot.com")
        check(ip.locator("#image-run").is_disabled() and ip.locator("#image-empty").is_visible() and ip.locator("#image-result").is_hidden() and ip.locator("#image-zip-btn").is_disabled() and ip.locator("#image-results-empty").is_visible(), "pdf-to-image: 초기 빈 상태 · 변환/ZIP 버튼 비활성 · 결과 숨김")
        check(LEAK_EMAIL_PART not in ip.content().lower() and "미니게임" not in ip.content(), "pdf-to-image: 개인 이메일 문자열·미니게임 문구 0건")
        check(ip.locator('a[href="./compress.html"]').count() >= 1 and ip.locator('a[href="./protect.html"]').count() >= 1 and ip.locator('a[href="./guide-pdf-size.html"]').count() >= 1, "pdf-to-image: compress·protect·guide-pdf-size 상호 링크")
        check("정부24" in ip.content() and "홈택스" in ip.content() and "채용 사이트" in ip.content() and "이미지만 첨부" in ip.content(), "pdf-to-image: 정부24·홈택스·채용 사이트 이미지 첨부 안내")
        check(ip.locator("#image-format-jpg").is_checked() and ip.locator("#image-dpi-normal").is_checked() and ip.locator("#image-range-all").is_checked() and ip.locator("#image-quality").input_value() == "85" and ip.locator("#image-quality-group").is_visible(), "pdf-to-image: 기본값 JPG 85% · 보통 150 DPI · 전체 페이지")
        pr = ip.evaluate("""() => {
            const C = window.PdfToImageCore;
            const a4 = C.computePixelSize(595.28, 841.89, 150);
            const sharp = C.computePixelSize(595.28, 841.89, 200);
            const light = C.computePixelSize(595.28, 841.89, 100);
            const huge = C.computePixelSize(20000, 20000, 200);
            const est = C.estimatePages([{width:595.28,height:841.89},{width:595.28,height:841.89}], 'jpg', 'normal', 85);
            const estPng = C.estimatePages([{width:595.28,height:841.89}], 'png', 'sharp', 85);
            return {
                labels: C.DPI_PRESETS.map(p => p.label), dpis: C.DPI_PRESETS.map(p => p.dpi),
                formats: C.FORMATS.map(f => f.id), exts: C.FORMATS.map(f => f.ext),
                a4, sharp, light, huge,
                q: [C.normalizeQuality(10), C.normalizeQuality(60), C.normalizeQuality(85.4), C.normalizeQuality(99), C.normalizeQuality('x')],
                est, estPng,
                txt: C.estimateText({count: est.count, total: est.total, formatId: 'jpg', dpiId: 'normal', quality: 85}),
                pngTxt: C.estimateText({count: 1, total: estPng.total, formatId: 'png', dpiId: 'sharp', quality: 85}),
                fn: C.buildPageFilename('계약서.pdf', 3, 'jpg'),
                fn2: C.buildPageFilename('a/b:c.pdf', 1, 'png'),
                zip: C.buildZipFilename(new Date(2027, 0, 1, 18, 5, 7)),
                sum: C.summarizeResult({count: 2, totalBytes: 500000, formatId: 'jpg', dpiId: 'normal', quality: 85, estimateTotal: 520000}),
                bad: C.validatePdfFile({name:'a.txt', size:10, type:'text/plain'}),
                ok: C.validatePdfFile({name:'a.pdf', size:10, type:'application/pdf'}),
                big: C.validatePdfFile({name:'a.pdf', size: 200*1024*1024, type:'application/pdf'}),
                empty: C.validatePdfFile({name:'a.pdf', size:0, type:'application/pdf'})
            };
        }""")
        check(pr["labels"] == ["보통 (150 DPI, 웹·민원 제출용)", "선명 (200 DPI, 인쇄·계약서용)", "가볍게 (100 DPI, 용량 최소화)"] and pr["dpis"] == [150, 200, 100], f"pdf-to-image 코어: DPI 프리셋 3종 {pr['labels']} {pr['dpis']}")
        check(pr["formats"] == ["jpg", "png"] and pr["exts"] == ["jpg", "png"], f"pdf-to-image 코어: 형식 2종 {pr['formats']} {pr['exts']}")
        check(pr["a4"]["width"] == 1240 and pr["a4"]["height"] == 1754 and pr["sharp"]["width"] == 1654 and pr["sharp"]["height"] == 2339 and pr["light"]["width"] == 827 and pr["light"]["height"] == 1169, f"pdf-to-image 코어: A4 픽셀 크기 150→1240×1754 · 200→1654×2339 · 100→827×1169 ({pr['a4']['width']}×{pr['a4']['height']}, {pr['sharp']['width']}×{pr['sharp']['height']}, {pr['light']['width']}×{pr['light']['height']})")
        check(pr["huge"]["capped"] is True and pr["huge"]["width"] * pr["huge"]["height"] <= 24000000, f"pdf-to-image 코어: 24MP 상한 자동 축소 ({pr['huge']['width']}×{pr['huge']['height']})")
        check(pr["q"] == [60, 60, 85, 95, 85], f"pdf-to-image 코어: 품질 60~95 정리 {pr['q']}")
        check(pr["est"]["count"] == 2 and pr["est"]["total"] == sum(pr["est"]["perPage"]) and pr["est"]["total"] > 100000, f"pdf-to-image 코어: 예상 용량 합계 {pr['est']['total']:,}B")
        check(pr["estPng"]["total"] > pr["est"]["perPage"][0], f"pdf-to-image 코어: PNG 예상({pr['estPng']['total']:,}B) > JPG 한 페이지({pr['est']['perPage'][0]:,}B)")
        check("예상 용량" in pr["txt"] and "2페이지" in pr["txt"] and "JPG 85%" in pr["txt"] and "보통 150 DPI" in pr["txt"], f"pdf-to-image 코어: 예상 문구 '{pr['txt']}'")
        check("PNG · 선명 200 DPI" in pr["pngTxt"] and "JPG" not in pr["pngTxt"], f"pdf-to-image 코어: PNG 예상 문구 '{pr['pngTxt']}'")
        check(pr["fn"] == "계약서_p3.jpg" and pr["fn2"] == "b_c_p1.png", f"pdf-to-image 코어: 파일명 {pr['fn']} · {pr['fn2']} (경로 제거)")
        check(pr["zip"] == "modudot-pdf-images-20270101-180507.zip", f"pdf-to-image 코어: ZIP 파일명 {pr['zip']}")
        check("2페이지를 JPG로 변환" in pr["sum"]["headline"] and "488KB" in pr["sum"]["headline"] and "JPG 85% · 보통 150 DPI" in pr["sum"]["detail"] and "예상" in pr["sum"]["detail"], f"pdf-to-image 코어: 결과 요약 '{pr['sum']['headline']}' / '{pr['sum']['detail']}'")
        check(pr["ok"]["ok"] and not pr["bad"]["ok"] and "PDF 파일" in pr["bad"]["message"] and not pr["big"]["ok"] and pr["big"]["code"] == "too_large" and not pr["empty"]["ok"], "pdf-to-image 코어: PDF 파일 검증(확장자·100MB·빈 파일)")

        ip.set_input_files("#image-input", [str(FIX / "note.txt")])
        ip.wait_for_timeout(120)
        check(ip.locator("#image-alert").is_visible() and "PDF 파일(.pdf)만" in ip.locator("#image-alert").inner_text(), "pdf-to-image: PDF 아닌 파일 거부 안내")
        check(ip.evaluate("() => window.PdfToImageApp.getState().ready") is False, "pdf-to-image: 잘못된 파일은 선택되지 않음")

        ip.set_input_files("#image-input", [str(FIX / "encrypted.pdf")])
        ip.wait_for_function("() => !document.getElementById('image-alert').hidden && document.getElementById('image-alert').innerText.includes('비밀번호가 걸린 PDF')", timeout=20000)
        check(ip.locator('#image-alert a[href="./protect.html"]').count() == 1 and ip.locator("#image-run").is_disabled(), "pdf-to-image: 비밀번호 걸린 PDF → 풀기 링크 안내·버튼 비활성")

        ip.set_input_files("#image-input", [str(FIX / "broken.pdf")])
        ip.wait_for_function("() => !document.getElementById('image-alert').hidden && document.getElementById('image-alert').innerText.includes('열지 못했습니다')", timeout=20000)
        check(ip.evaluate("() => window.PdfToImageApp.getState().ready") is False, "pdf-to-image: 손상 PDF 거부 안내")

        ip.set_input_files("#image-input", [str(FIX / "sample-a.pdf")])
        ip.wait_for_function("() => window.PdfToImageApp.getState().ready === true && document.documentElement.dataset.imageBusy !== 'true'", timeout=30000)
        st0 = ip.evaluate("() => window.PdfToImageApp.getState()")
        check(st0["pages"] == 3 and st0["selectedPages"] == [1, 2, 3] and st0["format"] == "jpg" and st0["dpi"] == 150 and st0["quality"] == 85, f"pdf-to-image: sample-a 3페이지 선택 · 기본 옵션 {st0['pages']}p {st0['selectedPages']}")
        check("sample-a.pdf" in ip.locator("#image-file-name").inner_text() and "3페이지" in ip.locator("#image-file-meta").inner_text() and "595×842" in ip.locator("#image-file-meta").inner_text(), f"pdf-to-image: 선택 후 파일 정보 '{ip.locator('#image-file-meta').inner_text()}'")
        thumb = ip.evaluate("() => { const c = document.getElementById('image-thumb'); return { w: c.width, h: c.height }; }")
        check(thumb["w"] > 100 and thumb["h"] > 100, f"pdf-to-image: 첫 페이지 미리보기 캔버스 {thumb}")
        check(not ip.locator("#image-run").is_disabled() and "JPG로 변환하기" in ip.locator("#image-run").inner_text(), "pdf-to-image: PDF 선택 후 변환 버튼 활성")
        est_txt = ip.locator("#image-estimate").inner_text()
        check("예상 용량" in est_txt and "3페이지" in est_txt and "JPG 85%" in est_txt and "보통 150 DPI" in est_txt, f"pdf-to-image: 예상 용량 표시 '{est_txt[:80]}'")
        est_jpg_150 = int(ip.evaluate("() => document.documentElement.dataset.imageEstimate"))
        check(est_jpg_150 > 100000, f"pdf-to-image: 예상 용량 값 {est_jpg_150:,}B")

        ip.check("#image-format-png")
        check(ip.locator("#image-quality-group").is_hidden() and "무손실" in ip.locator("#image-format-hint").inner_text() and "PNG로 변환하기" in ip.locator("#image-run").inner_text(), "pdf-to-image: PNG 선택 시 품질 슬라이더 숨김·버튼 문구 변경")
        est_png_150 = int(ip.evaluate("() => document.documentElement.dataset.imageEstimate"))
        check(est_png_150 > est_jpg_150, f"pdf-to-image: PNG 예상({est_png_150:,}B) > JPG 예상({est_jpg_150:,}B)")
        ip.check("#image-dpi-sharp")
        check("1654×2339px" in ip.locator("#image-dpi-hint").inner_text(), "pdf-to-image: 선명 200 DPI 안내 갱신")
        est_png_200 = int(ip.evaluate("() => document.documentElement.dataset.imageEstimate"))
        check(est_png_200 > est_png_150, f"pdf-to-image: 200 DPI 예상({est_png_200:,}B) > 150 DPI 예상({est_png_150:,}B)")
        ip.check("#image-dpi-light")
        check("827×1169px" in ip.locator("#image-dpi-hint").inner_text(), "pdf-to-image: 가볍게 100 DPI 안내 갱신")

        ip.check("#image-format-jpg")
        ip.check("#image-dpi-normal")
        check(ip.locator("#image-quality-group").is_visible(), "pdf-to-image: JPG 선택 시 품질 슬라이더 표시")
        ip.evaluate("() => { const q = document.getElementById('image-quality'); q.value = '60'; q.dispatchEvent(new Event('input', { bubbles: true })); }")
        check(ip.locator("#image-quality-value").inner_text() == "60%" and "JPG 60%" in ip.locator("#image-estimate").inner_text(), "pdf-to-image: 품질 슬라이더 60% 반영")
        est_jpg_60 = int(ip.evaluate("() => document.documentElement.dataset.imageEstimate"))
        check(est_jpg_60 < est_jpg_150, f"pdf-to-image: 품질 60% 예상({est_jpg_60:,}B) < 85% 예상({est_jpg_150:,}B)")
        ip.evaluate("() => { const q = document.getElementById('image-quality'); q.value = '85'; q.dispatchEvent(new Event('input', { bubbles: true })); }")

        ip.check("#image-range-custom")
        check(ip.locator("#image-range").is_visible() and ip.locator("#image-range").is_enabled() and ip.locator("#image-run").is_disabled(), "pdf-to-image: 지정 페이지 선택 시 범위 입력 열림 · 빈 입력이면 버튼 비활성")
        ip.fill("#image-range", "1-3, 9")
        check(ip.locator("#image-run").is_disabled() and "is-error" in (ip.locator("#image-range-hint").get_attribute("class") or "") and "9페이지" in ip.locator("#image-range-hint").inner_text(), f"pdf-to-image: 범위 초과 안내 '{ip.locator('#image-range-hint').inner_text()}'")
        ip.fill("#image-range", "1, 3")
        check(ip.locator("#image-range-chips .page-chip").count() == 2 and not ip.locator("#image-run").is_disabled() and ip.locator("#image-range-chips").inner_text().split() == ["1페이지", "3페이지"], f"pdf-to-image: 지정 범위 칩 {ip.locator('#image-range-chips').inner_text()}")
        check("2페이지" in ip.locator("#image-estimate").inner_text(), f"pdf-to-image: 지정 범위 예상 용량 갱신 '{ip.locator('#image-estimate').inner_text()[:60]}'")

        est_before = int(ip.evaluate("() => document.documentElement.dataset.imageEstimate"))
        ip.click("#image-run")
        wait_status(ip, "imageStatus", "done")
        st1 = ip.evaluate("() => window.PdfToImageApp.getState()")
        check(st1["count"] == 2 and [r["page"] for r in st1["results"]] == [1, 3], f"pdf-to-image: 지정 페이지 1·3 → 2장 변환 {[r['page'] for r in st1['results']]}")
        check(ip.locator("#image-results .image-card").count() == 2, "pdf-to-image: 결과 카드 2개")
        card1 = ip.locator("#image-results .image-card").nth(0)
        card3 = ip.locator("#image-results .image-card").nth(1)
        check("1페이지" in card1.inner_text() and "sample-a_p1.jpg" in card1.inner_text() and "1240×1754px" in card1.inner_text(), f"pdf-to-image: 결과 카드 1 '{card1.inner_text().replace(chr(10), ' | ')}'")
        check("3페이지" in card3.inner_text() and "sample-a_p3.jpg" in card3.inner_text(), f"pdf-to-image: 결과 카드 3 '{card3.inner_text().replace(chr(10), ' | ')}'")
        ip.wait_for_function("() => { const im = document.querySelector('#image-results .image-card img'); return im && im.complete && im.naturalWidth > 0; }", timeout=15000)
        img_info = ip.evaluate("() => { const im = document.querySelector('#image-results .image-card img'); return { src: im.src.slice(0, 5), nw: im.naturalWidth, nh: im.naturalHeight }; }")
        check(img_info["src"] == "blob:" and img_info["nw"] == 1240 and img_info["nh"] == 1754, f"pdf-to-image: 결과 미리보기 blob 이미지 {img_info}")
        total1 = int(ip.evaluate("() => document.documentElement.dataset.imageBytes"))
        check(ip.evaluate("() => document.documentElement.dataset.imageCount") == "2" and total1 == sum(r["bytes"] for r in st1["results"]) and int(ip.evaluate("() => document.documentElement.dataset.imageEstimate")) == est_before, f"pdf-to-image: data 속성 count=2 · bytes={total1:,} · estimate={est_before:,}")
        res_txt = ip.locator("#image-result").inner_text()
        check("2페이지를 JPG로 변환" in res_txt and "JPG 85% · 보통 150 DPI" in res_txt and "ZIP" in res_txt, f"pdf-to-image: 결과 안내 '{res_txt.replace(chr(10), ' ')[:100]}…'")
        check("변환 완료" in ip.locator("#image-progress").inner_text() and "2페이지" in ip.locator("#image-progress").inner_text(), f"pdf-to-image: 진행 상태 '{ip.locator('#image-progress').inner_text()}'")
        check(not ip.locator("#image-zip-btn").is_disabled() and "2페이지" in ip.locator("#image-results-summary").inner_text(), "pdf-to-image: 결과 요약·ZIP 버튼 활성")

        fname1, p1 = save_download(ip, "#image-results .image-card:nth-child(1) .image-card-download", "pdfimg-p1.jpg")
        check(fname1 == "sample-a_p1.jpg" and ip.evaluate("() => document.documentElement.dataset.imageLastDownload") == "sample-a_p1.jpg", f"pdf-to-image: 개별 다운로드 파일명 {fname1}")
        im1 = Image.open(p1)
        px1 = im1.convert("RGB").getpixel((10, 10))
        check(im1.format == "JPEG" and im1.size == (1240, 1754) and px1 != (255, 255, 255) and 2000 < p1.stat().st_size < 1500000, f"pdf-to-image: 개별 JPG {im1.format} {im1.size} {p1.stat().st_size:,}B px={px1}")

        zname1, zpath1 = save_download(ip, "#image-zip-btn", "pdfimg-jpg.zip")
        check(re.fullmatch(r"modudot-pdf-images-\d{8}-\d{6}\.zip", zname1) is not None, f"pdf-to-image: ZIP 파일명 {zname1}")
        with zipfile.ZipFile(zpath1) as zz1:
            names1 = zz1.namelist()
            check(names1 == ["sample-a_p1.jpg", "sample-a_p3.jpg"] and zz1.testzip() is None, f"pdf-to-image: ZIP 구성 {names1}")
            zdata = zz1.read(names1[0])
            check(zdata[:2] == b"\xff\xd8" and len(zdata) == st1["results"][0]["bytes"], f"pdf-to-image: ZIP 안 JPG 매직·크기 일치 ({len(zdata):,}B)")
        check("2개" in ip.locator("#image-zip-status").inner_text() and "저장을 시작" in ip.locator("#image-zip-status").inner_text() and ip.evaluate("() => window.PdfToImageApp.getState().zipName").startswith("modudot-pdf-images-"), f"pdf-to-image: ZIP 상태 '{ip.locator('#image-zip-status').inner_text()[:70]}'")

        ip.check("#image-range-all")
        ip.check("#image-format-png")
        ip.check("#image-dpi-sharp")
        check(ip.locator("#image-quality-group").is_hidden() and "PNG로 변환하기" in ip.locator("#image-run").inner_text(), "pdf-to-image: PNG 200 DPI 설정")
        ip.click("#image-run")
        wait_status(ip, "imageStatus", "done")
        ip.wait_for_function("() => document.querySelectorAll('#image-results .image-card').length === 3", timeout=15000)
        st2 = ip.evaluate("() => window.PdfToImageApp.getState()")
        check(st2["count"] == 3 and st2["format"] == "png" and st2["dpi"] == 200 and [r["page"] for r in st2["results"]] == [1, 2, 3], f"pdf-to-image: 전체 3페이지 PNG 200 DPI {st2['count']}장 · dpi={st2['dpi']}")
        check("1654×2339px" in ip.locator("#image-results .image-card").nth(1).inner_text() and "sample-a_p2.png" in ip.locator("#image-results .image-card").nth(1).inner_text(), f"pdf-to-image: PNG 결과 카드 '{ip.locator('#image-results .image-card').nth(1).inner_text().replace(chr(10), ' | ')}'")
        fname2, png2 = save_download(ip, "#image-results .image-card:nth-child(2) .image-card-download", "pdfimg-p2.png")
        im2 = Image.open(png2)
        check(fname2 == "sample-a_p2.png" and im2.format == "PNG" and im2.size == (1654, 2339), f"pdf-to-image: 개별 PNG {im2.format} {im2.size} {png2.stat().st_size:,}B")
        zname2, zpath2 = save_download(ip, "#image-zip-btn", "pdfimg-png.zip")
        with zipfile.ZipFile(zpath2) as zz2:
            names2 = zz2.namelist()
            check(names2 == ["sample-a_p1.png", "sample-a_p2.png", "sample-a_p3.png"] and zz2.testzip() is None and zz2.read(names2[0])[:8] == b"\x89PNG\r\n\x1a\n", f"pdf-to-image: PNG ZIP 구성 {names2}")

        ip.check("#image-format-jpg")
        ip.check("#image-dpi-light")
        ip.check("#image-range-custom")
        ip.fill("#image-range", "2")
        wait_until(ip, "() => window.PdfToImageApp.getState().selectionOk === true && window.PdfToImageApp.getState().selectedPages.length === 1")
        with ip.expect_download(timeout=120000) as sdl:
            ip.click("#image-run")
        sd = sdl.value
        single_path = TMP / "pdfimg-single.jpg"
        sd.save_as(str(single_path))
        wait_status(ip, "imageStatus", "done")
        ims = Image.open(single_path)
        check(sd.suggested_filename == "sample-a_p2.jpg" and ims.format == "JPEG" and ims.size == (827, 1169), f"pdf-to-image: 1페이지 자동 저장 {sd.suggested_filename} {ims.format} {ims.size} {single_path.stat().st_size:,}B")
        check(ip.evaluate("() => window.PdfToImageApp.getState().autoSaved") == "sample-a_p2.jpg" and "자동으로 저장" in ip.locator("#image-result").inner_text(), "pdf-to-image: 1페이지 자동 저장 안내·data-image-auto-saved")
        check(ip.evaluate("() => document.documentElement.dataset.imageDpi") == "100" and ip.evaluate("() => document.documentElement.dataset.imageFormat") == "jpg", "pdf-to-image: 데이터 속성 dpi=100 · format=jpg")

        ip.set_viewport_size({"width": 1280, "height": 900})
        ip.evaluate("() => { const t = document.getElementById('tool'); window.scrollTo(0, t.getBoundingClientRect().top + window.scrollY - 60); }")
        ip.wait_for_timeout(250)
        pi_shot = VERIFY_CANDIDATE / "pdftool-pdf-to-image.png"
        ip.screenshot(path=str(pi_shot))
        check(pi_shot.exists() and pi_shot.stat().st_size > 30000, f"pdf-to-image: 대표 데스크톱 스크린샷 {pi_shot}")
        ip.set_viewport_size({"width": 390, "height": 844})
        ip.wait_for_timeout(150)
        im_m = ip.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, w: window.innerWidth})")
        check(im_m["doc"] <= im_m["w"] and im_m["body"] <= im_m["w"], f"pdf-to-image: 모바일 390px 가로 넘침 0 (doc={im_m['doc']}, w={im_m['w']})")
        pi_m_shot = VERIFY_CANDIDATE / "pdftool-pdf-to-image-mobile.png"
        ip.screenshot(path=str(pi_m_shot))
        check(pi_m_shot.exists() and pi_m_shot.stat().st_size > 10000, f"pdf-to-image: 모바일 스크린샷 {pi_m_shot}")
        ip.set_viewport_size({"width": 1280, "height": 900})

        ip.click("#image-clear")
        ip.wait_for_timeout(150)
        check(ip.evaluate("() => window.PdfToImageApp.getState().ready") is False and ip.locator("#image-empty").is_visible() and ip.locator("#image-run").is_disabled() and ip.locator("#image-results .image-card").count() == 0 and ip.locator("#image-results-empty").is_visible(), "pdf-to-image: 선택 해제 → 빈 상태·결과 비움")
        ip.close()
        pi_non_get = [u for u in pi_methods if u[0] != "GET"]
        check(len(pi_non_get) == 0, f"pdf-to-image: 처리 중 POST 등 비GET 요청 0건 ({pi_non_get[:2]})")
        check(all(u[1].startswith(BASE) or u[1].startswith("data:") or u[1].startswith("blob:") or
                  "googlesyndication.com" in u[1] or "doubleclick.net" in u[1] or "google.com" in u[1] or "googleadservices.com" in u[1] or "adtrafficquality.google" in u[1]
                  for u in pi_methods), f"pdf-to-image: 로컬 서버 밖 요청은 차단된 AdSense뿐 ({[u[1][:60] for u in pi_methods if not u[1].startswith(BASE)][:2]})")

        print("== 26-5. 새 도구 4종 (organize·watermark·page-number·pack) + 광고 슬롯 예약 ==")
        ap = ctx.new_page(); attach(ap, "adslot"); ap.route("**/*", block_external)
        ap.set_viewport_size({"width": 1280, "height": 900})
        ap.goto(f"{BASE}/index.html", wait_until="networkidle"); ap.wait_for_timeout(250)
        ad_empty = ap.evaluate("""() => [...document.querySelectorAll('.ad-slot')].map(s => ({d: getComputedStyle(s).display, h: Math.round(s.getBoundingClientRect().height), slot: s.dataset.adSlot}))""")
        check(len(ad_empty) == 2 and all(x["d"] == "none" and x["h"] == 0 for x in ad_empty), f"광고 슬롯: 승인 전 빈 컨테이너 2개 완전 숨김 {ad_empty}")
        ad_fill = ap.evaluate("""() => { const s = document.querySelector('.ad-slot'); const c = document.createElement('div'); c.textContent = '광고 테스트'; s.appendChild(c); const cs = getComputedStyle(s); const b = getComputedStyle(s, '::before'); return {d: cs.display, h: Math.round(s.getBoundingClientRect().height), mt: cs.marginTop, label: b.content, minh: cs.minHeight}; }""")
        check(ad_fill["d"] == "block" and ad_fill["h"] >= 250 and ad_fill["mt"] == "28px" and "광고" in ad_fill["label"],
              f"광고 슬롯: 채우면 표시·예약 높이 250px 이상·여백 28px(≥24px)·상단 '광고' 라벨 ({ad_fill})")
        ap.evaluate("() => { const s = document.querySelector('.ad-slot'); s.removeChild(s.firstChild); }")
        check(ap.evaluate("() => getComputedStyle(document.querySelector('.ad-slot')).display") == "none", "광고 슬롯: 비우면 다시 완전히 숨김")
        ap.set_viewport_size({"width": 390, "height": 844}); ap.wait_for_timeout(150)
        ad_m = ap.evaluate("""() => { const s = document.querySelector('.ad-slot'); const c = document.createElement('div'); c.textContent = 'x'; s.appendChild(c); return getComputedStyle(s).minHeight; }""")
        check(ad_m == "90px", f"광고 슬롯: 모바일 예약 높이 90px ({ad_m})")
        check("© 2027 모두닷" in ap.locator("footer").inner_text(), "푸터: © 2027 모두닷 표기")
        ap.close()

        # organize
        op = ctx.new_page(); attach(op, "organize"); op.route("**/*", block_external)
        op.set_viewport_size({"width": 1280, "height": 900})
        op.goto(f"{BASE}/organize.html", wait_until="networkidle"); op.wait_for_timeout(250)
        check(op.locator(".page-switch a").count() == 13 and "PDF 페이지 정리" in op.locator('.page-switch a[aria-current="page"]').inner_text(),
              "organize: 상단 페이지 전환 탭 13개 · 현재 탭 = PDF 페이지 정리")
        check(op.locator(".ad-slot").count() == 2 and op.locator("#org-run").is_disabled(), "organize: 광고 슬롯 2개(빈 컨테이너) · PDF 선택 전 버튼 잠김")
        op.set_input_files("#org-input", str(FIX / "sample-a.pdf"))
        op.wait_for_function("() => document.documentElement.dataset.organizeStatus === 'ready'")
        op.wait_for_function("() => document.querySelectorAll('canvas.org-thumb').length === 3", timeout=20000)
        check(op.locator(".org-card").count() == 3 and op.evaluate("() => window.PdfOrganizeApp.getState().pageCount") == 3 and op.locator("canvas.org-thumb").count() == 3,
              "organize: 3페이지 썸네일 카드 3개")
        op.click('[data-page="0"] .move-down')
        check(op.evaluate("() => window.PdfOrganizeApp.getState().order.join(',')") == "1,0,2", "organize: 첫 페이지 ▼ 아래로 → 순서 2,1,3")
        op.click('[data-page="2"] .remove-page')
        check(op.evaluate("() => window.PdfOrganizeApp.getState().kept") == 2 and op.locator('[data-page="2"].is-removed .org-flag').inner_text() == "삭제됨",
              "organize: 페이지 삭제 → 남은 2페이지 · 삭제됨 표시")
        op.click('[data-page="2"] .restore-page')
        check(op.evaluate("() => window.PdfOrganizeApp.getState().kept") == 3, "organize: 되돌리기 → 3페이지 복원")
        op.click('[data-page="2"] .remove-page')
        for _pidx in ["0", "1"]:
            op.click(f'[data-page="{_pidx}"] .remove-page')
        check(op.evaluate("() => window.PdfOrganizeApp.getState().kept") == 1 and "최소 1페이지" in op.locator("#org-alert").inner_text(),
              "organize: 마지막 남은 페이지는 삭제 불가 안내")
        op.click('[data-page="0"] .restore-page')
        check(op.evaluate("() => window.PdfOrganizeApp.getState().order.join(',')") == "1,0" and op.evaluate("() => window.PdfOrganizeApp.getState().kept") == 2,
              "organize: 삭제했던 1페이지 되돌리기 → 남긴 순서 2→1페이지")
        with op.expect_download(timeout=30000) as _dl:
            op.click("#org-run")
        _d = _dl.value; _op = TMP / "new-organize.pdf"; _d.save_as(str(_op)); _ofn = _d.suggested_filename
        op.wait_for_function("() => document.documentElement.dataset.organizeStatus === 'done'")
        _odoc = fitz.open(_op)
        check(_ofn.startswith("modudot-organized-") and _ofn.endswith(".pdf"), f"organize: 결과 파일명 {_ofn}")
        check(_odoc.page_count == 2 and "page 2 of 3" in _odoc[0].get_text() and "page 1 of 3" in _odoc[1].get_text(),
              f"organize: 결과 2페이지 · 남긴 순서(2→1페이지) 그대로 ({_odoc.page_count}페이지)")
        op.screenshot(path=str(VERIFY_CANDIDATE / "pdftool-organize.png"))
        check((VERIFY_CANDIDATE / "pdftool-organize.png").exists() and (VERIFY_CANDIDATE / "pdftool-organize.png").stat().st_size > 30000, "organize: 데스크톱 스크린샷 저장")
        _odoc.close()
        op.click("#org-clear"); op.wait_for_timeout(150)
        op.set_input_files("#org-input", str(FIX / "encrypted.pdf")); op.wait_for_timeout(1000)
        check("비밀번호" in op.locator("#org-alert").inner_text(), "organize: 비밀번호 걸린 PDF는 안내 후 중단")
        op.close()

        # watermark
        wp = ctx.new_page(); attach(wp, "watermark"); wp.route("**/*", block_external)
        wp.set_viewport_size({"width": 1280, "height": 900})
        wp.goto(f"{BASE}/watermark.html", wait_until="networkidle"); wp.wait_for_timeout(250)
        check(wp.locator(".page-switch a").count() == 13 and "PDF 워터마크" in wp.locator('.page-switch a[aria-current="page"]').inner_text(),
              "watermark: 상단 페이지 전환 탭 13개 · 현재 탭 = PDF 워터마크")
        check(wp.locator("#wm-run").is_disabled() and wp.evaluate("() => window.PdfWatermarkApp.getState().options.text") == "" and wp.locator("#wm-text").get_attribute("placeholder"),
              "watermark: 기본 문구 빈 칸(샘플 미리 채움 없음)·placeholder 유지 · PDF 선택 전 버튼 잠김")
        wp.evaluate("""() => { const t = document.getElementById('wm-text'); t.value = '가'.repeat(41); t.dispatchEvent(new Event('input', {bubbles: true})); }""")
        check(wp.locator("#wm-run").is_disabled() and "40자" in wp.locator("#wm-text-hint").inner_text(), "watermark: 41자 문구 → 40자 제한 안내 · 버튼 잠김")
        wp.fill("#wm-text", "테스트 워터마크")
        wp.evaluate("""() => { const o = document.getElementById('wm-opacity'); o.value = '40'; o.dispatchEvent(new Event('input', {bubbles: true})); }""")
        wp.check("#wm-rotation-45"); wp.check("#wm-position-tile"); wp.check("#wm-size-large"); wp.check("#wm-color-red")
        wp.set_input_files("#wm-input", str(FIX / "sample-a.pdf"))
        wp.wait_for_function("() => document.documentElement.dataset.wmStatus === 'ready'")
        _wopt = wp.evaluate("() => window.PdfWatermarkApp.getState().options")
        check(wp.evaluate("() => window.PdfWatermarkApp.getState().pageCount") == 3, "watermark: PDF 3페이지 인식")
        check(_wopt == {"text": "테스트 워터마크", "opacity": 40, "rotation": "45", "position": "tile", "size": "large", "color": "red"},
              f"watermark: 옵션 상태 {_wopt}")
        _wsum = wp.locator("#wm-options-summary").inner_text()
        check("테스트 워터마크" in _wsum and "전체 반복" in _wsum and "45°" in _wsum and "40%" in _wsum, f"watermark: 설정 요약 문구 ({_wsum})")
        check(wp.locator("#wm-preview").evaluate("el => el.width > 100 && el.height > 100"), "watermark: 미리보기 캔버스 렌더링")
        with wp.expect_download(timeout=30000) as _dl:
            wp.click("#wm-run")
        _d = _dl.value; _wp = TMP / "new-watermark.pdf"; _d.save_as(str(_wp)); _wfn = _d.suggested_filename
        wp.wait_for_function("() => document.documentElement.dataset.wmStatus === 'done'")
        check(_wfn.startswith("modudot-watermark-") and _wfn.endswith(".pdf"), f"watermark: 결과 파일명 {_wfn}")
        _wds = wp.evaluate("() => ({...document.documentElement.dataset})")
        check(_wds.get("wmPages") == "3" and _wds.get("wmOpacity") == "40" and _wds.get("wmRotation") == "45" and _wds.get("wmPosition") == "tile" and _wds.get("wmPlaced") == "36",
              f"watermark: 3페이지×12곳(타일)=36곳 · 투명도 40 · 회전 45 ({_wds.get('wmPlaced')})")
        _wdoc = fitz.open(_wp)
        check(_wdoc.page_count == 3 and all(len(_wdoc[i].get_images()) >= 12 for i in range(3)), "watermark: 결과 PDF 3페이지 모두 워터마크 이미지 12개 이상")
        _wdoc.close()
        wp.screenshot(path=str(VERIFY_CANDIDATE / "pdftool-watermark.png"))
        wp.close()

        # page-number
        np = ctx.new_page(); attach(np, "pagenumber"); np.route("**/*", block_external)
        np.set_viewport_size({"width": 1280, "height": 900})
        np.goto(f"{BASE}/page-number.html", wait_until="networkidle"); np.wait_for_timeout(250)
        check(np.locator(".page-switch a").count() == 13 and "PDF 페이지 번호" in np.locator('.page-switch a[aria-current="page"]').inner_text(),
              "page-number: 상단 페이지 전환 탭 13개 · 현재 탭 = PDF 페이지 번호")
        check(np.locator("#pn-run").is_disabled(), "page-number: PDF 선택 전 버튼 잠김")
        np.evaluate("""() => { const s = document.getElementById('pn-start'); s.value = '0'; s.dispatchEvent(new Event('input', {bubbles: true})); }""")
        check(np.locator("#pn-run").is_disabled() and "1부터" in np.locator("#pn-start-hint").inner_text(), "page-number: 시작 번호 0 → 오류 안내 · 버튼 잠김")
        np.fill("#pn-start", "5"); np.dispatch_event("#pn-start", "input")
        np.check("#pn-format-slash"); np.check("#pn-position-right"); np.check("#pn-size-large")
        np.set_input_files("#pn-input", str(FIX / "sample-a.pdf"))
        np.wait_for_function("() => document.documentElement.dataset.pnStatus === 'ready'")
        _pns = np.locator("#pn-options-summary").inner_text()
        check("5 / 7" in _pns and "7 / 7" in _pns and "하단 우측" in _pns, f"page-number: 시작 5 · 3페이지 → '5 / 7' ~ '7 / 7' · 하단 우측 ({_pns})")
        with np.expect_download(timeout=30000) as _dl:
            np.click("#pn-run")
        _d = _dl.value; _np = TMP / "new-number.pdf"; _d.save_as(str(_np)); _nfn = _d.suggested_filename
        np.wait_for_function("() => document.documentElement.dataset.pnStatus === 'done'")
        check(_nfn.startswith("modudot-page-numbers-") and _nfn.endswith(".pdf"), f"page-number: 결과 파일명 {_nfn}")
        _nds = np.evaluate("() => ({...document.documentElement.dataset})")
        check(_nds.get("pnFirst") == "5 / 7" and _nds.get("pnLast") == "7 / 7" and _nds.get("pnFormat") == "slash" and _nds.get("pnPosition") == "right",
              f"page-number: 첫 '5 / 7' · 마지막 '7 / 7' · 형식 slash · 하단 우측")
        _ndoc = fitz.open(_np)
        _ntexts = [_ndoc[i].get_text() for i in range(_ndoc.page_count)]
        check(_ndoc.page_count == 3 and all(x in _ntexts[i] for i, x in enumerate(["5 / 7", "6 / 7", "7 / 7"])), "page-number: 결과 3페이지에 5/7·6/7·7/7 차례대로")
        _hits = _ndoc[0].search_for("5 / 7")
        check(bool(_hits) and _hits[0].x1 > 480 and _hits[0].x1 <= 560 and _hits[0].y1 > 780, f"page-number: 첫 페이지 번호가 하단 우측에 배치 ({_hits[0] if _hits else None})")
        _ndoc.close()
        np.screenshot(path=str(VERIFY_CANDIDATE / "pdftool-page-number.png"))
        np.close()

        # pack — 원본 합치기(제한 없음) · 파일명 정리 · 순서 정렬
        kp = ctx.new_page(); attach(kp, "pack"); kp.route("**/*", block_external)
        kp.set_viewport_size({"width": 1280, "height": 900})
        kp.goto(f"{BASE}/pack.html", wait_until="networkidle"); kp.wait_for_timeout(250)
        check(kp.locator(".page-switch a").count() == 13 and "제출 서류 원스톱 패키징" in kp.locator('.page-switch a[aria-current="page"]').inner_text(),
              "pack: 상단 페이지 전환 탭 13개 · 현재 탭 = 제출 서류 원스톱 패키징")
        check(kp.locator(".ad-slot").count() == 2 and kp.locator("#pack-run").is_disabled() and "제출서류-" in kp.locator("#pack-name-preview").inner_text(),
              "pack: 광고 슬롯 2개(빈 컨테이너) · 파일 전 버튼 잠김 · 기본 파일명 제출서류-날짜.pdf")
        kp.set_input_files("#pack-input", [str(FIX / "sample-a.pdf"), str(FIX / "photo-a.jpg"), str(FIX / "sample-c.pdf")])
        kp.wait_for_function("() => document.querySelectorAll('.pack-item').length === 3")
        _kst = kp.evaluate("() => window.PdfPackApp.getState()")
        check(_kst["itemCount"] == 3 and _kst["totalPages"] == 5 and _kst["order"] == ["sample-a.pdf", "photo-a.jpg", "sample-c.pdf"],
              f"pack: PDF 3페이지 + 사진 1페이지 + PDF 1페이지 = 5페이지 ({_kst['totalPages']})")
        check("PDF · 3페이지" in kp.locator(".pack-item").nth(0).inner_text() and "JPG · 1페이지" in kp.locator(".pack-item").nth(1).inner_text(),
              "pack: 항목별 형식·페이지 수·용량 배지")
        kp.click('.pack-item >> nth=0 >> .move-down')
        check(kp.evaluate("() => window.PdfPackApp.getState().order.join(',')") == "photo-a.jpg,sample-a.pdf,sample-c.pdf", "pack: ▲▼ 순서 정렬 → 사진이 맨 앞")
        kp.click('.pack-item >> nth=2 >> .remove-item')
        check(kp.evaluate("() => window.PdfPackApp.getState().totalPages") == 4 and kp.locator(".pack-item").count() == 2, "pack: 항목 삭제 → 2개 파일 4페이지")
        kp.fill("#pack-name", '주택청약:신청서류?'); kp.dispatch_event("#pack-name", "input")
        check(kp.evaluate("() => document.documentElement.dataset.packName") == "주택청약신청서류" and "자동으로 지웁니다" in kp.locator("#pack-name-hint").inner_text() and "주택청약신청서류.pdf" in kp.locator("#pack-name-preview").inner_text(),
              "pack: 파일명 ':'·'?' 자동 정리 → 주택청약신청서류.pdf")
        with kp.expect_download(timeout=60000) as _dl:
            kp.click("#pack-run")
        _d = _dl.value; _kp = TMP / "new-pack-orig.pdf"; _d.save_as(str(_kp)); _kfn = _d.suggested_filename
        kp.wait_for_function("() => document.documentElement.dataset.packStatus === 'done'")
        _kds = kp.evaluate("() => ({...document.documentElement.dataset})")
        check(_kfn == "주택청약신청서류.pdf" and _kds.get("packPass") == "true" and _kds.get("packCompressed") == "false" and _kds.get("packSteps") == "0" and _kds.get("packPages") == "4",
              f"pack: 통합 PDF '{_kfn}' · 4페이지 · 제한 없음 원본 품질 유지 ({_kds.get('packCompressed')})")
        _kdoc = fitz.open(_kp)
        check(_kdoc.page_count == 4 and len(_kdoc[0].get_images()) >= 1 and "page 1 of 3" in _kdoc[1].get_text() and "page 3 of 3" in _kdoc[3].get_text(),
              "pack: 결과 4페이지 — 사진 A4 1페이지 + 원본 PDF 페이지 순서대로 글자 유지")
        _kdoc.close()
        check("제출용 PDF를 만들었습니다" in kp.locator("#pack-result").inner_text() and "제한 없음" in kp.locator("#pack-result").inner_text(), "pack: 결과 상자 성공 안내")
        kp.screenshot(path=str(VERIFY_CANDIDATE / "pdftool-pack.png"))
        check((VERIFY_CANDIDATE / "pdftool-pack.png").exists() and (VERIFY_CANDIDATE / "pdftool-pack.png").stat().st_size > 30000, "pack: 데스크톱 스크린샷 저장")
        _kunit = kp.evaluate("""() => ({ s1: PdfPackCore.sanitizeFilename('a/b:c*d?"e<f>g|h'), s2: PdfPackCore.buildPackFilename('  제출 서류  ', new Date(2027, 0, 2)), s3: PdfPackCore.checkSizeText(1500000, 2 * 1024 * 1024).text, s4: PdfPackCore.checkSizeText(2500000, 2 * 1024 * 1024).text, s5: PdfPackCore.limitById('5').label, s6: PdfPackCore.buildLadder(2 * 1024 * 1024).length })""")
        check(_kunit["s1"] == "abcdefgh" and _kunit["s2"] == "제출 서류.pdf" and _kunit["s3"].endswith("통과") and _kunit["s4"].endswith("초과") and _kunit["s5"] == "5MB 이하" and _kunit["s6"] >= 8,
              f"pack-core: 파일명 정리·용량 판정·제한 라벨·압축 단계 ({_kunit})")
        kp.close()

        # pack — 2MB 제한 자동 압축(heavy.pdf 2개 = 6페이지, 원본 약 3.1MB → 단계 압축)
        kp2 = ctx.new_page(); attach(kp2, "pack2"); kp2.route("**/*", block_external)
        kp2.set_viewport_size({"width": 1280, "height": 900})
        kp2.goto(f"{BASE}/pack.html", wait_until="networkidle"); kp2.wait_for_timeout(200)
        kp2.set_input_files("#pack-input", [str(FIX / "heavy.pdf"), str(FIX / "heavy.pdf")])
        kp2.wait_for_function("() => document.querySelectorAll('.pack-item').length === 2")
        kp2.check("#pack-limit-2")
        check("2MB" in kp2.locator("#pack-limit-hint").inner_text() and "자동으로 맞춥니다" in kp2.locator("#pack-limit-hint").inner_text(), "pack: 2MB 제한 선택 → 안내 문구 갱신")
        kp2.fill("#pack-name", "제한2MB_제출서류")
        with kp2.expect_download(timeout=180000) as _dl:
            kp2.click("#pack-run")
        _d = _dl.value; _kp2 = TMP / "new-pack-2mb.pdf"; _d.save_as(str(_kp2)); _kfn2 = _d.suggested_filename
        kp2.wait_for_function("() => ['done', 'over', 'error'].includes(document.documentElement.dataset.packStatus)", timeout=180000)
        _k2 = kp2.evaluate("() => ({...document.documentElement.dataset})")
        check(_kfn2 == "제한2MB_제출서류.pdf" and _k2.get("packStatus") == "done" and _k2.get("packPass") == "true" and _k2.get("packCompressed") == "true" and int(_k2.get("packSteps", "0")) >= 1,
              f"pack: 2MB 제한 초과 → 자동 압축 {_k2.get('packSteps')}단계로 통과 ({_k2.get('packOriginalBytes')}B → {_k2.get('packBytes')}B)")
        check(int(_k2.get("packBytes", "0")) <= 2 * 1024 * 1024 and int(_k2.get("packPages", "0")) == 6, f"pack: 결과 {int(_k2.get('packBytes','0')) / 1024 / 1024:.2f}MB ≤ 2MB · 6페이지")
        _kdoc2 = fitz.open(_kp2)
        check(_kdoc2.page_count == 6 and abs(_kdoc2[0].rect.width - 595.28) < 1.5 and abs(_kdoc2[0].rect.height - 841.89) < 1.5,
              f"pack: 압축 후에도 6페이지 · A4 크기 유지 ({_kdoc2[0].rect.width:.1f}×{_kdoc2[0].rect.height:.1f})")
        _kdoc2.close()
        check("제출용 PDF를 만들었습니다" in kp2.locator("#pack-result").inner_text() and "자동 압축" in kp2.locator("#pack-result").inner_text() and "통과" in kp2.locator("#pack-result").inner_text(),
              "pack: 결과 상자에 통과·자동 압축 단계 표시")
        kp2.close()

        print("== 27. 가독성·모바일 첫 화면 실측 (13개 도구 페이지, 390×844·1280px) ==")
        layout_js = """() => {
            const ps = document.querySelector('.page-switch');
            const psr = ps.getBoundingClientRect();
            const tops = new Set([...ps.querySelectorAll('a')].map(a => Math.round(a.getBoundingClientRect().top)));
            const toggle = document.querySelector('.nav-tools > summary');
            function firstTop(sel) {
                for (const el of document.querySelectorAll(sel)) {
                    const r = el.getBoundingClientRect();
                    if (r.width === 0 || r.height === 0) continue;
                    let p = el, vis = true;
                    while (p && p !== document.body) { const cs = getComputedStyle(p); if (cs.display === 'none' || cs.visibility === 'hidden') { vis = false; break; } p = p.parentElement; }
                    if (vis) return Math.round(r.top + window.scrollY);
                }
                return null;
            }
            let under = 0;
            const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            let n;
            while ((n = w.nextNode())) {
                const t = (n.textContent || '').trim(); if (!t) continue;
                const el = n.parentElement; if (!el) continue;
                if (el.closest('.doc-sheet') || el.classList.contains('modudot-caret')) continue;
                const cs = getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden') continue;
                const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue;
                let p = el, closed = false;
                while (p && p !== document.body) { if (p.tagName === 'DETAILS' && !p.open) { const s = p.querySelector(':scope > summary'); if (!s || !s.contains(el)) { closed = true; break; } } p = p.parentElement; }
                if (closed) continue;
                if (parseFloat(cs.fontSize) < 13) under += t.length;
            }
            const visibleFaq = [...document.querySelectorAll('.faq-item')].filter(f => {
                let p = f.parentElement, vis = true;
                while (p && p !== document.body) { if (p.tagName === 'DETAILS' && !p.open) { const s = p.querySelector(':scope > summary'); if (!s || !s.contains(f)) { vis = false; break; } } p = p.parentElement; }
                return vis;
            }).length;
            return {
                doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, vw: window.innerWidth,
                psH: Math.round(psr.height), psRows: tops.size, psScroll: ps.scrollWidth > ps.clientWidth,
                navy: getComputedStyle(toggle).backgroundColor,
                leakMail: document.documentElement.innerHTML.toLowerCase().includes('blue' + 'eyes' + 'gt'),
                firstField: firstTop('#tool input:not([type=hidden]):not([type=radio]):not([type=checkbox]), #tool textarea, #tool select, #tool .dropzone, #tool .choice'),
                firstCheck: firstTop('#tool .checklist-item'),
                under13: under,
                faqTop: document.querySelectorAll('.faq-list > details.faq-item').length,
                faqMore: document.querySelectorAll('details.faq-more').length,
                visibleFaq: visibleFaq,
            };
        }"""
        for _pg in ["index.html", "organize.html", "watermark.html", "page-number.html", "pack.html", "invoice.html", "stamp.html", "scan-pdf.html", "checklist.html", "move-in-report.html", "compress.html", "pdf-to-image.html", "protect.html"]:
            lp = ctx.new_page()
            attach(lp, "layout")
            lp.route("**/*", block_external)
            lp.set_viewport_size({"width": 390, "height": 844})
            lp.goto(f"{BASE}/{_pg}", wait_until="networkidle")
            lp.wait_for_timeout(500)
            m = lp.evaluate(layout_js)
            check(m["doc"] <= m["vw"] and m["body"] <= m["vw"], f"실측 390: {_pg} 가로 넘침 0")
            check(m["psH"] <= 52 and m["psRows"] == 1 and m["psScroll"], f"실측 390: {_pg} page-switch 1줄·가로 스크롤 ({m['psH']}px, 줄 {m['psRows']})")
            check(m["navy"] == "rgba(255, 255, 255, 0.1)", f"실측 390: {_pg} 전체 도구 유리 버튼 rgba(255,255,255,.1) ({m['navy']})")
            check(not m["leakMail"], f"실측 390: {_pg} 개인 이메일 문자열 0건")
            check(m["under13"] == 0, f"실측 390: {_pg} 폼·본문 UI 13px 미만 0자 ({m['under13']}자, A4 미리보기 내부 제외)")
            _first = m["firstCheck"] if _pg == "checklist.html" else m["firstField"]
            check(_first is not None and _first <= 844, f"실측 390: {_pg} 첫 입력/업로드 844px 안 ({_first}px)")
            if _pg == "invoice.html":
                check(m["faqTop"] == 4 and m["faqMore"] == 1 and m["visibleFaq"] == 4, f"실측 390: invoice FAQ 처음 4개 + 더보기 접힘 ({m['faqTop']}/{m['faqMore']}/{m['visibleFaq']})")
                sp = VERIFY_CANDIDATE / "pdftool-after-invoice-mobile390.png"
                lp.screenshot(path=str(sp))
                check(sp.exists() and sp.stat().st_size > 10000, f"실측 390: invoice 첫 화면 스크린샷 {sp}")
                lp.click("details.faq-more > summary")
                lp.wait_for_timeout(150)
                _vm = lp.locator("details.faq-more .faq-item:visible").count()
                check(_vm == 3, f"실측 390: invoice FAQ 더보기 열면 3개 추가 표시 ({_vm})")
            if _pg == "index.html":
                check(m["faqTop"] == 5 and m["faqMore"] == 1 and m["visibleFaq"] == 5, f"실측 390: index FAQ 처음 5개 + 더보기 접힘 ({m['faqTop']}/{m['faqMore']}/{m['visibleFaq']})")
                lp.click("details.faq-more > summary")
                lp.wait_for_timeout(150)
                _vm = lp.locator("details.faq-more .faq-item:visible").count()
                check(_vm == 5, f"실측 390: index FAQ 더보기 열면 5개 추가 표시 ({_vm})")
            lp.set_viewport_size({"width": 1280, "height": 900})
            lp.wait_for_timeout(300)
            d = lp.evaluate("() => ({doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, vw: window.innerWidth})")
            check(d["doc"] <= d["vw"] and d["body"] <= d["vw"], f"실측 1280: {_pg} 가로 넘침 0")
            lp.close()

        print("== 28. 레이아웃 개선 실측 — 첫 화면 컴팩트(1280×800·1366×768) · QHD·4K 확장 · 설정 그리드 ==")
        dsk_js = """() => {
            const q = s => document.querySelector(s);
            const wrap = q('.wrap');
            const ps = q('.page-switch');
            const psr = ps.getBoundingClientRect();
            const tops = new Set([...ps.querySelectorAll('a')].map(a => Math.round(a.getBoundingClientRect().top)));
            const btm = s => { const e = q(s); if (!e) return null; const r = e.getBoundingClientRect(); return Math.round(r.bottom + scrollY); };
            const top = s => { const e = q(s); if (!e) return null; const r = e.getBoundingClientRect(); return Math.round(r.top + scrollY); };
            const wr = wrap.getBoundingClientRect();
            return {
                vw: innerWidth, vh: innerHeight, docW: document.documentElement.scrollWidth,
                wrapW: Math.round(wr.width), wrapLeft: Math.round(wr.left),
                htmlFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
                heroH: Math.round(q('.hero').getBoundingClientRect().height),
                psRows: tops.size, psH: Math.round(psr.height), psScroll: ps.scrollWidth > ps.clientWidth + 1,
                psCount: ps.querySelectorAll('a').length,
                pickBottom: btm('#merge-pick'), runBottom: btm('#merge-run, #image-run, #compress-run, #protect-run'),
                ptiCols: q('.pti-grid') ? getComputedStyle(q('.pti-grid')).gridTemplateColumns.split(' ').filter(Boolean).length : null,
                wsCols: q('.pti-workspace') ? getComputedStyle(q('.pti-workspace')).gridTemplateColumns.split(' ').filter(Boolean).length : null,
                settingsRight: q('.pti-settings') && q('.pti-file-panel') ? (q('.pti-file-panel').getBoundingClientRect().left > q('.pti-settings').getBoundingClientRect().left) : null,
                actionSameRow: (() => { const a = q('.pti-action'); if (!a || !q('#image-estimate') || !q('#image-run')) return null;
                    const e = q('#image-estimate').getBoundingClientRect(), b = q('#image-run').getBoundingClientRect();
                    return Math.abs(e.top - b.top) <= 2 && b.left >= e.right - 1; })(),
                noteClosed: [...document.querySelectorAll('details.note-details')].every(d => d.open === false),
                noteCount: document.querySelectorAll('details.note-details').length,
                runInFold: (() => { const e = q('#image-run, #compress-run, #protect-run, #merge-run'); if (!e) return null; const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })(),
            };
        }"""
        first_fold = {}
        for _pg in ["index.html", "organize.html", "watermark.html", "page-number.html", "pack.html", "invoice.html", "stamp.html", "scan-pdf.html", "checklist.html", "move-in-report.html", "compress.html", "pdf-to-image.html", "protect.html"]:
            rp = ctx.new_page()
            attach(rp, "layout28")
            rp.route("**/*", block_external)
            for vw, vh in [(1280, 800), (1366, 768)]:
                rp.set_viewport_size({"width": vw, "height": vh})
                rp.goto(f"{BASE}/{_pg}", wait_until="networkidle")
                rp.wait_for_timeout(350)
                rr = rp.evaluate(dsk_js)
                first_fold[(_pg, vw)] = rr
                check(rr["docW"] <= vw, f"첫 화면 {vw}×{vh}: {_pg} 가로 넘침 0")
                check(rr["heroH"] <= 120, f"첫 화면 {vw}×{vh}: {_pg} 히어로 컴팩트 {rr['heroH']}px ≤ 120px")
                check(rr["psCount"] == 13 and rr["psRows"] == 2 and not rr["psScroll"] and rr["psH"] <= 115, f"첫 화면 {vw}×{vh}: {_pg} 페이지 전환 13개 2줄(7+6·스크롤 없음) {rr['psRows']}줄·{rr['psH']}px")
                check(rr["wrapLeft"] >= 0 and abs(rr["wrapLeft"] - (vw - rr["wrapLeft"] - rr["wrapW"])) <= 1, f"첫 화면 {vw}×{vh}: {_pg} 컨테이너 {rr['wrapW']}px 중앙 정렬")
            # 1280×800 기준 페이지별 첫 화면 핵심 버튼
            rr8 = first_fold[(_pg, 1280)]
            rr7 = first_fold[(_pg, 1366)]
            if _pg == "index.html":
                check(rr8["pickBottom"] <= 800 and rr7["pickBottom"] <= 768,
                      f"첫 화면: index 'PDF 선택' 버튼이 첫 화면 안 (1280×800 {rr8['pickBottom']}px ≤ 800 · 1366×768 {rr7['pickBottom']}px ≤ 768)")
            if _pg == "pdf-to-image.html":
                check(rr8["runBottom"] <= 800 and rr7["runBottom"] <= 768,
                      f"첫 화면: pdf-to-image 'JPG로 변환하기' 버튼이 첫 화면 안 (1280×800 {rr8['runBottom']}px ≤ 800 · 1366×768 {rr7['runBottom']}px ≤ 768)")
                check(rr8["ptiCols"] == 2 and rr8["wsCols"] == 2 and rr8["settingsRight"] is True,
                      f"pdf-to-image 1280×800: 핵심 옵션 2열 그리드 · 설정(왼)·선택한 PDF(오) 나란히 (pti {rr8['ptiCols']}열 · ws {rr8['wsCols']}열)")
                check(rr8["actionSameRow"] is True, "pdf-to-image 1280×800: 예상 용량·변환 버튼 한 줄")
                check(rr8["noteCount"] >= 1 and rr8["noteClosed"], "pdf-to-image 1280×800: 안내문은 접힌 details.note-details")
            if _pg == "compress.html":
                check(rr8["runBottom"] <= 800 and rr7["runBottom"] <= 768,
                      f"첫 화면: compress 'PDF 압축하기' 버튼이 첫 화면 안 (1280×800 {rr8['runBottom']}px · 1366×768 {rr7['runBottom']}px)")
                check(rr8["noteClosed"], "compress 1280×800: 주의·개인정보 안내는 접힘")
            if _pg == "protect.html":
                check(rr8["runBottom"] <= 800 and rr7["runBottom"] <= 768,
                      f"첫 화면: protect '비밀번호 걸기' 버튼이 첫 화면 안 (1280×800 {rr8['runBottom']}px · 1366×768 {rr7['runBottom']}px)")
                check(rr8["noteClosed"], "protect 1280×800: 권한·개인정보 안내는 접힘")
            rp.set_viewport_size({"width": 1280, "height": 800})
            rp.wait_for_timeout(200)
            # 접이식 안내를 펼치면 안내문이 실제로 보인다
            if _pg in ("pdf-to-image.html", "compress.html", "protect.html"):
                rp.locator("details.note-details > summary").first.click()
                rp.wait_for_timeout(150)
                check(rp.locator("details.note-details").first.evaluate("el => el.open") and rp.locator("details.note-details .stamp-legal").first.is_visible(),
                      f"{_pg}: 안내 summary 클릭 → 주의·개인정보 안내 펼침")
                rp.locator("details.note-details > summary").first.click()
                rp.wait_for_timeout(120)
                check(not rp.locator("details.note-details").first.evaluate("el => el.open"), f"{_pg}: 안내 다시 접힘")
            rp.close()

        # 반응형 해상도별: 컨테이너 확장·중앙 정렬·가로 넘침 0 (태블릿 ~ 4K)
        exp_wrap = {1280: 1152, 1366: 1229, 1440: 1296, 1920: 1360, 2560: 1440, 3840: 1440}
        for _pg in ["index.html", "pdf-to-image.html"]:
            rp = ctx.new_page()
            attach(rp, "layout28r")
            rp.route("**/*", block_external)
            for vw, vh in [(768, 1024), (1024, 768), (1280, 800), (1366, 768), (1440, 900), (1920, 1080), (2560, 1440), (3840, 2160)]:
                rp.set_viewport_size({"width": vw, "height": vh})
                rp.goto(f"{BASE}/{_pg}", wait_until="networkidle")
                rp.wait_for_timeout(300)
                rr = rp.evaluate(dsk_js)
                check(rr["docW"] <= vw, f"반응형 {vw}×{vh}: {_pg} 가로 넘침 0")
                if vw >= 1280:
                    check(rr["wrapW"] == exp_wrap[vw] and abs(rr["wrapLeft"] - (vw - rr["wrapLeft"] - rr["wrapW"])) <= 1,
                          f"반응형 {vw}×{vh}: {_pg} 컨테이너 {rr['wrapW']}px 중앙 정렬 (기대 {exp_wrap[vw]}px)")
                if vw >= 2800:
                    check(rr["htmlFont"] == 18, f"반응형 {vw}×{vh}: {_pg} 큰 화면 글자 18px ({rr['htmlFont']})")
                elif vw >= 1800:
                    check(rr["htmlFont"] == 17, f"반응형 {vw}×{vh}: {_pg} 큰 화면 글자 17px ({rr['htmlFont']})")
                else:
                    check(rr["htmlFont"] == 16, f"반응형 {vw}×{vh}: {_pg} 기본 글자 16px ({rr['htmlFont']})")
                if vw >= 1100:
                    check(rr["psRows"] == 2 and rr["psCount"] == 13, f"반응형 {vw}×{vh}: {_pg} 페이지 전환 13개 2줄(7+6) 칩 바")
                else:
                    check(rr["psRows"] == 4 and rr["psCount"] == 13, f"반응형 {vw}×{vh}: {_pg} 페이지 전환 13개 4열 그리드")
                if vw >= 1200 and _pg == "pdf-to-image.html":
                    check(rr["wsCols"] == 2 and rr["ptiCols"] == 2, f"반응형 {vw}×{vh}: pdf-to-image 설정 2열 그리드 · 선택한 PDF 옆 배치")
            rp.close()

        check(not console_errors, "콘솔/페이지 오류 없음: " + " | ".join(console_errors[:4]))
        browser.close()

    print(f"\n결과: {checks - len(errors)}/{checks} 통과")
    if errors:
        print("실패 항목:")
        for e in errors:
            print(" -", e)
        sys.exit(1)
    print("임시 파일:", TMP)
    print("검증 스크린샷:", VERIFY_CANDIDATE)


def read_pdf_info_bytes(data):
    r = PdfReader(io.BytesIO(data))
    out = []
    for p in r.pages:
        txt = (p.extract_text() or "").strip()
        out.append({"text": txt.split("\n")[0].strip() if txt else "", "rotation": p.rotation})
    return out


if __name__ == "__main__":
    main()
