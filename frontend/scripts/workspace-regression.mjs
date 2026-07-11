import { _electron as electron, expect } from "@playwright/test";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const repo = path.resolve(import.meta.dirname, "../..");
const frontend = path.join(repo, "frontend");
const sandbox = path.join(repo, "output", "playwright", "workspace-regression");
const selected = path.join(sandbox, "selected-folder");
const executablePath = path.join(frontend, "node_modules", "electron", "dist", "electron.exe");
await rm(sandbox, { recursive: true, force: true }); await mkdir(selected, { recursive: true }); for (const file of ["test1.jpg", "test2.png", "test3.png"]) await copyFile(path.join(repo,"test_data",file),path.join(selected,file)); await writeFile(path.join(selected, "existing.txt"), "preserve");

async function launch(paths) { return electron.launch({ executablePath, args: ["."], cwd: frontend, env: { ...process.env, OCR_E2E_OPEN_PATHS: JSON.stringify(paths) }, timeout: 30_000 }); }

let app = await launch([]);
try {
  const page = await app.firstWindow(); await page.getByRole("button", { name: "既存ワークスペースを開く" }).click();
  await expect(page.getByRole("status")).toHaveText("フォルダー選択をキャンセルしました");
} finally { await app.close(); }

app = await launch([selected]);
try {
  const page = await app.firstWindow(); const errors = []; page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); }); page.on("pageerror", (error) => errors.push(error.message));
  await page.getByRole("button", { name: "既存ワークスペースを開く" }).click();
  await expect(page.getByRole("heading", { name: "ワークスペースではありません" })).toBeVisible();
  await expect(page.getByText("既存ファイルを残したまま", { exact: false })).toBeVisible();
  await page.getByLabel("ワークスペース名").fill("test_data workspace");
  await page.getByRole("button", { name: "このフォルダーに作成" }).click();
  await expect(page.getByText("ワークスペースを作成しました")).toBeVisible();
  await expect(page.locator(".sidebarFoot")).toContainText("test_data workspace");
  if (errors.length) throw new Error(`renderer errors: ${JSON.stringify(errors)}`);
} finally { await app.close(); }
if (await readFile(path.join(selected, "existing.txt"), "utf8") !== "preserve") throw new Error("existing file changed");
for (const file of ["test1.jpg", "test2.png", "test3.png"]) if ((await readFile(path.join(selected, file))).length === 0) throw new Error(`${file} changed`);

app = await launch([selected]);
try {
  const page = await app.firstWindow(); await page.getByRole("button", { name: "既存ワークスペースを開く" }).click();
  await expect(page.getByText("ワークスペースを開きました")).toBeVisible();
  await expect(page.locator(".sidebarFoot")).toContainText("test_data workspace");
} finally { await app.close(); }
console.log(JSON.stringify({ cancel: "distinguished", nonWorkspace: "confirmed and initialized", existingFile: "preserved", validWorkspace: "opened" }));
