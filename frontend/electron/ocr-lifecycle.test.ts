import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiService } from "./ai";
import { registerIpc, worker, workspace } from "./ipc";

const handlers = vi.hoisted(() => new Map<string, (e: unknown, input?: unknown) => unknown>());
vi.mock("electron", () => ({
  app: { getPath: () => "." },
  safeStorage: {},
  dialog: {},
  ipcMain: { handle: (name: string, handler: () => unknown) => handlers.set(name, handler) },
}));
registerIpc();
const call = async (name: string, input?: unknown) => handlers.get(name)!(null, input);
const bbox = { x: 0, y: 0, w: 1, h: 1 };
const field = (key: string) => ({ label: key, key, bbox, kind: "scalar", config: { required: true } });
let directory: string, documentId: string, destination: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "ocr-lifecycle-"));
  destination = join(directory, "export.csv");
  writeFileSync(join(directory, "form.png"), "test");
  workspace.create(directory, "tests");
  documentId = workspace.dashboard().documents[0].id;
});
afterEach(() => {
  vi.restoreAllMocks();
  workspace.close();
  rmSync(directory, { recursive: true, force: true });
});
async function apply() {
  const template = (await call("template:save", {
    name: "test",
    status: "ready",
    sourceDocumentId: documentId,
    regions: [field("A"), field("B")],
  })) as { id: string };
  return call("template:apply", { templateId: template.id, currentDocumentId: documentId });
}
async function confirmed() {
  const request = vi
    .spyOn(worker, "request")
    .mockResolvedValueOnce({ text: "10", confidence: 0.99 })
    .mockResolvedValueOnce({ text: "20", confidence: 0.99 });
  await apply();
  const a = workspace.dashboard().review.find((item) => item.key === "A")!;
  workspace.database().prepare("UPDATE scalar_results SET normalized_value='10' WHERE id=?").run(a.id);
  await call("result:correct", { resultId: a.id, value: "11", status: "corrected" });
  return request;
}
it("rejects every CSV entry point when mixed content requires review, even at high confidence", async () => {
  vi.spyOn(worker, "request").mockResolvedValue({ text: "label", confidence: 0.99, requiresReview: true });
  await apply();
  expect(workspace.dashboard().review.map((item) => item.status)).toEqual(["review", "review"]);
  expect(workspace.dashboard().review[0].provenance).toMatchObject({ requiresReview: true, page: 0 });
  for (const mode of ["metadata", "table", "combined", "aggregate"]) {
    await expect(call("export:preview", { mode })).rejects.toThrow(/未確認/);
    await expect(call("export:csv", { mode, destination })).rejects.toThrow(/未確認/);
  }
  expect(existsSync(destination)).toBe(false);
});
it("keeps the last successful corrections on a partial batch failure and allows a successful retry", async () => {
  const request = await confirmed();
  const old = workspace.dashboard().review;
  request
    .mockResolvedValueOnce({ text: "99", confidence: 0.99 })
    .mockResolvedValueOnce({ text: "", confidence: 0 });
  await expect(apply()).rejects.toThrow(/必須/);
  expect(workspace.dashboard().review).toEqual(old);
  expect(workspace.database().prepare("SELECT is_current FROM ocr_runs WHERE status='failed'").get()).toEqual({
    is_current: 0,
  });
  await expect(call("export:csv", { mode: "metadata", destination })).rejects.toThrow();
  request.mockResolvedValue({ text: "new", confidence: 0.99 });
  await apply();
  expect(workspace.dashboard().review.map((item) => item.rawValue)).toEqual(["new", "new"]);
  await call("export:csv", { mode: "metadata", destination });
  expect(readFileSync(destination, "utf8")).toContain("new,new");
});
it("does not expose partial results during a multipage run or after failure", async () => {
  const request = await confirmed();
  const old = workspace.dashboard().review;
  request
    .mockResolvedValueOnce({ pageCount: 2 })
    .mockResolvedValueOnce({ text: "partial", confidence: 1 })
    .mockImplementationOnce(async () => {
      expect(workspace.dashboard().review).toEqual(old);
      await expect(call("export:preview", { mode: "metadata" })).rejects.toThrow();
      throw new Error("page failed");
    });
  await expect(call("document:process", { documentId })).rejects.toThrow("page failed");
  expect(workspace.dashboard().review).toEqual(old);
});
it("does not overwrite a successful run when cloud extraction fails", async () => {
  const request = await confirmed();
  const old = workspace.dashboard().review;
  request.mockImplementationOnce(async (payload) => writeFileSync(String(payload.destination), "crop"));
  vi.spyOn(AiService.prototype, "extractWithFallback").mockRejectedValue(new Error("offline"));
  await expect(
    call("ai:extract", {
      documentId,
      page: 0,
      key: "C",
      label: "C",
      crop: bbox,
      prompt: "read",
      consent: true,
      primary: { provider: "openai", model: "test" },
      fallback: { enabled: false },
    }),
  ).rejects.toThrow("offline");
  expect(workspace.dashboard().review).toEqual(old);
  expect(workspace.database().prepare("SELECT status FROM ocr_runs WHERE is_current=1").get()).toEqual({
    status: "completed",
  });
  await expect(call("export:preview", { mode: "metadata" })).rejects.toThrow();
});
it("clears old normalization, exports corrections, then rejects an external edit before watcher debounce", async () => {
  await confirmed();
  expect(workspace.dashboard().review.find((item) => item.key === "A")?.normalizedValue).toBeNull();
  await call("export:csv", { mode: "metadata", destination });
  expect(readFileSync(destination, "utf8")).toContain("11");
  expect(readFileSync(destination, "utf8")).toContain(",confirmed,");
  expect(workspace.dashboard().documents[0].status).toBe("review");
  writeFileSync(join(directory, "form.png"), "different file");
  await expect(call("export:preview", { mode: "metadata" })).rejects.toThrow(/変更/);
});
it("checks table cells independently and keeps the previous table when a subsequent request fails", async () => {
  const input = {
    documentId,
    page: 0,
    tableKey: "items",
    name: "items",
    columns: [{ key: "amount", label: "amount", bbox }],
  };
  const request = vi
    .spyOn(worker, "request")
    .mockResolvedValueOnce({ rows: [{ amount: { text: "5", confidence: 0.2 } }] });
  await call("table:process", input);
  await expect(call("export:preview", { mode: "table" })).rejects.toThrow(/未確認/);
  const cell = workspace.dashboard().tables[0].rows[0].cells.amount;
  workspace.database().prepare("UPDATE table_cells SET normalized_value='5' WHERE id=?").run(cell.id);
  await call("result:correct", { resultId: cell.id, value: "6", status: "corrected" });
  await call("export:csv", { mode: "table", destination });
  expect(readFileSync(destination, "utf8")).toMatch(/,6\r?\n/);
  request.mockRejectedValueOnce(new Error("failed"));
  await expect(call("table:process", input)).rejects.toThrow(/キー/);
  await expect(call("table:process", { ...input, tableKey: "second" })).rejects.toThrow("failed");
  expect(workspace.dashboard().tables[0].rows[0].cells.amount.value).toBe("6");
  await expect(call("export:preview", { mode: "table" })).rejects.toThrow();
});

