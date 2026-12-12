import { _electron as electron, expect } from '@playwright/test'
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'

const repo = path.resolve(import.meta.dirname, '../..')
const frontend = path.join(repo, 'frontend')
const fixture = path.join(repo, 'tests', 'fixtures', 'surveys', 'two-page')
const artifactDir = path.join(repo, 'output', 'playwright', 'survey-e2e')
const workspace = path.join(repo, 'output', 'playwright', `survey-workspace-${process.pid}`)
const exportPath = path.join(artifactDir, 'combined-surveys.csv')
const executablePath = path.join(frontend, 'node_modules', 'electron', 'dist', 'electron.exe')
const shots = []
const rendererErrors = []
const observations = { printed: {}, handwrittenPage1: {}, handwrittenPage2: {}, annotationDragRetries: 0 }
const fixtureManifest = JSON.parse(await readFile(path.join(fixture, 'manifest.json'), 'utf8'))

const sha = async file => createHash('sha256').update(await readFile(file)).digest('hex')
async function sourceFiles() {
  const printed = (await readdir(path.join(fixture, 'printed'))).filter(x => x.endsWith('.pdf')).map(x => path.join(fixture, 'printed', x))
  const handwritten = (await readdir(path.join(fixture, 'handwritten'))).filter(x => x.endsWith('.png')).map(x => path.join(fixture, 'handwritten', x))
  return [...printed, ...handwritten]
}
const originals = await sourceFiles()
const hashesBefore = new Map(await Promise.all(originals.map(async file => [file, await sha(file)])))

await rm(artifactDir, { recursive: true, force: true })
await rm(workspace, { recursive: true, force: true })
await mkdir(artifactDir, { recursive: true })
await mkdir(path.join(workspace, 'printed'), { recursive: true })
await mkdir(path.join(workspace, 'handwritten', 'page-1'), { recursive: true })
await mkdir(path.join(workspace, 'handwritten', 'page-2'), { recursive: true })
await cp(path.join(fixture, 'printed'), path.join(workspace, 'printed'), { recursive: true })
for (const file of originals.filter(x => x.endsWith('.png'))) {
  const target = file.includes('-page-1.png') ? path.join(workspace, 'handwritten', 'page-1') : path.join(workspace, 'handwritten', 'page-2')
  await cp(file, path.join(target, path.basename(file)))
}

