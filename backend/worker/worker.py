"""Stateless OCR worker. Protocol: uint32-be length followed by UTF-8 JSON."""
from __future__ import annotations

import json
import os
import struct
import sys
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import fitz
import pytesseract
from PIL import Image, ImageDraw

PROTOCOL_VERSION = 1
SUPPORTED = {".pdf", ".png", ".jpg", ".jpeg"}
if os.environ.get("TESSERACT_CMD"):
    pytesseract.pytesseract.tesseract_cmd = os.environ["TESSERACT_CMD"]


def _safe_path(raw: str) -> Path:
    path = Path(raw).resolve(strict=True)
    if path.suffix.lower() not in SUPPORTED:
        raise ValueError(f"unsupported file type: {path.suffix}")
    return path


def inspect(path: Path) -> dict[str, Any]:
    if path.suffix.lower() == ".pdf":
        with fitz.open(path) as pdf:
            if pdf.needs_pass:
                raise ValueError("パスワード付きPDFは読み取れません。ロックを解除して追加してください。")
            return {"pageCount": pdf.page_count, "kind": "pdf"}
    with Image.open(path) as image:
        image.load()
        return {"pageCount": 1, "kind": "image", "width": image.width, "height": image.height}


def _crop(path: Path, page_number: int, bbox: dict[str, float], scale: float = 2.0) -> Image.Image:
    if path.suffix.lower() == ".pdf":
        with fitz.open(path) as pdf:
            if page_number < 0 or page_number >= pdf.page_count:
                raise ValueError("page out of range")
            page = pdf.load_page(page_number)
            rect = page.rect
            clip = fitz.Rect(rect.x0 + bbox["x"] * rect.width, rect.y0 + bbox["y"] * rect.height, rect.x0 + (bbox["x"] + bbox["w"]) * rect.width, rect.y0 + (bbox["y"] + bbox["h"]) * rect.height)
            pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=clip, alpha=False)
            return Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    image = Image.open(path).convert("RGB")
    left, top = int(bbox["x"] * image.width), int(bbox["y"] * image.height)
    right, bottom = int((bbox["x"] + bbox["w"]) * image.width), int((bbox["y"] + bbox["h"]) * image.height)
    return image.crop((left, top, right, bottom))


def native_text(path: Path, page_number: int, bbox: dict[str, float]) -> dict[str, Any]:
    if path.suffix.lower() != ".pdf":
        return {"text": "", "confidence": 0.0, "engine": "native"}
    with fitz.open(path) as pdf:
        page = pdf.load_page(page_number)
        rect = page.rect
        clip = fitz.Rect(rect.x0 + bbox["x"] * rect.width, rect.y0 + bbox["y"] * rect.height, rect.x0 + (bbox["x"] + bbox["w"]) * rect.width, rect.y0 + (bbox["y"] + bbox["h"]) * rect.height)
        text = " ".join(page.get_text("text", clip=clip).split())
        result = {"text": text, "confidence": 0.99 if text else 0.0, "engine": "native"}
        if text and any(clip.intersects(info["bbox"]) for info in page.get_image_info()):
            result["requiresReview"] = True
        return result


def tesseract_text(path: Path, page_number: int, bbox: dict[str, float], lang: str) -> dict[str, Any]:
    image = _crop(path, page_number, bbox)
    data = pytesseract.image_to_data(image, lang=lang, output_type=pytesseract.Output.DICT, config="--psm 3")
    words, confidence = [], []
    for text, raw in zip(data["text"], data["conf"]):
        text = str(text).strip()
        try:
            score = float(raw)
        except (TypeError, ValueError):
            score = -1
        if text:
            words.append(text)
        if score >= 0:
            confidence.append(score / 100)
    return {"text": " ".join(words), "confidence": sum(confidence) / len(confidence) if confidence else 0.0, "engine": "tesseract"}


def render(path: Path, page_number: int, destination: str, scale: float) -> dict[str, Any]:
    target = Path(destination).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    if path.suffix.lower() == ".pdf":
        with fitz.open(path) as pdf:
            pix = pdf.load_page(page_number).get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
            pix.save(target)
    else:
        Image.open(path).convert("RGB").save(target, "PNG")
    return {"path": str(target)}


