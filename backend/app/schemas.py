from datetime import datetime

from pydantic import BaseModel, Field


class BBox(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    w: float = Field(gt=0, le=1)
    h: float = Field(gt=0, le=1)


class ProjectCreate(BaseModel):
    name: str
    description: str = ""


class ProjectUpdate(BaseModel):
    name: str
    description: str = ""


class ProjectOut(BaseModel):
    id: int
    name: str
    description: str
    created_at: datetime

    model_config = {"from_attributes": True}


class TemplateUpdate(BaseModel):
    name: str | None = None
    pages_per_response: int = Field(ge=1, le=20)


class RegionCreate(BaseModel):
    page_offset: int = Field(ge=0)
    key: str
    label: str
    bbox_norm: BBox
    field_type: str = "text"
    ocr_engine: str = "auto"
    validation_rule: str = ""


class RegionUpdate(BaseModel):
    key: str
    label: str
    bbox_norm: BBox
    field_type: str = "text"
    ocr_engine: str = "auto"
    validation_rule: str = ""


class RegionOut(BaseModel):
    id: int
    page_offset: int
    key: str
    label: str
    bbox_norm: BBox
    field_type: str
    ocr_engine: str
    validation_rule: str


class PageTemplateOut(BaseModel):
    id: int
    page_offset: int
    regions: list[RegionOut]


class TemplateOut(BaseModel):
    id: int
    project_id: int
    name: str
    reference_file: str | None
    reference_pages: int
    pages_per_response: int
    page_templates: list[PageTemplateOut]


class DocumentOut(BaseModel):
    id: int
    project_id: int
    filename: str
    total_pages: int
    status: str
    warning: str

    model_config = {"from_attributes": True}


class FieldUpdate(BaseModel):
    value: str
    status: str = Field(pattern="^(corrected|confirmed)$")


class FieldOut(BaseModel):
    id: int
    region_id: int
    key: str
    label: str
    bbox_norm: BBox
    page_number: int
    raw_value: str
    value: str
    confidence: float
    engine: str
    status: str


class ResponseOut(BaseModel):
    id: int
    index: int
    start_page: int
    page_count: int
    status: str
    fields: list[FieldOut]


class ProcessResult(BaseModel):
    document_id: int
    status: str
    warning: str = ""
    responses_created: int = 0
