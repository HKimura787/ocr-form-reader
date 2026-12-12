"""Stateless OCR worker. Protocol: uint32-be length followed by UTF-8 JSON."""
from __future__ import annotations

import json
import os
import struct
import sys
import tempfile
import traceback
import subprocess
import math
from pathlib import Path
from typing import Any

import fitz
import pytesseract
from PIL import Image, ImageFilter, ImageOps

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


def _ocr_result(image: Image.Image, lang: str, psm: int) -> dict[str, Any]:
    data = pytesseract.image_to_data(
        image,
        lang=lang,
        output_type=pytesseract.Output.DICT,
        config=f"--oem 1 --psm {psm}",
    )
    words: list[str] = []
    confidences: list[float] = []
    for text, raw_confidence in zip(data.get("text", []), data.get("conf", [])):
        text = str(text).strip()
        if not text:
            continue
        words.append(text)
        try:
            confidence = float(raw_confidence) / 100.0
        except (TypeError, ValueError):
            confidence = 0.0
        if confidence >= 0:
            confidences.append(min(1.0, confidence))
    text = " ".join(words)
    confidence = sum(confidences) / len(confidences) if confidences else 0.0
    # Confidence alone tends to prefer a single accidental glyph. Reward useful
    # content slightly, while keeping Tesseract confidence the dominant signal.
    useful = sum(character.isalnum() for character in text)
    quality = confidence * (0.8 + 0.2 * min(1.0, useful / 4.0))
    return {"text": text, "confidence": confidence, "quality": quality}


def _handwriting_variants(image: Image.Image) -> list[tuple[str, Image.Image]]:
    gray = ImageOps.autocontrast(image.convert("L"), cutoff=1)
    shortest = min(gray.size)
    scale = max(1, min(4, math.ceil(64 / max(1, shortest))))
    if scale > 1:
        gray = gray.resize((gray.width * scale, gray.height * scale), Image.Resampling.LANCZOS)
    denoised = gray.filter(ImageFilter.MedianFilter(3))
    threshold = _otsu_threshold(denoised)
    binary = denoised.point(lambda value: 255 if value > threshold else 0, mode="1").convert("L")
    sharpened = denoised.filter(ImageFilter.UnsharpMask(radius=1.2, percent=180, threshold=3))
    return [("gray", gray), ("binary", binary), ("sharpened", sharpened)]


def handwriting_text(
    path: Path,
    page_number: int,
    bbox: dict[str, float],
    lang: str,
    psm_candidates: list[int] | None = None,
) -> dict[str, Any]:
    psms = psm_candidates or [6, 7, 11, 13]
    psms = list(dict.fromkeys(int(psm) for psm in psms))
    if not psms or len(psms) > 8 or any(psm not in {3, 4, 6, 7, 8, 11, 12, 13} for psm in psms):
        raise ValueError("invalid handwriting PSM candidates")
    candidates: list[dict[str, Any]] = []
    for preprocessing, image in _handwriting_variants(_crop(path, page_number, bbox, scale=3.0)):
        for psm in psms:
            result = _ocr_result(image, lang, psm)
            candidates.append({**result, "preprocessing": preprocessing, "psm": psm})
    best = max(candidates, key=lambda candidate: (candidate["quality"], len(candidate["text"])))
    return {
        "text": best["text"],
        "confidence": best["confidence"],
        "engine": "tesseract-handwriting",
        "preprocessing": best["preprocessing"],
        "psm": best["psm"],
        "candidates": candidates,
    }


def _otsu_threshold(image: Image.Image) -> int:
    histogram = image.convert("L").histogram()
    total = sum(histogram)
    weighted_total = sum(index * count for index, count in enumerate(histogram))
    background_weight = 0
    background_sum = 0.0
    best_variance = -1.0
    best_threshold = 127
    for threshold, count in enumerate(histogram):
        background_weight += count
        if background_weight == 0:
            continue
        foreground_weight = total - background_weight
        if foreground_weight == 0:
            break
        background_sum += threshold * count
        background_mean = background_sum / background_weight
        foreground_mean = (weighted_total - background_sum) / foreground_weight
        variance = background_weight * foreground_weight * (background_mean - foreground_mean) ** 2
        if variance > best_variance:
            best_variance = variance
            best_threshold = threshold
    # Very pale paper backgrounds can produce an overly permissive threshold.
    return min(220, max(40, best_threshold))


