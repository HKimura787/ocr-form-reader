import csv
import base64
import io
import json
import os
import re
import urllib.error
import urllib.request
from pathlib import Path

import fitz
import pytesseract
from openpyxl import Workbook
from PIL import Image
from sqlalchemy.orm import Session

from app import models
from app.storage import page_cache_path


AUTO_THRESHOLD = 0.9
OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses"
GEMINI_GENERATE_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
TESSERACT_LANG = os.getenv("TESSERACT_LANG", "jpn+eng")


def ensure_page_templates(db: Session, template: models.Template) -> None:
    existing = {page.page_offset: page for page in template.page_templates}
    for offset in range(template.pages_per_response):
        if offset not in existing:
            db.add(models.PageTemplate(template=template, page_offset=offset))
    for page in list(template.page_templates):
        if page.page_offset >= template.pages_per_response:
            db.delete(page)
    db.flush()


def bbox_to_rect(page: fitz.Page, region: models.Region) -> fitz.Rect:
    rect = page.rect
    x0 = rect.x0 + rect.width * region.x
    y0 = rect.y0 + rect.height * region.y
    x1 = x0 + rect.width * region.w
    y1 = y0 + rect.height * region.h
    return fitz.Rect(x0, y0, x1, y1)


def validate_value(value: str, region: models.Region) -> bool:
    text = value.strip()
    if region.validation_rule:
        try:
            if not re.fullmatch(region.validation_rule, text):
                return False
        except re.error:
            return False
    if region.field_type == "number" and text:
        try:
            float(text.replace(",", ""))
        except ValueError:
            return False
    if region.field_type == "boolean" and text:
        return text.lower() in {"true", "false", "yes", "no", "1", "0", "checked", "unchecked"}
    return bool(text) or region.field_type != "text"


def extract_native_text(document: models.Document, page_number: int, region: models.Region) -> tuple[str, float, str]:
    path = Path(document.stored_path)
    if path.suffix.lower() != ".pdf":
        return "", 0.0, "native"
    with fitz.open(path) as pdf:
        page = pdf.load_page(page_number)
        text = page.get_textbox(bbox_to_rect(page, region)).strip()
    if text:
        return " ".join(text.split()), 0.98, "native"
    return "", 0.25, "native"


def extract_tesseract_text(document: models.Document, page_number: int, region: models.Region) -> tuple[str, float, str]:
    try:
        image = render_region_image(document, page_number, region, scale=3)
        text = pytesseract.image_to_string(image, lang=TESSERACT_LANG, config="--psm 6").strip()
    except Exception:
        return "", 0.0, "tesseract"
    if text:
        return " ".join(text.split()), 0.72, "tesseract"
    return "", 0.15, "tesseract"


def render_region_image(document: models.Document, page_number: int, region: models.Region, scale: int = 3) -> Image.Image:
    path = Path(document.stored_path)
    if path.suffix.lower() == ".pdf":
        with fitz.open(path) as pdf:
            page = pdf.load_page(page_number)
            pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=bbox_to_rect(page, region), alpha=False)
            return Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
    with Image.open(path) as source:
        width, height = source.size
        crop_box = (
            int(width * region.x),
            int(height * region.y),
            int(width * (region.x + region.w)),
            int(height * (region.y + region.h)),
        )
        return source.convert("RGB").crop(crop_box)


def image_to_png_base64(image: Image.Image) -> str:
    output = io.BytesIO()
    image.save(output, format="PNG")
    return base64.b64encode(output.getvalue()).decode("ascii")


def image_to_data_url(image: Image.Image) -> str:
    return f"data:image/png;base64,{image_to_png_base64(image)}"


def ocr_prompt(region: models.Region) -> str:
    return (
        "You are an OCR engine for Japanese survey forms. "
        "Read only the answer inside the highlighted/cropped field. "
        "Return the exact written or selected answer as plain text. "
        "Do not explain. If the field is blank, return an empty string.\n"
        f"Field label: {region.label}\n"
        f"Field key: {region.key}\n"
        f"Field type: {region.field_type}"
    )


def response_text(payload: dict) -> str:
    if isinstance(payload.get("output_text"), str):
        return payload["output_text"]
    values: list[str] = []
    for item in payload.get("output", []):
        for content in item.get("content", []):
            if content.get("type") == "output_text" and isinstance(content.get("text"), str):
                values.append(content["text"])
    return "\n".join(values)


def gemini_response_text(payload: dict) -> str:
    values: list[str] = []
    for candidate in payload.get("candidates", []):
        content = candidate.get("content", {})
        for part in content.get("parts", []):
            if isinstance(part.get("text"), str):
                values.append(part["text"])
    return "\n".join(values)


def extract_genai_text(document: models.Document, page_number: int, region: models.Region) -> tuple[str, float, str]:
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        return "OPENAI_API_KEY が未設定です。生成AI OCRを使うには環境変数を設定してください。", 0.0, "genai"

    try:
        image = render_region_image(document, page_number, region, scale=3)
        body = {
            "model": os.getenv("OPENAI_MODEL", "gpt-4.1-mini"),
            "input": [
                {
                    "role": "user",
                    "content": [
                        {"type": "input_text", "text": ocr_prompt(region)},
                        {"type": "input_image", "image_url": image_to_data_url(image), "detail": "high"},
                    ],
                }
            ],
            "max_output_tokens": 300,
        }
        request = urllib.request.Request(
            OPENAI_RESPONSES_URL,
            data=json.dumps(body).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=45) as response:
            payload = json.loads(response.read().decode("utf-8"))
        text = response_text(payload).strip()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        return f"生成AI OCR API エラー: {exc.code} {detail[:180]}", 0.0, "genai"
    except Exception as exc:
        return f"生成AI OCR エラー: {exc}", 0.0, "genai"
    if text:
        return " ".join(text.split()), 0.86, "genai"
    return "", 0.2, "genai"


