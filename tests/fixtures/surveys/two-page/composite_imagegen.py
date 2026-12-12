#!/usr/bin/env python3
"""Composite only image-gen blue handwriting into a pixel-stable blank form."""

from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

HERE = Path(__file__).resolve().parent
REFERENCE_RAW_SIZE = (1055, 1491)


def load_generator():
    spec = importlib.util.spec_from_file_location("survey_generator", HERE / "generate_surveys.py")
    module = importlib.util.module_from_spec(spec)
    assert spec.loader
    spec.loader.exec_module(module)
    return module


def scaled_box(box: tuple[int, int, int, int], raw_size: tuple[int, int]) -> tuple[int, int, int, int]:
    sx = raw_size[0] / REFERENCE_RAW_SIZE[0]
    sy = raw_size[1] / REFERENCE_RAW_SIZE[1]
    x1, y1, x2, y2 = box
    return round(x1 * sx), round(y1 * sy), round(x2 * sx), round(y2 * sy)


def blue_layer(image: Image.Image, box: tuple[int, int, int, int]) -> Image.Image:
    crop = np.array(image.crop(box).convert("RGB"))
    red, green, blue = [crop[:, :, channel].astype(int) for channel in range(3)]
    saturation = np.maximum.reduce([red, green, blue]) - np.minimum.reduce([red, green, blue])
    mask = ((blue - red > 42) & (blue - green > 22) & (saturation > 48)
            & (red < 175) & (blue > 95))
    alpha = Image.fromarray((mask * 255).astype("uint8"))
    alpha = alpha.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(0.35))
    rgba = Image.fromarray(crop).convert("RGBA")
    rgba.putalpha(alpha)
    content = alpha.getbbox()
    if content is None:
        raise ValueError(f"No blue handwriting found in source field {box}")
    left, top, right, bottom = content
    padding = 2
    return rgba.crop((max(0, left - padding), max(0, top - padding),
                      min(rgba.width, right + padding), min(rgba.height, bottom + padding)))


def page1_fields(index: int, generator) -> list[tuple[str, tuple[int, int, int, int], tuple[int, int, int, int]]]:
    data = generator.fixture_data(index)
    fields = [
        ("respondentId", (202, 197, 465, 250), (270, 286, 540, 345)),
        ("date", (658, 197, 850, 250), (905, 286, 1135, 345)),
        ("department", (202, 265, 465, 313), (270, 375, 500, 435)),
        ("role", (658, 264, 850, 313), (905, 375, 1135, 435)),
        ("comment", (92, 826, 960, 970), (128, 1178, 1350, 1332)),
        ("hours", (142, 1080, 188, 1136), (174, 1536, 238, 1599)),
    ]
    option_x_source = [100, 308, 514, 721]
    option_x_target = [130, 390, 650, 910]
    selected = data["work"]
    fields.append(("workStyle", (option_x_source[selected] - 28, 405,
                                  option_x_source[selected] + 28, 462),
                   (option_x_target[selected] - 38, 580, option_x_target[selected] + 38, 646)))
    tool_x_source = [100, 310, 514, 721]
    tool_x_target = [148, 438, 728, 1018]
    for selected in data["tools"]:
        fields.append((f"tool-{selected}", (tool_x_source[selected] - 25, 538,
                                             tool_x_source[selected] + 25, 594),
                       (tool_x_target[selected] - 36, 768, tool_x_target[selected] + 36, 840)))
    rating_x_source = [251, 361, 470, 580, 690]
    rating_x_target = [318, 457, 596, 735, 874]
    selected = data["rating"] - 1
    fields.append(("rating", (rating_x_source[selected] - 34, 663,
                               rating_x_source[selected] + 34, 733),
                   (rating_x_target[selected] - 42, 950, rating_x_target[selected] + 42, 1026)))
    return fields


def page2_fields(index: int, generator) -> list[tuple[str, tuple[int, int, int, int], tuple[int, int, int, int]]]:
    data = generator.fixture_data(index)
    fields = []
    source_y = [310, 384, 457, 530, 603]
    target_y = [445, 545, 650, 755, 855]
    for row, (sy, ty) in enumerate(zip(source_y, target_y), start=1):
        fields.extend([
            (f"table-score-{row}", (450, sy - 29, 505, sy + 31),
             (642, ty - 31, 708, ty + 31)),
            (f"table-note-{row}", (552, sy - 31, 690, sy + 33),
             (785, ty - 33, 900, ty + 34)),
            (f"table-check-{row}", (884, sy - 31, 952, sy + 33),
             (1255, ty - 34, 1338, ty + 35)),
        ])
    fields.append(("request", (82, 826, 960, 970), (128, 1178, 1350, 1332)))
    confirm_source = [100, 307, 514]
    confirm_target = [130, 434, 738]
    selected = data["rating"] % 3
    fields.append(("confirmation", (confirm_source[selected] - 34, 1069,
                                      confirm_source[selected] + 34, 1132),
                   (confirm_target[selected] - 43, 1518, confirm_target[selected] + 43, 1592)))
    fields.append(("note", (92, 1244, 620, 1322), (126, 1764, 840, 1855)))
    return fields


