import { _electron, expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

test("原本照合、混在PDFの確認、訂正、出力、再起動", async ({}, info) => {
  const root = info.outputPath("forms");
  mkdirSync(root, { recursive: true });
  const pdf = join(root, "invoice.pdf");
  const csv = info.outputPath("results.csv");
  execFileSync("uv", ["run", "--project", "../backend", "--frozen", "python", "e2e/create_form.py", pdf]);
  const original = readFileSync(pdf);
  const launch = () =>
    _electron.launch({
      args: [".", "--user-data-dir=" + info.outputPath("profile")],
      env: { ...process.env, OCR_E2E_OPEN_PATHS: JSON.stringify([root]), OCR_E2E_EXPORT_PATH: csv },
    });
  const errors: string[] = [];
  const app = await launch();
  try {
    const page = await app.firstWindow();
    page.on("pageerror", (error) => errors.push(error.message));
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await button("新しいワークスペースを作成").click();
    await page.getByLabel("ワークスペース名").fill("請求書照合");
    await button("保存先を選んで作成").click();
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
    await expect(field).toHaveValue(/12345/);
    await expect(page.locator(".field-warning")).toContainText("文字と画像");
    await expect(button("CSV出力")).toBeDisabled();
    await expect(page.locator(".box")).toHaveCount(1);
    await button("画面に合わせる").click();
    await expect
      .poll(() => page.locator(".preview-viewport").evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeLessThanOrEqual(1);
    await expect(page.locator(".toast")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".mobile-tabs button").last().click();
    await expect(field).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath("mobile.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await button("AI領域抽出").click();
    const consent = page.getByLabel("上記の送信先と送信内容に同意します");
    await consent.check();
    await page.getByLabel("失敗した場合に別の送信先を使う").check();
    await expect(consent).not.toBeChecked();
    await expect(page.locator(".privacy")).toContainText("gemini");
    await expect(button("同意して抽出")).toBeDisabled();
    await button("キャンセル").click();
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
    await button("出力").click();
    await expect.poll(() => (existsSync(csv) ? readFileSync(csv, "utf8") : "")).toContain(",confirmed,12346");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
  const reopened = await launch();
  try {
    const page = await reopened.firstWindow();
    await page.getByRole("button", { name: "既存ワークスペースを開く" }).click();
    await expect(page.locator(".field textarea").first()).toHaveValue("12346");
    expect(readFileSync(pdf).equals(original)).toBe(true);
  } finally {
    await reopened.close();
  }
});

test("空欄を含む明細の行対応、表の訂正と取り消し、集計、失敗後の保全", async ({}, info) => {
  const root = info.outputPath("forms");
  mkdirSync(root, { recursive: true });
  execFileSync("uv", [
    "run",
    "--project",
    "../backend",
    "--frozen",
    "python",
    "e2e/create_form.py",
    join(root, "items.pdf"),
  ]);
  const csv = info.outputPath("items.csv");
  const app = await _electron.launch({
    args: [".", "--user-data-dir=" + info.outputPath("profile")],
    env: { ...process.env, OCR_E2E_OPEN_PATHS: JSON.stringify([root]), OCR_E2E_EXPORT_PATH: csv },
  });
  try {
    const page = await app.firstWindow();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const result = await page.evaluate(async (directory) => {
      const api = window.ocrApp;
      await api.createWorkspace({ name: "明細", directory });
      const documentId = (await api.getDashboard()).documents[0].id;
      const template = await api.saveTemplate({
        name: "明細",
        sourceDocumentId: documentId,
        status: "ready",
        regions: [
          {
            page: 0,
            key: "items",
            kind: "table",
            label: "品目",
            bbox: { x: 0.04, y: 0.42, w: 0.92, h: 0.31 },
            config: {
              lang: "eng",
              engine: "local",
              required: true,
              table: {
                header: "none",
                bodyTop: 0,
                columns: [
                  { key: "name", label: "品名", x: 0, w: 0.5 },
                  { key: "amount", label: "金額", x: 0.5, w: 0.5 },
                ],
              },
            },
          },
        ],
      });
      await api.applyTemplate({ templateId: template.id, currentDocumentId: documentId });
      return (await api.getDashboard()).tables[0].rows.map((r) => [r.cells.name.value, r.cells.amount.value]);
    }, root);
    expect(result).toEqual([
      ["APPLE", "100"],
      ["BANANA", ""],
      ["CHERRY", "300"],
    ]);
    await button("既存ワークスペースを開く").click();
    await expect(button("CSV出力")).toBeDisabled();
    await button("空欄で確定").click();
    await expect(button("空欄で確定")).toHaveCount(0);
    const toggle = page.getByRole("switch");
    if ((await toggle.isEnabled()) && (await toggle.getAttribute("aria-checked")) === "true")
      await toggle.click();
    const line = page.locator(".field").filter({ hasText: "3行目 ・ 金額" });
    await expect(line.locator("textarea")).toHaveValue("300");
    await line.locator("textarea").fill("310");
    await line.getByRole("button", { name: "この値で確定" }).click();
    await button("元に戻す").click();
    await expect(line.locator("textarea")).toHaveValue("300");
    await button("やり直す").click();
    await expect(line.locator("textarea")).toHaveValue("310");
    while (await page.locator(".field .confirm").count()) {
      await page.locator(".field .confirm").first().click();
      await expect(button("元に戻す")).toBeEnabled();
    }
    await button("CSV出力").click();
    await button("table").click();
    await button("プレビュー").click();
    await expect(page.locator(".previewTable")).toContainText("310");
    await button("出力").click();
    await expect
      .poll(() => (existsSync(csv) ? readFileSync(csv, "utf8") : ""))
      .toContain(",confirmed,items,品目,3,CHERRY,310");
    const saved = readFileSync(csv, "utf8");
    const check = await page.evaluate(async (destination) => {
      const api = window.ocrApp;
      const before = await api.getDashboard();
      const documentId = before.documents[0].id;
      const agg = await api.previewExport({
        mode: "aggregate",
        definition: {
          source: "table",
          name: "平均",
          columns: [],
          groupBy: [],
          filters: [],
          computed: [],
          orderBy: [],
          aggregates: [{ fn: "avg", column: "amount", alias: "mean" }],
        },
      });
      const bad = await api.saveTemplate({
        name: "不存在ページ",
        status: "ready",
        sourceDocumentId: documentId,
        regions: [{ page: 3, kind: "scalar", key: "x", label: "x", bbox: { x: 0, y: 0, w: 1, h: 1 } }],
      });
      const failed = await api.applyTemplate({ templateId: bad.id, currentDocumentId: documentId }).then(
        () => false,
        () => true,
      );
      const after = await api.getDashboard();
      const blocked = await api.exportCsv({ mode: "table", destination }).then(
        () => false,
        () => true,
      );
      return { avg: agg.rows[0].mean, failed, blocked, retained: after.tables[0].rows[2].cells.amount.value };
    }, csv);
    expect(check).toEqual({ avg: 205, failed: true, blocked: true, retained: "310" });
    expect(readFileSync(csv, "utf8")).toEqual(saved);
  } finally {
    await app.close();
  }
});
