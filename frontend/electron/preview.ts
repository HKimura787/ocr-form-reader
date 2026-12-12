import { randomUUID } from "node:crypto";
import { readFile, realpath, rm } from "node:fs/promises";
import { extname, isAbsolute, join, relative } from "node:path";
import type { WorkspaceService } from "./workspace";
import type { OcrWorkerClient } from "./worker";

export async function previewUrl(
  workspace: WorkspaceService,
  worker: OcrWorkerClient,
  documentId: unknown,
  page: unknown = 0,
): Promise<string> {
  if (typeof documentId !== "string" || typeof page !== "number" || !Number.isSafeInteger(page) || page < 0)
    throw new Error("帳票またはページ指定が不正です。");
  const db = workspace.database();
  const row = db
    .prepare("SELECT relative_path AS file FROM documents WHERE id=? AND missing_at IS NULL")
    .get(documentId) as { file: string } | undefined;
  if (!row) throw new Error("ファイルが見つかりません。");
  if (extname(row.file).toLowerCase() !== ".pdf")
    return "ocr-file://project/" + row.file.split("/").map(encodeURIComponent).join("/");
  const cache = join(workspace.managementRoot(), "cache");
  const root = await realpath(workspace.root());
  const path = await realpath(join(root, row.file));
  const rel = relative(root, path);
  if (isAbsolute(rel) || rel.startsWith("..") || rel.split(/[\\/]/).includes(".ocr-form-reader"))
    throw new Error("ワークスペース外の帳票は表示できません。");
  const { pageCount } = await worker.request<{ pageCount: number }>({ op: "inspect", path });
  if (!db.open) throw new Error("ワークスペースが閉じられました。");
  db.prepare("UPDATE documents SET page_count=? WHERE id=? AND page_count<>?").run(
    pageCount,
    documentId,
    pageCount,
  );
  if (page >= pageCount) throw new Error("指定されたページがありません。");
  const destination = join(cache, randomUUID() + ".png");
  try {
    await worker.request({ op: "render", path, page, destination, scale: 2 });
    return "data:image/png;base64," + (await readFile(destination, "base64"));
  } finally {
    await rm(destination, { force: true });
  }
}
