"""Stateless OCR worker. Protocol: uint32-be length followed by UTF-8 JSON."""
from __future__ import annotations

import json
import os
import struct
import sys
import tempfile
import traceback
import subprocess
from pathlib import Path
from typing import Any

import fitz
import pytesseract
from PIL import Image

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
            return {"pageCount": pdf.page_count, "kind": "pdf"}
    with Image.open(path) as image:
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
        return {"text": text, "confidence": 0.99 if text else 0.0, "engine": "native"}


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


def table_text(path: Path, page_number: int, columns: list[dict[str, Any]], lang: str) -> dict[str, Any]:
    values: dict[str, list[str]] = {}
    confidences: dict[str, list[float]] = {}
    for column in columns:
        image = _crop(path, page_number, column["bbox"])
        data = pytesseract.image_to_data(image, lang=lang, output_type=pytesseract.Output.DICT, config="--psm 6")
        lines: dict[tuple[int, int, int], list[str]] = {}
        scores: dict[tuple[int, int, int], list[float]] = {}
        for index, word in enumerate(data["text"]):
            word = str(word).strip()
            if not word:
                continue
            line = (int(data["block_num"][index]), int(data["par_num"][index]), int(data["line_num"][index]))
            lines.setdefault(line, []).append(word)
            try:
                confidence = float(data["conf"][index]) / 100
            except (TypeError, ValueError):
                confidence = 0.0
            scores.setdefault(line, []).append(max(0.0, confidence))
        ordered = sorted(lines)
        values[column["key"]] = [" ".join(lines[line]) for line in ordered]
        confidences[column["key"]] = [sum(scores[line]) / len(scores[line]) for line in ordered]
    row_count = max((len(items) for items in values.values()), default=0)
    return {"columns": [column["key"] for column in columns], "rows": [{key: {"text": items[index] if index < len(items) else "", "confidence": confidences[key][index] if index < len(confidences[key]) else 0.0} for key, items in values.items()} for index in range(row_count)], "engine": "tesseract"}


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
        local = native_text(path, int(request.get("page", 0)), bbox)
        if request.get("engine", "auto") == "auto" and local["text"]:
            return local
        return tesseract_text(path, int(request.get("page", 0)), bbox, request.get("lang") or os.getenv("TESSERACT_LANG", "jpn+eng"))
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
