# OCR帳票読み取りアプリ 要件定義・システム設計書

## 1. 概要・目的

PDF および画像から、定型帳票（アンケート・申請書等）の指定箇所を OCR / 生成AI で読み取り、**人間が画面上で検証・修正してから記録する**ためのアプリケーション。

中核となる設計思想は「自動読み取りの結果を鵜呑みにせず、**読み取り値を元画像の上にオーバレイして必ず人間が確認できる**こと」。サイレントエラー（読み取り間違いに気づかないまま記録されること）を構造的に防ぐことを最優先とする。

---

## 2. 用語定義

| 用語 | 定義 |
|---|---|
| **プロジェクト** | 1つの帳票種別に対する作業単位。テンプレートと、それを使って処理した文書群を束ねる。 |
| **テンプレート** | 雛形PDFに対して定義した「どこを・どう読むか」の設定一式。 |
| **領域 (Region)** | テンプレート内で「ここを読む」と指定した矩形。名前・型・OCRエンジン等を持つ。 |
| **レスポンス単位 (Response)** | 「1件の回答」として扱う単位。1ページの場合も、複数ページにまたがる場合もある。 |
| **ページテンプレート (PageTemplate)** | レスポンス単位の中の「N枚目のページ」に対応する領域定義の集合。 |
| **フィールド値 (FieldValue)** | 1領域から読み取られた値。検証ステータスを持つ。 |

---

## 3. 機能要件

### 3.1 プロジェクト管理
- プロジェクトの作成・一覧・編集・削除。
- 1プロジェクト = 1テンプレート（または複数テンプレートのバージョン管理）。

### 3.2 テンプレート定義
- 雛形PDF（または画像）をアップロードして表示。
- ページ上に矩形をドラッグで複数描画し、各領域に以下を設定：
  - **キー / 表示名**（例: `respondent_age`, 「回答者の年齢」）
  - **データ型**: テキスト / 数値 / 日付 / 真偽（チェックボックス）/ 選択肢
  - **OCRエンジン**: Tesseract / 生成AI / PDFネイティブテキスト（自動判定可）
  - **バリデーション**: 正規表現・数値範囲・必須/任意・選択肢リスト
- **1レスポンスあたりのページ数 (`pages_per_response`)** を設定。
- ページごとに別々の領域セットを定義できる（例: 1枚目に基本情報、2枚目に詳細回答）。
- 座標は**正規化座標**（ページ幅・高さに対する比率 0–1）で保持し、解像度やDPIの違いに耐えるようにする。

### 3.3 読み取り（OCR / 生成AI）
- 領域ごとに指定エンジンで読み取り。
  - **PDFネイティブテキスト**: 文字情報を持つPDFは、該当矩形内のテキストを直接抽出（最も正確・低コスト）。
  - **Tesseract**: 印字された定型文字向け。低コスト・ローカル完結。
  - **生成AI**（Gemini / Claude等）: 手書き・複雑なレイアウト・チェック判定向け。領域を切り出して画像として送り、型に応じたプロンプトで構造化出力（JSON）を取得。
- ハイブリッド方針: 「ネイティブテキストがあればそれを優先 → なければOCR」を自動で行う。
- 各読み取りに**信頼度スコア**を付与（Tesseractは単語信頼度、生成AIはモデル自己申告＋バリデーション結果から算出）。

### 3.4 オーバレイ表示・検証・修正
- レンダリングしたページ画像の上に、各領域の**読み取り値を半透明で重畳表示**。
- 信頼度・バリデーション結果で色分け（例: 緑=高信頼/合格, 黄=要確認, 赤=バリデーション違反）。
- ユーザは値をその場で編集。編集すると `corrected` ステータスに変わる。
- **閾値未満の値は自動確定しない**。必ず「要確認」として人間の明示的な確認を要求する。
- エクスポート前に「未確認フィールドが残っていないか」のゲートチェックを置く。

### 3.5 複数ページ・複数レスポンスの扱い（→ 詳細は §6）
2つのケースを明確に区別して扱う：

