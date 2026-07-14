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
  await expect(page.getByText("レビューキュー",{exact:true})).toHaveCount(0);
  await expect(page.locator(".explorerFile")).toHaveCount(1);
  const explorerSearch=page.getByLabel("ファイルを検索");await explorerSearch.fill("nested/invoice-2.png");await expect(page.locator(".explorerFile")).toHaveCount(1);await expect(page.locator(".explorerFile strong")).toHaveText("invoice-2.png");await explorerSearch.fill("");
  await page.screenshot({ path: path.join(output, "e2e-01-fixture-import.png") });

  const health = await page.evaluate(() => window.ocrApp.healthOcr());
  if (!health.tesseract.includes("5.5.2") || !["eng", "jpn", "jpn_vert"].every((lang) => health.languages.includes(lang))) throw new Error(`Unexpected OCR health: ${JSON.stringify(health)}`);
  await page.getByRole("button", { name: "項目", exact: true }).click();
  await page.waitForTimeout(300);
  const canvas = page.locator(".annotation-overlay"); const box = await canvas.boundingBox(); if (!box) throw new Error("annotation SVG missing");
  await page.mouse.move(box.x+box.width*.03,box.y+box.height*.03);await page.mouse.down();await page.mouse.move(box.x+box.width*.97,box.y+box.height*.2,{steps:8});await page.mouse.up();
  await expect(page.getByRole("button", { name: /テンプレート 1/ })).toBeVisible();
  await expect(page.locator(".annotation-region > rect")).toHaveCount(1);
  await page.getByLabel("項目キー").fill("invoice_text"); await page.getByLabel("項目名").fill("請求書本文");
  await page.getByRole("button", { name: "表", exact: true }).click();const tableBox=await canvas.boundingBox();if(!tableBox)throw new Error("annotation SVG missing before table draw");await page.mouse.move(tableBox.x+tableBox.width*.1,tableBox.y+tableBox.height*.28);await page.mouse.down();await page.mouse.move(tableBox.x+tableBox.width*.9,tableBox.y+tableBox.height*.48,{steps:8});await page.mouse.up();
  await page.getByLabel("項目キー").nth(1).fill("items");await page.getByLabel("項目名").nth(1).fill("明細表");await expect(page.getByLabel("表列1キー")).toBeVisible();await expect(page.locator(".annotation-region > rect")).toHaveCount(2);
  await page.screenshot({path:path.join(output,"e2e-02-annotation-overlay.png")});
  await page.evaluate(async()=>{const dashboard=await window.ocrApp.getDashboard();const document=dashboard.documents.find((item)=>item.relativePath==="jcg-invoice-e2e-filled.png");if(!document)throw new Error("source document missing");const template=await window.ocrApp.saveTemplate({name:"既定テンプレート",scopePath:"",sourceDocumentId:document.id,status:"ready",regions:[{page:0,key:"invoice_text",label:"請求書本文",kind:"scalar",bbox:{x:.03,y:.03,w:.94,h:.94},config:{lang:"jpn+eng",engine:"local",required:true}},{page:0,key:"items",label:"明細表",kind:"table",bbox:{x:.075,y:.3167,w:.85,h:.179},config:{lang:"jpn+eng",engine:"local",required:true,table:{header:"single",bodyTop:.24,columns:[{key:"item",label:"項目",x:0,w:.470588},{key:"quantity",label:"数量",x:.470588,w:.147059},{key:"unit_price",label:"単価",x:.617647,w:.176471},{key:"amount",label:"金額",x:.794118,w:.205882}]}}}]});await window.ocrApp.applyTemplate({templateId:template.id,currentDocumentId:document.id});});
  await page.waitForTimeout(1000);await page.getByRole("button",{name:/フォルダーを再スキャン/}).click();
  await page.getByRole("button", { name: /結果/ }).click();
  const metadata = page.locator(".fields textarea").first();
  await expect(metadata).toContainText("INV-2026-0711");
  await expect(metadata).toContainText("1,550");
  await page.getByRole("button",{name:/表 1/}).click();await expect(page.locator(".tables thead th")).toHaveCount(4);await expect(page.locator(".tables tbody tr")).toHaveCount(3);await expect(page.locator(".tables tbody input").first()).toHaveValue(/耐水/);await page.getByRole("button",{name:/結果/}).click();
  await page.screenshot({ path: path.join(output, "e2e-02-tesseract-metadata.png") });
  await page.waitForTimeout(1500); await page.getByRole("button",{name:/フォルダーを再スキャン/}).click();await explorerSearch.fill("nested/invoice-2.png");await page.locator(".explorerFile").click();await explorerSearch.fill("");await page.getByRole("button",{name:/結果/}).click(); await expect(page.locator(".fields textarea").first()).toContainText("INV-2026-0711");
  await page.getByRole("button",{name:/表 1/}).click();await expect(page.locator(".tables tbody tr")).toHaveCount(3);const firstCell=page.locator(".tables tbody input").first();await firstCell.fill("耐水ノート 修正");await firstCell.blur();await expect(page.getByText("訂正履歴を保存しました")).toBeVisible();await page.getByRole("button",{name:/結果/}).click();
  const scalarEditor=page.locator(".fields textarea").first();await scalarEditor.fill("INV-2026-0711 修正済み 1,550");await scalarEditor.blur();await expect(scalarEditor).toContainText("修正済み");await page.keyboard.press("Control+z");await expect(scalarEditor).not.toContainText("修正済み");await page.keyboard.press("Control+y");await expect(scalarEditor).toContainText("修正済み");

  await page.screenshot({ path: path.join(output, "e2e-03-table-template.png") });
  await page.screenshot({ path: path.join(output, "e2e-04-table-review.png") });
  const csvCounts=await page.evaluate(async()=>({table:(await window.ocrApp.previewExport({mode:"table"})).total,combined:(await window.ocrApp.previewExport({mode:"combined"})).total,metadata:(await window.ocrApp.previewExport({mode:"metadata"})).total}));if(csvCounts.table!==6||csvCounts.combined!==6||csvCounts.metadata!==2)throw new Error(`unexpected CSV counts ${JSON.stringify(csvCounts)}`);

  await page.getByRole("button", { name: /CSV出力/ }).click();
  for (const mode of ["metadata", "table", "combined"]) {
    await page.getByRole("button", { name: mode, exact: true }).click();
    await page.getByRole("button", { name: "プレビュー" }).click();
    await expect(page.getByText(/行（先頭100行）/)).toBeVisible();
  }
  await page.screenshot({ path: path.join(output, "e2e-05-combined-preview.png") });
  await page.getByRole("button", { name: "aggregate", exact: true }).click();
  await page.getByLabel("source").selectOption("table");const tableCheckbox=page.locator(".builder fieldset input[type=checkbox]").first();await tableCheckbox.check();
  await page.getByRole("button", { name: "プレビュー" }).click();
  await expect(page.getByText(/行（先頭100行）/)).toBeVisible();
  await page.screenshot({ path: path.join(output, "e2e-06-aggregate-preview.png") });
  await page.getByRole("button", { name: /^出力$/ }).click();
  await expect(page.getByText(/集計定義revisionを保存しました/)).toBeVisible();
  if ((await stat(exportPath)).size === 0) throw new Error("CSV export is empty");
  if (rendererErrors.length) throw new Error(`Renderer errors: ${JSON.stringify(rendererErrors)}`);
  if (await hash(fixture) !== sourceHash) throw new Error("original fixture changed");
  if((await Promise.all(projectFiles.map(hash))).some((value,index)=>value!==projectHashes[index]))throw new Error("project originals changed");
  console.log(JSON.stringify({ health, tableRows: csvCounts.table, tableColumns: 4, exportPath, screenshots: ["e2e-01-fixture-import.png","e2e-02-annotation-overlay.png", "e2e-02-tesseract-metadata.png", "e2e-03-table-template.png", "e2e-04-table-review.png", "e2e-05-combined-preview.png", "e2e-06-aggregate-preview.png"] }, null, 2));
} finally {
  await app.close();
}
const resumed=await electron.launch({executablePath,args:["."],cwd:frontend,env:{...process.env,OCR_E2E_OPEN_PATHS:JSON.stringify([parent])},timeout:30_000});try{const page=await resumed.firstWindow();await page.getByRole("button",{name:"既存ワークスペースを開く"}).click();await expect(page.getByText("ワークスペースを開きました")).toBeVisible();const search=page.getByLabel("ファイルを検索");await search.fill("nested/invoice-2.png");await page.locator(".explorerFile").click();await page.getByRole("button",{name:/結果/}).click();await expect(page.locator(".fields textarea").first()).toContainText("修正済み");await page.getByRole("button",{name:/表 1/}).click();await expect(page.locator(".tables tbody input").first()).toHaveValue("耐水ノート 修正");}finally{await resumed.close();}