def save_crop(path: Path, page_number: int, bbox: dict[str, float], destination: str) -> dict[str, Any]:
    target = Path(destination).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    image = _crop(path, page_number, bbox)
    image.save(target, "PNG")
    return {"path": str(target), "width": image.width, "height": image.height}


@dataclass
class _ColumnLine:
    key: str
    top: float
    bottom: float
    text: str
    confidence: float


def _without_rules(image: Image.Image) -> Image.Image:
    gray = image.convert("L")
    ink = gray.point(lambda value: 255 if value < 185 else 0)
    # BOX averages describe the fraction of ink across each full row/column.
    # Only remove near-continuous dark rules on this temporary crop.
    draw = ImageDraw.Draw(gray)
    for y, coverage in enumerate(ink.resize((1, image.height), Image.Resampling.BOX).tobytes()):
        if coverage > 200:
            draw.line((0, y, image.width, y), fill=255)
    for x, coverage in enumerate(ink.resize((image.width, 1), Image.Resampling.BOX).tobytes()):
        if coverage > 200:
            draw.line((x, 0, x, image.height), fill=255)
    return gray


def _read_lines(image: Image.Image, column: dict[str, Any], lang: str) -> list[_ColumnLine]:
    bbox = column["bbox"]
    data = pytesseract.image_to_data(image, lang=lang, output_type=pytesseract.Output.DICT, config="--psm 6")
    groups: dict[tuple[int, int, int], list[int]] = {}
    for index, word in enumerate(data["text"]):
        if str(word).strip():
            line = (data["block_num"][index], data["par_num"][index], data["line_num"][index])
            groups.setdefault(line, []).append(index)

    lines = []
    for indices in groups.values():
        scores = []
        for index in indices:
            try:
                scores.append(max(0.0, float(data["conf"][index]) / 100))
            except (TypeError, ValueError):
                scores.append(0.0)
        # Tesseract reports crop-local pixels. Compare columns in page coordinates.
        top = min(data["top"][i] for i in indices)
        bottom = max(data["top"][i] + data["height"][i] for i in indices)
        lines.append(_ColumnLine(
            column["key"],
            bbox["y"] + bbox["h"] * top / image.height,
            bbox["y"] + bbox["h"] * bottom / image.height,
            " ".join(str(data["text"][i]).strip() for i in indices),
            sum(scores) / len(scores),
        ))
    return lines


def _column_lines(path: Path, page_number: int, column: dict[str, Any], lang: str) -> list[_ColumnLine]:
    image = _without_rules(_crop(path, page_number, column["bbox"]))
    lines = _read_lines(image, column, lang)
    # A second scale can help with small print. Keep the original row geometry
    # and conservative score when the two readings disagree.
    uncertain = [line for line in lines if line.confidence < .5]
    if uncertain and image.width * image.height <= 2_000_000:
        enlarged = image.resize((2 * image.width, 2 * image.height), Image.Resampling.BICUBIC)
        alternatives = _read_lines(enlarged, column, lang)
        for line in uncertain:
            matches = [other for other in alternatives
                       if line.top <= (other.top + other.bottom) / 2 <= line.bottom
                       and other.top <= (line.top + line.bottom) / 2 <= other.bottom]
            if len(matches) == 1 and matches[0].confidence > line.confidence:
                line.text = matches[0].text
    return lines


def table_text(path: Path, page_number: int, columns: list[dict[str, Any]], lang: str) -> dict[str, Any]:
    keys = [column["key"] for column in columns]
    lines = [line for column in columns for line in _column_lines(path, page_number, column, lang)]
    rows: list[dict[str, Any]] = []
    anchor = None
    for line in sorted(lines, key=lambda item: (item.top + item.bottom) / 2):
        # Group only overlapping lines. A second line in one column must not
        # replace a previous value or advance subsequent columns by one row.
        if (anchor is None or line.key in rows[-1]
                or min(line.bottom, anchor.bottom) - max(line.top, anchor.top)
                < min(line.bottom - line.top, anchor.bottom - anchor.top) / 2):
            rows.append({})
            anchor = line
        rows[-1][line.key] = {"text": line.text, "confidence": line.confidence}
    for row in rows:
        for key in keys:
            row.setdefault(key, {"text": "", "confidence": 0.0})
    return {"columns": keys, "rows": rows, "engine": "tesseract"}


