import Database from "better-sqlite3";
import { recoverInterruptedOcr } from "./ocr-session";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import Decimal from "decimal.js";
import type { DocumentSummary, ReviewItem, TableView, TemplateView, TreePatch, WorkspaceSummary } from "./contracts";

const SCHEMA_VERSION = 1;
const APP_DIRECTORY = ".ocr-form-reader";
export function diffDocumentSummaries(before:readonly DocumentSummary[],after:readonly DocumentSummary[]):TreePatch[]{const previous=new Map(before.map((document)=>[document.id,document]));const current=new Map(after.map((document)=>[document.id,document]));const patches:TreePatch[]=[];for(const document of after){const old=previous.get(document.id);if(!old||JSON.stringify(old)!==JSON.stringify(document))patches.push({type:"upsert",document});}for(const document of before)if(!current.has(document.id))patches.push({type:"remove",documentId:document.id});return patches;}
const MANAGEMENT_DIRECTORIES = ["cache", "exports", "logs", "backups", "legacy-managed-files"] as const;
const supportedExtensions = new Set([".pdf", ".png", ".jpg", ".jpeg"]);
const ignoredNames = new Set([APP_DIRECTORY, ".DS_Store", "Thumbs.db", "desktop.ini"]);
const mimeFor = (name: string) => extname(name).toLowerCase() === ".pdf" ? "application/pdf" : extname(name).toLowerCase() === ".png" ? "image/png" : "image/jpeg";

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
CREATE TABLE IF NOT EXISTS templates(id TEXT PRIMARY KEY,name TEXT NOT NULL,scope_path TEXT NOT NULL DEFAULT '',revision INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'draft',source_document_id TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS template_regions(id TEXT PRIMARY KEY,template_id TEXT NOT NULL REFERENCES templates(id),page INTEGER NOT NULL DEFAULT 0,key TEXT NOT NULL,label TEXT NOT NULL,kind TEXT NOT NULL,bbox_json TEXT NOT NULL,config_json TEXT NOT NULL DEFAULT '{}',sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY,template_id TEXT NOT NULL REFERENCES templates(id),status TEXT NOT NULL,filter_json TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS batch_items(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES batches(id),document_id TEXT NOT NULL REFERENCES documents(id),ordinal INTEGER NOT NULL,status TEXT NOT NULL,error TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
PRAGMA user_version=2;`;

type DbRow = Record<string, string | number | null>;
export type MigrationItem = { source: string; destination: string; kind: "file" | "directory" | "managed-document" };
export type MigrationReport = { required: boolean; root: string; items: MigrationItem[]; conflicts: string[]; warnings: string[]; completed: boolean };

function copyDirectory(source: string, destination: string): void {
  mkdirSync(destination, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name); const to = join(destination, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) copyDirectory(from, to);
    else if (entry.isFile()) copyFileSync(from, to, 0);
  }
}

export class WorkspaceService {
  private db: Database.Database | null = null;
  private directory: string | null = null;
  private lockPath: string | null = null;
  private lockHandle: number | null = null;
  private managementDirectory: string | null = null;
  private watcher: FSWatcher | null = null;
  private treePatchListeners = new Set<(patches:TreePatch[])=>void>();
  private scanTimer: NodeJS.Timeout | null = null;

  inspect(directory: string): { kind: "workspace" | "directory" | "missing"; directory: string } {
    const root = resolve(directory);
    if (!existsSync(root)) return { kind: "missing", directory: root };
    if (!statSync(root).isDirectory()) throw new Error("選択した場所はフォルダーではありません。");
    return { kind: existsSync(join(root, APP_DIRECTORY, "workspace.json")) || existsSync(join(root, "workspace.json")) ? "workspace" : "directory", directory: root };
  }

  inspectMigration(directory: string): MigrationReport {
    const root = resolve(directory); const management = join(root, APP_DIRECTORY); const items: MigrationItem[] = []; const conflicts: string[] = []; const warnings: string[] = [];
    if (!existsSync(root) || !statSync(root).isDirectory()) return { required: false, root, items, conflicts, warnings: ["フォルダーが見つかりません。"], completed: false };
    const add = (source: string, destination: string, kind: MigrationItem["kind"]) => { if (!existsSync(source)) return; items.push({ source, destination, kind }); if (existsSync(destination)) conflicts.push(destination); };
    add(join(root, "workspace.json"), join(management, "workspace.json"), "file");
    add(join(root, "project.sqlite3"), join(management, "project.sqlite3"), "file");
    for (const name of ["cache", "exports", "logs"] as const) add(join(root, name), join(management, name), "directory");
    const legacyDb = join(root, "project.sqlite3");
    if (existsSync(legacyDb) && existsSync(join(root, "files"))) {
      try {
        const db = new Database(legacyDb, { readonly: true, fileMustExist: true });
        const hasDocuments = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='documents'").get());
        if (hasDocuments) {
          const rows = db.prepare("SELECT relative_path relativePath FROM documents WHERE relative_path LIKE 'files/%'").all() as Array<{ relativePath: string }>;
          for (const row of rows) {
            const normalized = row.relativePath.replaceAll("\\", "/");
            if (!/^files\/[0-9a-f-]{36}\.(pdf|png|jpe?g)$/i.test(normalized)) { warnings.push(`管理物と確認できないため移行しません: ${row.relativePath}`); continue; }
            const source = join(root, ...normalized.split("/"));
            if (existsSync(source)) add(source, join(management, "legacy-managed-files", basename(source)), "managed-document");
          }
        }
        db.close();
      } catch (error) { warnings.push(`旧DBを検査できません: ${error instanceof Error ? error.message : String(error)}`); }
    }
    return { required: items.length > 0, root, items, conflicts: [...new Set(conflicts)], warnings, completed: false };
  }

  executeMigration(directory: string): MigrationReport {
    const report = this.inspectMigration(directory); if (!report.required) return { ...report, completed: true };
    if (report.conflicts.length) throw new Error(`移行先に競合があります。既存ファイルを確認してください:\n${report.conflicts.join("\n")}`);
    const root = report.root; const management = join(root, APP_DIRECTORY); const staging = join(management, ".migration-staging"); const backup = join(management, "backups", `legacy-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    mkdirSync(staging, { recursive: true }); mkdirSync(backup, { recursive: true });
    try {
      for (const item of report.items) {
        const staged = join(staging, relative(management, item.destination));
        mkdirSync(dirname(staged), { recursive: true });
        if (item.kind === "directory") copyDirectory(item.source, staged); else copyFileSync(item.source, staged);
        const backupPath = join(backup, relative(root, item.source)); mkdirSync(dirname(backupPath), { recursive: true });
        if (item.kind === "directory") copyDirectory(item.source, backupPath); else copyFileSync(item.source, backupPath);
      }
      for (const item of report.items) {
        const staged = join(staging, relative(management, item.destination)); mkdirSync(dirname(item.destination), { recursive: true });
        if (item.kind === "directory") copyDirectory(staged, item.destination); else copyFileSync(staged, item.destination);
      }
      const databasePath = join(management, "project.sqlite3");
      if (existsSync(databasePath)) {
        const db = new Database(databasePath); const hasDocuments = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='documents'").get());
        if (hasDocuments) db.transaction(() => { for (const item of report.items.filter((candidate) => candidate.kind === "managed-document")) { const oldPath = relative(root, item.source).split(sep).join("/"); const newPath = relative(root, item.destination).split(sep).join("/"); db.prepare("UPDATE documents SET relative_path=?,path_key=?,source_mode='managed',updated_at=CURRENT_TIMESTAMP WHERE relative_path=?").run(newPath, process.platform === "win32" ? newPath.toLocaleLowerCase("en-US") : newPath, oldPath); } })();
        db.pragma("integrity_check"); db.close();
      }
      const descriptor = JSON.parse(readFileSync(join(management, "workspace.json"), "utf8")) as { id?: string; name?: string }; if (!descriptor.id || !descriptor.name) throw new Error("移行後のworkspace.jsonが不正です。");
      for (const item of report.items) rmSync(item.source, { recursive: item.kind === "directory", force: true });
      const legacyFiles = join(root, "files"); if (existsSync(legacyFiles) && readdirSync(legacyFiles).length === 0) rmSync(legacyFiles, { recursive: true, force: true });
      rmSync(staging, { recursive: true, force: true }); return { ...report, completed: true };
    } catch (error) { rmSync(staging, { recursive: true, force: true }); throw new Error(`ワークスペース移行に失敗しました。旧データは削除していません。${error instanceof Error ? ` ${error.message}` : ""}`); }
  }

  create(directory: string, name: string): WorkspaceSummary {
    const root = resolve(directory);
    if (!existsSync(root)) mkdirSync(root, { recursive: true });
    if (!statSync(root).isDirectory()) throw new Error("選択した場所はフォルダーではありません。");
    const management = join(root, APP_DIRECTORY);
    if (existsSync(join(management, "workspace.json")) || existsSync(join(root, "workspace.json"))) throw new Error("このフォルダーには既にワークスペースがあります。『既存ワークスペースを開く』を使用してください。");
    mkdirSync(management, { recursive: true }); for (const child of MANAGEMENT_DIRECTORIES) mkdirSync(join(management, child), { recursive: true });
    const id = randomUUID();
    writeFileSync(join(management, "workspace.json"), JSON.stringify({ id, name, schemaVersion: 2, createdAt: new Date().toISOString() }, null, 2), { encoding: "utf8", flag: "wx" });
    this.open(root);
    this.database().prepare("INSERT INTO workspace_meta(id,name,schema_version) VALUES(?,?,?)").run(id, name, SCHEMA_VERSION);
    return this.summary();
  }

  open(directory: string): WorkspaceSummary {
    this.close();
    const root = resolve(directory);
    const migrationReport = this.inspectMigration(root); if (migrationReport.required) this.executeMigration(root);
    const management = join(root, APP_DIRECTORY); mkdirSync(management, { recursive: true });
    const descriptor = join(management, "workspace.json");
    if (!existsSync(descriptor)) throw new Error("workspace.jsonが見つかりません。");
    const parsed = JSON.parse(readFileSync(descriptor, "utf8")) as { id?: string; name?: string; schemaVersion?: number };
    if (!parsed.id || !parsed.name) throw new Error("workspace.jsonが不正です。");
    for (const child of MANAGEMENT_DIRECTORIES) mkdirSync(join(management, child), { recursive: true });
    const databasePath = join(management, "project.sqlite3");
    const lockPath = join(management, "project.lock");
    try { this.lockHandle = openSync(lockPath, "wx"); writeFileSync(this.lockHandle, JSON.stringify({ pid: process.pid, openedAt: new Date().toISOString() })); }
    catch { throw new Error("このワークスペースは別のプロセスで開かれています。異常終了後なら.lockファイルを確認してください。"); }
    this.lockPath = lockPath;
    this.directory = root;
    this.managementDirectory = management;
    this.db = new Database(databasePath);
    this.db.pragma("journal_mode = WAL"); this.db.pragma("foreign_keys = ON"); this.db.pragma("busy_timeout = 5000");
    this.db.exec(migration);
    const scalarColumns = this.db.prepare("PRAGMA table_info(scalar_results)").all() as Array<{ name: string }>;
    if (!scalarColumns.some((column) => column.name === "provenance_json")) this.db.exec("ALTER TABLE scalar_results ADD COLUMN provenance_json TEXT");
    const documentColumns = this.db.prepare("PRAGMA table_info(documents)").all() as Array<{ name: string }>;
    for (const [name, definition] of [["path_key","TEXT"],["mtime_ms","INTEGER"],["missing_at","TEXT"],["pending_append","TEXT"],["source_mode","TEXT NOT NULL DEFAULT 'referenced'"]] as const) if (!documentColumns.some((column) => column.name === name)) this.db.exec(`ALTER TABLE documents ADD COLUMN ${name} ${definition}`);
    const correctionColumns = this.db.prepare("PRAGMA table_info(corrections)").all() as Array<{name:string}>; if(!correctionColumns.some((column)=>column.name==="sequence"))this.db.exec("ALTER TABLE corrections ADD COLUMN sequence INTEGER");if(!correctionColumns.some((column)=>column.name==="undo_of"))this.db.exec("ALTER TABLE corrections ADD COLUMN undo_of TEXT");
    recoverInterruptedOcr(this.db);
    this.scanProject(); this.startWatcher();
    return this.summary(parsed);
  }

  close(): void { this.watcher?.close(); this.watcher = null; if (this.scanTimer) clearTimeout(this.scanTimer); this.scanTimer = null; if (this.db) this.db.close(); this.db = null; if (this.lockHandle !== null) closeSync(this.lockHandle); this.lockHandle = null; if (this.lockPath) rmSync(this.lockPath, { force: true }); this.lockPath = null; this.directory = null; this.managementDirectory = null; }
  database(): Database.Database { if (!this.db) throw new Error("ワークスペースが開かれていません。"); return this.db; }
  root(): string { if (!this.directory) throw new Error("ワークスペースが開かれていません。"); return this.directory; }
  managementRoot(): string { if (!this.managementDirectory) throw new Error("ワークスペースが開かれていません。"); return this.managementDirectory; }

  scanProject(): DocumentSummary[] {
    const root = this.root(); const db = this.database(); const found = new Set<string>();
    const visit = (directory: string) => { for (const entry of readdirSync(directory, { withFileTypes: true })) { if (ignoredNames.has(entry.name) || entry.name.startsWith(".")) continue; const absolute = join(directory, entry.name); if (entry.isSymbolicLink()) continue; if (entry.isDirectory()) { visit(absolute); continue; } if (!entry.isFile() || !supportedExtensions.has(extname(entry.name).toLowerCase())) continue; const rel = relative(root, absolute).split(sep).join("/"); const key = process.platform === "win32" ? rel.toLocaleLowerCase("en-US") : rel; found.add(key); const stat = statSync(absolute); const existing = db.prepare("SELECT id,size,mtime_ms mtimeMs FROM documents WHERE path_key=? OR relative_path=?").get(key, rel) as { id: string; size: number; mtimeMs: number | null } | undefined; if (existing) { const changed = existing.size !== stat.size || Number(existing.mtimeMs ?? 0) !== Math.trunc(stat.mtimeMs); db.prepare("UPDATE documents SET relative_path=?,path_key=?,original_name=?,size=?,mtime_ms=?,missing_at=NULL,status=CASE WHEN ? OR missing_at IS NOT NULL THEN 'stale' ELSE status END,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(rel,key,entry.name,stat.size,Math.trunc(stat.mtimeMs),changed ? 1 : 0,existing.id); } else { db.prepare("INSERT INTO documents(id,original_name,relative_path,path_key,sha256,size,mtime_ms,mime_type,page_count,status,source_mode) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(randomUUID(),entry.name,rel,key,"",stat.size,Math.trunc(stat.mtimeMs),mimeFor(entry.name),1,"queued","referenced"); } } };
    visit(root); const referenced = db.prepare("SELECT id,path_key pathKey FROM documents WHERE source_mode='referenced'").all() as Array<{id:string;pathKey:string|null}>; for (const item of referenced) if (!item.pathKey || !found.has(item.pathKey)) db.prepare("UPDATE documents SET status='missing',missing_at=COALESCE(missing_at,CURRENT_TIMESTAMP),updated_at=CURRENT_TIMESTAMP WHERE id=?").run(item.id);
    return this.dashboard().documents;
  }
  onTreePatches(listener:(patches:TreePatch[])=>void):()=>void{this.treePatchListeners.add(listener);return()=>this.treePatchListeners.delete(listener);}

  private startWatcher(): void {
    this.watcher?.close();
    const scheduleScan = () => {
      if (this.scanTimer) clearTimeout(this.scanTimer);
      this.scanTimer = setTimeout(() => {
        this.scanTimer = null;
        if (!this.db) return;
        try {
          const before = this.dashboard().documents;
          const patches = diffDocumentSummaries(before, this.scanProject());
          if (patches.length) for (const listener of this.treePatchListeners) listener(patches);
        } catch { /* A transient rename is reconciled by the next event or manual scan. */ }
      }, 400);
    };
    try {
      this.watcher = watch(this.root(), { recursive: true }, (_event, filename) => {
        const parts = String(filename ?? "").split(sep);
        if (parts.some(part => part.startsWith("."))) return;
        scheduleScan();
      });
    } catch { this.watcher = null; }
    // macOS can miss changes between the initial scan and FSEvents starting delivery.
    scheduleScan();
  }

  templates(): TemplateView[] {
    const db = this.database(); const rows = db.prepare("SELECT id,name,scope_path scopePath,revision,status,source_document_id sourceDocumentId FROM templates ORDER BY revision DESC").all() as Array<Omit<TemplateView,"regions">>;
    return rows.map((template) => ({ ...template, regions: (db.prepare("SELECT id,page,key,label,kind,bbox_json bboxJson,config_json configJson FROM template_regions WHERE template_id=? ORDER BY sort_order").all(template.id) as Array<{id:string;page:number;key:string;label:string;kind:"scalar"|"table";bboxJson:string;configJson:string}>).map((region) => ({ id: region.id, page: region.page, key: region.key, label: region.label, kind: region.kind, bbox: JSON.parse(region.bboxJson), config: JSON.parse(region.configJson) })) }));
  }

  saveTemplate(input: { id?: string; name: string; scopePath: string; sourceDocumentId: string; status: "draft"|"ready"; regions: Array<{page:number;key:string;label:string;kind:"scalar"|"table";bbox:{x:number;y:number;w:number;h:number};config:Record<string,unknown>}> }): TemplateView {
    const db = this.database(); const existing=input.id&&input.status==="draft"?db.prepare("SELECT id,revision FROM templates WHERE id=? AND status='draft' AND source_document_id=?").get(input.id,input.sourceDocumentId) as {id:string;revision:number}|undefined:undefined; const revision=existing?.revision??Number((db.prepare("SELECT MAX(revision) value FROM templates WHERE scope_path=?").get(input.scopePath) as {value:number|null}).value ?? 0)+1; const id=existing?.id??randomUUID();
    db.transaction(() => {
      if(existing){
        db.prepare("UPDATE templates SET name=?,scope_path=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(input.name,input.scopePath,id);
        db.prepare("DELETE FROM template_regions WHERE template_id=?").run(id);
        db.prepare("UPDATE template_revisions SET name=?,definition_json=? WHERE id=? AND revision=?").run(input.name,JSON.stringify({...input,id}),id,revision);
      }else{
        if(input.status==="ready"){
          db.prepare("UPDATE templates SET status='superseded',updated_at=CURRENT_TIMESTAMP WHERE scope_path=? AND status='ready'").run(input.scopePath);
          db.prepare("UPDATE templates SET status='superseded',updated_at=CURRENT_TIMESTAMP WHERE source_document_id=? AND status='draft'").run(input.sourceDocumentId);
        }
        db.prepare("INSERT INTO templates(id,name,scope_path,revision,status,source_document_id) VALUES(?,?,?,?,?,?)").run(id,input.name,input.scopePath,revision,input.status,input.sourceDocumentId);
        db.prepare("INSERT INTO template_revisions(id,revision,name,definition_json,is_current) VALUES(?,?,?,?,?)").run(id,revision,input.name,JSON.stringify({...input,id}),input.status === "ready" ? 1 : 0);
      }
      input.regions.forEach((region,index) => db.prepare("INSERT INTO template_regions(id,template_id,page,key,label,kind,bbox_json,config_json,sort_order) VALUES(?,?,?,?,?,?,?,?,?)").run(randomUUID(),id,region.page,region.key,region.label,region.kind,JSON.stringify(region.bbox),JSON.stringify(region.config),index));
    })();
    return this.templates().find((template) => template.id === id)!;
  }

  summary(fallback?: { id?: string; name?: string }): WorkspaceSummary {
    const meta = this.db?.prepare("SELECT id,name FROM workspace_meta LIMIT 1").get() as DbRow | undefined;
    const counts = this.db?.prepare("SELECT COUNT(DISTINCT d.id) fileCount, SUM(CASE WHEN s.status='review' THEN 1 ELSE 0 END) reviewCount, SUM(CASE WHEN s.status IN ('confirmed','corrected') THEN 1 ELSE 0 END) confirmedCount FROM documents d LEFT JOIN ocr_runs r ON r.document_id=d.id AND r.is_current=1 LEFT JOIN scalar_results s ON s.run_id=r.id").get() as DbRow | undefined;
    return { id: String(meta?.id ?? fallback?.id ?? ""), name: String(meta?.name ?? fallback?.name ?? ""), directory: this.root(), fileCount: Number(counts?.fileCount ?? 0), reviewCount: Number(counts?.reviewCount ?? 0), confirmedCount: Number(counts?.confirmedCount ?? 0) };
  }

  dashboard(): { workspace: WorkspaceSummary; documents: DocumentSummary[]; review: ReviewItem[]; tables: TableView[] } {
    const db = this.database();
    const documents = db.prepare("SELECT id,original_name originalName,relative_path relativePath,mime_type mimeType,size,page_count pageCount,status,imported_at importedAt FROM documents ORDER BY imported_at DESC").all() as DocumentSummary[];
    const reviewRows = db.prepare("SELECT s.id,s.document_id documentId,d.original_name documentName,s.key,s.label,s.raw_value rawValue,s.corrected_value correctedValue,s.normalized_value normalizedValue,s.normalized_unit unit,s.confidence,s.status,s.provenance_json provenanceJson FROM scalar_results s JOIN documents d ON d.id=s.document_id JOIN ocr_runs r ON r.id=s.run_id WHERE r.is_current=1 ORDER BY CASE s.status WHEN 'review' THEN 0 ELSE 1 END,s.created_at").all() as Array<ReviewItem & { provenanceJson: string | null }>;
    const review = reviewRows.map(({ provenanceJson, ...item }) => ({ ...item, provenance: provenanceJson ? JSON.parse(provenanceJson) : null } as ReviewItem));
    const rawTables = db.prepare("SELECT r.template_revision_id templateId,t.id,t.document_id documentId,t.table_key tableKey,t.name,t.columns_json columnsJson FROM table_instances t JOIN ocr_runs r ON r.id=t.run_id WHERE r.is_current=1").all() as Array<DbRow>;
    const tables = rawTables.map((table) => { const rows = db.prepare("SELECT id FROM table_rows WHERE table_id=? ORDER BY row_index").all(table.id) as Array<{ id: string }>; const columns = JSON.parse(String(table.columnsJson)) as string[]; return { templateId: table.templateId ? String(table.templateId) : undefined, id: String(table.id), documentId: String(table.documentId), tableKey: String(table.tableKey), name: String(table.name), columns, rows: rows.map((row) => { const cells = db.prepare("SELECT id,column_key columnKey,raw_value rawValue,COALESCE(corrected_value,raw_value) value,normalized_value normalizedValue,confidence,status FROM table_cells WHERE row_id=?").all(row.id) as Array<DbRow>; return { id: row.id, cells: Object.fromEntries(cells.map((cell) => [String(cell.columnKey), { id: String(cell.id), rawValue: String(cell.rawValue ?? ""), value: String(cell.value ?? ""), normalizedValue: cell.normalizedValue === null ? null : String(cell.normalizedValue), confidence: Number(cell.confidence), status: String(cell.status) }])) }; }) } as TableView; });
    return { workspace: this.summary(), documents, review, tables };
  }

  correct(resultId: string, value: string, status: string, undoOf?: string): string {
    const db = this.database(); const correctionId=randomUUID(); db.transaction(() => { const scalar = db.prepare("SELECT COALESCE(corrected_value,raw_value) value FROM scalar_results WHERE id=?").get(resultId) as DbRow | undefined; const cell = scalar ? undefined : db.prepare("SELECT COALESCE(corrected_value,raw_value) value FROM table_cells WHERE id=?").get(resultId) as DbRow | undefined; if (!scalar && !cell) throw new Error("対象の結果が見つかりません。"); const table = scalar ? "scalar_results" : "table_cells"; db.prepare(`UPDATE ${table} SET corrected_value=?,normalized_value=NULL,normalized_unit=NULL,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(value, status, resultId); const sequence=Number((db.prepare("SELECT MAX(sequence) value FROM corrections WHERE result_id=?").get(resultId) as {value:number|null}).value??0)+1; db.prepare("INSERT INTO corrections(id,result_type,result_id,previous_value,next_value,status,sequence,undo_of) VALUES(?,?,?,?,?,?,?,?)").run(correctionId, scalar ? "scalar" : "cell", resultId, scalar?.value ?? cell?.value ?? null, value, status,sequence,undoOf??null); })(); return correctionId;
  }

  normalize(value: string, dimension: string, sourceUnit: string, targetUnit: string): string | null {
    const row = this.database().prepare("SELECT multiplier,offset,decimals FROM unit_catalog WHERE dimension=? AND source_unit=? AND target_unit=?").get(dimension, sourceUnit, targetUnit) as DbRow | undefined;
    if (!row) return null; try { const normalized = new Decimal(value).mul(String(row.multiplier)).add(String(row.offset)); return row.decimals === null ? normalized.toString() : normalized.toDecimalPlaces(Number(row.decimals)).toFixed(Number(row.decimals)); } catch { return null; }
  }
}
