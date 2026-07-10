# E2E invoice fixture provenance

- Source: `kisairei_seikyusyo.pdf`, Japan Coast Guard, "様式6 請求書 記載例"
- Source page: https://www.kaiho.mlit.go.jp/ope/tyoutatu/youshikitou.html
- Direct URL: https://www.kaiho.mlit.go.jp/ope/nyusatsu/r7/kisairei_seikyusyo.pdf
- Retrieved: 2026-07-11
- SHA-256 (source PDF): `3df805ec26169ac9be16e501f919c756c37da6cf3ebc3e0bd4f96184111cb32d`
- SHA-256 (derived PNG): `1ab9d16bfb55d6b6226c048628095d7a07bdab10edcced483d4c39fccf980ad4`
- Terms: Public Data License 1.0 (PDL1.0), as stated by the Japan Coast Guard at https://www.kaiho.mlit.go.jp/questions/post-1.html
- Attribution: 出典：海上保安庁ホームページ。The filled PNG states that it was modified by this project, as required for edited content.
- Personal data: none. All names, identifiers, dates, items and amounts in the derived PNG are fictional test data.
- Modification: `generate_invoice_fixture.py` creates a clean raster invoice inspired by the official example, adds deterministic metadata and a fixed-column item table, and embeds attribution. It does not present the derivative as an unmodified government form.
- Intended use: deterministic local OCR/E2E testing only.

Run `python tests/fixtures/forms/generate_invoice_fixture.py` on Windows. The generated image uses the bundled Windows Meiryo font and is committed because stable OCR pixels are required across CI runs.
