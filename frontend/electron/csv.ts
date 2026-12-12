import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { createWriteStream, renameSync, rmSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { exportBlockReason } from "./ocr-session";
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

const documentColumns = new Set(["document_id", "document_name", "relative_path", "folder", "status"]);

function setColumn(row: ExportRow, key: string, value: Value) {
  if (Object.hasOwn(row, key) || key === "__proto__")
    throw new Error(`CSVの列名「${key}」が重複しています。項目キーを変更してください。`);
  row[key] = value;
}

export function metadataRows(db: Database.Database): ExportRow[] {
  const base = db
    .prepare(
      "SELECT d.id document_id,d.original_name document_name,d.relative_path,d.status,s.key,COALESCE(s.corrected_value,s.normalized_value,s.raw_value,'') value FROM documents d LEFT JOIN ocr_runs r ON r.document_id=d.id AND r.is_current=1 LEFT JOIN scalar_results s ON s.run_id=r.id ORDER BY d.relative_path,s.created_at,s.rowid",
    )
    .all() as Array<Record<string, string | null>>;
  const rows = new Map<string, ExportRow>();
  for (const item of base) {
    const id = String(item.document_id);
    const relativePath = String(item.relative_path);
    const folder = dirname(relativePath) === "." ? "" : dirname(relativePath).replace(/\\/g, "/");
    const row = rows.get(id) ?? {
      document_id: id,
      document_name: String(item.document_name),
      relative_path: relativePath,
      folder,
      status: String(item.status),
    };
    if (item.key) setColumn(row, item.key, item.value ?? "");
    rows.set(id, row);
  }
  return [...rows.values()];
}

export function tableRows(db: Database.Database): ExportRow[] {
  const cells = db
    .prepare(
      "SELECT d.id document_id,d.original_name document_name,d.relative_path,d.status,t.table_key,t.name table_name,tr.row_index,tc.column_key,COALESCE(tc.corrected_value,tc.normalized_value,tc.raw_value,'') value FROM table_instances t JOIN ocr_runs r ON r.id=t.run_id AND r.is_current=1 JOIN documents d ON d.id=t.document_id JOIN table_rows tr ON tr.table_id=t.id LEFT JOIN table_cells tc ON tc.row_id=tr.id ORDER BY d.relative_path,t.created_at,t.rowid,tr.row_index,tc.created_at,tc.rowid",
    )
    .all() as Array<Record<string, string | number | null>>;
  const rows = new Map<string, ExportRow>();
  for (const cell of cells) {
    const id = `${cell.document_id}:${cell.table_key}:${cell.row_index}`;
    const relativePath = String(cell.relative_path),
      folder = dirname(relativePath) === "." ? "" : dirname(relativePath).replace(/\\/g, "/");
    const row = rows.get(id) ?? {
      document_id: String(cell.document_id),
      document_name: String(cell.document_name),
      relative_path: relativePath,
      folder,
      status: String(cell.status),
      table_key: String(cell.table_key),
      table_name: String(cell.table_name),
      row_index: Number(cell.row_index) + 1,
    };
    if (cell.column_key)
      setColumn(row, String(cell.column_key), cell.value === null ? "" : String(cell.value));
    rows.set(id, row);
  }
  return [...rows.values()];
}

export function combinedRows(db: Database.Database): ExportRow[] {
  const metadata = metadataRows(db);
  const tables = tableRows(db);
  const byDocument = new Map(metadata.map((row) => [String(row.document_id), row]));
  const withTable = new Set(tables.map((row) => String(row.document_id)));
  const tableColumns = new Set(["table_key", "table_name", "row_index"]);
  for (const row of tables)
    for (const key of Object.keys(row)) if (!documentColumns.has(key)) tableColumns.add(key);
  for (const row of metadata)
    for (const key of Object.keys(row))
      if (tableColumns.has(key))
        throw new Error(`「${key}」は帳票と表で重複しています。個別に出力するか、キーを変更してください。`);
  return [
    ...tables.map((row) => ({ ...(byDocument.get(String(row.document_id)) ?? {}), ...row })),
    ...metadata
      .filter((row) => !withTable.has(String(row.document_id)))
      .map((row) => ({ ...row, table_key: "", table_name: "", row_index: "" })),
  ];
}

function numeric(value: Value | undefined): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function compare(left: Value, op: Definition["filters"][number]["op"], right?: string | number): boolean {
  const l = left === null ? "" : left;
  if (op === "empty") return l === "";
  if (op === "notEmpty") return l !== "";
  if (op === "contains") return String(l).includes(String(right ?? ""));
  if (op === "eq") return String(l) === String(right ?? "");
  if (op === "ne") return String(l) !== String(right ?? "");
  const ln = numeric(l),
    rn = numeric(right);
  if (ln === null || rn === null) return false;
  return op === "gt" ? ln > rn : op === "gte" ? ln >= rn : op === "lt" ? ln < rn : ln <= rn;
}
export function aggregateRows(source: ExportRow[], definition: Definition): ExportRow[] {
  const names: ExportRow = {};
  for (const name of [
    ...definition.groupBy,
    ...definition.aggregates.map((a) => a.alias),
    ...definition.computed.map((c) => c.alias),
  ])
    setColumn(names, name, null);
  const filtered = source.filter((row) =>
    definition.filters.every((filter) => compare(row[filter.column] ?? null, filter.op, filter.value)),
  );
  const buckets = new Map<string, ExportRow[]>();
  for (const row of filtered) {
    const key = JSON.stringify(definition.groupBy.map((column) => row[column] ?? null));
    const bucket = buckets.get(key) ?? [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  if (definition.groupBy.length === 0 && buckets.size === 0) buckets.set("[]", []);
  const result = [...buckets.values()].map((rows) => {
    const output: ExportRow = {};
    for (const key of definition.groupBy) output[key] = rows[0]?.[key] ?? null;
    for (const { column, alias, fn } of definition.aggregates) {
      const values = column ? rows.map((row) => row[column] ?? null) : [];
      const numbers = values.map(numeric).filter((v): v is number => v !== null);
      switch (fn) {
        case "count":
          output[alias] = rows.length;
          break;
        case "countDistinct":
          output[alias] = new Set(values.map(String)).size;
          break;
        case "sum":
          output[alias] = numbers.reduce((a, b) => a + b, 0);
          break;
        case "avg":
          output[alias] = numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null;
          break;
        case "min":
          output[alias] = numbers.length ? numbers.reduce((a, b) => Math.min(a, b)) : null;
          break;
        case "max":
          output[alias] = numbers.length ? numbers.reduce((a, b) => Math.max(a, b)) : null;
          break;
      }
    }
    const lookup = (key: string) => (Object.hasOwn(output, key) ? output[key] : (rows[0]?.[key] ?? null));
    for (const { alias, expression: expr } of definition.computed) {
      if (expr.kind === "column") output[alias] = lookup(expr.key);
      else if (expr.kind === "literal") output[alias] = expr.value;
      else {
        const left = numeric(lookup(expr.left)),
          right = numeric(lookup(expr.right));
        if (left === null || right === null || (expr.op === "/" && right === 0)) output[alias] = null;
        else
          output[alias] =
            expr.op === "+"
              ? left + right
              : expr.op === "-"
                ? left - right
                : expr.op === "*"
                  ? left * right
                  : left / right;
      }
    }
    return output;
  });
  result.sort((a, b) => {
    for (const order of definition.orderBy) {
      const cmp = String(a[order.column] ?? "").localeCompare(String(b[order.column] ?? ""), "ja", {
        numeric: true,
      });
      if (cmp) return order.direction === "asc" ? cmp : -cmp;
    }
    return 0;
  });
  return result;
}

export function confirmedRowsForMode(
  db: Database.Database,
  mode: ExportMode,
  definition?: Definition,
): ExportRow[] {
  const reason = exportBlockReason(db);
  if (reason) throw new Error(reason);
  const source = mode === "aggregate" ? definition?.source : mode;
  if (!source) throw new Error("集計出力には出力定義が必要です。");
  const rows =
    source === "metadata" ? metadataRows(db) : source === "table" ? tableRows(db) : combinedRows(db);
  // The gate covers every current field, including reviewed table cells.
  for (const row of rows) row.status = "confirmed";
  if (mode !== "aggregate" || !definition) return rows;
  const keys = definition.tableKeys;
  return aggregateRows(
    keys?.length && source !== "metadata"
      ? rows.filter((row) => keys.includes(String(row.table_key ?? "")))
      : rows,
    definition,
  );
}

export async function writeCsvAtomic(
  destination: string,
  rows: ExportRow[],
  signal?: AbortSignal,
): Promise<void> {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const temp = join(dirname(destination), `.${randomUUID()}.tmp`);
  function* lines() {
    yield `\uFEFF${columns.map(safeCell).join(",")}\r\n`;
    for (const row of rows) yield `${columns.map((column) => safeCell(row[column] ?? null)).join(",")}\r\n`;
  }
  try {
    await pipeline(lines(), createWriteStream(temp, { encoding: "utf8", flags: "wx" }), { signal });
    renameSync(temp, destination);
  } finally {
    rmSync(temp, { force: true });
  }
}
