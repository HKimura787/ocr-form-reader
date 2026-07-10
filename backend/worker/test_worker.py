import json
import struct
import subprocess
import sys
from pathlib import Path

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
