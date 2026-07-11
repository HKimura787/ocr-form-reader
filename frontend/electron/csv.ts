import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { createWriteStream, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { z } from "zod";
import type { aggregateDefinitionSchema, ExportMode } from "./contracts";

type Value = string | number | boolean | null;
export type ExportRow = Record<string, Value>;
type Definition = z.infer<typeof aggregateDefinitionSchema>;

const safeCell = (value: Value): string => {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function metadataRows(db: Database.Database): ExportRow[] {
  const base = db.prepare("SELECT d.id document_id,d.original_name document_name,d.relative_path,d.status,s.key,COALESCE(s.normalized_value,s.corrected_value,s.raw_value,'') value FROM documents d LEFT JOIN ocr_runs r ON r.document_id=d.id AND r.is_current=1 LEFT JOIN scalar_results s ON s.run_id=r.id ORDER BY d.relative_path,s.created_at").all() as Array<Record<string, string | null>>;
  const rows = new Map<string, ExportRow>();
  for (const item of base) { const id = String(item.document_id); const relativePath=String(item.relative_path); const folder=dirname(relativePath)==="."?"":dirname(relativePath).replace(/\\/g,"/"); const row = rows.get(id) ?? { document_id: id, document_name: String(item.document_name), relative_path:relativePath, folder, status:String(item.status) }; if (item.key) row[item.key] = item.value ?? ""; rows.set(id, row); }
  return [...rows.values()];
}

export function tableRows(db: Database.Database): ExportRow[] {
  const cells = db.prepare("SELECT d.id document_id,d.original_name document_name,d.relative_path,d.status,t.table_key,t.name table_name,tr.row_index,tc.column_key,COALESCE(tc.normalized_value,tc.corrected_value,tc.raw_value,'') value FROM table_instances t JOIN ocr_runs r ON r.id=t.run_id AND r.is_current=1 JOIN documents d ON d.id=t.document_id JOIN table_rows tr ON tr.table_id=t.id LEFT JOIN table_cells tc ON tc.row_id=tr.id ORDER BY d.relative_path,t.created_at,tr.row_index,tc.created_at").all() as Array<Record<string, string | number | null>>;
  const rows = new Map<string, ExportRow>();
  for (const cell of cells) { const id = `${cell.document_id}:${cell.table_key}:${cell.row_index}`; const relativePath=String(cell.relative_path),folder=dirname(relativePath)==="."?"":dirname(relativePath).replace(/\\/g,"/"); const row = rows.get(id) ?? { document_id: String(cell.document_id), document_name: String(cell.document_name), relative_path:relativePath, folder, status:String(cell.status), table_key: String(cell.table_key), table_name: String(cell.table_name), row_index: Number(cell.row_index) + 1 }; if (cell.column_key) row[String(cell.column_key)] = cell.value === null ? "" : String(cell.value); rows.set(id, row); }
  return [...rows.values()];
}

export function combinedRows(db: Database.Database): ExportRow[] {
  const metadata = metadataRows(db); const tables = tableRows(db); const byDocument = new Map(metadata.map((row) => [String(row.document_id), row])); const withTable = new Set(tables.map((row) => String(row.document_id)));
  return [...tables.map((row) => ({ ...(byDocument.get(String(row.document_id)) ?? {}), ...row })), ...metadata.filter((row) => !withTable.has(String(row.document_id))).map((row) => ({ ...row, table_key: "", table_name: "", row_index: "" }))];
}

function compare(left: Value, op: Definition["filters"][number]["op"], right?: string | number): boolean { const l = left === null ? "" : left; if (op === "empty") return l === ""; if (op === "notEmpty") return l !== ""; if (op === "contains") return String(l).includes(String(right ?? "")); if (op === "eq") return String(l) === String(right ?? ""); if (op === "ne") return String(l) !== String(right ?? ""); const ln = Number(l), rn = Number(right); if (!Number.isFinite(ln) || !Number.isFinite(rn)) return false; return op === "gt" ? ln > rn : op === "gte" ? ln >= rn : op === "lt" ? ln < rn : ln <= rn; }
export function aggregateRows(source: ExportRow[], definition: Definition): ExportRow[] {
  const filtered = source.filter((row) => definition.filters.every((filter) => compare(row[filter.column] ?? null, filter.op, filter.value)));
  const buckets = new Map<string, ExportRow[]>(); for (const row of filtered) { const key = JSON.stringify(definition.groupBy.map((column) => row[column] ?? null)); const bucket = buckets.get(key) ?? []; bucket.push(row); buckets.set(key, bucket); }
  if (definition.groupBy.length === 0 && buckets.size === 0) buckets.set("[]", []);
  const result = [...buckets.values()].map((rows) => { const output: ExportRow = {}; for (const key of definition.groupBy) output[key] = rows[0]?.[key] ?? null; for (const aggregate of definition.aggregates) { const values = aggregate.column ? rows.map((row) => row[aggregate.column!] ?? null) : []; const numbers = values.map(Number).filter(Number.isFinite); output[aggregate.alias] = aggregate.fn === "count" ? rows.length : aggregate.fn === "countDistinct" ? new Set(values.map(String)).size : aggregate.fn === "sum" ? numbers.reduce((a, b) => a + b, 0) : aggregate.fn === "avg" ? (numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null) : aggregate.fn === "min" ? (numbers.length ? Math.min(...numbers) : null) : (numbers.length ? Math.max(...numbers) : null); } for (const computed of definition.computed) { const expr = computed.expression; if (expr.kind === "column") output[computed.alias] = output[expr.key] ?? rows[0]?.[expr.key] ?? null; else if (expr.kind === "literal") output[computed.alias] = expr.value; else { const left = Number(output[expr.left] ?? rows[0]?.[expr.left]), right = Number(output[expr.right] ?? rows[0]?.[expr.right]); output[computed.alias] = !Number.isFinite(left) || !Number.isFinite(right) || (expr.op === "/" && right === 0) ? null : expr.op === "+" ? left + right : expr.op === "-" ? left - right : expr.op === "*" ? left * right : left / right; } } return output; });
  result.sort((a, b) => { for (const order of definition.orderBy) { const cmp = String(a[order.column] ?? "").localeCompare(String(b[order.column] ?? ""), "ja", { numeric: true }); if (cmp) return order.direction === "asc" ? cmp : -cmp; } return 0; });
  return result;
}

export function rowsForMode(db: Database.Database, mode: ExportMode, definition?: Definition): ExportRow[] { if (mode === "metadata") return metadataRows(db); if (mode === "table") return tableRows(db); if (mode === "combined") return combinedRows(db); if (!definition) throw new Error("集計出力には出力定義が必要です。"); let source = definition.source === "metadata" ? metadataRows(db) : definition.source === "table" ? tableRows(db) : combinedRows(db); if (definition.tableKeys?.length && definition.source !== "metadata") source = source.filter((row) => definition.tableKeys!.includes(String(row.table_key ?? ""))); return aggregateRows(source, definition); }

export async function writeCsvAtomic(destination: string, rows: ExportRow[], signal?: AbortSignal): Promise<void> {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))]; const temp = join(dirname(destination), `.${randomUUID()}.tmp`); const stream = createWriteStream(temp, { encoding: "utf8", flags: "wx" });
  const write = (value: string) => new Promise<void>((resolve, reject) => { if (signal?.aborted) return reject(new Error("CSV出力をキャンセルしました。")); if (stream.write(value)) resolve(); else stream.once("drain", resolve); });
  try { await write(`\uFEFF${columns.map(safeCell).join(",")}\r\n`); for (const row of rows) await write(`${columns.map((column) => safeCell(row[column] ?? null)).join(",")}\r\n`); await new Promise<void>((resolve, reject) => stream.end((error?: Error | null) => error ? reject(error) : resolve())); renameSync(temp, destination); } catch (error) { stream.destroy(); rmSync(temp, { force: true }); throw error; }
}
