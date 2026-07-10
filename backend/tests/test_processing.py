from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

from app.database import Base, engine
from app.main import app
from app import models
from app.processing import extract_gemini_text, extract_genai_text, gemini_response_text, response_text


@pytest.fixture(autouse=True)
def reset_db(tmp_path, monkeypatch):
    monkeypatch.setenv("STORAGE_DIR", str(tmp_path / "storage"))
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    yield
    Base.metadata.drop_all(bind=engine)


def create_pdf(path: Path, pages: int = 2) -> None:
    pdf = canvas.Canvas(str(path), pagesize=letter)
    for page in range(pages):
        pdf.setFont("Helvetica", 18)
        pdf.drawString(100, 700, f"Name: Respondent {page + 1}")
        pdf.drawString(100, 650, f"Age: {30 + page}")
        pdf.showPage()
    pdf.save()


def create_image(path: Path) -> None:
    image = Image.new("RGB", (640, 360), "white")
    draw = ImageDraw.Draw(image)
    draw.text((60, 80), "Name: Image Respondent", fill="black")
    image.save(path)


def test_full_mvp_flow(tmp_path):
    client = TestClient(app)
    pdf_path = tmp_path / "sample.pdf"
    create_pdf(pdf_path, pages=2)

    project = client.post("/projects", json={"name": "Survey", "description": ""}).json()
    project_id = project["id"]

    with pdf_path.open("rb") as file:
        template = client.post(
            f"/projects/{project_id}/template/reference",
            files={"file": ("sample.pdf", file, "application/pdf")},
        ).json()
    assert template["reference_pages"] == 2

    template = client.put(
        f"/projects/{project_id}/template",
        json={"name": "Survey template", "pages_per_response": 2},
    ).json()

    region_payload = {
        "page_offset": 0,
        "key": "name",
        "label": "氏名",
        "bbox_norm": {"x": 0.12, "y": 0.08, "w": 0.55, "h": 0.08},
        "field_type": "text",
        "ocr_engine": "auto",
        "validation_rule": "",
    }
    region = client.post(f"/templates/{template['id']}/regions", json=region_payload)
    assert region.status_code == 200

    with pdf_path.open("rb") as file:
        document = client.post(
            f"/projects/{project_id}/documents",
            files={"file": ("sample.pdf", file, "application/pdf")},
        ).json()
    assert document["total_pages"] == 2

    result = client.post(f"/documents/{document['id']}/process").json()
    assert result["status"] == "processed"
    assert result["responses_created"] == 1

    responses = client.get(f"/documents/{document['id']}/responses").json()
    assert len(responses) == 1
    field = responses[0]["fields"][0]
    assert "Respondent" in field["value"]

    patched = client.patch(f"/fields/{field['id']}", json={"value": field["value"], "status": "confirmed"})
    assert patched.status_code == 200

    exported = client.get(f"/projects/{project_id}/export?format=csv")
    assert exported.status_code == 200
    assert "Respondent" in exported.text

    exported_xlsx = client.get(f"/projects/{project_id}/export?format=xlsx")
    assert exported_xlsx.status_code == 200
    assert exported_xlsx.content.startswith(b"PK")


def test_remainder_pages_are_blocked(tmp_path):
    client = TestClient(app)
    pdf_path = tmp_path / "odd.pdf"
    create_pdf(pdf_path, pages=3)

    project = client.post("/projects", json={"name": "Odd", "description": ""}).json()
    project_id = project["id"]
    template = client.get(f"/projects/{project_id}/template").json()
    client.put(f"/projects/{project_id}/template", json={"name": template["name"], "pages_per_response": 2})

    with pdf_path.open("rb") as file:
        document = client.post(
            f"/projects/{project_id}/documents",
            files={"file": ("odd.pdf", file, "application/pdf")},
        ).json()

    result = client.post(f"/documents/{document['id']}/process").json()
    assert result["status"] == "blocked"
    assert "割り切れません" in result["warning"]


def test_png_and_jpg_uploads_are_supported(tmp_path):
    client = TestClient(app)
    png_path = tmp_path / "document.png"
    jpg_path = tmp_path / "reference.jpg"
    create_image(png_path)
    create_image(jpg_path)

    project = client.post("/projects", json={"name": "Images", "description": ""}).json()
    project_id = project["id"]

    with jpg_path.open("rb") as file:
        template_response = client.post(
            f"/projects/{project_id}/template/reference",
            files={"file": ("reference.jpg", file, "image/jpeg")},
        )
    assert template_response.status_code == 200
    template = template_response.json()
    assert template["reference_pages"] == 1

    preview = client.get(f"/templates/{template['id']}/reference/pages/0/image")
    assert preview.status_code == 200
    assert preview.content.startswith(b"\x89PNG")

    with png_path.open("rb") as file:
        document_response = client.post(
            f"/projects/{project_id}/documents",
            files={"file": ("document.png", file, "image/png")},
        )
    assert document_response.status_code == 200
    document = document_response.json()
    assert document["total_pages"] == 1

    page = client.get(f"/documents/{document['id']}/pages/0/image")
    assert page.status_code == 200
    assert page.content.startswith(b"\x89PNG")


def test_genai_ocr_reports_missing_api_key(tmp_path, monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    image_path = tmp_path / "field.png"
    create_image(image_path)
    document = models.Document(stored_path=str(image_path))
    region = models.Region(
        key="comment",
        label="感想",
        x=0,
        y=0,
        w=1,
        h=1,
        field_type="text",
        ocr_engine="genai",
    )

    value, confidence, engine = extract_genai_text(document, 0, region)

    assert engine == "genai"
    assert confidence == 0.0
    assert "OPENAI_API_KEY" in value


def test_gemini_ocr_reports_missing_api_key(tmp_path, monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    image_path = tmp_path / "field.png"
    create_image(image_path)
    document = models.Document(stored_path=str(image_path))
    region = models.Region(
        key="comment",
        label="感想",
        x=0,
        y=0,
        w=1,
        h=1,
        field_type="text",
        ocr_engine="gemini",
    )

    value, confidence, engine = extract_gemini_text(document, 0, region)

    assert engine == "gemini"
    assert confidence == 0.0
    assert "GEMINI_API_KEY" in value


def test_response_text_extracts_responses_output_text():
    payload = {
        "output": [
            {
                "content": [
                    {"type": "output_text", "text": "ありがとうございました"},
                ]
            }
        ]
    }

    assert response_text(payload) == "ありがとうございました"


def test_gemini_response_text_extracts_candidate_parts():
    payload = {
        "candidates": [
            {
                "content": {
                    "parts": [
                        {"text": "大変助かりました"},
                    ]
                }
            }
        ]
    }

    assert gemini_response_text(payload) == "大変助かりました"
