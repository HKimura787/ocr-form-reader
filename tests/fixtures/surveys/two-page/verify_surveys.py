#!/usr/bin/env python3
"""Verify committed two-page survey fixtures and their manifest."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from PIL import Image
from pypdf import PdfReader
from generate_surveys import audit_handwritten_marks


ROOT = Path(__file__).resolve().parent
EXPECTED_PNG_SIZE = (1489, 2105)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> None:
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    records = manifest["files"]
    printed = [record for record in records if record["kind"] == "printed"]
    handwritten = [record for record in records if record["kind"] == "handwritten"]

    assert manifest["printedPdfCount"] == len(printed) == 10
    assert manifest["handwrittenPngCount"] == len(handwritten) == 20
    assert manifest["surveyCount"] == 20
    assert manifest["logicalPageCount"] == 40
    assert manifest["handwritingGenerationMethod"] == "image_gen+field_composite"
    assert len(records) == 30

    seen: set[str] = set()
    audited_marks = 0
    max_centroid_distance = 0.0
    for record in records:
        relative = record["file"]
        assert relative not in seen, f"duplicate manifest entry: {relative}"
        seen.add(relative)
        path = ROOT / relative
        assert path.is_file(), f"missing fixture: {relative}"
        assert sha256(path) == record["sha256"], f"hash mismatch: {relative}"

        if record["kind"] == "printed":
            assert path.suffix.lower() == ".pdf"
            assert len(PdfReader(path).pages) == record["pageCount"] == 2
        else:
            assert path.suffix.lower() == ".png"
            assert record["generationMethod"] == "image_gen+field_composite"
            assert record["compositionPolicy"] == "blue-answer-layer-on-pixel-stable-blank"
            assert record["changedOutsideAnswerRegions"] == 0
            assert "expectedAnswers" in record
            with Image.open(path) as image:
                assert image.size == EXPECTED_PNG_SIZE, (
                    f"unexpected PNG size {image.size}: {relative}"
                )
            parts = path.stem.split("-")
            index, page_number = int(parts[2]), int(parts[4])
            mark_audit = audit_handwritten_marks(path, index, page_number)
            assert mark_audit["passed"], f"mark centroid mismatch: {relative}"
            assert record["markAlignmentAudit"] == mark_audit
            audited_marks += len(mark_audit["marks"])
            max_centroid_distance = max(
                max_centroid_distance,
                max(mark["centroidDistancePx"] for mark in mark_audit["marks"]),
            )

    disk_printed = {path.relative_to(ROOT).as_posix() for path in (ROOT / "printed").glob("*.pdf")}
    disk_handwritten = {
        path.relative_to(ROOT).as_posix()
        for path in (ROOT / "handwritten").glob("*.png")
    }
    assert disk_printed == {record["file"] for record in printed}
    assert disk_handwritten == {record["file"] for record in handwritten}

    print(json.dumps({
        "printedPdfCount": len(printed),
        "handwrittenPngCount": len(handwritten),
        "printedPagesEach": 2,
        "handwrittenPngSize": list(EXPECTED_PNG_SIZE),
        "hashesVerified": len(records),
        "markCentroidsVerified": audited_marks,
        "maxMarkCentroidDistancePx": max_centroid_distance,
        "handwritingGenerationMethod": manifest["handwritingGenerationMethod"],
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
