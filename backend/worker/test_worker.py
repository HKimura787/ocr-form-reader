import json
import struct
import subprocess
import sys
from pathlib import Path

import fitz
from PIL import Image
import worker


def test_inspect_framed_protocol(tmp_path: Path):
    image = tmp_path / "sample.png"
    Image.new("RGB", (80, 40), "white").save(image)
    request = json.dumps({"id": "one", "version": 1, "op": "inspect", "path": str(image)}).encode()
    proc = subprocess.Popen([sys.executable, str(Path(__file__).with_name("worker.py"))], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    stdout, _ = proc.communicate(struct.pack(">I", len(request)) + request, timeout=10)
    size = struct.unpack(">I", stdout[:4])[0]
    response = json.loads(stdout[4:4 + size])
    assert response["ok"] is True
    assert response["result"]["pageCount"] == 1


def test_fixed_column_table_returns_variable_rows(tmp_path: Path, monkeypatch):
    image = tmp_path / "table.png"
    Image.new("RGB", (200, 100), "white").save(image)
    data = {"text": ["A", "B", "C"], "conf": ["95", "90", "80"], "block_num": [1, 1, 1], "par_num": [1, 1, 1], "line_num": [1, 2, 3], "top": [10, 40, 70], "height": [12, 12, 12]}
    monkeypatch.setattr(worker.pytesseract, "image_to_data", lambda *args, **kwargs: data)
    result = worker.table_text(image, 0, [{"key": "item", "bbox": {"x": 0, "y": 0, "w": 1, "h": 1}}], "eng")
    assert [row["item"]["text"] for row in result["rows"]] == ["A", "B", "C"]
    assert result["rows"][0]["item"]["confidence"] == 0.95


def test_health_reports_required_languages(monkeypatch):
    class Result:
        def __init__(self, stdout): self.stdout = stdout
    monkeypatch.setattr(worker.subprocess, "run", lambda args, **kwargs: Result("tesseract 5.5.2\n" if "--version" in args else "List of available languages (3):\neng\njpn\njpn_vert\n"))
    result = worker.handle({"id": "health", "version": 1, "op": "health"})
    assert result["tesseract"] == "tesseract 5.5.2"
    assert result["languages"] == ["eng", "jpn", "jpn_vert"]


def test_table_preserves_middle_blank_and_column_offsets(tmp_path: Path, monkeypatch):
    path = tmp_path / "items.png"
    Image.new("RGB", (200, 200), "white").save(path)
    columns = [
        {"key": "item", "bbox": {"x": 0, "y": 0, "w": .5, "h": 1}},
        {"key": "amount", "bbox": {"x": .5, "y": .1, "w": .5, "h": .9}},
    ]
    # The amount crop starts 20 px below the item crop.
    observations = iter([
        {"text": ["APPLE", "BANANA", "CHERRY"], "top": [30, 70, 110],
         "height": [14, 14, 14], "conf": [96, 95, 94], "line_num": [1, 2, 3],
         "block_num": [1, 1, 1], "par_num": [1, 1, 1]},
        {"text": ["100", "300"], "top": [12, 89],
         "height": [12, 12], "conf": [95, 97], "line_num": [1, 2],
         "block_num": [1, 1], "par_num": [1, 1]},
    ])
    monkeypatch.setattr(worker.pytesseract, "image_to_data", lambda *args, **kwargs: next(observations))
    result = worker.handle({"op": "table", "version": 1, "path": str(path), "columns": columns})
    assert [(row["item"]["text"], row["amount"]["text"]) for row in result["rows"]] == [
        ("APPLE", "100"), ("BANANA", ""), ("CHERRY", "300")
    ]
    assert result["rows"][1]["amount"]["confidence"] == 0
    assert result["rows"][2]["amount"]["confidence"] == .97


def test_auto_ocr_checks_only_images_inside_region(tmp_path: Path, monkeypatch):
    path = tmp_path / "mixed.pdf"
    with fitz.open() as pdf:
        page = pdf.new_page(width=400, height=100)
        page.insert_text((10, 50), "Amount:")
        page.insert_image(fitz.Rect(240, 10, 390, 90), stream=b"P6\n2 1\n255\n" + bytes(6))
        pdf.save(path)

    calls = []

    def read_image(image, **kwargs):
        calls.append(image.size)
        return {"text": ["Amount:", "12345"], "conf": [98, 98]}

    monkeypatch.setattr(worker.pytesseract, "image_to_data", read_image)
    request = {"op": "ocr", "engine": "auto", "version": 1, "path": str(path)}
    label = worker.handle({**request, "bbox": {"x": 0, "y": 0, "w": .5, "h": 1}})
    assert label["engine"] == "native" and label["text"] == "Amount:"
    assert not calls
    mixed = worker.handle(request)
    assert mixed["text"] == "Amount: 12345"
    assert mixed["engine"] == "tesseract"
    assert mixed["requiresReview"] is True
    assert calls == [(800, 200)]


def test_table_removes_rules_and_retries_only_uncertain_lines(tmp_path: Path, monkeypatch):
    from PIL import ImageDraw
    path = tmp_path / "ruled.png"
    image = Image.new("RGB", (120, 100), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, 119, 99), outline="#667a82", width=2)
    draw.line((0, 50, 119, 50), fill="#667a82")
    draw.rectangle((10, 10, 30, 20), fill="black")
    image.save(path)
    original = path.read_bytes()

    def read(image, **kwargs):
        assert image.convert("L").getpixel((0, 10)) == 255
        assert image.convert("L").getpixel((60, 50)) == 255
        if image.width == 120:
            assert image.convert("L").getpixel((20, 15)) == 0
            return {"text": ["A", "X"], "conf": [95, 32], "top": [10, 60],
                    "height": [10, 10], "block_num": [1, 1], "par_num": [1, 1], "line_num": [1, 2]}
        return {"text": ["Z", "B"], "conf": [98, 87], "top": [20, 120],
                "height": [20, 20], "block_num": [1, 1], "par_num": [1, 1], "line_num": [1, 2]}

    monkeypatch.setattr(worker.pytesseract, "image_to_data", read)
    result = worker.table_text(path, 0, [{"key": "v", "bbox": {"x": 0, "y": 0, "w": 1, "h": 1}}], "eng")
    assert [row["v"]["text"] for row in result["rows"]] == ["A", "B"]
    assert path.read_bytes() == original
