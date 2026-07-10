from app import models
from app.schemas import BBox, FieldOut, PageTemplateOut, RegionOut, ResponseOut, TemplateOut


def region_to_out(region: models.Region) -> RegionOut:
    return RegionOut(
        id=region.id,
        page_offset=region.page_template.page_offset,
        key=region.key,
        label=region.label,
        bbox_norm=BBox(x=region.x, y=region.y, w=region.w, h=region.h),
        field_type=region.field_type,
        ocr_engine=region.ocr_engine,
        validation_rule=region.validation_rule,
    )


def template_to_out(template: models.Template) -> TemplateOut:
    pages = sorted(template.page_templates, key=lambda page: page.page_offset)
    return TemplateOut(
        id=template.id,
        project_id=template.project_id,
        name=template.name,
        reference_file=template.reference_file,
        reference_pages=template.reference_pages,
        pages_per_response=template.pages_per_response,
        page_templates=[
            PageTemplateOut(
                id=page.id,
                page_offset=page.page_offset,
                regions=[region_to_out(region) for region in page.regions],
            )
            for page in pages
        ],
    )


def response_to_out(response: models.Response) -> ResponseOut:
    return ResponseOut(
        id=response.id,
        index=response.index,
        start_page=response.start_page,
        page_count=response.page_count,
        status=response.status,
        fields=[
            FieldOut(
                id=field.id,
                region_id=field.region_id,
                key=field.region.key,
                label=field.region.label,
                bbox_norm=BBox(x=field.region.x, y=field.region.y, w=field.region.w, h=field.region.h),
                page_number=field.page_number,
                raw_value=field.raw_value,
                value=field.value,
                confidence=field.confidence,
                engine=field.engine,
                status=field.status,
            )
            for field in sorted(response.field_values, key=lambda item: (item.page_number, item.region.key))
        ],
    )
