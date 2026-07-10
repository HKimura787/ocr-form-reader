import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceService } from "./workspace";

const paths: string[] = [];
afterEach(() => { for (const path of paths.splice(0)) rmSync(path, { recursive: true, force: true }); });
describe("WorkspaceService", () => {
  it("creates required layout, imports a copied file, and releases lock", () => { const parent = mkdtempSync(join(tmpdir(), "ocr-workspace-")); paths.push(parent); const source = join(parent, "form.png"); writeFileSync(source, Buffer.from([0x89, 0x50, 0x4e, 0x47])); const service = new WorkspaceService(); const summary = service.create(parent, "Project"); expect(summary.name).toBe("Project"); expect(existsSync(join(summary.directory, "workspace.json"))).toBe(true); expect(existsSync(join(summary.directory, "project.sqlite3"))).toBe(true); const docs = service.importFiles([source]); expect(docs).toHaveLength(1); expect(existsSync(join(summary.directory, docs[0].relativePath))).toBe(true); service.close(); expect(existsSync(join(summary.directory, "Project.ocrworkspace.lock"))).toBe(false); });
});
