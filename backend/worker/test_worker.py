import json
import struct
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw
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
    data = {"text": ["A", "B", "C"], "conf": ["95", "90", "80"], "block_num": [1, 1, 1], "par_num": [1, 1, 1], "line_num": [1, 2, 3]}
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


def test_marks_selects_checked_choice(tmp_path: Path):
    image = Image.new("RGB", (300, 100), "white")
    draw = ImageDraw.Draw(image)
    boxes = []
    for index in range(3):
        left = 35 + index * 100
        draw.rectangle((left, 30, left + 30, 60), outline="black", width=2)
        boxes.append({"id": f"choice-{index}", "bbox": {"x": (left - 5) / 300, "y": 0.25, "w": 40 / 300, "h": 0.4}})
    draw.line((138, 46, 146, 56), fill="black", width=4)
    draw.line((146, 56, 160, 34), fill="black", width=4)
    path = tmp_path / "marks.png"
    image.save(path)

    result = worker.detect_marks(path, 0, boxes)

    assert result["selected"] == ["choice-1"]
    assert result["scores"][1]["score"] > result["scores"][0]["score"]
    assert result["confidence"] > 0.5


def test_marks_supports_multiple_selection(tmp_path: Path):
    image = Image.new("RGB", (240, 80), "white")
    draw = ImageDraw.Draw(image)
    choices = []
    for index in range(3):
        left = 25 + index * 75
        draw.ellipse((left, 25, left + 24, 49), outline="black", width=2)
        choices.append({"id": index, "bbox": {"x": (left - 5) / 240, "y": 0.25, "w": 34 / 240, "h": 0.425}})
    for left in (25, 175):
        draw.line((left + 5, 37, left + 11, 44), fill="black", width=3)
        draw.line((left + 11, 44, left + 20, 30), fill="black", width=3)
    path = tmp_path / "multi.png"
    image.save(path)

    result = worker.detect_marks(path, 0, choices, multiple=True)

    assert result["selected"] == [0, 2]


def test_handwriting_tries_variants_and_psms(tmp_path: Path, monkeypatch):
    path = tmp_path / "handwriting.png"
    Image.new("RGB", (120, 40), "white").save(path)
    calls = []

    def fake_ocr(_image, **kwargs):
        calls.append(kwargs["config"])
        if "--psm 7" in kwargs["config"] and len(calls) > 2:
            return {"text": ["Tokyo"], "conf": ["93"]}
        return {"text": ["x"], "conf": ["45"]}

    monkeypatch.setattr(worker.pytesseract, "image_to_data", fake_ocr)
    result = worker.handwriting_text(path, 0, {"x": 0, "y": 0, "w": 1, "h": 1}, "eng", [6, 7])

    assert len(calls) == 6
    assert result["text"] == "Tokyo"
    assert result["psm"] == 7
    assert result["engine"] == "tesseract-handwriting"
    assert len(result["candidates"]) == 6


def test_handle_routes_marks(tmp_path: Path):
    path = tmp_path / "blank.png"
    Image.new("RGB", (40, 40), "white").save(path)
    result = worker.handle({
        "version": 1,
        "op": "marks",
        "path": str(path),
        "choices": [{"id": "only", "bbox": {"x": 0, "y": 0, "w": 1, "h": 1}}],
    })
    assert result["selected"] == []
