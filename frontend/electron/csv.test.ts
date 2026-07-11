import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { aggregateRows, combinedRows, metadataRows, tableRows } from "./csv";

function fixture() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE documents(id TEXT,original_name TEXT,relative_path TEXT,status TEXT,imported_at TEXT); CREATE TABLE ocr_runs(id TEXT,document_id TEXT,is_current INTEGER); CREATE TABLE scalar_results(run_id TEXT,key TEXT,normalized_value TEXT,corrected_value TEXT,raw_value TEXT,created_at TEXT); CREATE TABLE table_instances(id TEXT,run_id TEXT,document_id TEXT,table_key TEXT,name TEXT,created_at TEXT); CREATE TABLE table_rows(id TEXT,table_id TEXT,row_index INTEGER); CREATE TABLE table_cells(row_id TEXT,column_key TEXT,normalized_value TEXT,corrected_value TEXT,raw_value TEXT,created_at TEXT); INSERT INTO documents VALUES('d1','one.pdf','one.pdf','review','1'),('d2','two.pdf','nested/two.pdf','confirmed','2'); INSERT INTO ocr_runs VALUES('r1','d1',1),('r2','d2',1); INSERT INTO scalar_results VALUES('r1','site',NULL,NULL,'Tokyo','1'),('r2','site',NULL,NULL,'Osaka','1'); INSERT INTO table_instances VALUES('t1','r1','d1','items','明細','1'); INSERT INTO table_rows VALUES('row1','t1',0),('row2','t1',1); INSERT INTO table_cells VALUES('row1','amount','10',NULL,'10','1'),('row2','amount','20',NULL,'20','1');`);
  return db;
}
describe("CSV row builders", () => {
  it("separates metadata and table rows and retains table-less documents", () => { const db = fixture(); expect(metadataRows(db)).toHaveLength(2); expect(tableRows(db)).toHaveLength(2); const combined = combinedRows(db); expect(combined).toHaveLength(3); expect(combined.find((row) => row.document_id === "d2")?.table_key).toBe(""); db.close(); });
  it("supports grouped aggregate AST without free SQL", () => { const rows = [{ site: "Tokyo", amount: 10 }, { site: "Tokyo", amount: 20 }, { site: "Osaka", amount: 5 }]; const result = aggregateRows(rows, { name: "by site", source: "combined", columns: [], groupBy: ["site"], filters: [], aggregates: [{ fn: "sum", column: "amount", alias: "total" }, { fn: "count", alias: "count" }], computed: [], orderBy: [{ column: "site", direction: "asc" }] }); expect(result).toEqual([{ site: "Osaka", total: 5, count: 1 }, { site: "Tokyo", total: 30, count: 2 }]); });
});