def fields_for(page: int, index: int, generator):
    if page == 1:
        return page1_fields(index, generator)
    return page2_fields(index, generator)


def mark_layer_centroid(layer: Image.Image) -> tuple[float, float]:
    alpha = np.asarray(layer.getchannel("A"))
    ys, xs = np.nonzero(alpha > 12)
    if len(xs) == 0:
        raise ValueError("No visible pixels in mark layer")
    return float(xs.mean()), float(ys.mean())


def is_circle_mark(name: str) -> bool:
    return name in {"workStyle", "rating", "confirmation"}


def composite(raw_path: Path, output_path: Path, index: int, page: int) -> dict:
    generator = load_generator()
    blank_path = output_path.parent / f".blank-{index:02d}-page-{page}.png"
    generator.register_fonts(None, None)
    generator.render_blank_page(blank_path, index, page)
    raw = Image.open(raw_path).convert("RGB")
    blank = Image.open(blank_path).convert("RGB")
    result = blank.convert("RGBA")
    allowed = np.zeros((blank.height, blank.width), dtype=bool)
    field_names = []
    mark_targets = generator.expected_mark_targets(index, page, blank.size)
    for name, source_box, destination_box in fields_for(page, index, generator):
        source_box = scaled_box(source_box, raw.size)
        dx1, dy1, dx2, dy2 = destination_box
        layer = blue_layer(raw, source_box)
        if name in mark_targets:
            max_width, max_height = ((58, 54) if is_circle_mark(name) else (48, 52))
            natural_scale = blank.width / raw.width
            scale = min(natural_scale, max_width / layer.width, max_height / layer.height)
        else:
            available_width = max(1, round((dx2 - dx1) * 0.90))
            available_height = max(1, round((dy2 - dy1) * 0.78))
            scale = min(available_width / layer.width, available_height / layer.height)
        layer = layer.resize((max(1, round(layer.width * scale)),
                              max(1, round(layer.height * scale))), Image.Resampling.LANCZOS)
        if name in mark_targets:
            centroid_x, centroid_y = mark_layer_centroid(layer)
            target_x, target_y = mark_targets[name]
            paste_x = round(target_x - centroid_x)
            paste_y = round(target_y - centroid_y)
        else:
            paste_x = dx1 + ((dx2 - dx1) - layer.width) // 2
            paste_y = dy1 + ((dy2 - dy1) - layer.height) // 2
        result.alpha_composite(layer, (paste_x, paste_y))
        if name in mark_targets:
            left, top = max(0, paste_x), max(0, paste_y)
            right = min(blank.width, paste_x + layer.width)
            bottom = min(blank.height, paste_y + layer.height)
            allowed[top:bottom, left:right] = True
        else:
            allowed[dy1:dy2, dx1:dx2] = True
        field_names.append(name)
    result = result.convert("RGB")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    result.save(output_path, "PNG", optimize=True, compress_level=9)
    blank_pixels = np.array(blank)
    result_pixels = np.array(result)
    difference = np.any(result_pixels != blank_pixels, axis=2)
    changed_outside = int((difference & ~allowed).sum())
    if changed_outside:
        raise RuntimeError(f"Changed pixels outside answer regions: {changed_outside}")
    mark_audit = generator.audit_handwritten_marks(output_path, index, page)
    if not mark_audit["passed"]:
        failed = [mark["field"] for mark in mark_audit["marks"] if not mark["passed"]]
        raise RuntimeError(f"Mark centroid QA failed: {', '.join(failed)}")
    blank_path.unlink()
    return {
        "output": str(output_path.resolve()), "size": list(result.size), "fields": field_names,
        "changedPixels": int(difference.sum()),
        "changedOutsideAnswerRegions": changed_outside,
        "markAlignmentAudit": mark_audit,
        "expectedAnswers": generator.expected_answers(index, page),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--raw", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--index", type=int, required=True, choices=range(1, 11))
    parser.add_argument("--page", type=int, required=True, choices=(1, 2))
    args = parser.parse_args()
    print(json.dumps(composite(args.raw, args.output, args.index, args.page), ensure_ascii=False))


if __name__ == "__main__":
    main()