const launch = () => electron.launch({ executablePath, args: ['.'], cwd: frontend, env: { ...process.env, OCR_E2E_OPEN_PATHS: JSON.stringify([workspace]), OCR_E2E_EXPORT_PATH: exportPath }, timeout: 30_000 })
const shot = async (page, name) => { const target = path.join(artifactDir, name); await page.screenshot({ path: target, fullPage: true }); shots.push(target) }
const watchErrors = page => {
  page.on('console', message => { if (message.type() === 'error') rendererErrors.push(`console: ${message.text()}`) })
  page.on('pageerror', error => rendererErrors.push(`pageerror: ${error.message}`))
}
async function selectFile(page, relativePath) {
  const search = page.getByLabel('ファイルを検索')
  await search.fill(relativePath)
  const row = page.locator('.explorerFile').filter({ hasText: path.basename(relativePath) })
  await expect(row).toHaveCount(1)
  await row.click()
  await expect(page.locator('.panelTitle')).toContainText(relativePath)
  await search.fill('')
  const image = page.locator('.page-surface img')
  await expect(image).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => image.evaluate(node => node.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0)
}
async function draw(page, kind, box, key, label) {
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: kind === 'table' ? '表' : '項目', exact: true }).click()
  const svg = page.locator('.annotation-overlay')
  const surface = await svg.boundingBox()
  if (!surface) throw new Error('annotation overlay missing')
  const keys = page.getByLabel('項目キー')
  const before = await keys.count()
  let created = false
  for (let attempt = 0; attempt < 2 && !created; attempt++) {
    if (attempt) await page.keyboard.press('Escape')
    await page.mouse.move(surface.x + surface.width * box.x, surface.y + surface.height * box.y)
    await page.mouse.down()
    await page.mouse.move(surface.x + surface.width * (box.x + box.w), surface.y + surface.height * (box.y + box.h), { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(400)
    created = await keys.count() === before + 1
    if (!created) { observations.annotationDragRetries += 1; await page.waitForTimeout(400) }
  }
  if (!created) {
    await page.screenshot({path:path.join(artifactDir,`failure-${key}.png`),fullPage:true})
    const state=await svg.evaluate(node=>({className:node.getAttribute('class'),markup:node.innerHTML.slice(0,2000)}))
    throw new Error(`UI drag did not create annotation ${key}: ${JSON.stringify(state)}`)
  }
  const index = before
  await keys.nth(index).fill(key)
  await page.getByLabel('項目名').nth(index).fill(label)
  await page.waitForTimeout(500)
  return index
}
async function configureTable(page, index) {
  await page.getByRole('button', { name: '列を追加' }).click()
  await page.getByRole('button', { name: '列を追加' }).click()
  const columns = [
    ['item', '評価項目', 0, .371], ['score', '点数', .371, .146],
    ['note', '補足', .517, .325], ['checked', '確認', .842, .158]
  ]
  for (let i = 0; i < columns.length; i++) {
    await page.getByLabel(`表列${i + 1}キー`).fill(columns[i][0])
    await page.getByLabel(`表列${i + 1}名`).fill(columns[i][1])
    await page.getByLabel(`表列${i + 1}x`).fill(String(columns[i][2]))
    await page.getByLabel(`表列${i + 1}幅`).fill(String(columns[i][3]))
  }
  await page.getByLabel(`Q07表 本文開始`).fill('.168')
  const region = page.locator('.annotation-region').last()
  await expect(region.locator('.table-guide')).toHaveCount(4)
}
async function setEngine(page, regionIndex, engine) { await page.getByLabel('エンジン').nth(regionIndex).selectOption(engine) }
async function configureMark(page, regionIndex, { shape, mode, options }) {
  await setEngine(page, regionIndex, 'mark')
  const section = page.locator('.templateFields section').nth(regionIndex)
  await section.getByLabel(/記号$/).selectOption(shape)
  await section.getByLabel(/選択数$/).selectOption(mode)
  while (await section.getByLabel(/選択肢\d+キー/).count() < options.length) await section.getByRole('button', { name: '選択肢を追加' }).click()
  for (let i = 0; i < options.length; i++) {
    const [key, label, bbox] = options[i]
    await section.getByLabel(`選択肢${i + 1}キー`).fill(key)
    await section.getByLabel(`選択肢${i + 1}名`).fill(label)
    for (const part of ['x','y','w','h']) await section.getByLabel(`選択肢${i + 1}${part}`).fill(String(bbox[part]))
  }
  await expect(page.locator('.annotation-region').nth(regionIndex).locator('.mark-option-guide')).toHaveCount(options.length)
}
const textValues = async page => page.locator('.fields textarea').allTextContents()
async function waitForResults(page, timeout = 60_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    await page.getByRole('button', { name: /フォルダーを再スキャン/ }).click()
    await page.getByRole('button', { name: /結果/ }).click()
    if (await page.locator('.fields textarea').count()) return textValues(page)
    await page.waitForTimeout(750)
  }
  throw new Error('OCR results did not appear before timeout')
}
async function nextInFilteredSequence(page, searchText, expectedName) {
  const search = page.getByLabel('ファイルを検索')
  await search.fill(searchText)
  await expect(page.getByRole('button', { name: '次へ' })).toBeEnabled()
  await page.getByRole('button', { name: '次へ' }).click()
  await expect(page.getByRole('heading', { name: expectedName })).toBeVisible()
  await search.fill('')
}

