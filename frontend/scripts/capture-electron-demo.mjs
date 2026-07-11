import { _electron as electron, expect } from "@playwright/test";
import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

const repo = path.resolve(import.meta.dirname, "../..");
const frontend = path.join(repo, "frontend");
const output = path.join(repo, "output", "playwright");
const parent = path.join(output, "e2e-data");
const fixture = path.join(repo, "tests", "fixtures", "forms", "jcg-invoice-e2e-filled.png");
const exportPath = path.join(output, `e2e-aggregate-${process.pid}.csv`);
const executablePath = path.join(frontend, "node_modules", "electron", "dist", "electron.exe");
const hash = async (file) => createHash("sha256").update(await readFile(file)).digest("hex"); const sourceHash = await hash(fixture);

await mkdir(output, { recursive: true });
await rm(parent, { recursive: true, force: true });
await mkdir(parent, { recursive: true });
await copyFile(fixture, path.join(parent, path.basename(fixture)));
await mkdir(path.join(parent,"nested"),{recursive:true}); await copyFile(fixture,path.join(parent,"nested","invoice-2.png"));
const projectFiles=[path.join(parent,path.basename(fixture)),path.join(parent,"nested","invoice-2.png")];const projectHashes=await Promise.all(projectFiles.map(hash));
await rm(exportPath, { force: true });

const app = await electron.launch({ executablePath, args: ["."], cwd: frontend, env: { ...process.env, OCR_E2E_OPEN_PATHS: JSON.stringify([parent]), OCR_E2E_EXPORT_PATH: exportPath }, timeout: 30_000 });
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
  await expect(page.getByText("jcg-invoice-e2e-filled.png", { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: path.join(output, "e2e-01-fixture-import.png") });

  const health = await page.evaluate(() => window.ocrApp.healthOcr());
  if (!health.tesseract.includes("5.5.2") || !["eng", "jpn", "jpn_vert"].every((lang) => health.languages.includes(lang))) throw new Error(`Unexpected OCR health: ${JSON.stringify(health)}`);
  await page.getByRole("button", { name: /領域を追加/ }).click();
  await page.waitForTimeout(300);
  const canvas = page.locator(".documentCanvas"); const box = await canvas.boundingBox(); if (!box) throw new Error("preview canvas missing");
  await canvas.dispatchEvent("pointerdown",{clientX:box.x+box.width*.03,clientY:box.y+box.height*.03,pointerId:1}); await canvas.dispatchEvent("pointerup",{clientX:box.x+box.width*.97,clientY:box.y+box.height*.97,pointerId:1});
  await expect(page.getByRole("button", { name: /テンプレート 1/ })).toBeVisible();
  await page.getByLabel("項目キー").fill("invoice_text"); await page.getByLabel("項目名").fill("請求書本文");
  await page.getByRole("button", { name: /確定して全件OCR/ }).click();
  await expect(page.getByText(/バックグラウンドOCRを開始/)).toBeVisible({ timeout: 120_000 });
  await page.getByRole("button", { name: /結果/ }).click();
  const metadata = page.locator(".fields textarea").first();
  await expect(metadata).toContainText("INV-2026-0711");
  await expect(metadata).toContainText("1,550");
  await page.screenshot({ path: path.join(output, "e2e-02-tesseract-metadata.png") });
  await page.waitForTimeout(1500); await page.getByRole("button",{name:/フォルダーを再スキャン/}).click(); await page.getByRole("button",{name:/nested\/invoice-2.png/}).first().click(); await page.getByRole("button",{name:/結果/}).click(); await expect(page.locator(".fields textarea").first()).toContainText("INV-2026-0711");
  const overlay=page.getByLabel("請求書本文 OCR結果");await expect(overlay).toBeVisible();await overlay.fill("INV-2026-0711 修正済み 1,550");await page.waitForTimeout(450);await overlay.blur();await expect(page.locator(".fields textarea").first()).toContainText("修正済み");await page.keyboard.press("Control+z");await expect(page.locator(".fields textarea").first()).not.toContainText("修正済み");await page.keyboard.press("Control+y");await expect(page.locator(".fields textarea").first()).toContainText("修正済み");

  await page.screenshot({ path: path.join(output, "e2e-03-table-template.png") });
  await page.screenshot({ path: path.join(output, "e2e-04-table-review.png") });

  await page.getByRole("button", { name: /CSV出力/ }).click();
  for (const mode of ["metadata", "table", "combined"]) {
    await page.getByRole("button", { name: mode, exact: true }).click();
    await page.getByRole("button", { name: "プレビュー" }).click();
    await expect(page.getByText(/行（先頭100行）/)).toBeVisible();
  }
  await page.screenshot({ path: path.join(output, "e2e-05-combined-preview.png") });
  await page.getByRole("button", { name: "aggregate", exact: true }).click();
  await page.getByLabel("source").selectOption("metadata");
  await page.getByRole("button", { name: "プレビュー" }).click();
  await expect(page.getByText(/行（先頭100行）/)).toBeVisible();
  await page.screenshot({ path: path.join(output, "e2e-06-aggregate-preview.png") });
  await page.getByRole("button", { name: /^出力$/ }).click();
  await expect(page.getByText(/集計定義revisionを保存しました/)).toBeVisible();
  if ((await stat(exportPath)).size === 0) throw new Error("CSV export is empty");
  if (rendererErrors.length) throw new Error(`Renderer errors: ${JSON.stringify(rendererErrors)}`);
  if (await hash(fixture) !== sourceHash) throw new Error("original fixture changed");
  if((await Promise.all(projectFiles.map(hash))).some((value,index)=>value!==projectHashes[index]))throw new Error("project originals changed");
  console.log(JSON.stringify({ health, tableRows: await page.locator(".tables tbody tr").count(), exportPath, screenshots: ["e2e-01-fixture-import.png", "e2e-02-tesseract-metadata.png", "e2e-03-table-template.png", "e2e-04-table-review.png", "e2e-05-combined-preview.png", "e2e-06-aggregate-preview.png"] }, null, 2));
} finally {
  await app.close();
}
const resumed=await electron.launch({executablePath,args:["."],cwd:frontend,env:{...process.env,OCR_E2E_OPEN_PATHS:JSON.stringify([parent])},timeout:30_000});try{const page=await resumed.firstWindow();await page.getByRole("button",{name:"既存ワークスペースを開く"}).click();await expect(page.getByText("ワークスペースを開きました")).toBeVisible();await page.getByRole("button",{name:/nested\/invoice-2.png/}).first().click();await page.getByRole("button",{name:/結果/}).click();await expect(page.locator(".fields textarea").first()).toContainText("修正済み");}finally{await resumed.close();}
