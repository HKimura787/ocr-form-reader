# Third-party OCR runtime

Packaged desktop builds include Tesseract OCR 5.5.2 and its transitive runtime libraries. The staging scripts copy the corresponding license texts into `resources/tesseract/licenses` and generate a SHA-256 file manifest. Japanese and English traineddata packages are pinned in `config/tesseract-runtime.json`.

Tesseract is distributed under Apache-2.0. Individual runtime libraries and traineddata retain their upstream licenses; consult the packaged license directory for the complete notices.
