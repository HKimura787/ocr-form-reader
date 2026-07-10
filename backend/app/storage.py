import os
import shutil
from pathlib import Path
from uuid import uuid4

import fitz
from fastapi import UploadFile
from PIL import Image


STORAGE_DIR = Path(os.getenv("STORAGE_DIR", "./storage"))
SUPPORTED_UPLOAD_SUFFIXES = {".pdf", ".png", ".jpg", ".jpeg"}


def ensure_storage() -> None:
    STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    (STORAGE_DIR / "uploads").mkdir(exist_ok=True)
    (STORAGE_DIR / "pages").mkdir(exist_ok=True)


def save_upload(file: UploadFile, prefix: str) -> Path:
    ensure_storage()
    suffix = Path(file.filename or "upload.bin").suffix.lower()
    if suffix not in SUPPORTED_UPLOAD_SUFFIXES:
        raise ValueError("PDF, PNG, JPG のみアップロードできます。")
    name = f"{prefix}-{uuid4().hex}{suffix}"
    destination = STORAGE_DIR / "uploads" / name
    with destination.open("wb") as out:
        shutil.copyfileobj(file.file, out)
    return destination


def count_pages(path: str | Path) -> int:
    suffix = Path(path).suffix.lower()
    try:
        if suffix == ".pdf":
            with fitz.open(path) as doc:
                return doc.page_count
        if suffix in {".png", ".jpg", ".jpeg"}:
            with Image.open(path) as image:
                image.verify()
            return 1
    except Exception as exc:
        raise ValueError("ファイルを読み取れませんでした。PDF, PNG, JPG を指定してください。") from exc
    else:
        raise ValueError("PDF, PNG, JPG のみ対応しています。")


def page_cache_path(document_id: int, page_number: int) -> Path:
    ensure_storage()
    return STORAGE_DIR / "pages" / f"document-{document_id}-page-{page_number}.png"
