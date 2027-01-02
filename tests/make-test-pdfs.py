#!/usr/bin/env python3
"""PDF 툴 브라우저 검사용 픽스처 생성.

  · sample-a.pdf (3페이지) · sample-b.pdf (2페이지) · sample-c.pdf (1페이지)
  · rotate-sample.pdf (1페이지는 이미 90° 회전된 2페이지 문서)
  · encrypted.pdf (비밀번호 'secret'으로 암호화된 RC4 128비트 2페이지 문서)
  · encrypted-aes256.pdf (비밀번호 'secret'·AES-256) · encrypted-aes128.pdf (비밀번호 'secret'·AES-128) · locked-owner-only.pdf (열기 비밀번호 없이 권한 제한만)
  · heavy.pdf (노이즈 사진 3페이지 · 약 2MB, PDF 압축 테스트용)
  · broken.pdf (PDF 서명만 있고 내용이 깨진 파일) · note.txt
  · photo-a.jpg · photo-b.png · photo-c.webp · transparent.webp · exif-rotated.jpg
  · stamp.png (견적서 도장 테스트용 240×240 투명 PNG)

필요: reportlab, pypdf, Pillow(webp)
"""
import pathlib

from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfReader, PdfWriter
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

OUT = pathlib.Path(__file__).resolve().parent / "fixtures"
OUT.mkdir(parents=True, exist_ok=True)

COLORS = {
    "A": (0.87, 0.94, 0.99),
    "B": (0.99, 0.95, 0.87),
    "C": (0.90, 0.98, 0.93),
}


def make_pdf(path, letter, pages):
    c = canvas.Canvas(str(path), pagesize=A4)
    w, h = A4
    for i in range(1, pages + 1):
        c.setFillColorRGB(*COLORS[letter])
        c.rect(0, 0, w, h, stroke=0, fill=1)
        c.setFillColorRGB(0.06, 0.15, 0.27)
        c.setFont("Helvetica-Bold", 96)
        c.drawString(w * 0.12, h * 0.62, f"{letter}-{i}")
        c.setFont("Helvetica", 22)
        c.drawString(w * 0.12, h * 0.54, f"modudot pdf-tool test page {i} of {pages}")
        c.showPage()
    c.save()


def make_rotated_source(path):
    tmp = OUT / "_rot-tmp.pdf"
    make_pdf(tmp, "A", 2)
    reader = PdfReader(str(tmp))
    writer = PdfWriter()
    for i, page in enumerate(reader.pages):
        writer.add_page(page)
        if i == 0:
            writer.pages[0].rotate(90)  # 첫 페이지는 이미 90° 회전된 상태
    with open(path, "wb") as f:
        writer.write(f)
    tmp.unlink()


def make_encrypted(path):
    tmp = OUT / "_enc-tmp.pdf"
    make_pdf(tmp, "B", 2)
    reader = PdfReader(str(tmp))
    writer = PdfWriter()
    for page in reader.pages:
        writer.add_page(page)
    writer.encrypt(user_password="secret", owner_password="owner-secret")
    with open(path, "wb") as f:
        writer.write(f)
    tmp.unlink()


def make_encrypted_aes256(path):
    tmp = OUT / "_enc256-tmp.pdf"
    make_pdf(tmp, "A", 2)
    reader = PdfReader(str(tmp))
    writer = PdfWriter()
    for page in reader.pages:
        writer.add_page(page)
    writer.encrypt(user_password="secret", owner_password="owner-secret", algorithm="AES-256")
    with open(path, "wb") as f:
        writer.write(f)
    tmp.unlink()


def make_encrypted_aes128(path):
    tmp = OUT / "_enc128-tmp.pdf"
    make_pdf(tmp, "C", 2)
    reader = PdfReader(str(tmp))
    writer = PdfWriter()
    for page in reader.pages:
        writer.add_page(page)
    writer.encrypt(user_password="secret", owner_password="owner-secret", algorithm="AES-128")
    with open(path, "wb") as f:
        writer.write(f)
    tmp.unlink()


def make_locked_owner_only(path):
    # 열 때 비밀번호는 없지만 소유자 비밀번호(권한 제한)만 걸린 PDF
    tmp = OUT / "_encowner-tmp.pdf"
    make_pdf(tmp, "B", 2)
    reader = PdfReader(str(tmp))
    writer = PdfWriter()
    for page in reader.pages:
        writer.add_page(page)
    writer.encrypt(user_password="", owner_password="owner-secret")
    with open(path, "wb") as f:
        writer.write(f)
    tmp.unlink()


def make_heavy_pdf():
    # PDF 압축 검사용: 색이 있는 큰 사진 3페이지(수 MB) — 압축하면 확실히 작아지고 색도 남아야 함
    W, H = 2200, 1650
    base = Image.linear_gradient("L")
    hgrad = base.rotate(90).resize((W, H))     # 좌→우 그라데이션
    vgrad = base.resize((W, H))                # 위→아래 그라데이션
    bgrad = base.rotate(-90).resize((W, H))    # 우→좌 그라데이션
    r = Image.blend(hgrad, Image.effect_noise((W, H), 46), 0.3)
    g = Image.blend(vgrad, Image.effect_noise((W, H), 46), 0.3)
    b = Image.blend(bgrad, Image.effect_noise((W, H), 46), 0.3)
    im = Image.merge("RGB", (r, g, b))
    im.save(OUT / "photo-heavy.jpg", "JPEG", quality=88)
    c = canvas.Canvas(str(OUT / "heavy.pdf"), pagesize=A4)
    w, h = A4
    for i in range(1, 4):
        c.drawImage(ImageReader(str(OUT / "photo-heavy.jpg")), 0, 0, width=w, height=h * 0.82)
        c.setFont("Helvetica-Bold", 20)
        c.drawString(30, 30, f"heavy compress test page {i} of 3")
        c.showPage()
    c.save()


