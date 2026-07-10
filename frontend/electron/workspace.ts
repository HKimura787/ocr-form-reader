import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import Decimal from "decimal.js";
import type { DocumentSummary, ReviewItem, TableView, WorkspaceSummary } from "./contracts";

const SCHEMA_VERSION = 1;
const requiredDirectories = ["files", "exports", "cache", "logs"];

const migration = `
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS workspace_meta(id TEXT PRIMARY KEY,name TEXT NOT NULL,schema_version INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY,original_name TEXT NOT NULL,relative_path TEXT NOT NULL UNIQUE,sha256 TEXT NOT NULL,size INTEGER NOT NULL,mime_type TEXT NOT NULL,page_count INTEGER NOT NULL DEFAULT 1,status TEXT NOT NULL DEFAULT 'imported',imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS documents_sha_idx ON documents(sha256);
CREATE TABLE IF NOT EXISTS template_revisions(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,name TEXT NOT NULL,definition_json TEXT NOT NULL,is_current INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS ocr_runs(id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES documents(id),template_revision_id TEXT REFERENCES template_revisions(id),status TEXT NOT NULL,is_current INTEGER NOT NULL DEFAULT 0,provider TEXT,model TEXT,prompt_schema TEXT,usage_json TEXT,latency_ms INTEGER,error TEXT,consented_crop_json TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS scalar_results(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES ocr_runs(id),document_id TEXT NOT NULL REFERENCES documents(id),key TEXT NOT NULL,label TEXT NOT NULL,raw_value TEXT NOT NULL DEFAULT '',corrected_value TEXT,normalized_value TEXT,raw_unit TEXT,normalized_unit TEXT,confidence REAL NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'review',provenance_json TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS table_instances(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES ocr_runs(id),document_id TEXT NOT NULL REFERENCES documents(id),table_key TEXT NOT NULL,name TEXT NOT NULL,columns_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS table_rows(id TEXT PRIMARY KEY,table_id TEXT NOT NULL REFERENCES table_instances(id),row_index INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS table_cells(id TEXT PRIMARY KEY,row_id TEXT NOT NULL REFERENCES table_rows(id),column_key TEXT NOT NULL,raw_value TEXT NOT NULL DEFAULT '',corrected_value TEXT,normalized_value TEXT,raw_unit TEXT,normalized_unit TEXT,confidence REAL NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'review',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS corrections(id TEXT PRIMARY KEY,result_type TEXT NOT NULL,result_id TEXT NOT NULL,previous_value TEXT,next_value TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS unit_catalog(id TEXT PRIMARY KEY,dimension TEXT NOT NULL,source_unit TEXT NOT NULL,target_unit TEXT NOT NULL,multiplier TEXT NOT NULL,offset TEXT NOT NULL DEFAULT '0',decimals INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE(dimension,source_unit,target_unit));
CREATE TABLE IF NOT EXISTS export_definitions(id TEXT PRIMARY KEY,name TEXT NOT NULL,revision INTEGER NOT NULL,definition_json TEXT NOT NULL,is_current INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
PRAGMA user_version=1;`;

type DbRow = Record<string, string | number | null>;
export class WorkspaceService {
  private db: Database.Database | null = null;
  private directory: string | null = null;
  private lockPath: string | null = null;
  private lockHandle: number | null = null;

  inspect(directory: string): { kind: "workspace" | "directory" | "missing"; directory: string } {
    const root = resolve(directory);
    if (!existsSync(root)) return { kind: "missing", directory: root };
    if (!statSync(root).isDirectory()) throw new Error("選択した場所はフォルダーではありません。");
    return { kind: existsSync(join(root, "workspace.json")) ? "workspace" : "directory", directory: root };
  }

  create(directory: string, name: string): WorkspaceSummary {
    const root = resolve(directory);
    if (!existsSync(root)) mkdirSync(root, { recursive: true });
    if (!statSync(root).isDirectory()) throw new Error("選択した場所はフォルダーではありません。");
    if (existsSync(join(root, "workspace.json")) || existsSync(join(root, "project.sqlite3"))) throw new Error("このフォルダーには既にワークスペースがあります。『既存ワークスペースを開く』を使用してください。");
    for (const child of requiredDirectories) mkdirSync(join(root, child), { recursive: true });
    const id = randomUUID();
    writeFileSync(join(root, "workspace.json"), JSON.stringify({ id, name, schemaVersion: SCHEMA_VERSION, createdAt: new Date().toISOString() }, null, 2), { encoding: "utf8", flag: "wx" });
    this.open(root);
    this.database().prepare("INSERT INTO workspace_meta(id,name,schema_version) VALUES(?,?,?)").run(id, name, SCHEMA_VERSION);
    return this.summary();
  }

