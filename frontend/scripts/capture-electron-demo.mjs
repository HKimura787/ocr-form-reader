import { _electron as electron, expect } from "@playwright/test";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";

const repo = path.resolve(import.meta.dirname, "../..");
const frontend = path.join(repo, "frontend");
const output = path.join(repo, "output", "playwright");
const parent = path.join(output, "e2e-data");
const fixture = path.join(repo, "tests", "fixtures", "forms", "jcg-invoice-e2e-filled.png");
const exportPath = path.join(output, `e2e-aggregate-${process.pid}.csv`);
const executablePath = path.join(frontend, "node_modules", "electron", "dist", "electron.exe");

await mkdir(output, { recursive: true });
await rm(parent, { recursive: true, force: true });
await mkdir(parent, { recursive: true });
await rm(exportPath, { force: true });

const app = await electron.launch({ executablePath, args: ["."], cwd: frontend, env: { ...process.env, OCR_E2E_OPEN_PATHS: JSON.stringify([parent, fixture]), OCR_E2E_EXPORT_PATH: exportPath }, timeout: 30_000 });
const rendererErrors = [];
try {
  const page = await app.firstWindow();
  page.on("console", (message) => { if (message.type() === "error") rendererErrors.push(message.text()); });
  page.on("pageerror", (error) => rendererErrors.push(error.message));
  await page.setViewportSize({ width: 1500, height: 900 });
  await expect(page.getByRole("heading", { name: "OCR Form Reader" })).toBeVisible();
  await page.getByRole("button", { name: "新しいワークスペースを作成" }).click();
  await page.getByLabel("ワークスペース名").fill("Tesseract E2E");
  await page.getByRole("button", { name: "保存先を選んで作成" }).click();
  await expect(page.getByText("ワークスペースを作成しました")).toBeVisible();
  await page.getByRole("button", { name: "帳票を取り込む" }).click();
  await expect(page.getByText("jcg-invoice-e2e-filled.png", { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: path.join(output, "e2e-01-fixture-import.png") });

  const health = await page.evaluate(() => window.ocrApp.healthOcr());
  if (!health.tesseract.includes("5.5.2") || !["eng", "jpn", "jpn_vert"].every((lang) => health.languages.includes(lang))) throw new Error(`Unexpected OCR health: ${JSON.stringify(health)}`);
  await page.getByRole("button", { name: /ローカルOCR/ }).click();
  await expect(page.getByText("ローカルOCRが完了しました")).toBeVisible({ timeout: 120_000 });
  await page.getByRole("button", { name: /メタデータ/ }).click();
  const metadata = page.locator(".fields textarea").first();
  await expect(metadata).toContainText("INV-2026-0711");
  await expect(metadata).toContainText("1,550");
  await page.screenshot({ path: path.join(output, "e2e-02-tesseract-metadata.png") });

  await page.getByRole("button", { name: /固定列表を抽出/ }).click();
  await expect(page.getByRole("heading", { name: "固定列表テンプレート" })).toBeVisible();
  await page.screenshot({ path: path.join(output, "e2e-03-table-template.png") });
  await page.getByRole("button", { name: /抽出・保存/ }).click();
  await expect(page.getByText(/明細表: \d+行を保存しました/)).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText("明細表", { exact: false }).first()).toBeVisible();
  if (await page.locator(".tables tbody tr").count() < 3) throw new Error("Expected at least three OCR table rows");
  await page.screenshot({ path: path.join(output, "e2e-04-table-review.png") });

  await page.getByRole("button", { name: /CSV出力/ }).click();
  for (const mode of ["metadata", "table", "combined"]) {
    await page.getByRole("button", { name: mode, exact: true }).click();
    await page.getByRole("button", { name: "プレビュー" }).click();
    await expect(page.getByText(/行（先頭100行）/)).toBeVisible();
  }
  await page.screenshot({ path: path.join(output, "e2e-05-combined-preview.png") });
  await page.getByRole("button", { name: "aggregate", exact: true }).click();
  await page.getByLabel("source").selectOption("table");
  const tableCheckbox = page.locator(".builder fieldset input[type=checkbox]").first();
  await tableCheckbox.check();
  await page.getByRole("button", { name: "プレビュー" }).click();
  await expect(page.getByText(/行（先頭100行）/)).toBeVisible();
  await page.screenshot({ path: path.join(output, "e2e-06-aggregate-preview.png") });
  await page.getByRole("button", { name: /^出力$/ }).click();
  await expect(page.getByText(/集計定義revisionを保存しました/)).toBeVisible();
  if ((await stat(exportPath)).size === 0) throw new Error("CSV export is empty");
  if (rendererErrors.length) throw new Error(`Renderer errors: ${JSON.stringify(rendererErrors)}`);
  console.log(JSON.stringify({ health, tableRows: await page.locator(".tables tbody tr").count(), exportPath, screenshots: ["e2e-01-fixture-import.png", "e2e-02-tesseract-metadata.png", "e2e-03-table-template.png", "e2e-04-table-review.png", "e2e-05-combined-preview.png", "e2e-06-aggregate-preview.png"] }, null, 2));
} finally {
  await app.close();
}
