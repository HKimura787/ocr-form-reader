import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { aggregateRows, combinedRows, metadataRows, tableRows } from "./csv";

function fixture() {
  const db = new Database(":memory:");
  db.exec(
    `CREATE TABLE documents(id TEXT,original_name TEXT,relative_path TEXT,status TEXT,imported_at TEXT); CREATE TABLE ocr_runs(id TEXT,document_id TEXT,is_current INTEGER); CREATE TABLE scalar_results(run_id TEXT,key TEXT,normalized_value TEXT,corrected_value TEXT,raw_value TEXT,created_at TEXT); CREATE TABLE table_instances(id TEXT,run_id TEXT,document_id TEXT,table_key TEXT,name TEXT,created_at TEXT); CREATE TABLE table_rows(id TEXT,table_id TEXT,row_index INTEGER); CREATE TABLE table_cells(row_id TEXT,column_key TEXT,normalized_value TEXT,corrected_value TEXT,raw_value TEXT,created_at TEXT); INSERT INTO documents VALUES('d1','one.pdf','one.pdf','review','1'),('d2','two.pdf','nested/two.pdf','confirmed','2'); INSERT INTO ocr_runs VALUES('r1','d1',1),('r2','d2',1); INSERT INTO scalar_results VALUES('r1','site',NULL,NULL,'Tokyo','1'),('r2','site',NULL,NULL,'Osaka','1'); INSERT INTO table_instances VALUES('t1','r1','d1','items','明細','1'); INSERT INTO table_rows VALUES('row1','t1',0),('row2','t1',1); INSERT INTO table_cells VALUES('row1','amount','10',NULL,'10','1'),('row2','amount','20',NULL,'20','1');`,
  );
  return db;
}
describe("CSV row builders", () => {
  it("separates metadata and table rows and retains table-less documents", () => {
    const db = fixture();
    expect(metadataRows(db)).toHaveLength(2);
    expect(tableRows(db)).toHaveLength(2);
    const combined = combinedRows(db);
    expect(combined).toHaveLength(3);
    expect(combined.find((row) => row.document_id === "d2")?.table_key).toBe("");
    db.close();
  });
  it("supports grouped aggregate AST without free SQL", () => {
    const rows = [
      { site: "Tokyo", amount: 10 },
      { site: "Tokyo", amount: 20 },
      { site: "Osaka", amount: 5 },
    ];
    const result = aggregateRows(rows, {
      name: "by site",
      source: "combined",
      columns: [],
      groupBy: ["site"],
      filters: [],
      aggregates: [
        { fn: "sum", column: "amount", alias: "total" },
        { fn: "count", alias: "count" },
      ],
      computed: [],
      orderBy: [{ column: "site", direction: "asc" }],
    });
    expect(result).toEqual([
      { site: "Osaka", total: 5, count: 1 },
      { site: "Tokyo", total: 30, count: 2 },
    ]);
  });
});

describe("reviewed exports", () => {
  it("preserves corrections including cleared fields in all row builders", () => {
    const db = fixture();
    db.exec(
      "UPDATE scalar_results SET normalized_value='Tokyo',corrected_value='' WHERE run_id='r1'; UPDATE table_cells SET corrected_value='12' WHERE row_id='row1'",
    );
    expect(metadataRows(db).find((row) => row.document_id === "d1")?.site).toBe("");
    expect(tableRows(db)[0].amount).toBe("12");
    expect(combinedRows(db)[0]).toMatchObject({ site: "", amount: "12" });
    db.close();
  });

  const definition: Parameters<typeof aggregateRows>[1] = {
    name: "amounts",
    source: "table",
    columns: [],
    groupBy: [],
    filters: [],
    orderBy: [],
    aggregates: [
      { fn: "count", alias: "rows" },
      { fn: "avg", column: "v", alias: "avg" },
      { fn: "min", column: "v", alias: "min" },
      { fn: "max", column: "v", alias: "max" },
    ],
    computed: [{ alias: "total", expression: { kind: "binary", op: "*", left: "avg", right: "rows" } }],
  };
  it("excludes blanks from numeric calculations while keeping real zero and row counts", () => {
    const rows: Parameters<typeof aggregateRows>[0] = [
      { v: "10" },
      { v: "" },
      { v: null },
      { v: "  " },
      {},
      { v: 0 },
    ];
    expect(aggregateRows(rows, definition)).toEqual([{ rows: 6, avg: 5, min: 0, max: 10, total: 30 }]);
    expect(aggregateRows(rows.slice(1, -1), definition)).toEqual([
      { rows: 4, avg: null, min: null, max: null, total: null },
    ]);
    expect(aggregateRows(rows, { ...definition, filters: [{ column: "v", op: "lte", value: 0 }] })).toEqual([
      { rows: 1, avg: 0, min: 0, max: 0, total: 0 },
    ]);
  });
});

describe("CSV column conflicts", () => {
  it("keeps both independent views usable and rejects ambiguous combined columns", () => {
    const db = fixture();
    db.exec("UPDATE scalar_results SET key='amount',corrected_value='999' WHERE run_id='r1'");
    expect(metadataRows(db).find((row) => row.document_id === "d1")?.amount).toBe("999");
    expect(tableRows(db)[0].amount).toBe("10");
    expect(() => combinedRows(db)).toThrow(/amount/);
    db.close();
  });
  it("prevents overwriting the document identifier and duplicate result keys", () => {
    const db = fixture();
    db.exec("UPDATE scalar_results SET key='document_id' WHERE run_id='r1'");
    expect(() => metadataRows(db)).toThrow(/document_id/);
    db.exec("INSERT INTO table_cells SELECT * FROM table_cells WHERE row_id='row1'");
    expect(() => tableRows(db)).toThrow(/amount/);
    db.close();
  });
});
