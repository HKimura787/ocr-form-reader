import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import type { WorkspaceService } from "./workspace";
import type { AiAttempt } from "./ai";

type Db = Database.Database;
export type Reading = { text: string; confidence: number; requiresReview?: boolean };
export type TableResult = { rows: Record<string, Reading>[] };
const statusFor = (value: Reading) =>
  !value.requiresReview && value.text.trim() && value.confidence >= 0.92 ? "confirmed" : "review";

export function insertScalar(
  db: Db,
  runId: string,
  documentId: string,
  key: string,
  label: string,
  value: Reading,
  provenance: object,
) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO scalar_results(id,run_id,document_id,key,label,raw_value,confidence,status,provenance_json)
    VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    runId,
    documentId,
    key,
    label,
    value.text,
    value.confidence,
    statusFor(value),
    JSON.stringify(value.requiresReview ? { ...provenance, requiresReview: true } : provenance),
  );
  return id;
}

export function insertTable(
  db: Db,
  runId: string,
  documentId: string,
  key: string,
  label: string,
  columns: string[],
  result: TableResult,
) {
  const id = randomUUID();
  db.prepare(
    "INSERT INTO table_instances(id,run_id,document_id,table_key,name,columns_json) VALUES(?,?,?,?,?,?)",
  ).run(id, runId, documentId, key, label, JSON.stringify(columns));
  const addRow = db.prepare("INSERT INTO table_rows(id,table_id,row_index) VALUES(?,?,?)");
  const addCell = db.prepare(
    "INSERT INTO table_cells(id,row_id,column_key,raw_value,confidence,status) VALUES(?,?,?,?,?,?)",
  );
  result.rows.forEach((row, index) => {
    const rowId = randomUUID();
    addRow.run(rowId, id, index);
    for (const column of columns) {
      const cell = row[column] ?? { text: "", confidence: 0 };
      addCell.run(randomUUID(), rowId, column, cell.text, cell.confidence, statusFor(cell));
    }
  });
  return id;
}

type Source = {
  relativePath: string;
  status: string;
  pendingAppend: string | null;
  size: number;
  mtimeMs: number;
};
type Request = { documentId: string; templateId?: string; append?: string; crop?: object };
type Save<T> = (runId: string) => T;

// Worker calls can yield to other IPC messages. Publish results only in a synchronous transaction.
export async function runOcr<T>(
  workspace: WorkspaceService,
  request: Request,
  read: (path: string) => Promise<Save<T>>,
): Promise<T> {
  const db = workspace.database();
  const { documentId, templateId, append, crop } = request;
  const source = db
    .prepare(
      "SELECT relative_path relativePath,status,pending_append pendingAppend,size,mtime_ms mtimeMs FROM documents WHERE id=? AND missing_at IS NULL",
    )
    .get(documentId) as Source | undefined;
  if (!source) throw new Error("帳票が見つかりません。");
  if (source.status === "processing") throw new Error("この帳票は処理中です。");
  const path = join(workspace.root(), source.relativePath);
  const current = db
    .prepare("SELECT id,status FROM ocr_runs WHERE document_id=? AND is_current=1")
    .get(documentId) as { id: string; status: string } | undefined;
  if (append) {
    // Only a retry of the same operation can release an append failure. A failed replacement
    // leaves its previous completed run visible for review, never as a base for additions.
    const retry = source.status === "error" && source.pendingAppend === append;
    const canExtend = current
      ? ["review", "confirmed", "corrected"].includes(source.status)
      : ["queued", "imported"].includes(source.status);
    if ((!retry && !canExtend) || (current && current.status !== "completed")) {
      throw new Error(
        source.status === "error" && source.pendingAppend
          ? "失敗した追加読取と同じ種類、ページ、キーで再試行するか、全体を再読取してください。"
          : "この帳票には追加できません。全体を再読取してください。",
      );
    }
  }

  const runId = append && current ? current.id : randomUUID();
  db.prepare(
    "UPDATE documents SET status='processing',pending_append=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
  ).run(append ?? null, documentId);
  try {
    const save = await read(path);
    const file = statSync(path);
    if (file.size !== source.size || Math.trunc(file.mtimeMs) !== source.mtimeMs) {
      db.prepare("UPDATE documents SET status='stale' WHERE id=?").run(documentId);
      throw new Error("原本が変更されました。再スキャンして読み取り直してください。");
    }
    return db.transaction(() => {
      if (!append || !current) {
        db.prepare("UPDATE ocr_runs SET is_current=0 WHERE document_id=? AND is_current=1").run(documentId);
        db.prepare(
          "INSERT INTO ocr_runs(id,document_id,template_revision_id,status,is_current) VALUES(?,?,?,'completed',1)",
        ).run(runId, documentId, templateId ?? null);
      }
      const result = save(runId);
      const updated = db
        .prepare(
          "UPDATE documents SET status='review',pending_append=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='processing'",
        )
        .run(documentId);
      if (!updated.changes) throw new Error("原本の状態が変わりました。読み取り直してください。");
      return result;
    })();
  } catch (error) {
    if (!db.open) throw error;
    const attempts = (error as { attempts?: AiAttempt[] })?.attempts ?? [];
    const last = attempts.at(-1);
    db.transaction(() => {
      db.prepare(
        `INSERT INTO ocr_runs(id,document_id,template_revision_id,status,is_current,error,provider,model,usage_json,latency_ms,consented_crop_json)
        VALUES(?,?,?,'failed',0,?,?,?,?,?,?)`,
      ).run(
        randomUUID(),
        documentId,
        templateId ?? null,
        error instanceof Error ? error.message.slice(0, 500) : "OCR error",
        last?.provider ?? null,
        last?.model ?? null,
        crop ? JSON.stringify({ attempts }) : null,
        crop ? attempts.reduce((n, a) => n + a.latencyMs, 0) : null,
        crop ? JSON.stringify(crop) : null,
      );
      db.prepare(
        "UPDATE documents SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='processing'",
      ).run(source.status === "stale" ? "stale" : "error", documentId);
    })();
    throw error;
  }
}