- **ケースA（1ページ＝1回答）**: ページを切り替えると、そのページの領域を自動で読み取り、これを繰り返す。
- **ケースB（複数ページ＝1回答）**: ユーザが指定した `pages_per_response` ページ分を1つのレスポンスとしてまとめて扱う。例えば3ページ/回答なら、p1–3で1件、p4–6で2件目…とグループ化する。

### 3.6 記録・エクスポート
- 確認済みのレスポンスを記録（DB保存）。
- **CSV / Excel** で出力。**1レスポンス = 1行**、列 = 領域のキー。
- 元ファイル名・ページ範囲・各値の確定方法（自動/修正）・信頼度を併せて出力可（監査用）。

---

## 4. 非機能要件

| 観点 | 要件 |
|---|---|
| **正確性・検証性** | 最重要。低信頼の値を自動確定しない／必ずオーバレイで原本と突き合わせ可能にする。型ごとのバリデーションで機械的に弾ける誤りは弾く。 |
| **コスト** | 生成AIは課金されるため、ネイティブテキスト・Tesseractを優先し、生成AIは必要な領域に限定。切り出し画像をキャッシュし再送を避ける。 |
| **プライバシー** | 外部AI APIへの送信は許容（決定済み）。ただしAPIキーはサーバ側で管理し、フロントへ露出させない。送信した切り出し画像はキャッシュ後に保持期間を定める。 |
| **性能** | 読み取りはバックグラウンドで先行実行し、ユーザは検証キューを進めるだけにできると快適。ページ画像はキャッシュ。 |
| **拡張性** | データ型・OCRエンジンをプラグイン的に追加できる構造に。 |

---

## 5. データモデル

```
Project (id, name, description, created_at)
  └─ Template (id, project_id, name, reference_file, pages_per_response)
        └─ PageTemplate (id, template_id, page_offset)        # レスポンス内のN枚目 (0,1,2,...)
              └─ Region (id, page_template_id, key, label,
                         bbox_norm[x,y,w,h], field_type,
                         ocr_engine, validation_rule)
  └─ Document (id, project_id, filename, total_pages, status)
        └─ Response (id, document_id, index, start_page, page_count, status)
              └─ FieldValue (id, response_id, region_id, page_number,
                             raw_value, value, confidence,
                             engine, status)   # status: auto / review / corrected / confirmed
```

- 単一ページ帳票は `pages_per_response = 1` ＋ `PageTemplate` 1件として表現でき、ケースAとBを**同じモデルで統一的に扱える**。

---

## 6. 複数ページ処理ロジック（核心）

レスポンス単位へのグループ化と、ページオフセットに応じた領域適用が肝。

```python
N = template.pages_per_response

def process(document):
    P = document.total_pages
    num_responses = ceil(P / N)          # 端数の扱いは§10参照（要確認事項）

    for r in range(num_responses):
        start = r * N
        phys_pages = [start + o for o in range(N) if start + o < P]
        response = create_response(index=r, start_page=start,
                                   page_count=len(phys_pages))

        for offset, phys_page in enumerate(phys_pages):
            pt = page_template_for(offset)          # = PageTemplate(page_offset=offset)
            for region in pt.regions:
                crop = render_region(phys_page, region.bbox_norm)
                value, conf = read(crop, region.ocr_engine, region.field_type)
                status = "auto" if conf >= threshold else "review"
                save FieldValue(response, region, phys_page, value, conf, status)
```

ポイント：
- **ページオフセット**（レスポンス内での何枚目か）で、適用する領域セットを切り替える。
- ケースAは `N=1` の特殊形なので分岐は不要。
- 「ページを切り替えると自動で読み取る」UIは、上記処理を**遅延実行（そのページを開いたら読む）**するか**先行実行（アップロード時に全件読んで検証キューに積む）**するかの選択。先行実行＋検証キュー方式を推奨。

