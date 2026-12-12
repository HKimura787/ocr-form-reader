import { _electron as electron, expect } from "@playwright/test";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

const repo = path.resolve(import.meta.dirname, "../..");
const frontend = path.join(repo, "frontend");
const output = path.join(repo, "output", "playwright");
const parent = path.join(output, "demo-data/forms");
const fixture = path.join(repo, "tests", "fixtures", "forms", "jcg-invoice-e2e-filled.png");

const hash = async (file) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
const sourceHash = await hash(fixture);

await mkdir(output, { recursive: true });
await rm(parent, { recursive: true, force: true });
await mkdir(parent, { recursive: true });
await copyFile(fixture, path.join(parent, path.basename(fixture)));
await mkdir(path.join(parent, "nested"), { recursive: true });
await copyFile(fixture, path.join(parent, "nested", "invoice-2.png"));
const projectFiles = [
  path.join(parent, path.basename(fixture)),
  path.join(parent, "nested", "invoice-2.png"),
];
const projectHashes = await Promise.all(projectFiles.map(hash));

const app = await electron.launch({
  args: [".", "--user-data-dir=" + path.join(output, "demo-data/profile")],
  cwd: frontend,
  env: { ...process.env, OCR_E2E_OPEN_PATHS: JSON.stringify([parent, parent]) },
});
const errors = [];
try {
  const page = await app.firstWindow();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("新しいワークスペースを作成").click();
  await page.getByLabel("ワークスペース名").fill("請求書の確認");
  await button("保存先を選んで作成").click();
  await expect(page.locator(".page-surface img")).toBeVisible();
  const health = await page.evaluate(() => window.ocrApp.healthOcr());
  expect(health.languages).toEqual(expect.arrayContaining(["jpn", "eng", "jpn_vert"]));
  await page.evaluate(async () => {
    const dashboard = await window.ocrApp.getDashboard();
    const document = dashboard.documents.find((item) => item.relativePath === "jcg-invoice-e2e-filled.png");
    if (!document) throw new Error("source document missing");
    const template = await window.ocrApp.saveTemplate({
      name: "既定テンプレート",
      scopePath: "",
      sourceDocumentId: document.id,
      status: "ready",
      regions: [
        {
          page: 0,
          key: "invoice_text",
          label: "請求書本文",
          kind: "scalar",
          bbox: { x: 0.03, y: 0.03, w: 0.94, h: 0.94 },
          config: { lang: "jpn+eng", engine: "local", required: true },
        },
        {
          page: 0,
          key: "items",
          label: "明細表",
          kind: "table",
          bbox: { x: 0.075, y: 0.3167, w: 0.85, h: 0.179 },
          config: {
            lang: "jpn+eng",
            engine: "local",
            required: true,
            table: {
              header: "single",
              bodyTop: 0.24,
              columns: [
                { key: "item", label: "項目", x: 0, w: 0.470588 },
                { key: "quantity", label: "数量", x: 0.470588, w: 0.147059 },
                { key: "unit_price", label: "単価", x: 0.617647, w: 0.176471 },
                { key: "amount", label: "金額", x: 0.794118, w: 0.205882 },
              ],
            },
          },
        },
      ],
    });
    await window.ocrApp.applyTemplate({ templateId: template.id, currentDocumentId: document.id });
  });

  await page.reload();
  await button("既存ワークスペースを開く").click();
  await expect(page.locator(".field").first()).toBeVisible();
  await expect(page.locator(".page-surface img")).toBeVisible();
  await button("画面に合わせる").click();
  await expect(page.locator(".toast")).toHaveCount(0);
  await page.screenshot({ path: path.join(output, "electron-review.png") });
  const data = await page.evaluate(() => window.ocrApp.getDashboard());
  console.log(health.tesseract, health.languages);
  expect(data.documents).toHaveLength(2);
  expect(data.review).toHaveLength(2);
  for (const item of data.review) {
    expect(item.rawValue).toContain("INV-2026-0711");
    expect(item.rawValue).toContain("1,550");
  }
  expect(data.tables).toHaveLength(2);
  for (const table of data.tables) {
    expect(table.columns).toHaveLength(4);
    expect(table.rows).toHaveLength(3);
    expect(table.rows[0].cells.item.value).toContain("耐水");
    expect(table.rows.map(({ cells: c }) => [c.quantity.value, c.unit_price.value, c.amount.value])).toEqual([
      ["2", "300", "600"],
      ["3", "150", "450"],
      ["1", "500", "500"],
    ]);
  }
  await page.locator(".chip").filter({ hasText: "すべて" }).click();
  await button("絞り込みと並べ替え").click();
  await page.getByLabel("ファイルを検索").fill("nested/invoice-2.png");
  await page.locator(".response").filter({ hasText: "invoice-2.png" }).click();
  await expect(page.locator(".file-name")).toHaveText("invoice-2.png");
  const counts = await page.evaluate(async () => {
    const api = window.ocrApp;
    const { review, tables } = await api.getDashboard();
    const cells = tables.flatMap((t) => t.rows.flatMap((r) => Object.values(r.cells)));
    for (const item of [...review, ...cells]) {
      if (item.status === "review")
        await api.correct({ resultId: item.id, status: "confirmed", value: item.rawValue });
    }
    return Promise.all(
      ["metadata", "table", "combined"].map(async (mode) => (await api.previewExport({ mode })).total),
    );
  });
  expect(counts).toEqual([2, 6, 6]);
  expect(errors).toEqual([]);
  expect(await hash(fixture)).toBe(sourceHash);
  expect(await Promise.all(projectFiles.map(hash))).toEqual(projectHashes);
} finally {
  await app.close();
}