def extract_gemini_text(document: models.Document, page_number: int, region: models.Region) -> tuple[str, float, str]:
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        return "GEMINI_API_KEY が未設定です。Gemini OCRを使うには環境変数を設定してください。", 0.0, "gemini"

    try:
        image = render_region_image(document, page_number, region, scale=3)
        model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
        body = {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": ocr_prompt(region)},
                        {"inline_data": {"mime_type": "image/png", "data": image_to_png_base64(image)}},
                    ],
                }
            ],
            "generationConfig": {
                "temperature": 0,
                "maxOutputTokens": 300,
            },
        }
        request = urllib.request.Request(
            GEMINI_GENERATE_URL.format(model=model),
            data=json.dumps(body).encode("utf-8"),
            headers={
                "x-goog-api-key": api_key,
                "Content-Type": "application/json",
            },
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=45) as response:
            payload = json.loads(response.read().decode("utf-8"))
        text = gemini_response_text(payload).strip()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        return f"Gemini OCR API エラー: {exc.code} {detail[:180]}", 0.0, "gemini"
    except Exception as exc:
        return f"Gemini OCR エラー: {exc}", 0.0, "gemini"
    if text:
        return " ".join(text.split()), 0.86, "gemini"
    return "", 0.2, "gemini"


def read_region(document: models.Document, page_number: int, region: models.Region) -> tuple[str, float, str]:
    if region.ocr_engine in {"auto", "native"}:
        value, confidence, engine = extract_native_text(document, page_number, region)
        if value or region.ocr_engine == "native":
            return value, confidence, engine
    if region.ocr_engine in {"auto", "tesseract"}:
        return extract_tesseract_text(document, page_number, region)
    if region.ocr_engine in {"genai", "openai"}:
        return extract_genai_text(document, page_number, region)
    if region.ocr_engine == "gemini":
        return extract_gemini_text(document, page_number, region)
    return "", 0.0, region.ocr_engine


def render_page_image(document: models.Document, page_number: int) -> Path:
    cache = page_cache_path(document.id, page_number)
    if cache.exists():
        return cache

    path = Path(document.stored_path)
    if path.suffix.lower() == ".pdf":
        with fitz.open(path) as pdf:
            page = pdf.load_page(page_number)
            pix = page.get_pixmap(matrix=fitz.Matrix(2, 2), alpha=False)
            pix.save(cache)
    else:
        with Image.open(path) as image:
            image.convert("RGB").save(cache)
    return cache


def process_document(db: Session, document: models.Document) -> tuple[str, int]:
    template = document.project.template
    ensure_page_templates(db, template)
    n = template.pages_per_response

    document.responses.clear()
    db.flush()

    if document.total_pages % n != 0:
        document.status = "blocked"
        document.warning = f"総ページ数 {document.total_pages} は pages_per_response={n} で割り切れません。"
        db.commit()
        return document.warning, 0

    responses_created = 0
    page_template_by_offset = {page.page_offset: page for page in template.page_templates}
    for response_index, start_page in enumerate(range(0, document.total_pages, n)):
        response = models.Response(
            document=document,
            index=response_index,
            start_page=start_page,
            page_count=n,
            status="review",
        )
        db.add(response)
        db.flush()
        responses_created += 1

        for offset in range(n):
            physical_page = start_page + offset
            render_page_image(document, physical_page)
            page_template = page_template_by_offset.get(offset)
            if not page_template:
                continue
            for region in page_template.regions:
                value, confidence, engine = read_region(document, physical_page, region)
                valid = validate_value(value, region)
                status = "auto" if confidence >= AUTO_THRESHOLD and valid else "review"
                db.add(
                    models.FieldValue(
                        response=response,
                        region=region,
                        page_number=physical_page,
                        raw_value=value,
                        value=value,
                        confidence=confidence,
                        engine=engine,
                        status=status,
                    )
                )
    document.status = "processed"
    document.warning = ""
    db.commit()
    return "", responses_created


def export_project_csv(project: models.Project) -> str:
    rows: list[dict[str, str]] = []
    keys: list[str] = []
    for page_template in project.template.page_templates:
        for region in page_template.regions:
            if region.key not in keys:
                keys.append(region.key)

    for document in project.documents:
        for response in document.responses:
            row = {
                "document": document.filename,
                "response_index": str(response.index + 1),
                "page_range": f"{response.start_page + 1}-{response.start_page + response.page_count}",
            }
            for key in keys:
                row[key] = ""
            for field in response.field_values:
                row[field.region.key] = field.value
            rows.append(row)

    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=["document", "response_index", "page_range", *keys])
    writer.writeheader()
    writer.writerows(rows)
    return output.getvalue()


def export_project_xlsx(project: models.Project) -> bytes:
    keys: list[str] = []
    for page_template in project.template.page_templates:
        for region in page_template.regions:
            if region.key not in keys:
                keys.append(region.key)

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "responses"
    headers = ["document", "response_index", "page_range", *keys]
    sheet.append(headers)
    for document in project.documents:
        for response in document.responses:
            values = {key: "" for key in keys}
            for field in response.field_values:
                values[field.region.key] = field.value
            sheet.append([
                document.filename,
                response.index + 1,
                f"{response.start_page + 1}-{response.start_page + response.page_count}",
                *[values[key] for key in keys],
            ])

    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()
