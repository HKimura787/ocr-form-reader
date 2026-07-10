# OCR Form Reader

Windows / macOS向けのシングルユーザー帳票OCRデスクトップアプリです。Electron + React + TypeScriptをアプリ本体とし、PyMuPDF / Tesseractを使うPythonプロセスはステートレスなローカルOCR workerに限定しています。FastAPIサーバーは使用しません。

## 主な機能

- `.ocrworkspace`単位のローカル管理（SQLite WAL、外部キー、ロック、migration）
- PDF / PNG / JPEGをワークスペースへコピーし、SHA-256と相対パスを記録
- OCR run、テンプレート、訂正、出力定義を履歴管理
- 帳票メタデータと表・行・セルを別テーブルで保存
- raw / corrected / normalized value、単位、信頼度、確認状態を保持
- メタデータのみ、表のみ、結合、任意集計のCSV出力
- OpenAI / Gemini / Claude（BYOK、Electron `safeStorage`）
- クラウドAIにはユーザーが明示許可した切り抜きだけを送信する設計

## 開発

必要環境はNode.js 24、pnpm 10、Python 3.12、uvです。Tesseract OCRと日本語言語データはOS側へインストールしてください。

```powershell
cd frontend
pnpm install
pnpm dev:electron
```

テストとビルド:

```powershell
cd frontend
pnpm typecheck
pnpm test
pnpm build

cd ..\backend
uv run pytest -q
```

未署名パッケージ:

```powershell
cd frontend
pnpm package
```

Windows x64 / macOS arm64 / macOS x64のCIは、Python workerをPyInstaller実行ファイルへ変換してElectronへ同梱します。正式配布には各OSの署名・notarization資格情報が必要です。

## ワークスペース

```text
Project.ocrworkspace/
  workspace.json
  project.sqlite3
  files/
  exports/
  cache/
  logs/
```

APIキーはワークスペースDB、ログ、環境変数へ保存せず、OSキーチェーンで暗号化します。自由SQLは受け付けず、集計は検証済みのASTからのみ実行します。