def _region_density(image: Image.Image, inset: float, threshold: int) -> float:
    x = min(image.width // 2 - 1, max(0, round(image.width * inset)))
    y = min(image.height // 2 - 1, max(0, round(image.height * inset)))
    region = image.crop((x, y, image.width - x, image.height - y))
    histogram = region.histogram()
    return sum(histogram[: threshold + 1]) / max(1, region.width * region.height)


def _mark_features(image: Image.Image) -> dict[str, float]:
    gray = ImageOps.autocontrast(image.convert("L"), cutoff=1)
    threshold = _otsu_threshold(gray)
    ink = _region_density(gray, 0.08, threshold)
    center_ink = _region_density(gray, 0.27, threshold)
    edges = gray.filter(ImageFilter.FIND_EDGES)
    edge_histogram = edges.crop((1, 1, max(2, edges.width - 1), max(2, edges.height - 1))).histogram()
    edge_density = sum(edge_histogram[64:]) / max(1, (edges.width - 2) * (edges.height - 2))
    return {"ink": ink, "centerInk": center_ink, "edge": edge_density}


def detect_marks(
    path: Path,
    page_number: int,
    choices: list[dict[str, Any]],
    multiple: bool = False,
    threshold: float = 0.42,
) -> dict[str, Any]:
    if not choices:
        raise ValueError("mark detection requires choices")
    if len(choices) > 100:
        raise ValueError("too many mark choices")
    features = [_mark_features(_crop(path, page_number, choice["bbox"], scale=3.0)) for choice in choices]
    raw = [0.52 * item["centerInk"] + 0.28 * item["ink"] + 0.20 * item["edge"] for item in features]
    baseline = min(raw)
    spread = max(raw) - baseline
    scores: list[float] = []
    for value, item in zip(raw, features):
        relative = (value - baseline) / max(0.025, spread)
        absolute = min(1.0, max(0.0, (0.65 * item["centerInk"] + 0.35 * item["ink"] - 0.025) / 0.16))
        scores.append(min(1.0, max(0.0, 0.55 * relative + 0.45 * absolute)))
    selected_indexes = [index for index, score in enumerate(scores) if score >= threshold]
    if not multiple and selected_indexes:
        selected_indexes = [max(selected_indexes, key=scores.__getitem__)]
    selected_values = [choices[index].get("id", index) for index in selected_indexes]
    ordered = sorted(scores, reverse=True)
    margin = ordered[0] - ordered[1] if len(ordered) > 1 else ordered[0]
    confidence = (ordered[0] * 0.7 + min(1.0, margin / 0.35) * 0.3) if selected_indexes else max(0.0, 1.0 - ordered[0])
    details = []
    for index, (choice, score, item) in enumerate(zip(choices, scores, features)):
        details.append({
            "id": choice.get("id", index),
            "index": index,
            "score": round(score, 6),
            "selected": index in selected_indexes,
            "features": {key: round(value, 6) for key, value in item.items()},
        })
    return {"scores": details, "selected": selected_values, "confidence": round(min(1.0, confidence), 6), "engine": "ink-edge"}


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
    if op == "handwriting":
        return handwriting_text(
            path,
            int(request.get("page", 0)),
            bbox,
            request.get("lang") or os.getenv("TESSERACT_LANG", "jpn+eng"),
            request.get("psmCandidates"),
        )
    if op == "marks":
        return detect_marks(
            path,
            int(request.get("page", 0)),
            request.get("choices") or [],
            bool(request.get("multiple", False)),
            float(request.get("threshold", 0.42)),
        )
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
