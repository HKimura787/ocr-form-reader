import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { writeCsvAtomic } from "./csv";

it("does not leave a partial export or overwrite the prior file after cancellation", async () => {
  const root = mkdtempSync(join(tmpdir(), "export-"));
  try {
    const file = join(root, "result.csv");
    writeFileSync(file, "before");
    await expect(writeCsvAtomic(file, [{ x: "after" }], AbortSignal.abort())).rejects.toThrow();
    await expect(writeCsvAtomic(join(root, "missing", "result.csv"), [{ x: "after" }])).rejects.toThrow();
    expect(readFileSync(file, "utf8")).toBe("before");
    expect(readdirSync(root)).toEqual(["result.csv"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
