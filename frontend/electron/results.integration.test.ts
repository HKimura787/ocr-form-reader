import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceService } from "./workspace";

const cleanup: string[] = [];
afterEach(() => cleanup.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true })));
describe("result persistence integration", () => {
  it("round-trips AI provenance and table cell correction history", () => {
    const parent = mkdtempSync(join(tmpdir(), "ocr-results-")); cleanup.push(parent); const source = join(parent, "form.png"); writeFileSync(source, Buffer.from([1, 2, 3]));
 const service = new WorkspaceService(); service.create(parent, "Results"); const document = service.scanProject().find((item) => item.relativePath === "form.png")!; const db = service.database(); const runId = randomUUID(), scalarId = randomUUID(), tableId = randomUUID(), rowId = randomUUID(), cellId = randomUUID();
    db.prepare("INSERT INTO ocr_runs(id,document_id,status,is_current) VALUES(?,?,?,1)").run(runId, document.id, "completed");
    db.prepare("INSERT INTO scalar_results(id,run_id,document_id,key,label,raw_value,confidence,status,provenance_json) VALUES(?,?,?,?,?,?,?,?,?)").run(scalarId, runId, document.id, "total", "合計", "10", .8, "review", JSON.stringify({ attempts: [{ provider: "openai", model: "m", latencyMs: 10 }] }));
    db.prepare("INSERT INTO table_instances(id,run_id,document_id,table_key,name,columns_json) VALUES(?,?,?,?,?,?)").run(tableId, runId, document.id, "items", "明細", '["amount"]'); db.prepare("INSERT INTO table_rows(id,table_id,row_index) VALUES(?,?,0)").run(rowId, tableId); db.prepare("INSERT INTO table_cells(id,row_id,column_key,raw_value,confidence,status) VALUES(?,?,?,?,?,?)").run(cellId, rowId, "amount", "5", .7, "review");
    expect(service.dashboard().review[0].provenance?.attempts?.[0].provider).toBe("openai"); service.correct(cellId, "6", "corrected"); expect(service.dashboard().tables[0].rows[0].cells.amount.value).toBe("6"); expect((db.prepare("SELECT COUNT(*) count FROM corrections WHERE result_id=?").get(cellId) as { count: number }).count).toBe(1); service.close();
  });
});