// Called only after acquiring the workspace lock. Older versions published the candidate before reading.
export function recoverInterruptedOcr(db: Db) {
  db.transaction(() => {
    const interrupted = db
      .prepare(
        `SELECT DISTINCT document_id AS id FROM ocr_runs
      WHERE is_current=1 AND status IN ('processing','failed')`,
      )
      .all() as { id: string }[];
    for (const { id } of interrupted) {
      db.prepare("UPDATE ocr_runs SET is_current=0 WHERE document_id=? AND is_current=1").run(id);
      db.prepare(
        `UPDATE ocr_runs SET is_current=1 WHERE id=(
        SELECT id FROM ocr_runs WHERE document_id=? AND status='completed'
        ORDER BY created_at DESC,rowid DESC LIMIT 1
      )`,
      ).run(id);
      db.prepare("UPDATE documents SET status='error' WHERE id=? AND status NOT IN ('stale','missing')").run(id);
    }
    db.exec(`UPDATE documents SET status='error' WHERE status='processing';
      UPDATE ocr_runs SET status='failed',error='処理が中断されました' WHERE status='processing';
      UPDATE batch_items SET status='error',error='処理が中断されました' WHERE status IN ('processing','queued');
      UPDATE batches SET status='failed' WHERE status='processing';`);
  })();
}

const blocked: Record<string, string> = {
  processing: "OCR処理中です",
  error: "OCRに失敗しました。再実行してください",
  missing: "原本が見つかりません",
  stale: "原本が変更されました。再読取してください",
  skipped: "スキップされています",
  queued: "未処理です",
};

export function exportBlockReason(db: Db, documentId?: string): string | null {
  const documents = db
    .prepare(
      `WITH fields AS (
    SELECT run_id,status FROM scalar_results
    UNION ALL SELECT t.run_id,c.status FROM table_instances t
      JOIN table_rows tr ON tr.table_id=t.id JOIN table_cells c ON c.row_id=tr.id
  )
  SELECT d.relative_path AS path,d.status,d.missing_at AS missing,r.status AS runStatus,
    EXISTS (
      SELECT 1 FROM template_regions tr
      WHERE tr.template_id=r.template_revision_id AND json_extract(tr.config_json,'$.required')=1
      AND ((tr.kind='scalar' AND NOT EXISTS (
        SELECT 1 FROM scalar_results s WHERE s.run_id=r.id AND s.key=tr.key
          AND trim(COALESCE(s.corrected_value,s.raw_value),' '||char(9,10,13,12288))<>''
      )) OR (tr.kind='table' AND NOT EXISTS (
        SELECT 1 FROM table_instances t JOIN table_rows row ON row.table_id=t.id
        WHERE t.run_id=r.id AND t.table_key=tr.key
      )))
    ) AS requiredMissing,
    COUNT(f.status) AS fields, SUM(CASE WHEN f.status NOT IN ('confirmed','corrected') THEN 1 ELSE 0 END) AS pending
  FROM documents d LEFT JOIN ocr_runs r ON r.document_id=d.id AND r.is_current=1
    LEFT JOIN fields f ON f.run_id=r.id
  WHERE (? IS NULL OR d.id=?) GROUP BY d.id,r.id ORDER BY d.relative_path`,
    )
    .all(documentId ?? null, documentId ?? null) as Array<{
    path: string;
    status: string;
    missing: string | null;
    runStatus: string | null;
    fields: number;
    pending: number;
    requiredMissing: number;
  }>;
  if (!documents.length) return "出力できる帳票がありません。";
  for (const doc of documents) {
    let reason = "";
    if (doc.missing) reason = blocked.missing;
    else if (!["review", "confirmed", "corrected"].includes(doc.status))
      reason = blocked[doc.status] ?? "未処理です";
    else if (doc.runStatus !== "completed") reason = "OCRが正常に完了していません";
    else if (doc.requiredMissing) reason = "必須項目が空です";
    else if (!doc.fields) reason = "読取結果がありません";
    else if (doc.pending) reason = `未確認の項目が${doc.pending}件あります`;
    if (reason) return `${doc.path}：${reason}。`;
  }
  return null;
}