  open(directory: string): WorkspaceSummary {
    this.close();
    const root = resolve(directory);
    const descriptor = join(root, "workspace.json");
    if (!existsSync(descriptor)) throw new Error("workspace.jsonが見つかりません。");
    const parsed = JSON.parse(readFileSync(descriptor, "utf8")) as { id?: string; name?: string; schemaVersion?: number };
    if (!parsed.id || !parsed.name) throw new Error("workspace.jsonが不正です。");
    for (const child of requiredDirectories) mkdirSync(join(root, child), { recursive: true });
    const lockPath = join(root, `${basename(root)}.lock`);
    try { this.lockHandle = openSync(lockPath, "wx"); writeFileSync(this.lockHandle, JSON.stringify({ pid: process.pid, openedAt: new Date().toISOString() })); }
    catch { throw new Error("このワークスペースは別のプロセスで開かれています。異常終了後なら.lockファイルを確認してください。"); }
    this.lockPath = lockPath;
    this.directory = root;
    this.db = new Database(join(root, "project.sqlite3"));
    this.db.pragma("journal_mode = WAL"); this.db.pragma("foreign_keys = ON"); this.db.pragma("busy_timeout = 5000");
    this.db.exec(migration);
    const scalarColumns = this.db.prepare("PRAGMA table_info(scalar_results)").all() as Array<{ name: string }>;
    if (!scalarColumns.some((column) => column.name === "provenance_json")) this.db.exec("ALTER TABLE scalar_results ADD COLUMN provenance_json TEXT");
    return this.summary(parsed);
  }

  close(): void { if (this.db) this.db.close(); this.db = null; if (this.lockHandle !== null) closeSync(this.lockHandle); this.lockHandle = null; if (this.lockPath) rmSync(this.lockPath, { force: true }); this.lockPath = null; this.directory = null; }
  database(): Database.Database { if (!this.db) throw new Error("ワークスペースが開かれていません。"); return this.db; }
  root(): string { if (!this.directory) throw new Error("ワークスペースが開かれていません。"); return this.directory; }

  summary(fallback?: { id?: string; name?: string }): WorkspaceSummary {
    const meta = this.db?.prepare("SELECT id,name FROM workspace_meta LIMIT 1").get() as DbRow | undefined;
    const counts = this.db?.prepare("SELECT COUNT(DISTINCT d.id) fileCount, SUM(CASE WHEN s.status='review' THEN 1 ELSE 0 END) reviewCount, SUM(CASE WHEN s.status IN ('confirmed','corrected') THEN 1 ELSE 0 END) confirmedCount FROM documents d LEFT JOIN scalar_results s ON s.document_id=d.id").get() as DbRow | undefined;
    return { id: String(meta?.id ?? fallback?.id ?? ""), name: String(meta?.name ?? fallback?.name ?? ""), directory: this.root(), fileCount: Number(counts?.fileCount ?? 0), reviewCount: Number(counts?.reviewCount ?? 0), confirmedCount: Number(counts?.confirmedCount ?? 0) };
  }

  importFiles(paths: string[]): DocumentSummary[] {
    const db = this.database(); const root = this.root();
    const insert = db.transaction((sourcePaths: string[]) => sourcePaths.map((source) => {
      const absolute = resolve(source); if (!existsSync(absolute)) throw new Error(`${source} が見つかりません。`);
      const stat = statSync(absolute); if (!stat.isFile()) throw new Error(`${source} はファイルではありません。`);
      const ext = extname(absolute).toLowerCase(); if (![".pdf", ".png", ".jpg", ".jpeg"].includes(ext)) throw new Error(`${ext} は未対応です。`);
      const bytes = readFileSync(absolute); const hash = createHash("sha256").update(bytes).digest("hex"); const id = randomUUID();
      const relativePath = `files/${id}${ext}`; copyFileSync(absolute, join(root, relativePath));
      const mime = ext === ".pdf" ? "application/pdf" : ext === ".png" ? "image/png" : "image/jpeg";
      db.prepare("INSERT INTO documents(id,original_name,relative_path,sha256,size,mime_type,page_count,status) VALUES(?,?,?,?,?,?,?,?)").run(id, basename(absolute), relativePath, hash, stat.size, mime, 1, "imported");
      return db.prepare("SELECT id,original_name originalName,relative_path relativePath,mime_type mimeType,size,page_count pageCount,status,imported_at importedAt FROM documents WHERE id=?").get(id) as DocumentSummary;
    }));
    return insert(paths);
  }

