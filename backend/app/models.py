from datetime import datetime

from sqlalchemy import Float, ForeignKey, Integer, String, Text, DateTime
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(160))
    description: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    template: Mapped["Template"] = relationship(back_populates="project", cascade="all, delete-orphan", uselist=False)
    documents: Mapped[list["Document"]] = relationship(back_populates="project", cascade="all, delete-orphan")


class Template(Base):
    __tablename__ = "templates"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    name: Mapped[str] = mapped_column(String(160), default="Default template")
    reference_file: Mapped[str | None] = mapped_column(String(500), nullable=True)
    reference_pages: Mapped[int] = mapped_column(Integer, default=0)
    pages_per_response: Mapped[int] = mapped_column(Integer, default=1)

    project: Mapped[Project] = relationship(back_populates="template")
    page_templates: Mapped[list["PageTemplate"]] = relationship(back_populates="template", cascade="all, delete-orphan")


class PageTemplate(Base):
    __tablename__ = "page_templates"

    id: Mapped[int] = mapped_column(primary_key=True)
    template_id: Mapped[int] = mapped_column(ForeignKey("templates.id"))
    page_offset: Mapped[int] = mapped_column(Integer)

    template: Mapped[Template] = relationship(back_populates="page_templates")
    regions: Mapped[list["Region"]] = relationship(back_populates="page_template", cascade="all, delete-orphan")


class Region(Base):
    __tablename__ = "regions"

    id: Mapped[int] = mapped_column(primary_key=True)
    page_template_id: Mapped[int] = mapped_column(ForeignKey("page_templates.id"))
    key: Mapped[str] = mapped_column(String(120))
    label: Mapped[str] = mapped_column(String(160))
    x: Mapped[float] = mapped_column(Float)
    y: Mapped[float] = mapped_column(Float)
    w: Mapped[float] = mapped_column(Float)
    h: Mapped[float] = mapped_column(Float)
    field_type: Mapped[str] = mapped_column(String(40), default="text")
    ocr_engine: Mapped[str] = mapped_column(String(40), default="auto")
    validation_rule: Mapped[str] = mapped_column(Text, default="")

    page_template: Mapped[PageTemplate] = relationship(back_populates="regions")
    field_values: Mapped[list["FieldValue"]] = relationship(back_populates="region")


class Document(Base):
    __tablename__ = "documents"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    filename: Mapped[str] = mapped_column(String(260))
    stored_path: Mapped[str] = mapped_column(String(500))
    total_pages: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(40), default="uploaded")
    warning: Mapped[str] = mapped_column(Text, default="")

    project: Mapped[Project] = relationship(back_populates="documents")
    responses: Mapped[list["Response"]] = relationship(back_populates="document", cascade="all, delete-orphan")


class Response(Base):
    __tablename__ = "responses"

    id: Mapped[int] = mapped_column(primary_key=True)
    document_id: Mapped[int] = mapped_column(ForeignKey("documents.id"))
    index: Mapped[int] = mapped_column(Integer)
    start_page: Mapped[int] = mapped_column(Integer)
    page_count: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(40), default="review")

    document: Mapped[Document] = relationship(back_populates="responses")
    field_values: Mapped[list["FieldValue"]] = relationship(back_populates="response", cascade="all, delete-orphan")


class FieldValue(Base):
    __tablename__ = "field_values"

    id: Mapped[int] = mapped_column(primary_key=True)
    response_id: Mapped[int] = mapped_column(ForeignKey("responses.id"))
    region_id: Mapped[int] = mapped_column(ForeignKey("regions.id"))
    page_number: Mapped[int] = mapped_column(Integer)
    raw_value: Mapped[str] = mapped_column(Text, default="")
    value: Mapped[str] = mapped_column(Text, default="")
    confidence: Mapped[float] = mapped_column(Float, default=0.0)
    engine: Mapped[str] = mapped_column(String(40), default="native")
    status: Mapped[str] = mapped_column(String(40), default="review")

    response: Mapped[Response] = relationship(back_populates="field_values")
    region: Mapped[Region] = relationship(back_populates="field_values")