const app = await launch()
try {
  const page = await app.firstWindow(); watchErrors(page)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await expect(page.getByRole('heading', { name: 'OCR Form Reader' })).toBeVisible()
  await page.getByRole('button', { name: '新しいワークスペースを作成' }).click()
  await page.getByLabel('ワークスペース名').fill('Survey E2E')
  await page.getByRole('button', { name: '保存先を選んで作成' }).click()
  await expect(page.getByText('ワークスペースを作成しました')).toBeVisible({ timeout: 30_000 })
  const dashboard = await page.evaluate(() => window.ocrApp.getDashboard())
  expect(dashboard.documents).toHaveLength(30)
  expect(dashboard.documents.filter(x => x.relativePath.includes('.ocr-form-reader'))).toHaveLength(0)
  await expect(page.getByText('レビューキュー', { exact: true })).toHaveCount(0)
  await shot(page, '01-explorer-30-documents.png')

  await selectFile(page, 'printed/printed-survey-01.pdf')
  await expect(page.getByText('1/2', { exact: true })).toBeVisible()
  await draw(page, 'scalar', { x: .176, y: .13, w: .23, h: .045 }, 'respondentId', '回答者ID')
  await draw(page, 'scalar', { x: .56, y: .13, w: .22, h: .045 }, 'date', '回答日')
  await draw(page, 'scalar', { x: .075, y: .50, w: .85, h: .12 }, 'comment', '改善点')
  await shot(page, '02-pdf-page1-annotations.png')
  await page.getByRole('button', { name: '次頁' }).click()
  await expect(page.getByText('2/2', { exact: true })).toBeVisible()
  const tableIndex = await draw(page, 'table', { x: .071, y: .116, w: .768, h: .27 }, 'q07', 'Q07表')
  await configureTable(page, tableIndex)
  await draw(page, 'scalar', { x: .071, y: .50, w: .77, h: .10 }, 'request', '追加要望')
  await draw(page, 'scalar', { x: .071, y: .75, w: .77, h: .10 }, 'note', '備考')
  await expect(page.locator('.annotation-region')).toHaveCount(3)
  await expect(page.getByRole('button', { name: /テンプレート 6/ })).toBeVisible()
  await shot(page, '03-pdf-page2-table.png')
  await expect(page.getByLabel('適用フォルダー')).toHaveValue('printed')
  await page.getByRole('button', { name: /確定して全件OCR/ }).click()
  await expect(page.getByText('テンプレートを確定し、バックグラウンドOCRを開始しました')).toBeVisible({ timeout: 240_000 })
  await expect(page.getByRole('button', { name: /結果/ })).toBeVisible()
  observations.printed.page1 = await textValues(page)
  await page.getByRole('button', { name: /表 1/ }).click()
  const printedRows = await page.locator('.tables tbody tr').count()
  const printedCells = await page.locator('.tables tbody input').evaluateAll(nodes => nodes.map(node => node.value))
  observations.printed.tableRows = printedRows; observations.printed.tableCells = printedCells
  if (printedRows < 1) throw new Error(`printed Q07 table produced no rows`)
  observations.printed.expectedTableRows = 5
  await page.getByRole('button', { name: /結果/ }).click()
  await shot(page, '04-printed-ocr-results.png')
  const firstPrinted = page.locator('.fields textarea').first(); const printedBefore = await firstPrinted.inputValue()
  await firstPrinted.fill('DUMMY-001（確認修正）'); await firstPrinted.blur()
  await expect(page.getByText('訂正履歴を保存しました')).toBeVisible()
  observations.printed.correction = { before: printedBefore, after: 'DUMMY-001（確認修正）' }
  await nextInFilteredSequence(page, 'printed/printed-survey-', 'printed-survey-02.pdf')
  observations.printed.nextDocument = await waitForResults(page)
  expect(observations.printed.nextDocument.length).toBeGreaterThan(0)
  expect(observations.printed.nextDocument.join(' ')).toMatch(/DUMMY.?002/i)

  await selectFile(page, 'handwritten/page-1/handwritten-survey-01-page-1.png')
  await page.getByRole('button', { name: /テンプレート/ }).click()
  await expect(page.getByRole('button', { name: /テンプレート 0/ })).toBeVisible()
  await draw(page, 'scalar', { x: .176, y: .13, w: .23, h: .045 }, 'respondentId', '回答者ID')
  await draw(page, 'scalar', { x: .56, y: .13, w: .22, h: .045 }, 'date', '回答日')
  await draw(page, 'scalar', { x: .075, y: .50, w: .85, h: .12 }, 'comment', '改善点')
  await draw(page, 'scalar', { x: .075, y: .64, w: .22, h: .06 }, 'hours', '利用時間')
  await setEngine(page, 0, 'handwriting')
  const workStyleIndex = await draw(page, 'scalar', { x: .07, y: .265, w: .72, h: .05 }, 'workStyle', '勤務形態の丸')
  const markXs=[.012,.283,.554,.824].map(x=>({x,y:.22,w:.052,h:.56}))
  await configureMark(page, workStyleIndex, {shape:'circle',mode:'single',options:['出社中心','在宅中心','併用','その他'].map((label,index)=>[`work_${index}`,label,markXs[index]])})
  const toolsIndex = await draw(page, 'scalar', { x: .07, y: .355, w: .72, h: .055 }, 'tools', '日常ツールのチェック')
  await configureMark(page, toolsIndex, {shape:'checkbox',mode:'multiple',options:['文書管理','表計算','チャット','画像処理'].map((label,index)=>[`tool_${index}`,label,{...markXs[index],y:.23,h:.54}])})
  await expect(page.locator('.annotation-region')).toHaveCount(6)
  await expect(page.getByRole('button', { name: /テンプレート 6/ })).toBeVisible()
  await expect(page.getByLabel('適用フォルダー')).toHaveValue('handwritten/page-1')
  await page.getByRole('button', { name: /確定して全件OCR/ }).click()
  await expect(page.getByText('テンプレートを確定し、バックグラウンドOCRを開始しました')).toBeVisible({ timeout: 240_000 })
  observations.handwrittenPage1.values = await textValues(page)
  const firstDashboard=await page.evaluate(()=>window.ocrApp.getDashboard())
  const firstMarks=firstDashboard.review.filter(item=>['workStyle','tools'].includes(item.key))
  observations.handwrittenPage1.markResults=firstMarks.map(item=>({key:item.key,value:item.rawValue,confidence:item.confidence,scores:item.provenance?.recognition?.scores}))
  expect(firstMarks.find(item=>item.key==='workStyle')?.rawValue).toBe('出社中心')
  expect(firstMarks.find(item=>item.key==='tools')?.rawValue).toBe('文書管理, 表計算, 画像処理')
  observations.handwrittenPage1.handwritingResult=firstDashboard.review.find(item=>item.key==='respondentId')
  expect(observations.handwrittenPage1.handwritingResult?.provenance?.recognition?.engine).toBe('tesseract-handwriting')
  await shot(page, '05-handwritten-page1-overlay.png')
  const handwrittenFirst = page.locator('.fields textarea').first(); const handwrittenBefore = await handwrittenFirst.inputValue()
  await handwrittenFirst.fill('DUMMY-001（手書き確認）'); await handwrittenFirst.blur()
  await expect(page.getByText('訂正履歴を保存しました')).toBeVisible()
  observations.handwrittenPage1.correction = { before: handwrittenBefore, after: 'DUMMY-001（手書き確認）' }
  await shot(page, '06-handwritten-ocr-correction.png')
  await nextInFilteredSequence(page, 'handwritten/page-1/handwritten-survey-', 'handwritten-survey-02-page-1.png')
  observations.handwrittenPage1.nextDocument = await waitForResults(page)
  expect(observations.handwrittenPage1.nextDocument.length).toBeGreaterThan(0)
  expect(observations.handwrittenPage1.nextDocument.join(' ')).toMatch(/DUMMY\s*.?\s*002/i)

  await selectFile(page, 'handwritten/page-2/handwritten-survey-01-page-2.png')
  await page.getByRole('button', { name: /テンプレート/ }).click()
  await expect(page.getByRole('button', { name: /テンプレート 0/ })).toBeVisible()
  const handwrittenTableIndex = await draw(page, 'table', { x: .071, y: .116, w: .768, h: .27 }, 'q07_hand', 'Q07表')
  await configureTable(page, handwrittenTableIndex)
  await draw(page, 'scalar', { x: .071, y: .50, w: .77, h: .10 }, 'request', '追加要望')
  await expect(page.locator('.annotation-region')).toHaveCount(2)
  await expect(page.getByLabel('適用フォルダー')).toHaveValue('handwritten/page-2')
  await page.getByRole('button', { name: /確定して全件OCR/ }).click()
  await expect(page.getByText('テンプレートを確定し、バックグラウンドOCRを開始しました')).toBeVisible({ timeout: 240_000 })
  await page.getByRole('button', { name: /表 1/ }).click()
  observations.handwrittenPage2.tableRows = await page.locator('.tables tbody tr').count()
  observations.handwrittenPage2.tableCells = await page.locator('.tables tbody input').evaluateAll(nodes => nodes.map(node => node.value))
  await shot(page, '07-handwritten-page2-table-results.png')

  await page.getByRole('button', { name: /CSV出力/ }).click()
  await page.getByRole('button', { name: 'combined', exact: true }).click()
  await page.getByRole('button', { name: 'プレビュー' }).click()
  await expect(page.getByText(/行（先頭100行）/)).toBeVisible()
  const previewText = await page.locator('.previewTable').innerText()
  expect(previewText).toContain('printed-survey-')
  expect(previewText).toContain('handwritten-survey-')
  expect(previewText).toContain('respondentId')
  expect(previewText).toContain('table_key')
  await shot(page, '08-csv-combined-preview.png')
  await page.getByRole('button', { name: /^出力$/ }).click()
  await expect(page.getByText(/行を出力し/)).toBeVisible()
  const csvText=await readFile(exportPath,'utf8')
  expect(csvText).toContain('printed-survey-')
  expect(csvText).toContain('handwritten-survey-')
  observations.csv = { preview: previewText, bytes: (await stat(exportPath)).size }
} finally { await app.close() }

