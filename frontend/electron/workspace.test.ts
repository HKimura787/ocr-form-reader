import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceService } from "./workspace";

const paths: string[] = [];
const temporaryDirectory = () => { const directory = mkdtempSync(join(tmpdir(), "ocr-workspace-")); paths.push(directory); return directory; };
afterEach(() => { for (const path of paths.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe("WorkspaceService", () => {
  it("initializes the selected empty directory itself", () => {
    const directory = temporaryDirectory(); const service = new WorkspaceService();
    const summary = service.create(directory, "Project");
    expect(summary.directory).toBe(directory); expect(summary.name).toBe("Project");
    expect(existsSync(join(directory, ".ocr-form-reader", "workspace.json"))).toBe(true); expect(existsSync(join(directory, ".ocr-form-reader", "project.sqlite3"))).toBe(true);
    service.close(); expect(existsSync(join(directory, ".ocr-form-reader", "project.lock"))).toBe(false);
  });

  it("preserves files in a non-workspace directory while initializing it", () => {
    const directory = temporaryDirectory(); const marker = join(directory, "existing.txt"); writeFileSync(marker, "keep me");
    const service = new WorkspaceService(); expect(service.inspect(directory).kind).toBe("directory"); service.create(directory, "Existing files");
    expect(readFileSync(marker, "utf8")).toBe("keep me"); service.close();
  });

  it("detects and opens a valid workspace", () => {
    const directory = temporaryDirectory(); const creator = new WorkspaceService(); creator.create(directory, "Valid"); creator.close();
    const opener = new WorkspaceService(); expect(opener.inspect(directory).kind).toBe("workspace"); expect(opener.open(directory).name).toBe("Valid"); opener.close();
  });

  it("rejects a path that cannot be initialized without overwriting it", () => {
    const directory = temporaryDirectory(); writeFileSync(join(directory, ".ocr-form-reader"), "reserved path collision"); const service = new WorkspaceService();
    expect(() => service.create(directory, "Blocked")).toThrow(); expect(existsSync(join(directory, "workspace.json"))).toBe(false);
  });

it("references files in place without creating a managed files directory", () => {
 const directory = temporaryDirectory(); const source = join(directory, "form.png"); writeFileSync(source, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
 const service = new WorkspaceService(); service.create(directory, "Referenced"); const docs = service.scanProject();
 expect(docs).toHaveLength(1); expect(docs[0].relativePath).toBe("form.png"); expect(existsSync(source)).toBe(true); expect(existsSync(join(directory, ".ocr-form-reader", "files"))).toBe(false); service.close();
});

it("detects PDF page objects while scanning", () => {
 const directory = temporaryDirectory(); const source = join(directory, "two-pages.pdf");
 writeFileSync(source, "%PDF-1.4\n1 0 obj <</Type /Pages /Count 2>> endobj\n2 0 obj <</Type /Page /Parent 1 0 R>> endobj\n3 0 obj <</Type /Page /Parent 1 0 R>> endobj\n%%EOF");
 const service = new WorkspaceService(); service.create(directory, "PDF pages"); const docs = service.scanProject();
 expect(docs).toHaveLength(1); expect(docs[0].pageCount).toBe(2); service.close();
});
});
