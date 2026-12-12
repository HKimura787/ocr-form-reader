import { randomUUID } from "node:crypto";
import {
  aggregateDefinitionSchema,
  correctionSchema,
  exportPreviewSchema,
  exportRequestSchema,
  processDocumentSchema,
  processTableSchema,
  templateSaveSchema,
} from "./contracts";
import { confirmedRowsForMode, writeCsvAtomic } from "./csv";
import type { WorkspaceService } from "./workspace";
import type { OcrWorkerClient } from "./worker";
import { previewUrl } from "./preview";
import {
  exportBlockReason,
  insertScalar,
  insertTable,
  runOcr,
  type Reading,
  type TableResult,
} from "./ocr-session";

function uniqueKeys(items: Array<{ key: string }>) {
  if (new Set(items.map((item) => item.key)).size !== items.length)
    throw new Error("キーが重複しています。別のキーを指定してください。");
}

function checkTemplateKeys(
  regions: Array<{ key: string; kind: string; config: { table?: { columns: { key: string }[] } } }>,
) {
  uniqueKeys(regions);
  for (const region of regions) {
    if (region.kind === "table" && region.config.table) uniqueKeys(region.config.table.columns);
  }
}

// These handlers are transport independent. The host chooses which operations to expose
// and supplies file destinations rather than trusting paths from a browser.
export function registerOperations(
  handle: (name: string, fn: (event: unknown, ...args: unknown[]) => unknown) => void,
  workspace: WorkspaceService,
  worker: OcrWorkerClient,
): void {
  handle("ocr:health", () => worker.request({ op: "health" }));
  handle("project:scan", () => workspace.scanProject());
  handle("document:mark", (_event, raw: unknown) => {
    const input = raw as { documentId?: string; status?: string };
    if (!input.documentId || !["skipped", "confirmed"].includes(input.status ?? ""))
      throw new Error("invalid document status");
    const db = workspace.database();
    if (input.status === "confirmed") {
      const reason = exportBlockReason(db, input.documentId);
      if (reason) throw new Error(reason);
    }
    const updated = db
      .prepare(
        "UPDATE documents SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status NOT IN ('processing','missing','stale','error')",
      )
      .run(input.status, input.documentId);
    if (!updated.changes) throw new Error("帳票の状態を変更できません。");
  });
  handle("file:preview-url", (_event, documentId: unknown, page?: unknown) =>
    previewUrl(workspace, worker, documentId, page),
  );
  handle("template:list", () => workspace.templates());
  handle("template:save", (_event, raw: unknown) => {
    const input = templateSaveSchema.parse(raw);
    if (input.status === "ready") checkTemplateKeys(input.regions);
    return workspace.saveTemplate(input);
  });
  handle("template:apply", async (_event, raw: unknown) => {
    const input = raw as { templateId?: string; currentDocumentId?: string };
    if (!input.templateId || !input.currentDocumentId)
      throw new Error("templateId/currentDocumentId required");
    const template = workspace.templates().find((item) => item.id === input.templateId);
    if (!template || template.status !== "ready") throw new Error("確定済みテンプレートが見つかりません。");
    const db = workspace.database();
    checkTemplateKeys(template.regions);
    const scope = template.scopePath.replace(/^\/+|\/+$/g, "");
    const documents = workspace
      .scanProject()
      .filter(
        (item) =>
          item.status !== "missing" &&
          (!scope || item.relativePath === scope || item.relativePath.startsWith(`${scope}/`)),
      )
      .sort((a, b) =>
        a.id === input.currentDocumentId
          ? -1
          : b.id === input.currentDocumentId
            ? 1
            : a.relativePath.localeCompare(b.relativePath, "ja", { numeric: true }),
      );
    const batchId = randomUUID();
    db.transaction(() => {
      db.prepare("INSERT INTO batches(id,template_id,status) VALUES(?,?,'processing')").run(
        batchId,
        template.id,
      );
      const add = db.prepare(
        "INSERT INTO batch_items(id,batch_id,document_id,ordinal,status) VALUES(?,?,?,?,'queued')",
      );
      documents.forEach((doc, index) => add.run(randomUUID(), batchId, doc.id, index));
    })();
    const failures: string[] = [];
    const update = db.prepare(
      "UPDATE batch_items SET status=?,error=?,updated_at=CURRENT_TIMESTAMP WHERE batch_id=? AND document_id=?",
    );
    for (const doc of documents) {
      update.run("processing", null, batchId, doc.id);
      try {
        await runOcr(workspace, { documentId: doc.id, templateId: template.id }, async (path) => {
          const save: Array<(runId: string) => void> = [];
          for (const region of template.regions) {
            const { bbox, config, label, key, page } = region;
            if (region.kind === "table") {
              const table = config.table;
              if (!table?.columns.length) throw new Error(`${label}: 表の列が未設定です。`);
              const columns = table.columns.map((column) => ({
                key: column.key,
                label: column.label,
                bbox: {
                  x: bbox.x + bbox.w * column.x,
                  y: bbox.y + bbox.h * table.bodyTop,
                  w: bbox.w * column.w,
                  h: bbox.h * (1 - table.bodyTop),
                },
              }));
              const result = await worker.request<TableResult>({
                op: "table",
                path,
                page,
                columns,
                lang: config.lang,
              });
              if (config.required && !result.rows.length)
                throw new Error(`${label}: 必須表に行がありません。`);
              save.push((runId) =>
                insertTable(
                  db,
                  runId,
                  doc.id,
                  key,
                  label,
                  columns.map((col) => col.key),
                  result,
                ),
              );
            } else {
              const result = await worker.request<Reading>({
                op: "ocr",
                path,
                page,
                bbox,
                engine: "auto",
                lang: config.lang,
              });
              if (config.required && !result.text.trim()) throw new Error(`${label}: 必須項目が空です。`);
              save.push((runId) =>
                insertScalar(db, runId, doc.id, key, label, result, {
                  crop: bbox,
                  templateId: template.id,
                  kind: region.kind,
                  page,
                }),
              );
            }
          }
          return (runId) => save.forEach((write) => write(runId));
        });
        update.run("review", null, batchId, doc.id);
      } catch (error) {
        if (!db.open) throw error;
        const message = error instanceof Error ? error.message : "OCR error";
        update.run("error", message, batchId, doc.id);
        failures.push(`${doc.relativePath}：${message}`);
      }
    }
    db.prepare("UPDATE batches SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(
      failures.length ? "failed" : "completed",
      batchId,
    );
    if (failures.length)
      throw new Error(
        `成功${documents.length - failures.length}件、失敗${failures.length}件。 ${failures[0]}`,
      );
    return { batchId, processed: documents.length };
  });

  handle("document:process", async (_event, raw: unknown) => {
    const { documentId, lang } = processDocumentSchema.parse(raw);
    const db = workspace.database();
    return runOcr(workspace, { documentId }, async (path) => {
      const { pageCount } = await worker.request<{ pageCount: number }>({ op: "inspect", path });
      if (pageCount < 1) throw new Error("読み取れるページがありません。");
      const readings: Reading[] = [];
      for (let page = 0; page < pageCount; page++) {
        readings.push(
          await worker.request<Reading>({
            op: "ocr",
            path,
            page,
            bbox: { x: 0, y: 0, w: 1, h: 1 },
            engine: "auto",
            lang,
          }),
        );
      }
      return (runId) => {
        db.prepare("UPDATE documents SET page_count=? WHERE id=?").run(pageCount, documentId);
        readings.forEach((value, page) =>
          insertScalar(db, runId, documentId, `page_${page + 1}_text`, `${page + 1}ページ本文`, value, {
            page,
          }),
        );
        return { runId, fields: readings.length, tables: 0 };
      };
    });
  });

  handle("table:process", async (_event, raw: unknown) => {
    const input = processTableSchema.parse(raw);
    const db = workspace.database();
    uniqueKeys(input.columns);
    if (
      db
        .prepare(
          "SELECT 1 FROM table_instances t JOIN ocr_runs r ON t.run_id=r.id WHERE r.document_id=? AND r.is_current=1 AND t.table_key=?",
        )
        .get(input.documentId, input.tableKey)
    )
      throw new Error("この表キーは既に使われています。別のキーを指定してください。");
    const tableId = await runOcr(
      workspace,
      { documentId: input.documentId, append: `table:${input.page}:${input.tableKey}` },
      async (path) => {
        const result = await worker.request<TableResult>({
          op: "table",
          path,
          page: input.page,
          columns: input.columns,
          lang: input.lang,
        });
        return (runId) => {
          const revision = db
            .prepare("SELECT COALESCE(MAX(revision),0)+1 revision FROM template_revisions")
            .get() as { revision: number };
          db.prepare("UPDATE template_revisions SET is_current=0").run();
          db.prepare(
            "INSERT INTO template_revisions(id,revision,name,definition_json,is_current) VALUES(?,?,?,?,1)",
          ).run(randomUUID(), revision.revision, input.name, JSON.stringify(input));
          return insertTable(
            db,
            runId,
            input.documentId,
            input.tableKey,
            input.name,
            input.columns.map((col) => col.key),
            result,
          );
        };
      },
    );
    return workspace.dashboard().tables.find((table) => table.id === tableId)!;
  });

  handle("dashboard:get", () => ({
    ...workspace.dashboard(),
    exportBlockReason: exportBlockReason(workspace.database()),
  }));
  handle("result:correct", (_event, raw: unknown) => {
    const input = correctionSchema.parse(raw);
    return workspace.correct(input.resultId, input.value, input.status, input.undoOf);
  });
  handle("export:csv", async (_event, raw: unknown) => {
    const input = exportRequestSchema.parse(raw);
    workspace.scanProject();
    const definition = input.definition ? aggregateDefinitionSchema.parse(input.definition) : undefined;
    const db = workspace.database();
    const rows = confirmedRowsForMode(db, input.mode, definition);
    await writeCsvAtomic(input.destination, rows);
    if (definition && db.open) {
      db.transaction(() => {
        const { revision } = db
          .prepare("SELECT COALESCE(MAX(revision),0)+1 revision FROM export_definitions WHERE name=?")
          .get(definition.name) as { revision: number };
        db.prepare("UPDATE export_definitions SET is_current=0 WHERE name=?").run(definition.name);
        db.prepare(
          "INSERT INTO export_definitions(id,name,revision,definition_json,is_current) VALUES(?,?,?,?,1)",
        ).run(randomUUID(), definition.name, revision, JSON.stringify(definition));
      })();
    }
    return { path: input.destination, rows: rows.length };
  });
  handle("export:preview", (_event, raw: unknown) => {
    const input = exportPreviewSchema.parse(raw);
    workspace.scanProject();
    const definition = input.definition ? aggregateDefinitionSchema.parse(input.definition) : undefined;
    const rows = confirmedRowsForMode(workspace.database(), input.mode, definition);
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    const tableKeys = [
      ...new Set(
        (
          workspace
            .database()
            .prepare(
              "SELECT DISTINCT t.table_key tableKey FROM table_instances t JOIN ocr_runs r ON r.id=t.run_id WHERE r.is_current=1 ORDER BY t.table_key",
            )
            .all() as Array<{ tableKey: string }>
        ).map((row) => row.tableKey),
      ),
    ];
    return { columns, rows: rows.slice(0, 100), total: rows.length, tableKeys };
  });
}
