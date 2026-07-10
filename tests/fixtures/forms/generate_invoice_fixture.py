"""Generate a deterministic, fictional OCR fixture derived from a public JCG invoice example."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "jcg-invoice-e2e-filled.png"
FONT = Path(r"C:\Windows\Fonts\meiryo.ttc")

def font(size: int, bold: bool = False):
    candidate = Path(r"C:\Windows\Fonts\meiryob.ttc") if bold else FONT
    return ImageFont.truetype(str(candidate), size)

image = Image.new("RGB", (1600, 2100), "white")
draw = ImageDraw.Draw(image)
ink = "#132832"; teal = "#176b6d"; grey = "#5e7078"
draw.rectangle((80, 70, 1520, 2030), outline="#8b9aa0", width=3)
draw.text((120, 110), "請 求 書", font=font(72, True), fill=ink)
draw.text((1120, 125), "テスト用加工版", font=font(28, True), fill=teal)
draw.line((120, 220, 1480, 220), fill=teal, width=6)
meta = [("請求書番号", "INV-2026-0711"), ("請求日", "2026年7月11日"), ("請求者", "架空商事株式会社"), ("件名", "OCR検証用備品")]
y = 275
for label, value in meta:
    draw.rectangle((120, y, 500, y + 80), fill="#eef4f4", outline="#8fa3aa", width=2)
    draw.rectangle((500, y, 1480, y + 80), outline="#8fa3aa", width=2)
    draw.text((145, y + 18), label, font=font(30, True), fill=ink)
    draw.text((530, y + 18), value, font=font(32), fill=ink)
    y += 80
y += 70
columns = [(120, 760, "品名"), (760, 960, "数量"), (960, 1200, "単価"), (1200, 1480, "金額")]
for left, right, label in columns:
    draw.rectangle((left, y, right, y + 90), fill="#dcebec", outline="#667a82", width=2)
    draw.text((left + 18, y + 22), label, font=font(30, True), fill=ink)
rows = [("耐水ノート", "2", "300", "600"), ("油性ペン", "3", "150", "450"), ("書類ケース", "1", "500", "500")]
y += 90
for row in rows:
    for (left, right, _), value in zip(columns, row):
        draw.rectangle((left, y, right, y + 95), outline="#667a82", width=2)
        draw.text((left + 18, y + 25), value, font=font(30), fill=ink)
    y += 95
draw.rectangle((960, y + 30, 1200, y + 120), fill="#eef4f4", outline="#667a82", width=2)
draw.rectangle((1200, y + 30, 1480, y + 120), outline="#667a82", width=2)
draw.text((990, y + 55), "合計金額", font=font(30, True), fill=ink)
draw.text((1235, y + 52), "1,550 円", font=font(36, True), fill=teal)
draw.text((120, 1830), "備考: 本帳票の名称・会社名・金額はすべてE2Eテスト用の架空データです。", font=font(25), fill=grey)
draw.text((120, 1885), "出典: 海上保安庁『様式6 請求書 記載例』をもとにOCR Form Readerプロジェクトが加工", font=font(22), fill=grey)
image.save(OUT, optimize=True)
print(OUT)
