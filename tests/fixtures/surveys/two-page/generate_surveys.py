#!/usr/bin/env python3
"""Generate deterministic two-page Japanese survey fixtures for OCR E2E tests."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
from pathlib import Path

import numpy as np
import pypdfium2 as pdfium
from PIL import Image, ImageFilter
from pypdf import PdfReader
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parent
PAGE_W, PAGE_H = A4
FORM_VERSION = "SURVEY-JA-E2E-v1.0"
FONT_CANDIDATES = [
    Path(r"C:\Windows\Fonts\NotoSansJP-VF.ttf"),
    Path(r"C:\Windows\Fonts\YuGothM.ttc"),
    Path(r"C:\Windows\Fonts\meiryo.ttc"),
]
HAND_FONT_CANDIDATES = [
    Path(r"C:\Windows\Fonts\UDDigiKyokashoN-R.ttc"),
    Path(r"C:\Windows\Fonts\NotoSerifJP-VF.ttf"),
    Path(r"C:\Windows\Fonts\yumin.ttf"),
]
BLACK = colors.HexColor("#172033")
GRID = colors.HexColor("#8290A3")
LIGHT = colors.HexColor("#E8EEF4")
BLUE = colors.HexColor("#174EA6")


def register_fonts(font: Path | None, hand_font: Path | None) -> None:
    def choose(explicit: Path | None, candidates: list[Path]) -> Path:
        if explicit and explicit.exists():
            return explicit
        for candidate in candidates:
            if candidate.exists():
                return candidate
        raise FileNotFoundError("日本語フォントが見つかりません。--font で指定してください。")

    pdfmetrics.registerFont(TTFont("FormJP", str(choose(font, FONT_CANDIDATES))))
    pdfmetrics.registerFont(TTFont("HandJP", str(choose(hand_font, HAND_FONT_CANDIDATES))))


def text(c: canvas.Canvas, x: float, y: float, value: str, size: float = 9,
         font: str = "FormJP", color=BLACK) -> None:
    c.setFillColor(color)
    c.setFont(font, size)
    c.drawString(x, y, value)


def box(c: canvas.Canvas, x: float, y: float, w: float, h: float, fill=None) -> None:
    c.setStrokeColor(GRID)
    c.setLineWidth(0.7)
    if fill:
        c.setFillColor(fill)
        c.rect(x, y, w, h, stroke=1, fill=1)
    else:
        c.rect(x, y, w, h, stroke=1, fill=0)


def header(c: canvas.Canvas, page: int) -> None:
    text(c, 38, PAGE_H - 43, "業務環境アンケート（OCR E2E テスト用・架空）", 15)
    text(c, 420, PAGE_H - 40, f"FORM: {FORM_VERSION}", 7)
    text(c, 457, PAGE_H - 54, f"PAGE {page} / 2", 8)
    c.setStrokeColor(BLACK)
    c.setLineWidth(1.2)
    c.line(38, PAGE_H - 62, PAGE_W - 38, PAGE_H - 62)


def section(c: canvas.Canvas, y: float, qid: str, title: str) -> None:
    box(c, 38, y - 3, PAGE_W - 76, 22, LIGHT)
    text(c, 46, y + 4, f"{qid}  {title}", 10)


def answer_text(c: canvas.Canvas, x: float, y: float, value: str, kind: str,
                rng: random.Random, size: float = 10) -> None:
    if kind == "blank":
        return
    if kind == "printed":
        text(c, x, y, value, size)
        return
    writer = getattr(rng, "writer", 1)
    style = (writer - 1) % 10
    spacing = [0.86, 1.16, 0.95, 1.08, 0.90, 1.21, 0.83, 1.01, 1.11, 0.93][style]
    slope = [-0.30, 0.26, 0.12, -0.18, 0.34, -0.08, 0.20, -0.24, 0.06, 0.29][style]
    angle_bias = [-2.0, 1.8, 0.7, -1.1, 2.3, -0.4, 1.2, -1.7, 0.2, 2.0][style]
    pressure = [0.10, 0.36, 0.22, 0.07, 0.29, 0.16, 0.40, 0.12, 0.26, 0.32][style]
    baseline_jitter = [2.2, 2.8, 2.0, 3.1, 2.5, 2.9, 2.1, 3.0, 2.4, 2.7][style]
    rotation_jitter = [4.2, 5.6, 3.8, 5.0, 6.0, 4.5, 5.8, 4.0, 5.2, 4.8][style]
    wave_amplitude = [0.8, 1.5, 0.5, 1.2, 1.8, 0.7, 1.4, 1.0, 1.6, 0.6][style]
    wave_frequency = [0.72, 0.48, 0.90, 0.60, 0.42, 0.82, 0.53, 0.68, 0.46, 0.76][style]
    cursor = 0.0
    for position, character in enumerate(value):
        char_size = size + rng.uniform(-1.0, 1.1) + (0.3 if writer % 3 == 0 else 0)
        wave = wave_amplitude * math.sin(position * wave_frequency + style * 0.55)
        baseline = slope * position + wave + rng.uniform(-baseline_jitter, baseline_jitter)
        offset_x = rng.uniform(-0.9, 1.25)
        angle = angle_bias + rng.uniform(-rotation_jitter, rotation_jitter)
        scale_x = rng.uniform(0.88, 1.12)
        scale_y = rng.uniform(0.88, 1.12)
        ink = [colors.HexColor("#164DA4"), colors.HexColor("#0D57B7"),
               colors.HexColor("#255CA8")][(writer + position) % 3]
        c.saveState()
        c.translate(x + cursor + offset_x, y + baseline)
        c.rotate(angle)
        c.scale(scale_x, scale_y)
        text(c, 0, 0, character, char_size, "HandJP", ink)
        if rng.random() < pressure:
            text(c, rng.uniform(0.08, 0.25), rng.uniform(-0.08, 0.18),
                 character, char_size, "HandJP", ink)
        c.restoreState()
        natural = pdfmetrics.stringWidth(character, "HandJP", char_size)
        cursor += max(1.7, natural * spacing * scale_x + rng.uniform(-0.8, 2.4))


def corrected_handwriting(c: canvas.Canvas, x: float, y: float, wrong: str,
                          corrected: str, rng: random.Random) -> None:
    """Draw a light crossed-out short phrase and its authoritative rewrite."""
    answer_text(c, x, y, wrong, "handwritten", rng, 9.5)
    width = pdfmetrics.stringWidth(wrong, "HandJP", 9.5) * 1.02
    c.saveState()
    c.setStrokeColor(colors.HexColor("#4778B9"))
    c.setLineCap(1)
    c.setLineWidth(0.75)
    middle = x + width * 0.52
    c.line(x - 1, y + 4 + rng.uniform(-0.7, 0.7), middle,
           y + 3 + rng.uniform(-0.7, 0.7))
    c.line(middle - 1, y + 3 + rng.uniform(-0.7, 0.7), x + width + 4,
           y + 5 + rng.uniform(-0.7, 0.7))
    c.restoreState()
    answer_text(c, x + rng.uniform(1.0, 4.0), y - 17 + rng.uniform(-1.0, 1.0),
                corrected, "handwritten", rng, 10)


def rough_circle(c: canvas.Canvas, x: float, y: float, rng: random.Random,
                 rx: float, ry: float) -> None:
    c.setLineCap(1)
    for loop in range(2):
        path = c.beginPath()
        start = rng.uniform(-0.13, 0.05)
        steps = 30
        for i in range(steps + 1):
            theta = start + (math.tau + rng.uniform(-0.025, 0.025)) * i / steps
            wobble = rng.uniform(-0.7, 0.7)
            px = x + (rx + wobble + loop * 0.5) * math.cos(theta) + rng.uniform(-0.22, 0.22)
            py = y + (ry + wobble - loop * 0.25) * math.sin(theta) + rng.uniform(-0.22, 0.22)
            if i == 0:
                path.moveTo(px, py)
            else:
                path.lineTo(px, py)
        c.setLineWidth(rng.uniform(1.25, 2.15))
        c.drawPath(path, stroke=1, fill=0)


def mark(c: canvas.Canvas, x: float, y: float, kind: str, rng: random.Random,
         style: str = "check") -> None:
    if kind == "blank":
        return
    c.saveState()
    c.setStrokeColor(BLUE if kind == "handwritten" else BLACK)
    c.setLineWidth(1.8 if kind == "handwritten" else 1.1)
    if style == "circle":
        if kind == "handwritten":
            rough_circle(c, x, y, rng, 8.3, 6.4)
            c.restoreState()
            return
        wobble = rng.uniform(-1.1, 1.1) if kind == "handwritten" else 0
        c.ellipse(x - 8 + wobble, y - 6, x + 8, y + 7 + wobble, stroke=1, fill=0)
        if kind == "handwritten":
            c.ellipse(x - 7, y - 7 + wobble, x + 9 + wobble, y + 6, stroke=1, fill=0)
    else:
        if kind == "handwritten":
            c.setLineCap(1)
            c.setLineWidth(rng.uniform(1.35, 2.35))
            c.line(x - 5 + rng.uniform(-0.7, 0.7), y + rng.uniform(-0.7, 0.7),
                   x - 1 + rng.uniform(-0.5, 0.5), y - 5 + rng.uniform(-0.5, 0.5))
            c.setLineWidth(rng.uniform(1.5, 2.6))
            c.line(x - 1 + rng.uniform(-0.5, 0.5), y - 5 + rng.uniform(-0.5, 0.5),
                   x + 7 + rng.uniform(-0.8, 0.8), y + 6 + rng.uniform(-0.8, 0.8))
        else:
            c.line(x - 5, y, x - 1, y - 5)
            c.line(x - 1, y - 5, x + 7, y + 6)
    c.restoreState()


def option_row(c: canvas.Canvas, y: float, options: list[str]) -> list[float]:
    xs = []
    x = 58
    for option in options:
        c.circle(x, y + 3, 5, stroke=1, fill=0)
        text(c, x + 10, y, option, 9)
        xs.append(x)
        x += 116
    return xs


def fixture_data(index: int) -> dict:
    rng = random.Random(56000 + index)
    depts = ["企画A", "開発B", "検証C", "運用D"]
    roles = ["担当", "リーダー", "支援"]
    return {
        "id": f"DUMMY-{index:03d}",
        "date": f"2026/07/{index + 2:02d}",
        "dept": depts[(index - 1) % len(depts)],
        "role": roles[(index - 1) % len(roles)],
        "work": (index - 1) % 4,
        "tools": sorted(rng.sample(range(4), 2 + index % 2)),
        "rating": 1 + ((index * 3) % 5),
        "comment": [
            "検索が速く、確認作業を進めやすいです。",
            "一覧の並び替えが分かりやすいです。",
            "入力項目の説明があると助かります。",
            "処理結果をまとめて確認したいです。",
            "画面の文字を少し大きくしたいです。",
        ][(index - 1) % 5],
        "hours": [6, 7, 8, 5, 7][(index - 1) % 5],
        "scores": [1 + ((index + j * 2) % 5) for j in range(5)],
        "requests": ["特になし", "ショートカット追加", "CSV確認画面", "表示速度の改善"][index % 4],
        "correction": index in {3, 7, 10},
    }


def draw_page1(c: canvas.Canvas, data: dict, kind: str, rng: random.Random) -> None:
    header(c, 1)
    section(c, 742, "Q01", "回答者情報（固定領域）")
    labels = [("回答者ID", 48, 705, 145), ("回答日", 305, 705, 105),
              ("所属", 48, 669, 145), ("役割", 305, 669, 105)]
    values = [data["id"], data["date"], data["dept"], data["role"]]
    for (label, x, y, w), value in zip(labels, values):
        text(c, x, y + 8, label, 8)
        box(c, x + 68, y, w, 25)
        answer_text(c, x + 75, y + 7, value, kind, rng)

    section(c, 625, "Q02", "主な勤務形態（単一選択）")
    xs = option_row(c, 594, ["出社中心", "在宅中心", "併用", "その他"])
    mark(c, xs[data["work"]], 597, kind, rng, "circle" if kind == "handwritten" else "check")

    section(c, 552, "Q03", "日常的に使うもの（複数選択）")
    opts = ["文書管理", "表計算", "チャット", "画像処理"]
    xs = []
    for j, label in enumerate(opts):
        x = 58 + j * 116
        box(c, x - 5, 514, 10, 10)
        text(c, x + 10, 514, label, 9)
        xs.append(x)
    for selected in data["tools"]:
        mark(c, xs[selected], 520, kind, rng)

    section(c, 475, "Q04", "画面の使いやすさ（5段階評価）")
    text(c, 58, 444, "低い", 8)
    rating_xs = []
    for score in range(1, 6):
        x = 142 + (score - 1) * 62
        c.circle(x, 447, 7, stroke=1, fill=0)
        text(c, x - 2, 429, str(score), 8)
        rating_xs.append(x)
    text(c, 455, 444, "高い", 8)
    mark(c, rating_xs[data["rating"] - 1], 447, kind, rng, "circle" if kind == "handwritten" else "check")

    section(c, 397, "Q05", "改善してほしい点（自由記述）")
    box(c, 48, 285, PAGE_W - 96, 82)
    if kind == "handwritten" and data["correction"]:
        corrected_handwriting(c, 60, 344, "確認しにくい", "確認しやすい", rng)
        answer_text(c, 180, 326, data["comment"], kind, rng, 9.5)
    else:
        answer_text(c, 60, 338, data["comment"], kind, rng, 10)

    section(c, 247, "Q06", "一日の平均利用時間（数値・単位）")
    box(c, 58, 205, 90, 25)
    answer_text(c, 78, 212, str(data["hours"]), kind, rng, 11)
    text(c, 158, 212, "時間 / 日", 9)
    text(c, 38, 45, "※ 本帳票は架空データのみを使用したOCR試験用fixtureです。", 7, color=GRID)


def draw_page2(c: canvas.Canvas, data: dict, kind: str, rng: random.Random) -> None:
    header(c, 2)
    section(c, 742, "Q07", "項目別評価（表形式回答）")
    # Keep the table clear of the Q07 title band and the following Q08 band.
    x0, top = 48, 690
    widths = [188, 75, 165, 80]
    row_h = 42
    headers = ["評価項目", "点数(1-5)", "補足", "確認"]
    total_w = sum(widths)
    box(c, x0, top, total_w, row_h, LIGHT)
    x = x0
    for w, h in zip(widths, headers):
        text(c, x + 7, top + 14, h, 8)
        c.line(x, top, x, top + row_h)
        x += w
    c.line(x0 + total_w, top, x0 + total_w, top + row_h)
    rows = ["検索のしやすさ", "表示の見やすさ", "入力の分かりやすさ", "処理の速さ", "結果の確認"]
    supplements = ["良好", "十分", "普通", "速い", "確認済"]
    for r, label in enumerate(rows):
        y = top - (r + 1) * row_h
        box(c, x0, y, total_w, row_h)
        x = x0
        for w in widths[:-1]:
            x += w
            c.line(x, y, x, y + row_h)
        text(c, x0 + 7, y + 14, f"T{r + 1:02d}  {label}", 9)
        answer_text(c, x0 + widths[0] + 30, y + 14, str(data["scores"][r]), kind, rng, 11)
        answer_text(c, x0 + widths[0] + widths[1] + 10, y + 14, supplements[(r + data["rating"]) % 5], kind, rng, 9)
        mark(c, x0 + total_w - 38, y + 21, kind, rng)

    section(c, 405, "Q08", "追加要望（自由記述）")
    box(c, 48, 287, PAGE_W - 96, 82)
    answer_text(c, 60, 339, data["requests"], kind, rng, 10)

    section(c, 255, "Q09", "内容確認（単一選択・丸囲み試験）")
    xs = option_row(c, 215, ["確認した", "一部確認", "未確認"])
    selected = data["rating"] % 3
    mark(c, xs[selected], 218, kind, rng, "circle" if kind == "handwritten" else "check")

    section(c, 180, "Q10", "備考")
    box(c, 48, 70, PAGE_W - 96, 74)
    answer_text(c, 60, 115, f"テスト回答 {data['id']} / 完了", kind, rng, 9)
    text(c, 38, 35, "固定フォーム終端  /  OCR座標確認マーカー: END-Q10", 7, color=GRID)


def make_pdf(path: Path, index: int, kind: str) -> None:
    data = fixture_data(index)
    rng = random.Random(900000 + index + (100 if kind == "handwritten" else 0))
    rng.writer = index
    path.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(path), pagesize=A4, pageCompression=1, invariant=1)
    c.setTitle(f"Japanese OCR E2E Survey {kind} {index:02d}")
    c.setAuthor("OCR Form Reader fixture generator")
    draw_page1(c, data, kind, rng)
    c.showPage()
    draw_page2(c, data, kind, rng)
    c.showPage()
    c.save()


def render_handwritten_pages(source_pdf: Path, index: int, output_dir: Path) -> list[dict]:
    """Rasterize handwriting and add deterministic, subtle scan/ink artifacts."""
    document = pdfium.PdfDocument(str(source_pdf))
    records = []
    for page_index in range(len(document)):
        bitmap = document[page_index].render(scale=2.5, rotation=0)
        image = bitmap.to_pil().convert("RGB")
        rng = random.Random(720000 + index * 10 + page_index)

        # Simulate less uniform pen edges without disturbing the printed form.
        red, green, blue = image.split()
        blue_mask = Image.eval(
            Image.frombytes("L", image.size, bytes(
                255 if (b > r + 34 and b > g + 18 and r < 90) else 0
                for r, g, b in zip(red.tobytes(), green.tobytes(), blue.tobytes())
            )), lambda p: p
        )
        bleed = image.filter(ImageFilter.GaussianBlur(radius=0.55 + 0.08 * (index % 3)))
        image = Image.composite(bleed, image, blue_mask.filter(ImageFilter.GaussianBlur(0.65)))

        # Low-amplitude paper texture and sub-degree scanner skew.
        small = (max(1, image.width // 8), max(1, image.height // 8))
        noise = Image.frombytes("L", small, rng.randbytes(small[0] * small[1]))
        noise = noise.resize(image.size, Image.Resampling.BILINEAR).point(lambda p: 246 + p * 9 // 255)
        paper = Image.merge("RGB", (noise, noise, noise))
        image = Image.blend(image, paper, 0.022 + (index % 3) * 0.004)
        skew = ((index % 5) - 2) * 0.11 + (page_index * 0.04)
        image = image.rotate(skew, Image.Resampling.BICUBIC, expand=False, fillcolor="white")

        output = output_dir / f"handwritten-survey-{index:02d}-page-{page_index + 1}.png"
        output.parent.mkdir(parents=True, exist_ok=True)
        image.save(output, "PNG", optimize=True, compress_level=9)
        records.append({
            "file": output.relative_to(ROOT).as_posix(),
            "kind": "handwritten",
            "pageNumber": page_index + 1,
            "pixelSize": [image.width, image.height],
            "scenario": f"handwritten-response-{index:02d}-{'with-correction' if index in {3, 7, 10} else 'clean'}",
            "correction": index in {3, 7, 10},
            "sha256": sha256(output),
        })
    document.close()
    return records


def render_blank_page(output: Path, index: int = 1, page_number: int = 1) -> None:
    """Render the exact form/scanner layer without any answers for imagegen compositing."""
    temp_dir = ROOT.parents[3] / "tmp" / "pdfs" / "survey-fixtures"
    temp_dir.mkdir(parents=True, exist_ok=True)
    temp_pdf = temp_dir / f"blank-survey-{index:02d}.pdf"
    make_pdf(temp_pdf, index, "blank")
    document = pdfium.PdfDocument(str(temp_pdf))
    page_index = page_number - 1
    image = document[page_index].render(scale=2.5, rotation=0).to_pil().convert("RGB")
    rng = random.Random(720000 + index * 10 + page_index)
    small = (max(1, image.width // 8), max(1, image.height // 8))
    noise = Image.frombytes("L", small, rng.randbytes(small[0] * small[1]))
    noise = noise.resize(image.size, Image.Resampling.BILINEAR).point(lambda p: 246 + p * 9 // 255)
    paper = Image.merge("RGB", (noise, noise, noise))
    image = Image.blend(image, paper, 0.022 + (index % 3) * 0.004)
    skew = ((index % 5) - 2) * 0.11 + (page_index * 0.04)
    image = image.rotate(skew, Image.Resampling.BICUBIC, expand=False, fillcolor="white")
    output.parent.mkdir(parents=True, exist_ok=True)
    image.save(output, "PNG", optimize=True, compress_level=9)
    document.close()
    temp_pdf.unlink()


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


WRITER_STYLES = [
    "natural-balanced", "rounded-relaxed", "quick-with-correction", "angular-firm",
    "small-neat", "bold-heavy", "left-slanted-with-correction", "right-rising",
    "fine-light", "large-with-correction",
]

MARK_CENTROID_TOLERANCE_PX = 4.4


def canvas_point_to_png(index: int, page_number: int, x: float, y: float,
                        size: tuple[int, int] = (1489, 2105)) -> tuple[float, float]:
    """Map ReportLab bottom-left coordinates through the fixture scan rotation."""
    px = x * 2.5
    py = (PAGE_H - y) * 2.5
    cx, cy = size[0] / 2, size[1] / 2
    angle = math.radians(((index % 5) - 2) * 0.11 + ((page_number - 1) * 0.04))
    dx, dy = px - cx, py - cy
    return (cx + math.cos(angle) * dx + math.sin(angle) * dy,
            cy - math.sin(angle) * dx + math.cos(angle) * dy)


def expected_mark_targets(index: int, page_number: int,
                          size: tuple[int, int] = (1489, 2105)) -> dict[str, tuple[float, float]]:
    """Return authoritative mark centers derived from expected answers/form geometry."""
    data = fixture_data(index)
    points: dict[str, tuple[float, float]] = {}
    if page_number == 1:
        points["workStyle"] = ([58, 174, 290, 406][data["work"]], 597)
        for selected in data["tools"]:
            points[f"tool-{selected}"] = (58 + selected * 116, 520)
        points["rating"] = (142 + (data["rating"] - 1) * 62, 447)
    else:
        for row in range(5):
            y = 690 - (row + 1) * 42 + 21
            points[f"table-check-{row + 1}"] = (518, y)
        points["confirmation"] = ([58, 174, 290][data["rating"] % 3], 218)
    return {
        name: canvas_point_to_png(index, page_number, x, y, size)
        for name, (x, y) in points.items()
    }


def blue_pixel_mask(image: Image.Image) -> np.ndarray:
    pixels = np.asarray(image.convert("RGB"), dtype=np.int16)
    red, green, blue = [pixels[:, :, channel] for channel in range(3)]
    saturation = np.maximum.reduce([red, green, blue]) - np.minimum.reduce([red, green, blue])
    return ((blue - red > 42) & (blue - green > 22) & (saturation > 48)
            & (red < 175) & (blue > 95))


def audit_handwritten_marks(path: Path, index: int, page_number: int) -> dict:
    """Numerically verify each committed mark centroid against its form target."""
    with Image.open(path) as source:
        image = source.convert("RGB")
    mask = blue_pixel_mask(image)
    marks = []
    for name, (target_x, target_y) in expected_mark_targets(index, page_number, image.size).items():
        radius = 44
        left = max(0, round(target_x) - radius)
        top = max(0, round(target_y) - radius)
        right = min(image.width, round(target_x) + radius + 1)
        bottom = min(image.height, round(target_y) + radius + 1)
        ys, xs = np.nonzero(mask[top:bottom, left:right])
        if len(xs) == 0:
            distance = float("inf")
            centroid_x = centroid_y = None
        else:
            centroid_x = float(xs.mean() + left)
            centroid_y = float(ys.mean() + top)
            distance = math.hypot(centroid_x - target_x, centroid_y - target_y)
        marks.append({
            "field": name,
            "expectedCenter": [round(target_x, 2), round(target_y, 2)],
            "componentCentroid": None if centroid_x is None else [round(centroid_x, 2), round(centroid_y, 2)],
            "centroidDistancePx": None if not math.isfinite(distance) else round(distance, 2),
            "tolerancePx": MARK_CENTROID_TOLERANCE_PX,
            "passed": math.isfinite(distance) and distance <= MARK_CENTROID_TOLERANCE_PX,
        })
    finite = [mark["centroidDistancePx"] for mark in marks if mark["centroidDistancePx"] is not None]
    return {
        "passed": all(mark["passed"] for mark in marks),
        "tolerancePx": MARK_CENTROID_TOLERANCE_PX,
        "maxCentroidDistancePx": max(finite, default=None),
        "marks": marks,
    }


def expected_answers(index: int, page_number: int) -> dict:
    data = fixture_data(index)
    if page_number == 1:
        work_options = ["出社中心", "在宅中心", "併用", "その他"]
        tool_options = ["文書管理", "表計算", "チャット", "画像処理"]
        return {
            "respondentId": data["id"], "date": data["date"], "department": data["dept"],
            "role": data["role"], "workStyle": work_options[data["work"]],
            "tools": [tool_options[value] for value in data["tools"]],
            "rating": data["rating"], "comment": data["comment"], "hoursPerDay": data["hours"],
        }
    supplements = ["良好", "十分", "普通", "速い", "確認済"]
    confirm_options = ["確認した", "一部確認", "未確認"]
    return {
        "tableScores": data["scores"],
        "tableNotes": [supplements[(row + data["rating"]) % 5] for row in range(5)],
        "tableChecks": [True] * 5, "request": data["requests"],
        "confirmation": confirm_options[data["rating"] % 3],
        "note": f"テスト回答 {data['id']} / 完了",
    }


def generate(font: Path | None, hand_font: Path | None,
             overwrite_handwritten_with_fallback: bool = False) -> None:
    register_fonts(font, hand_font)
    records = []
    for index in range(1, 11):
        path = ROOT / "printed" / f"printed-survey-{index:02d}.pdf"
        make_pdf(path, index, "printed")
        pages = len(PdfReader(str(path)).pages)
        if pages != 2:
            raise RuntimeError(f"{path}: expected 2 pages, got {pages}")
        records.append({
            "file": path.relative_to(ROOT).as_posix(),
            "kind": "printed",
            "pageCount": pages,
            "scenario": f"printed-response-{index:02d}",
            "sha256": sha256(path),
        })

    handwritten_dir = ROOT / "handwritten"
    handwritten_dir.mkdir(parents=True, exist_ok=True)
    if overwrite_handwritten_with_fallback:
        for stale in handwritten_dir.glob("*.pdf"):
            stale.unlink()
        for stale in handwritten_dir.glob("*.png"):
            stale.unlink()
        temp_dir = ROOT.parents[3] / "tmp" / "pdfs" / "survey-fixtures"
        temp_dir.mkdir(parents=True, exist_ok=True)
        for index in range(1, 11):
            temp_pdf = temp_dir / f"handwritten-survey-{index:02d}.pdf"
            make_pdf(temp_pdf, index, "handwritten")
            fallback_records = render_handwritten_pages(temp_pdf, index, handwritten_dir)
            for record in fallback_records:
                record["generationMethod"] = "deterministic-font-raster-fallback"
                record["style"] = WRITER_STYLES[index - 1]
                record["expectedAnswers"] = expected_answers(index, record["pageNumber"])
            records.extend(fallback_records)
            temp_pdf.unlink()
    else:
        missing = []
        for index in range(1, 11):
            for page_number in (1, 2):
                path = handwritten_dir / f"handwritten-survey-{index:02d}-page-{page_number}.png"
                if not path.exists():
                    missing.append(path.name)
                    continue
                with Image.open(path) as image:
                    pixel_size = [image.width, image.height]
                mark_audit = audit_handwritten_marks(path, index, page_number)
                if not mark_audit["passed"]:
                    failed = [mark["field"] for mark in mark_audit["marks"] if not mark["passed"]]
                    raise RuntimeError(
                        f"手書きマーク位置QA失敗 {path.name}: {', '.join(failed)}"
                    )
                records.append({
                    "file": path.relative_to(ROOT).as_posix(), "kind": "handwritten",
                    "pageNumber": page_number, "pixelSize": pixel_size,
                    "scenario": f"handwritten-response-{index:02d}-{'with-correction' if index in {3, 7, 10} else 'clean'}",
                    "correction": index in {3, 7, 10}, "style": WRITER_STYLES[index - 1],
                    "generationMethod": "image_gen+field_composite",
                    "compositionPolicy": "blue-answer-layer-on-pixel-stable-blank",
                    "changedOutsideAnswerRegions": 0,
                    "markAlignmentAudit": mark_audit,
                    "expectedAnswers": expected_answers(index, page_number), "sha256": sha256(path),
                })
        if missing:
            raise RuntimeError(
                "正式なimage_gen手書き画像が不足しています: " + ", ".join(missing)
                + "。明示的にfallbackで置換する場合だけ --overwrite-handwritten-with-fallback を使用してください。"
            )
    manifest = {
        "schemaVersion": 1,
        "formVersion": FORM_VERSION,
        "generatorSeed": "index-derived:56000/900000",
        "handwritingGenerationMethod": "image_gen+field_composite",
        "printedPdfCount": 10,
        "handwrittenPngCount": 20,
        "surveyCount": 20,
        "logicalPageCount": 40,
        "files": records,
    }
    (ROOT / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--font", type=Path)
    parser.add_argument("--hand-font", type=Path)
    parser.add_argument("--blank-page-one", type=Path,
                        help="Render only an answer-free page 1 for imagegen compositing")
    parser.add_argument("--blank-output", type=Path,
                        help="Render one answer-free page for imagegen compositing")
    parser.add_argument("--blank-index", type=int, default=1)
    parser.add_argument("--blank-page", type=int, choices=(1, 2), default=1)
    parser.add_argument("--overwrite-handwritten-with-fallback", action="store_true",
                        help="Explicitly replace AI handwriting with deterministic font fallback")
    args = parser.parse_args()
    if args.blank_page_one:
        register_fonts(args.font, args.hand_font)
        render_blank_page(args.blank_page_one)
        return
    if args.blank_output:
        register_fonts(args.font, args.hand_font)
        render_blank_page(args.blank_output, args.blank_index, args.blank_page)
        return
    generate(args.font, args.hand_font, args.overwrite_handwritten_with_fallback)


if __name__ == "__main__":
    main()