it("recovers the last completed result after an interrupted legacy run and permits reprocessing", async () => {
  const request = await confirmed();
  const old = workspace.dashboard().review;
  const db = workspace.database();
  db.exec("UPDATE ocr_runs SET is_current=0; UPDATE documents SET status='processing'");
  db.prepare("INSERT INTO ocr_runs(id,document_id,status,is_current) VALUES('unfinished',?,'processing',1)").run(
    documentId,
  );
  workspace.close();
  workspace.open(directory);
  expect(workspace.dashboard().review).toEqual(old);
  expect(workspace.dashboard().documents[0].status).toBe("error");
  await expect(call("export:preview", { mode: "metadata" })).rejects.toThrow();
  request.mockResolvedValue({ text: "retry", confidence: 0.99 });
  await apply();
  expect(workspace.dashboard().review.map((item) => item.rawValue)).toEqual(["retry", "retry"]);
});

it("cannot export a required field cleared after recognition", async () => {
  await confirmed();
  await call("result:correct", { resultId: workspace.dashboard().review[0].id, value: "  ", status: "corrected" });
  await expect(call("export:preview", { mode: "metadata" })).rejects.toThrow(/必須/);
});

it("rejects an interrupted write without retiring the prior confirmed run", async () => {
  const request = await confirmed();
  const old = workspace.dashboard().review;
  workspace
    .database()
    .exec(
      "CREATE TRIGGER reject_b BEFORE INSERT ON scalar_results WHEN NEW.key='B' BEGIN SELECT RAISE(ABORT,'disk failure'); END",
    );
  request.mockResolvedValue({ text: "new", confidence: 0.99 });
  await expect(apply()).rejects.toThrow("disk failure");
  expect(workspace.dashboard().review).toEqual(old);
  expect(workspace.database().prepare("SELECT COUNT(*) n FROM scalar_results").get()).toEqual({ n: 2 });
});

