# OCR worker protocol

The Electron main process starts this worker lazily and communicates over stdin/stdout. Every frame is a 4-byte unsigned big-endian payload length followed by UTF-8 JSON. Protocol version is `1`.

Supported operations are `inspect`, `render`, `native`, `ocr`, and `table`. Inputs contain an absolute document path; region bounds use normalized `{x,y,w,h}` coordinates. `table` accepts fixed column keys/bounds and returns a variable number of rows (single header-row templates are defined by the TypeScript layer). Responses include the caller-provided `id`, `ok`, `version`, and either `result` or a sanitized `error`.

The worker is stateless: it does not access SQLite, cloud APIs, credentials, exports, or project settings.
