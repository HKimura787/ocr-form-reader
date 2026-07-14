import { afterEach, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { WorkspaceService } from "./workspace";

const cleanup: string[] = [];
const temporaryRoot = () => { const root = mkdtempSync(join(tmpdir(), "ocr-migration-")); cleanup.push(root); return root; };
afterEach(() => { for (const root of cleanup.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });

describe("legacy workspace migration", () => {
  it("moves only DB-confirmed managed copies under the single management directory", () => {
    const root = temporaryRoot(); const creator = new WorkspaceService(); creator.create(root, "Legacy");
    const id = randomUUID(); const relativePath = `files/${id}.jpg`; mkdirSync(join(root, "files")); writeFileSync(join(root, relativePath), "managed"); writeFileSync(join(root, "files", "user-photo.jpg"), "user");
    creator.database().prepare("INSERT INTO documents(id,original_name,relative_path,path_key,sha256,size,mime_type,status,source_mode) VALUES(?,?,?,?,?,?,?,?,?)").run(id, "managed.jpg", relativePath, relativePath, "", 7, "image/jpeg", "imported", "managed"); creator.close();
    copyFileSync(join(root, ".ocr-form-reader", "workspace.json"), join(root, "workspace.json")); copyFileSync(join(root, ".ocr-form-reader", "project.sqlite3"), join(root, "project.sqlite3")); rmSync(join(root, ".ocr-form-reader"), { recursive: true, force: true });
    const service = new WorkspaceService(); const inspection = service.inspectMigration(root); expect(inspection.required).toBe(true); expect(inspection.conflicts).toEqual([]); expect(inspection.items.some((item) => item.kind === "managed-document")).toBe(true);
    service.open(root); expect(existsSync(join(root, "workspace.json"))).toBe(false); expect(existsSync(join(root, "project.sqlite3"))).toBe(false); expect(existsSync(join(root, ".ocr-form-reader", "legacy-managed-files", `${id}.jpg`))).toBe(true); expect(existsSync(join(root, "files", "user-photo.jpg"))).toBe(true);
    const row = service.database().prepare("SELECT relative_path relativePath,source_mode sourceMode FROM documents WHERE id=?").get(id) as { relativePath: string; sourceMode: string }; expect(row).toEqual({ relativePath: `.ocr-form-reader/legacy-managed-files/${id}.jpg`, sourceMode: "managed" }); service.close();
  });

  it("stops before overwriting canonical files", () => {
    const root = temporaryRoot(); mkdirSync(join(root, ".ocr-form-reader")); writeFileSync(join(root, ".ocr-form-reader", "workspace.json"), "canonical"); writeFileSync(join(root, "workspace.json"), "legacy");
    const service = new WorkspaceService(); const report = service.inspectMigration(root); expect(report.conflicts).toContain(join(root, ".ocr-form-reader", "workspace.json")); expect(() => service.executeMigration(root)).toThrow(/競合/); expect(existsSync(join(root, "workspace.json"))).toBe(true);
  });
});