it("does not send a crop when the key would overwrite a confirmed value", async () => {
  const request = await confirmed();
  request.mockClear();
  await expect(
    call("ai:extract", {
      documentId,
      page: 0,
      key: "A",
      label: "A",
      crop: bbox,
      prompt: "read",
      consent: true,
      primary: { provider: "openai", model: "test" },
      fallback: { enabled: false },
    }),
  ).rejects.toThrow(/キー/);
  expect(request).not.toHaveBeenCalled();
});

it("rejects duplicate template keys before processing", async () => {
  await expect(
    call("template:save", {
      name: "test",
      status: "ready",
      sourceDocumentId: documentId,
      regions: [field("A"), field("A")],
    }),
  ).rejects.toThrow(/キー/);
});

it("requires a new read after a missing original returns unchanged", async () => {
  const request = await confirmed();
  const original = join(directory, "form.png"),
    moved = join(directory, "hold");
  renameSync(original, moved);
  await expect(call("export:preview", { mode: "metadata" })).rejects.toThrow(/見つかりません/);
  renameSync(moved, original);
  await expect(call("export:preview", { mode: "metadata" })).rejects.toThrow(/変更/);
  request.mockResolvedValue({ text: "retry", confidence: 1 });
  await apply();
  await expect(call("export:preview", { mode: "metadata" })).resolves.toMatchObject({ total: 1 });
});

const appendTable = (tableKey: string, page = 0) =>
  call("table:process", {
    documentId,
    page,
    tableKey,
    name: tableKey,
    columns: [{ key: "amount", label: "amount", bbox }],
  });

it("does not revive previous results via additions after a failed whole-document read, skip or source change", async () => {
  const request = await confirmed();
  const old = workspace.dashboard().review;
  request
    .mockRejectedValueOnce(new Error("bad input"))
    .mockResolvedValue({ rows: [{ amount: { text: "123", confidence: 1 } }] });
  await expect(call("document:process", { documentId })).rejects.toThrow("bad input");
  await expect(call("document:mark", { documentId, status: "skipped" })).rejects.toThrow();
  await expect(appendTable("other")).rejects.toThrow(/再読取/);
  await expect(call("export:preview", { mode: "metadata" })).rejects.toThrow();
  expect(workspace.dashboard().review).toEqual(old);
  request.mockResolvedValue({ text: "fresh", confidence: 1 });
  await apply();
  await call("document:mark", { documentId, status: "skipped" });
  await expect(appendTable("other")).rejects.toThrow(/再読取/);
  writeFileSync(join(directory, "form.png"), "changed");
  workspace.scanProject();
  await expect(appendTable("other")).rejects.toThrow(/再読取/);
  await expect(call("export:preview", { mode: "metadata" })).rejects.toThrow();
});

it("only a matching append retry may clear a failed append, including after reopening", async () => {
  const request = await confirmed();
  request
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ rows: [{ amount: { text: "123", confidence: 1 } }] });
  await expect(appendTable("items")).rejects.toThrow("offline");
  workspace.close();
  workspace.open(directory);
  await expect(appendTable("other")).rejects.toThrow(/再読取/);
  await expect(appendTable("items", 1)).rejects.toThrow(/再読取/);
  await expect(call("export:preview", { mode: "metadata" })).rejects.toThrow();
  await appendTable("items");
  await expect(call("export:preview", { mode: "combined" })).resolves.toMatchObject({
    rows: [{ A: "11", amount: "123" }],
  });
});