def handle(request: dict[str, Any]) -> dict[str, Any]:
    if request.get("version") != PROTOCOL_VERSION:
        raise ValueError("unsupported protocol version")
    if request.get("op") == "health":
        command = pytesseract.pytesseract.tesseract_cmd
        version = subprocess.run([command, "--version"], check=True, capture_output=True, text=True, timeout=15).stdout.splitlines()[0]
        langs_output = subprocess.run([command, "--list-langs"], check=True, capture_output=True, text=True, timeout=15).stdout.splitlines()
        langs = [line.strip() for line in langs_output if line.strip() and not line.startswith("List of")]
        missing = sorted({"eng", "jpn", "jpn_vert"} - set(langs))
        if missing:
            raise RuntimeError(f"missing required Tesseract languages: {', '.join(missing)}")
        return {"tesseract": version, "languages": langs, "tessdataPrefix": os.environ.get("TESSDATA_PREFIX", "")}
    op, path = request.get("op"), _safe_path(request["path"])
    if op == "inspect":
        return inspect(path)
    if op == "render":
        return render(path, int(request.get("page", 0)), request["destination"], float(request.get("scale", 2)))
    bbox = request.get("bbox") or {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0}
    if op == "native":
        return native_text(path, int(request.get("page", 0)), bbox)
    if op == "crop":
        return save_crop(path, int(request.get("page", 0)), bbox, request["destination"])
    if op == "ocr":
        page = int(request.get("page", 0))
        lang = request.get("lang") or os.getenv("TESSERACT_LANG", "jpn+eng")
        if request.get("engine", "auto") == "auto":
            local = native_text(path, page, bbox)
            if local.get("requiresReview"):
                # A high word score cannot establish that the image was fully read.
                return {**tesseract_text(path, page, bbox, lang), "requiresReview": True}
            if local["text"]:
                return local
        return tesseract_text(path, page, bbox, lang)
    if op == "table":
        columns = request.get("columns") or []
        if not columns:
            raise ValueError("table requires fixed columns")
        return table_text(path, int(request.get("page", 0)), columns, request.get("lang") or os.getenv("TESSERACT_LANG", "jpn+eng"))
    raise ValueError(f"unknown operation: {op}")


def read_message() -> dict[str, Any] | None:
    header = sys.stdin.buffer.read(4)
    if not header:
        return None
    if len(header) != 4:
        raise EOFError("truncated header")
    size = struct.unpack(">I", header)[0]
    if size <= 0 or size > 16 * 1024 * 1024:
        raise ValueError("invalid message size")
    payload = sys.stdin.buffer.read(size)
    if len(payload) != size:
        raise EOFError("truncated payload")
    return json.loads(payload)


def write_message(payload: dict[str, Any]) -> None:
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(struct.pack(">I", len(body)) + body)
    sys.stdout.buffer.flush()


def main() -> None:
    # Without TMPDIR, macOS uses /tmp. Leptonica may refuse to read files
    # via that symlink, so let pytesseract create them at its real path.
    if sys.platform == "darwin":
        tempfile.tempdir = str(Path(tempfile.gettempdir()).resolve())
    while True:
        try:
            request = read_message()
            if request is None:
                return
            result = handle(request)
            write_message({"id": request.get("id"), "ok": True, "version": PROTOCOL_VERSION, "result": result})
        except Exception as exc:  # never leak environment or file contents
            write_message({"id": locals().get("request", {}).get("id"), "ok": False, "version": PROTOCOL_VERSION, "error": {"type": type(exc).__name__, "message": str(exc)}})


if __name__ == "__main__":
    main()
