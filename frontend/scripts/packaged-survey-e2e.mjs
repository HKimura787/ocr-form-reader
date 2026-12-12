import { _electron as electron, expect } from '@playwright/test'
import { access, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'

const repo = path.resolve(import.meta.dirname, '../..')
const executablePath = path.join(repo, 'frontend', 'release', 'win-unpacked', 'OCR Form Reader.exe')
const workspace = path.join(repo, 'output', 'playwright', 'survey-workspace-20852')
const artifactDir = path.join(repo, 'output', 'playwright', 'packaged-survey-e2e')
const rendererErrors = []
const screenshots = []
const normalizeId = value => value.toUpperCase().replace(/[^A-Z0-9]/g, '')

await access(executablePath)
await access(path.join(workspace, '.ocr-form-reader', 'project.sqlite3'))
await rm(artifactDir, { recursive: true, force: true })
await mkdir(artifactDir, { recursive: true })

const app = await electron.launch({
  executablePath,
  cwd: path.dirname(executablePath),
  args: [],
  env: { ...process.env, OCR_E2E_OPEN_PATHS: JSON.stringify([workspace]) },
  timeout: 30_000,
})

async function shot(page, name) {
  const destination = path.join(artifactDir, name)
  await page.screenshot({ path: destination, fullPage: true })
  screenshots.push(destination)
}
async function selectFile(page, relativePath) {
  const search = page.getByLabel('ファイルを検索')
  await search.fill(relativePath)
  const row = page.locator('.explorerFile').filter({ hasText: path.basename(relativePath) })
  await expect(row).toHaveCount(1)
  await row.click()
  await expect(page.locator('.panelTitle')).toContainText(relativePath)
  await search.fill('')
  await expect(page.locator('.page-surface img')).toBeVisible({ timeout: 30_000 })
}
const field = (page, label) => page.locator('.fields > label').filter({ has: page.locator('strong', { hasText: label }) })

try {
  const launcherPath = path.resolve(app.process().spawnfile)
  const launchedPath = path.resolve(await app.evaluate(async ({ app: electronApp }) => electronApp.getPath('exe')))
  expect(launchedPath.toLocaleLowerCase()).toBe(path.resolve(executablePath).toLocaleLowerCase())
  const page = await app.firstWindow()
  page.on('console', message => { if (message.type() === 'error') rendererErrors.push(`console: ${message.text()}`) })
  page.on('pageerror', error => rendererErrors.push(`pageerror: ${error.message}`))
  await page.setViewportSize({ width: 1600, height: 1000 })
  await expect(page.getByRole('heading', { name: 'OCR Form Reader' })).toBeVisible()
  await page.getByRole('button', { name: '既存ワークスペースを開く' }).click()
  await expect(page.getByText('ワークスペースを開きました')).toBeVisible({ timeout: 30_000 })

  await selectFile(page, 'handwritten/page-1/handwritten-survey-01-page-1.png')
  await page.getByRole('button', { name: /結果/ }).click()
  const id01 = await field(page, '回答者ID').locator('textarea').inputValue()
  expect(normalizeId(id01)).toContain('DUMMY001')
  await expect(field(page, '回答者ID')).toContainText('tesseract-handwriting')
  await expect(field(page, '勤務形態の丸').locator('textarea')).toHaveValue('出社中心')
  await expect(field(page, '勤務形態の丸')).toContainText('出社中心 95%')
  await expect(field(page, '日常ツールのチェック').locator('textarea')).toHaveValue('文書管理, 表計算, 画像処理')
  await expect(field(page, '日常ツールのチェック')).toContainText('文書管理 100%')
  await expect(field(page, '日常ツールのチェック')).toContainText('表計算 100%')
  await expect(field(page, '日常ツールのチェック')).toContainText('画像処理 77%')
  await shot(page, '01-packaged-handwritten-results.png')

  const search = page.getByLabel('ファイルを検索')
  await search.fill('handwritten/page-1/handwritten-survey-')
  await expect(page.getByRole('button', { name: '次へ' })).toBeEnabled()
  await page.getByRole('button', { name: '次へ' }).click()
  await expect(page.getByRole('heading', { name: 'handwritten-survey-02-page-1.png' })).toBeVisible()
  await search.fill('')
  await page.getByRole('button', { name: /結果/ }).click()
  const id02 = await field(page, '回答者ID').locator('textarea').inputValue()
  expect(normalizeId(id02)).toBe('DUMMY002')
  await shot(page, '02-packaged-next-handwritten.png')

  expect(rendererErrors).toEqual([])
  console.log(JSON.stringify({ passed: true, executablePath: launchedPath, launcherPath, workspace, results: { id01, id02, workStyle: '出社中心', tools: ['文書管理', '表計算', '画像処理'] }, rendererErrors, screenshots }, null, 2))
} finally {
  await app.close()
}
