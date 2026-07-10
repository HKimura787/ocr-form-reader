from pathlib import Path

import fitz
from fastapi import Depends, FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app import models
from app.database import get_db, init_db
from app.processing import ensure_page_templates, export_project_csv, export_project_xlsx, process_document, render_page_image
from app.schemas import (
    DocumentOut,
    FieldUpdate,
    ProcessResult,
    ProjectCreate,
    ProjectOut,
    ProjectUpdate,
    RegionCreate,
    RegionOut,
    RegionUpdate,
    TemplateOut,
    TemplateUpdate,
)
from app.serializers import region_to_out, response_to_out, template_to_out
from app.storage import count_pages, save_upload
from app.storage import STORAGE_DIR


app = FastAPI(title="OCR Form Reader", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup() -> None:
    Path("./data").mkdir(exist_ok=True)
    init_db()


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


def get_project_or_404(db: Session, project_id: int) -> models.Project:
    project = db.scalar(
        select(models.Project)
        .where(models.Project.id == project_id)
        .options(
            selectinload(models.Project.template)
            .selectinload(models.Template.page_templates)
            .selectinload(models.PageTemplate.regions),
            selectinload(models.Project.documents)
            .selectinload(models.Document.responses)
            .selectinload(models.Response.field_values)
            .selectinload(models.FieldValue.region),
        )
    )
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@app.get("/projects", response_model=list[ProjectOut])
def list_projects(db: Session = Depends(get_db)) -> list[models.Project]:
    return list(db.scalars(select(models.Project).order_by(models.Project.created_at.desc())))


@app.post("/projects", response_model=ProjectOut)
def create_project(payload: ProjectCreate, db: Session = Depends(get_db)) -> models.Project:
    project = models.Project(name=payload.name, description=payload.description)
    template = models.Template(project=project, name=f"{payload.name} template", pages_per_response=1)
    db.add(project)
    db.add(template)
    db.flush()
    db.add(models.PageTemplate(template=template, page_offset=0))
    db.commit()
    db.refresh(project)
    return project


@app.get("/projects/{project_id}", response_model=ProjectOut)
def get_project(project_id: int, db: Session = Depends(get_db)) -> models.Project:
    return get_project_or_404(db, project_id)


@app.put("/projects/{project_id}", response_model=ProjectOut)
def update_project(project_id: int, payload: ProjectUpdate, db: Session = Depends(get_db)) -> models.Project:
    project = get_project_or_404(db, project_id)
    project.name = payload.name
    project.description = payload.description
    db.commit()
    db.refresh(project)
    return project


@app.delete("/projects/{project_id}", status_code=204)
def delete_project(project_id: int, db: Session = Depends(get_db)) -> None:
    project = get_project_or_404(db, project_id)
    db.delete(project)
    db.commit()


@app.get("/projects/{project_id}/template", response_model=TemplateOut)
def get_template(project_id: int, db: Session = Depends(get_db)) -> TemplateOut:
    project = get_project_or_404(db, project_id)
    return template_to_out(project.template)


@app.put("/projects/{project_id}/template", response_model=TemplateOut)
def update_template(project_id: int, payload: TemplateUpdate, db: Session = Depends(get_db)) -> TemplateOut:
    project = get_project_or_404(db, project_id)
    template = project.template
    if payload.name is not None:
        template.name = payload.name
    template.pages_per_response = payload.pages_per_response
    ensure_page_templates(db, template)
    db.commit()
    db.refresh(template)
    return template_to_out(project.template)


@app.post("/projects/{project_id}/template/reference", response_model=TemplateOut)
def upload_reference(project_id: int, file: UploadFile = File(...), db: Session = Depends(get_db)) -> TemplateOut:
    project = get_project_or_404(db, project_id)
    try:
        path = save_upload(file, f"project-{project_id}-reference")
        reference_pages = count_pages(path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    project.template.reference_file = str(path)
    project.template.reference_pages = reference_pages
    db.commit()
    return template_to_out(project.template)


@app.get("/templates/{template_id}/reference/pages/{page_number}/image")
def reference_page_image(template_id: int, page_number: int, db: Session = Depends(get_db)) -> FileResponse:
    template = db.get(models.Template, template_id)
    if not template or not template.reference_file:
        raise HTTPException(status_code=404, detail="Reference file not found")
    if page_number < 0 or page_number >= template.reference_pages:
        raise HTTPException(status_code=404, detail="Page not found")

    cache_dir = STORAGE_DIR / "pages"
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache = cache_dir / f"template-{template_id}-reference-page-{page_number}.png"
    if not cache.exists():
        path = Path(template.reference_file)
        if path.suffix.lower() == ".pdf":
            with fitz.open(path) as pdf:
                page = pdf.load_page(page_number)
                pix = page.get_pixmap(matrix=fitz.Matrix(2, 2), alpha=False)
                pix.save(cache)
        else:
            from PIL import Image

            with Image.open(path) as image:
                image.convert("RGB").save(cache)
    return FileResponse(cache, media_type="image/png")


def find_page_template(template: models.Template, page_offset: int) -> models.PageTemplate:
    for page_template in template.page_templates:
        if page_template.page_offset == page_offset:
            return page_template
    raise HTTPException(status_code=404, detail="Page offset does not exist")


@app.post("/templates/{template_id}/regions", response_model=RegionOut)
def create_region(template_id: int, payload: RegionCreate, db: Session = Depends(get_db)) -> RegionOut:
    template = db.scalar(
        select(models.Template)
        .where(models.Template.id == template_id)
        .options(selectinload(models.Template.page_templates).selectinload(models.PageTemplate.regions))
    )
    if not template:
        raise HTTPException(status_code=404, detail="Template not found")
    page_template = find_page_template(template, payload.page_offset)
    region = models.Region(
        page_template=page_template,
        key=payload.key,
        label=payload.label,
        x=payload.bbox_norm.x,
        y=payload.bbox_norm.y,
        w=payload.bbox_norm.w,
        h=payload.bbox_norm.h,
        field_type=payload.field_type,
        ocr_engine=payload.ocr_engine,
        validation_rule=payload.validation_rule,
    )
    db.add(region)
    db.commit()
    db.refresh(region)
    return region_to_out(region)


@app.put("/templates/{template_id}/regions/{region_id}", response_model=RegionOut)
def update_region(template_id: int, region_id: int, payload: RegionUpdate, db: Session = Depends(get_db)) -> RegionOut:
    region = db.scalar(
        select(models.Region)
        .join(models.PageTemplate)
        .where(models.Region.id == region_id, models.PageTemplate.template_id == template_id)
        .options(selectinload(models.Region.page_template))
    )
    if not region:
        raise HTTPException(status_code=404, detail="Region not found")
    region.key = payload.key
    region.label = payload.label
    region.x = payload.bbox_norm.x
    region.y = payload.bbox_norm.y
    region.w = payload.bbox_norm.w
    region.h = payload.bbox_norm.h
    region.field_type = payload.field_type
    region.ocr_engine = payload.ocr_engine
    region.validation_rule = payload.validation_rule
    db.commit()
    db.refresh(region)
    return region_to_out(region)


@app.delete("/templates/{template_id}/regions/{region_id}", status_code=204)
def delete_region(template_id: int, region_id: int, db: Session = Depends(get_db)) -> None:
    region = db.scalar(
        select(models.Region)
        .join(models.PageTemplate)
        .where(models.Region.id == region_id, models.PageTemplate.template_id == template_id)
    )
    if not region:
        raise HTTPException(status_code=404, detail="Region not found")
    db.delete(region)
    db.commit()


@app.post("/projects/{project_id}/documents", response_model=DocumentOut)
def upload_document(project_id: int, file: UploadFile = File(...), db: Session = Depends(get_db)) -> models.Document:
    project = get_project_or_404(db, project_id)
    try:
        path = save_upload(file, f"project-{project.id}-document")
        total_pages = count_pages(path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    document = models.Document(
        project=project,
        filename=file.filename or "document",
        stored_path=str(path),
        total_pages=total_pages,
        status="uploaded",
    )
    db.add(document)
    db.commit()
    db.refresh(document)
    return document


@app.post("/documents/{document_id}/process", response_model=ProcessResult)
def process_document_endpoint(document_id: int, db: Session = Depends(get_db)) -> ProcessResult:
    document = db.scalar(
        select(models.Document)
        .where(models.Document.id == document_id)
        .options(
            selectinload(models.Document.project)
            .selectinload(models.Project.template)
            .selectinload(models.Template.page_templates)
            .selectinload(models.PageTemplate.regions),
            selectinload(models.Document.responses),
        )
    )
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")
    warning, created = process_document(db, document)
    return ProcessResult(document_id=document.id, status=document.status, warning=warning, responses_created=created)


@app.get("/documents/{document_id}/status", response_model=DocumentOut)
def document_status(document_id: int, db: Session = Depends(get_db)) -> models.Document:
    document = db.get(models.Document, document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")
    return document


@app.get("/documents/{document_id}/pages/{page_number}/image")
def document_page_image(document_id: int, page_number: int, db: Session = Depends(get_db)) -> FileResponse:
    document = db.get(models.Document, document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")
    if page_number < 0 or page_number >= document.total_pages:
        raise HTTPException(status_code=404, detail="Page not found")
    return FileResponse(render_page_image(document, page_number), media_type="image/png")


@app.get("/documents/{document_id}/responses")
def document_responses(document_id: int, db: Session = Depends(get_db)) -> list:
    document = db.scalar(
        select(models.Document)
        .where(models.Document.id == document_id)
        .options(
            selectinload(models.Document.responses)
            .selectinload(models.Response.field_values)
            .selectinload(models.FieldValue.region)
            .selectinload(models.Region.page_template)
        )
    )
    if not document:
        raise HTTPException(status_code=404, detail="Document not found")
    return [response_to_out(response) for response in sorted(document.responses, key=lambda item: item.index)]


@app.patch("/fields/{field_id}")
def update_field(field_id: int, payload: FieldUpdate, db: Session = Depends(get_db)) -> dict[str, str | int]:
    field = db.get(models.FieldValue, field_id)
    if not field:
        raise HTTPException(status_code=404, detail="Field not found")
    field.value = payload.value
    field.status = payload.status
    db.commit()
    return {"id": field.id, "status": field.status}


@app.get("/projects/{project_id}/export")
def export_project(project_id: int, format: str = "csv", db: Session = Depends(get_db)) -> Response:
    if format not in {"csv", "xlsx"}:
        raise HTTPException(status_code=400, detail="format must be csv or xlsx")
    project = get_project_or_404(db, project_id)
    pending = [
        field.id
        for document in project.documents
        for response in document.responses
        for field in response.field_values
        if field.status == "review"
    ]
    if pending:
        raise HTTPException(status_code=409, detail=f"未確認フィールドが {len(pending)} 件あります。")
    if format == "xlsx":
        content = export_project_xlsx(project)
        headers = {"Content-Disposition": f'attachment; filename="project-{project_id}-export.xlsx"'}
        return Response(
            content,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers=headers,
        )
    csv_text = export_project_csv(project)
    headers = {"Content-Disposition": f'attachment; filename="project-{project_id}-export.csv"'}
    return Response(csv_text, media_type="text/csv; charset=utf-8", headers=headers)
