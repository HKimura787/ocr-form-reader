# OCR Form Reader

PDF, PNG, and JPG form reading MVP with project templates, fixed page grouping, adjustable OCR regions, overlay review, correction, confirmation, and CSV export.

## Stack

- Frontend: React + TypeScript + Vite
- Backend: FastAPI + SQLAlchemy + SQLite + PyMuPDF + Tesseract
- Runtime: Docker Compose or local dev servers

## Supported Input

- PDF
- PNG
- JPG / JPEG

Images are treated as single-page documents.

## Quick Start

```powershell
cd E:\AppDev\ocr-form-reader
docker compose up --build
```

Open http://localhost:5173.

The backend API is available at http://localhost:8000.

## Basic Usage

1. Click `新規` to create a project.
2. Click `雛形` and upload a reference form. PDF, PNG, JPG, and JPEG are supported.
3. If one response spans multiple pages, set `pages`.
4. Add regions:
   - `領域`: add one manual region.
   - `記述式`: add preset regions for the written questionnaire format in `test_data/test2.png`.
   - `選択式`: add preset regions for the choice questionnaire format in `test_data/test1.jpg`.
5. Drag a region to move it. Drag the small square handles around a region to resize it.
6. In the region list, set the field label, key, type, and OCR engine.
7. Click `対象` and upload the filled document to read.
8. Click `処理`.
9. Review the extracted values, edit them when needed, and click the check button or `全確定`.
10. Click `CSV` to export results.

## OCR Engines

Each region can use a different OCR engine.

- `auto`: try native PDF text first, then Tesseract.
- `native`: read embedded text from PDF only.
- `tesseract`: use Tesseract OCR. Docker installs Japanese language data by default.
- `OpenAI`: use OpenAI vision OCR.
- `Gemini`: use Gemini vision OCR.

The questionnaire presets default to `Gemini`.

### Tesseract Japanese OCR

Docker installs:

- `tesseract-ocr`
- `tesseract-ocr-jpn`
- `tesseract-ocr-jpn-vert`

The default language setting is:

```powershell
TESSERACT_LANG=jpn+eng
```

To override it:

```powershell
$env:TESSERACT_LANG="jpn+eng"
docker compose up --build
```

### Gemini OCR

Set `GEMINI_API_KEY` before starting Docker:

```powershell
$env:GEMINI_API_KEY="your-gemini-api-key"
$env:GEMINI_MODEL="gemini-2.5-flash"
docker compose up --build
```

If `GEMINI_API_KEY` is not set, fields using `Gemini` will show an error message in the extracted value.

### OpenAI OCR

Set `OPENAI_API_KEY` before starting Docker:

```powershell
$env:OPENAI_API_KEY="your-openai-api-key"
$env:OPENAI_MODEL="gpt-4.1-mini"
docker compose up --build
```

For backward compatibility, stored regions with `genai` still use OpenAI OCR.

## Test Data

Sample images are included in:

```text
E:\AppDev\ocr-form-reader\test_data
```

- `test1.jpg`: choice-style questionnaire.
- `test2.png`: written questionnaire.

Use these files to verify upload, preview, region presets, resizing, and processing.

## Local Development

Backend:

```powershell
cd E:\AppDev\ocr-form-reader\backend
uv sync
uv run uvicorn app.main:app --reload --port 8000
```

Frontend:

```powershell
cd E:\AppDev\ocr-form-reader\frontend
pnpm install
pnpm dev --host 127.0.0.1 --port 5173
```

Open http://127.0.0.1:5173.

## Docker

```powershell
cd E:\AppDev\ocr-form-reader
docker compose up --build
```

Run in the background:

```powershell
docker compose up --build -d
```

Stop containers:

```powershell
docker compose down
```

Check status:

```powershell
docker compose ps
```

## MVP Flow

1. Create a project.
2. Upload a reference PDF or image, set `pages_per_response`, and define regions.
3. Upload a target PDF or image.
4. Process the document.
5. Review overlays, edit values, and confirm fields.
6. Export CSV.

The MVP intentionally blocks processing when the total page count is not divisible by `pages_per_response`.

## Tests

Backend:

```powershell
cd E:\AppDev\ocr-form-reader\backend
uv run --no-sync pytest
```

Frontend build:

```powershell
cd E:\AppDev\ocr-form-reader\frontend
pnpm build
```

E2E test:

```powershell
cd E:\AppDev\ocr-form-reader
docker compose up --build -d
cd E:\AppDev\ocr-form-reader\frontend
pnpm test:e2e
```