```mermaid
flowchart LR
    A[文書 P ページ] --> B{N ページごとに分割}
    B --> R1[Response 1: p1..pN]
    B --> R2[Response 2: pN+1..p2N]
    B --> R3[...]
    R1 --> P1[offset0 → PageTemplate0 の領域を読取]
    R1 --> P2[offset1 → PageTemplate1 の領域を読取]
    P1 --> E[FieldValue 群]
    P2 --> E
    E --> V[オーバレイ検証]
```

---

## 7. システムアーキテクチャ（案B：Webアプリ・確定）

> 前提（決定済み）: 位置ずれ補正は不要（同一様式＝同一位置とみなす）／`pages_per_response` は固定値／外部AI送信は許容。

### 7.1 全体構成

```mermaid
flowchart TB
    subgraph Frontend["フロント (React + TS)"]
        UI[テンプレートエディタ / 検証ビュー]
        CANVAS[pdf.js 描画 + react-konva オーバレイ]
    end
    subgraph Backend["バックエンド (FastAPI)"]
        API[REST API]
        EXTRACT[抽出オーケストレータ]
        GROUP[レスポンス分割]
        RENDER[PyMuPDF レンダリング/ネイティブ抽出]
        WORKER[バックグラウンドワーカー]
    end
    subgraph Ext["外部 / 永続化"]
        OCR[Tesseract]
        GENAI[Gemini / Claude API]
        DB[(SQLite / PostgreSQL)]
        FS[(ファイル/画像キャッシュ)]
    end
    UI --> API
    CANVAS --> API
    API --> EXTRACT
    API --> GROUP
    EXTRACT --> RENDER
    EXTRACT --> OCR
    EXTRACT --> GENAI
    WORKER --> EXTRACT
    API --> DB
    RENDER --> FS
```

### 7.2 技術スタック

| レイヤ | 採用 |
|---|---|
| フロント | React + TypeScript、PDF描画 `pdf.js`、矩形描画/オーバレイ `react-konva`（or fabric.js）、サーバ状態 TanStack Query、UI状態 Zustand |
| バックエンド | FastAPI（Python）、PDF/画像処理 PyMuPDF (`fitz`)、OCR `pytesseract`、生成AI Gemini / Claude クライアント、出力 pandas |
| 非同期処理 | 読み取りはバックグラウンド実行（小規模なら FastAPI `BackgroundTasks`、件数が増えるなら Celery/RQ + Redis） |
| 永続化 | DB は SQLite（単一利用）→ 規模拡大時 PostgreSQL。元ファイル・レンダリング済みページ画像はファイルストレージにキャッシュ |
| 配布 | Docker Compose（frontend / backend / (任意)redis / (任意)postgres） |

### 7.3 バックエンド・モジュール構成
- `rendering`: PyMuPDFでページ画像生成・**正規化bbox→画素座標変換**・ネイティブテキストのクリップ抽出。
- `extraction`: 領域ごとに「ネイティブテキスト → Tesseract → 生成AI」の優先順で読み取り。型に応じた生成AIプロンプト（JSON構造化出力）。信頼度算出。
- `validation`: 型・正規表現・数値範囲・選択肢で検証し `auto / review` を判定。
- `grouping`: `pages_per_response` で Document を Response へ分割（§6のロジック）。
- `storage`: SQLAlchemy によるDBアクセス。
- `export`: Response群 → pandas → CSV/xlsx。

### 7.4 主要API（REST）

| メソッド・パス | 役割 |
|---|---|
| `GET/POST /projects` ・ `GET/PUT/DELETE /projects/{id}` | プロジェクトCRUD |
| `GET/PUT /projects/{id}/template` | テンプレート取得・更新（`pages_per_response`含む） |
| `POST/PUT/DELETE /templates/{id}/regions` | 領域（offset・bbox・型・エンジン）CRUD |
| `POST /projects/{id}/documents` | 対象ファイル群アップロード |
| `POST /documents/{id}/process` | 読み取り実行（バックグラウンド起動）／`GET .../status` で進捗 |
| `GET /documents/{id}/pages/{n}/image` | レンダリング済みページ画像（キャッシュ） |
| `GET /documents/{id}/responses` | レスポンスとフィールド値一覧（オーバレイ描画用） |
| `PATCH /fields/{id}` | 値の修正・確定（`corrected / confirmed`） |
| `GET /projects/{id}/export?format=csv\|xlsx` | エクスポート（未確認フィールドがあれば警告） |