def make_images():
    # photo-a.jpg: 1200x900 불투명 JPEG (왼쪽 빨강 / 오른쪽 파랑)
    img = Image.new("RGB", (1200, 900), (255, 255, 255))
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, 599, 899], fill=(220, 40, 40))
    d.rectangle([600, 0, 1199, 899], fill=(40, 80, 220))
    d.rectangle([300, 150, 900, 750], fill=(40, 180, 90))
    img.save(OUT / "photo-a.jpg", "JPEG", quality=92)

    # photo-b.png: 800x600 RGBA 투명 배경 + 초록 원
    png = Image.new("RGBA", (800, 600), (0, 0, 0, 0))
    dp = ImageDraw.Draw(png)
    dp.ellipse([100, 100, 700, 500], fill=(20, 160, 90, 255))
    png.save(OUT / "photo-b.png", "PNG")

    # photo-c.webp: 1600x1200 불투명 WebP
    webp = Image.new("RGB", (1600, 1200), (245, 245, 250))
    dw = ImageDraw.Draw(webp)
    dw.rectangle([0, 0, 1599, 599], fill=(30, 110, 190))
    dw.rectangle([0, 600, 1599, 1199], fill=(250, 200, 60))
    webp.save(OUT / "photo-c.webp", "WEBP", quality=90)

    # transparent.webp: 300x200 투명 배경 WebP
    tw = Image.new("RGBA", (300, 200), (0, 0, 0, 0))
    dt = ImageDraw.Draw(tw)
    dt.rectangle([50, 50, 250, 150], fill=(200, 40, 180, 255))
    tw.save(OUT / "transparent.webp", "WEBP", lossless=True)

    # exif-rotated.jpg: 저장은 1200x800 가로, EXIF Orientation=6 → 표시는 800x1200 세로
    ex = Image.new("RGB", (1200, 800), (255, 255, 255))
    de = ImageDraw.Draw(ex)
    de.rectangle([0, 0, 1199, 399], fill=(230, 60, 60))   # 저장 상단 = 회전 후 오른쪽
    de.rectangle([0, 400, 1199, 799], fill=(40, 70, 210))  # 저장 하단 = 회전 후 왼쪽
    exif = Image.Exif()
    exif[0x0112] = 6  # Orientation: Rotate 90 CW
    ex.save(OUT / "exif-rotated.jpg", "JPEG", quality=90, exif=exif)


def make_stamp():
    # stamp.png: 240x240 투명 PNG, 빨간 원형 도장 + 한글 문구
    size = 240
    st = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ds = ImageDraw.Draw(st)
    red = (200, 40, 40, 235)
    ds.ellipse([10, 10, size - 10, size - 10], outline=red, width=9)
    ds.ellipse([26, 26, size - 26, size - 26], outline=red, width=2)
    font_path = "/usr/share/fonts/pickle-hwp/NotoSansCJKkr-Regular.ttf"
    try:
        f1 = ImageFont.truetype(font_path, 44)
        f2 = ImageFont.truetype(font_path, 24)
    except OSError:
        f1 = ImageFont.load_default()
        f2 = ImageFont.load_default()
    ds.text((size / 2, 100), "모두테크", font=f1, fill=red, anchor="mm")
    ds.text((size / 2, 156), "대표이사 인", font=f2, fill=red, anchor="mm")
    st.save(OUT / "stamp.png", "PNG")


def main():
    make_pdf(OUT / "sample-a.pdf", "A", 3)
    make_pdf(OUT / "sample-b.pdf", "B", 2)
    make_pdf(OUT / "sample-c.pdf", "C", 1)
    make_rotated_source(OUT / "rotate-sample.pdf")
    make_encrypted(OUT / "encrypted.pdf")
    make_encrypted_aes256(OUT / "encrypted-aes256.pdf")
    make_encrypted_aes128(OUT / "encrypted-aes128.pdf")
    make_locked_owner_only(OUT / "locked-owner-only.pdf")
    make_heavy_pdf()
    (OUT / "broken.pdf").write_bytes(b"%PDF-1.4\nthis is not really a valid pdf body\n%%EOF\n")
    (OUT / "note.txt").write_text("not a pdf\n", encoding="utf-8")
    make_images()
    make_stamp()

    # 자가 점검
    r = PdfReader(str(OUT / "sample-a.pdf"))
    assert len(r.pages) == 3, len(r.pages)
    assert PdfReader(str(OUT / "sample-b.pdf")).pages[0].extract_text().startswith("B-1")
    assert PdfReader(str(OUT / "encrypted.pdf")).is_encrypted
    rr = PdfReader(str(OUT / "rotate-sample.pdf"))
    assert rr.pages[0].rotation == 90 and rr.pages[1].rotation == 0, (rr.pages[0].rotation, rr.pages[1].rotation)
    for name in ["photo-a.jpg", "photo-b.png", "photo-c.webp", "transparent.webp", "exif-rotated.jpg", "stamp.png"]:
        assert (OUT / name).stat().st_size > 40, name
    print("픽스처 생성 완료:", sorted(p.name for p in OUT.iterdir()))


if __name__ == "__main__":
    main()