const resumed = await launch()
try {
  const page = await resumed.firstWindow(); watchErrors(page)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.getByRole('button', { name: '既存ワークスペースを開く' }).click()
  await expect(page.getByText('ワークスペースを開きました')).toBeVisible({ timeout: 30_000 })
  await selectFile(page, 'printed/printed-survey-01.pdf')
  await page.getByRole('button', { name: /結果/ }).click()
  await expect(page.locator('.fields textarea').first()).toHaveValue('DUMMY-001（確認修正）')
  await shot(page, '09-reopen-restored.png')
} finally { await resumed.close() }

const hashesAfter = new Map(await Promise.all(originals.map(async file => [file, await sha(file)])))
const changed = originals.filter(file => hashesBefore.get(file) !== hashesAfter.get(file))
const rootEntries = await readdir(workspace)
const management = rootEntries.filter(name => name === '.ocr-form-reader')
if (changed.length) throw new Error(`source fixtures changed: ${changed.join(', ')}`)
if (management.length !== 1) throw new Error(`expected one management folder, found ${management.length}`)
if (rendererErrors.length) throw new Error(`renderer errors: ${JSON.stringify(rendererErrors)}`)
const summary = { passed: true, workspace, sourceFixtureCount: originals.length, sourceHashesUnchanged: true, managementFolders: management, rendererErrors, observations, screenshots: shots }
await writeFile(path.join(artifactDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8')
console.log(JSON.stringify(summary, null, 2))