  dashboard(): { workspace: WorkspaceSummary; documents: DocumentSummary[]; review: ReviewItem[]; tables: TableView[] } {
    const db = this.database();
    const documents = db.prepare("SELECT id,original_name originalName,relative_path relativePath,mime_type mimeType,size,page_count pageCount,status,imported_at importedAt FROM documents ORDER BY imported_at DESC").all() as DocumentSummary[];
    const reviewRows = db.prepare("SELECT s.id,s.document_id documentId,d.original_name documentName,s.key,s.label,s.raw_value rawValue,s.corrected_value correctedValue,s.normalized_value normalizedValue,s.normalized_unit unit,s.confidence,s.status,s.provenance_json provenanceJson FROM scalar_results s JOIN documents d ON d.id=s.document_id JOIN ocr_runs r ON r.id=s.run_id WHERE r.is_current=1 ORDER BY CASE s.status WHEN 'review' THEN 0 ELSE 1 END,s.created_at").all() as Array<ReviewItem & { provenanceJson: string | null }>;
    const review = reviewRows.map(({ provenanceJson, ...item }) => ({ ...item, provenance: provenanceJson ? JSON.parse(provenanceJson) : null } as ReviewItem));
    const rawTables = db.prepare("SELECT t.id,t.document_id documentId,t.table_key tableKey,t.name,t.columns_json columnsJson FROM table_instances t JOIN ocr_runs r ON r.id=t.run_id WHERE r.is_current=1").all() as Array<DbRow>;
    const tables = rawTables.map((table) => { const rows = db.prepare("SELECT id FROM table_rows WHERE table_id=? ORDER BY row_index").all(table.id) as Array<{ id: string }>; const columns = JSON.parse(String(table.columnsJson)) as string[]; return { id: String(table.id), documentId: String(table.documentId), tableKey: String(table.tableKey), name: String(table.name), columns, rows: rows.map((row) => { const cells = db.prepare("SELECT id,column_key columnKey,COALESCE(corrected_value,raw_value) value,normalized_value normalizedValue,confidence,status FROM table_cells WHERE row_id=?").all(row.id) as Array<DbRow>; return { id: row.id, cells: Object.fromEntries(cells.map((cell) => [String(cell.columnKey), { id: String(cell.id), value: String(cell.value ?? ""), normalizedValue: cell.normalizedValue === null ? null : String(cell.normalizedValue), confidence: Number(cell.confidence), status: String(cell.status) }])) }; }) } as TableView; });
    return { workspace: this.summary(), documents, review, tables };
  }

  correct(resultId: string, value: string, status: string): void {
    const db = this.database(); db.transaction(() => { const scalar = db.prepare("SELECT COALESCE(corrected_value,raw_value) value FROM scalar_results WHERE id=?").get(resultId) as DbRow | undefined; const cell = scalar ? undefined : db.prepare("SELECT COALESCE(corrected_value,raw_value) value FROM table_cells WHERE id=?").get(resultId) as DbRow | undefined; if (!scalar && !cell) throw new Error("対象の結果が見つかりません。"); const table = scalar ? "scalar_results" : "table_cells"; db.prepare(`UPDATE ${table} SET corrected_value=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(value, status, resultId); db.prepare("INSERT INTO corrections(id,result_type,result_id,previous_value,next_value,status) VALUES(?,?,?,?,?,?)").run(randomUUID(), scalar ? "scalar" : "cell", resultId, scalar?.value ?? cell?.value ?? null, value, status); })();
  }

  normalize(value: string, dimension: string, sourceUnit: string, targetUnit: string): string | null {
    const row = this.database().prepare("SELECT multiplier,offset,decimals FROM unit_catalog WHERE dimension=? AND source_unit=? AND target_unit=?").get(dimension, sourceUnit, targetUnit) as DbRow | undefined;
    if (!row) return null; try { const normalized = new Decimal(value).mul(String(row.multiplier)).add(String(row.offset)); return row.decimals === null ? normalized.toString() : normalized.toDecimalPlaces(Number(row.decimals)).toFixed(Number(row.decimals)); } catch { return null; }
  }
}
