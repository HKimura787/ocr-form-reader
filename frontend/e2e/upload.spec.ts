import { expect, test } from "@playwright/test";

const apiBase = "http://localhost:8000";

test.beforeEach(async ({ request }) => {
  const projects = await request.get(`${apiBase}/projects`);
  expect(projects.ok()).toBeTruthy();
  for (const project of await projects.json()) {
    await request.delete(`${apiBase}/projects/${project.id}`);
  }
});

test("uploads JPG template and PNG document from test_data", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "プロジェクト未選択" })).toBeVisible();

  await page.locator('input[type="file"]').nth(0).setInputFiles("../test_data/test1.jpg");
  await expect(page.getByText("test1.jpg を雛形としてアップロードしました")).toBeVisible();
  await expect(page.locator(".panel").filter({ hasText: "テンプレート" }).locator(".canvas img")).toHaveJSProperty("naturalWidth", 394);

  await page.locator('input[type="file"]').nth(1).setInputFiles("../test_data/test2.png");
  await expect(page.getByText("test2.png をアップロードしました")).toBeVisible();
  await expect(page.locator(".panel").filter({ hasText: "読み取り・検証" }).locator(".canvas img")).toHaveJSProperty("naturalWidth", 1650);

  await page.getByRole("button", { name: "記述式" }).click();
  await expect(page.getByText("記述式アンケートの領域を追加しました")).toBeVisible();
  await expect(page.locator('[data-region-key="comment"]')).toBeVisible();
  await expect(page.locator(".regionEditor").first().locator("select").nth(1)).toHaveValue("gemini");

  const commentBox = page.locator('[data-region-key="comment"]');
  const before = await commentBox.boundingBox();
  expect(before).not.toBeNull();
  const handle = commentBox.locator(".resizeHandle.se");
  const handleBox = await handle.boundingBox();
  expect(handleBox).not.toBeNull();
  await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox!.x + handleBox!.width / 2 + 30, handleBox!.y + handleBox!.height / 2 + 20);
  await page.mouse.up();

  await expect.poll(async () => {
    const after = await commentBox.boundingBox();
    return after ? after.width > before!.width + 10 && after.height > before!.height + 6 : false;
  }).toBeTruthy();
});