### 7.5 フロント・コンポーネント構成
- `ProjectList`
- `TemplateEditor`: `PageCanvas`（pdf.js）＋`RegionDrawer`（konva矩形描画）＋`RegionPropertyPanel`（キー/型/エンジン/バリデーション）＋`PagesPerResponseSetting`＋`PageOffsetTabs`（offsetごとの領域編集）
- `VerificationView`: `PageViewer`＋`OverlayLayer`（値を重畳・信頼度で色分け）＋`FieldPanel`（編集・確定）＋`ResponseNavigator`（ページ/レスポンス送り）
- `ExportView`

---

## 8. 処理フロー（全体）

```mermaid
sequenceDiagram
    participant U as ユーザ
    participant App as アプリ
    participant OCR as OCR/生成AI
    U->>App: 雛形PDFをアップロード・領域定義・pages_per_response設定
    U->>App: 対象ファイル群をアップロード
    App->>App: N ページごとに Response へ分割
    App->>OCR: 各領域を読み取り（ネイティブ→Tesseract→生成AIの優先順）
    OCR-->>App: 値＋信頼度
    App->>App: バリデーション・ステータス付与
    App-->>U: ページ上にオーバレイ表示（色分け）
    U->>App: 要確認/違反を修正・確定
    App->>App: 全フィールド確認済みかゲートチェック
    U->>App: CSV/Excel エクスポート
```

---

## 9. 画面設計

1. **プロジェクト一覧** … 作成・選択・削除。
2. **テンプレートエディタ** … 雛形表示、矩形描画、領域属性設定、`pages_per_response` 設定、ページオフセットごとの領域編集。
3. **読み取り・検証画面** … ページビューア＋オーバレイ、フィールド一覧パネル（信頼度色分け・編集）、ページ/レスポンス送り、確定ボタン。
4. **エクスポート画面** … 出力範囲・形式選択、未確認フィールド警告。

---

## 10. 残課題（要検討）

決定により次は対象外とする: ~~スキャンずれ・傾き補正~~（同一様式＝同一位置の前提）／~~可変ページ数~~（`pages_per_response` 固定）／~~外部AI送信可否~~（許容）。

残る検討事項:

- **端数ページの扱い**: 総ページ数が `pages_per_response` の倍数でないとき（例: 10ページ÷3）、最後の不完全なグループをどう扱うか（警告して保留 / 部分回答として記録）。デフォルトは「警告して保留」を推奨。
- **画像入力のスケール基準**: PDFはページサイズ（pt）で正規化座標→画素変換が安定。画像（JPG/PNG等）は雛形と解像度・縦横比が同じ前提でよいか、リサイズ正規化を入れるか。
- **チェックボックス/表領域**: 単純な矩形1つで表現しづらいフィールド（表・複数選択）の扱い。MVPでは「真偽（チェック有無）」までを対象とし、表は将来対応。
- **生成AIの信頼度の取り方**: モデルは信頼度を正しく自己申告しないことがある。バリデーション合否・複数エンジンの一致・桁数/書式チェックなどから**実効信頼度**を算出する方針。
- **テンプレートのバージョン管理**: 帳票様式が改訂された際の旧データとの整合。

---

## 11. MVPスコープ（最初の実装目標）

1. プロジェクト＋テンプレート定義（矩形描画・型・エンジン・`pages_per_response`・offsetごとの領域）。
2. アップロード→`pages_per_response`でレスポンス分割→「ネイティブ→Tesseract→生成AI」で読み取り。
3. ページ上にオーバレイ表示・信頼度で色分け・その場修正・確定。
4. CSV/xlsxエクスポート（未確認フィールドの警告ゲート付き）。

これらを Docker Compose で起動できる単一構成にまとめる。
