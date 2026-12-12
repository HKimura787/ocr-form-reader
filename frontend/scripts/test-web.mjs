import { chromium, expect } from "@playwright/test";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
const root = mkdtempSync(join(tmpdir(), "formwise-web-"));
const pdf = join(root, "invoice.pdf"),
  csv = join(root, "result.csv");
let server, browser;
function start() {
  server = spawn(process.execPath, ["dist-web/server.mjs"], {
    env: { ...process.env, OCR_WEB_PORT: "0", OCR_WEB_DATA_DIR: root },
    stdio: ["ignore", "pipe", "inherit", "ipc"],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("起動タイムアウト")), 15000);
    server.on("exit", () => {
      clearTimeout(timer);
      reject(Error("Web版が停止しました"));
    });
    server.stdout.on("data", (data) => {
      const url = data.toString().match(/http:.*\//)?.[0];
      if (url) {
        clearTimeout(timer);
        resolve(url);
      }
    });
  });
}
async function stop() {
  if (server?.exitCode === null && !server.signalCode) {
    const done = once(server, "exit");
    server.disconnect();
    await done;
  }
}
try {
  execFileSync("uv", ["run", "--project", "../backend", "--frozen", "python", "e2e/create_form.py", pdf]);
  const locked = join(root, "locked.pdf");
  execFileSync("uv", [
    "run",
    "--project",
    "../backend",
    "--frozen",
    "python",
    "-c",
    "import fitz,sys; doc=fitz.open(sys.argv[1]); doc.save(sys.argv[2], encryption=fitz.PDF_ENCRYPT_AES_256,owner_pw='owner',user_pw='test')",
    pdf,
    locked,
  ]);
  const url = await start();
  const post = (name, body = "[]", origin = new URL(url).origin) =>
    fetch(url + "api/" + name, { method: "POST", body, headers: { Origin: origin, "X-Formwise": "1" } });
  expect((await post("dashboard:get", "[]", "https://example.org")).status).toBe(403);
  expect((await post("workspace:open")).status).toBe(404);
  expect((await post("upload/bad.pdf")).status).toBe(400);
  expect((await post("upload/..%2Fbad.pdf", readFileSync(pdf))).status).toBe(400);
  const rejected = await post("upload/locked.pdf", readFileSync(locked));
  expect(rejected.status).toBe(400);
  expect(await rejected.text()).toContain("パスワード");
  const png = readFileSync("../tests/fixtures/forms/jcg-invoice-e2e-filled.png");
  expect((await post("upload/truncated.png", png.subarray(0, Math.floor(png.length / 2)))).status).toBe(400);
  for (const name of ["locked.pdf", "truncated.png"])
    expect(existsSync(join(root, "forms", name))).toBe(false);
  browser = await chromium.launch({ executablePath: process.env.OCR_WEB_CHROMIUM || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(url);
  await expect(button("帳票を追加")).toBeVisible();
  await page.screenshot({ path: "../output/playwright/e2e-web-start.png" });
  await button("その他の操作").click();
  await expect(button("AI設定")).toHaveCount(0);
  await button("その他の操作").click();
  await page.locator("input[type=file]").setInputFiles(pdf);
  await expect(button("CSV出力")).toBeDisabled();
  await expect(page.locator(".page-surface img")).toHaveJSProperty("naturalWidth", 1190);
  await button("次頁").click();
  await expect(page.getByText("2/2", { exact: true })).toBeVisible();
  await button("前頁").click();
  await expect(page.locator(".page-surface img")).toHaveJSProperty("naturalWidth", 1190);
  await button("項目").click();
  const canvas = page.locator(".annotation-overlay");
  const box = await canvas.boundingBox();
  if (!box) throw Error("領域指定画面がありません");
  await page.mouse.move(box.x + box.width * 0.04, box.y + box.height * 0.15);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.28, { steps: 12 });
  await page.mouse.up();
  await page.getByLabel("項目キー").fill("amount");
  await page.getByLabel("項目名").fill("請求金額");
  await button("確定して全件OCR").click();
  const field = page.locator(".field textarea").first();
  await expect(field).toHaveValue(/12345/, { timeout: 30000 });
  await expect(page.locator(".field-warning")).toContainText("文字と画像");
  await expect(button("CSV出力")).toBeDisabled();
  await expect(page.locator(".box")).toHaveCount(1);
  await button("画面に合わせる").click();
  await expect
    .poll(() => page.locator(".preview-viewport").evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeLessThanOrEqual(1);
  await expect(page.locator(".toast")).toHaveCount(0);
  await page.screenshot({ path: "../output/playwright/e2e-web-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".mobile-tabs button").last().click();
  await expect(field).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "../output/playwright/e2e-web-mobile.png" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await field.fill("12346");
  await button("この値で確定").click();
  await expect(button("CSV出力")).toBeEnabled();
  await button("元に戻す").click();
  await expect(field).toHaveValue(/12345/);
  await expect(button("CSV出力")).toBeDisabled();
  await button("やり直す").click();
  await expect(field).toHaveValue("12346");
  await button("CSV出力").click();
  await button("プレビュー").click();
  await expect(page.locator(".previewTable")).toContainText("12346");

  const download = page.waitForEvent("download");
  await button("出力").click();
  await (await download).saveAs(csv);
  expect(readFileSync(csv, "utf8")).toContain(",confirmed,12346");
  expect((await post("upload/invoice.pdf", readFileSync(pdf))).status).toBe(409);
  expect(readFileSync(join(root, "forms", "invoice.pdf")).equals(readFileSync(pdf))).toBe(true);
  await stop();
  await page.goto(await start());
  await expect(field).toHaveValue("12346");
  await page.locator("input[type=file]").setInputFiles("../tests/fixtures/forms/jcg-invoice-e2e-filled.png");
  await expect(page.locator(".page-surface img")).toHaveJSProperty("naturalWidth", 1600);
  expect(errors).toEqual([]);
  console.log("Web E2E passed");
} finally {
  await browser?.close();
  await stop();
  rmSync(root, { recursive: true, force: true });
}
