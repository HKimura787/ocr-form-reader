# OCR worker protocol

The Electron main process starts this worker lazily and communicates over stdin/stdout. Every frame is a 4-byte unsigned big-endian payload length followed by UTF-8 JSON. Protocol version is `1`.

Supported operations are `inspect`, `render`, `native`, `ocr`, and `table`. Inputs contain an absolute document path; region bounds use normalized `{x,y,w,h}` coordinates. `table` accepts fixed column keys/bounds and returns a variable number of rows (single header-row templates are defined by the TypeScript layer). Responses include the caller-provided `id`, `ok`, `version`, and either `result` or a sanitized `error`.

The worker is stateless: it does not access SQLite, cloud APIs, credentials, exports, or project settings.

In automatic mode, a PDF region containing both native text and an intersecting image is rendered and read with Tesseract. Its response includes `requiresReview: true` even when the recognized words have high confidence. A caller must require human review in this case.

Table lines from different column crops are matched by vertical overlap in page coordinates. A missing cell in a detected row has empty text and zero confidence. Entirely blank rows cannot be inferred from text positions alone.
