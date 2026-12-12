import { app, dialog, ipcMain } from "electron";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cloudExtractSchema,
  providerSchema,
  secretSchema,
  workspaceCreateSchema,
  workspaceOpenSchema,
} from "./contracts";
import { AiService, SecretStore } from "./ai";
import { WorkspaceService } from "./workspace";
import { OcrWorkerClient } from "./worker";
import { registerOperations } from "./operations";
import { insertScalar, runOcr } from "./ocr-session";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";

export const workspace = new WorkspaceService();
export const worker = new OcrWorkerClient(
  fileURLToPath(new URL("../../backend/", import.meta.url)),
  app.isPackaged ? process.resourcesPath : undefined,
);

export function registerIpc(): void {
  registerOperations((name, fn) => ipcMain.handle(name, fn), workspace, worker);
  const secrets = new SecretStore(join(app.getPath("userData"), "secrets.enc.json"));
  const ai = new AiService(secrets);
  const e2eOpenPaths = process.env.OCR_E2E_OPEN_PATHS
    ? (JSON.parse(process.env.OCR_E2E_OPEN_PATHS) as string[])
    : null;
  const chooseOpenPath = async (options: Electron.OpenDialogOptions): Promise<string | null> => {
    if (e2eOpenPaths) return e2eOpenPaths.shift() ?? null;
    const result = await dialog.showOpenDialog(options);
    return result.canceled ? null : result.filePaths[0];
  };
  ipcMain.handle("workspace:choose", async (_event, mode: unknown) => {
    if (mode !== "create" && mode !== "open") throw new Error("invalid mode");
    return chooseOpenPath({
      title: mode === "create" ? "保存先フォルダーを選択" : "ワークスペースを選択",
      properties: ["openDirectory", ...(mode === "create" ? ["createDirectory" as const] : [])],
    });
  });
  ipcMain.handle("workspace:create", (_event, raw: unknown) => {
    const input = workspaceCreateSchema.parse(raw);
    return workspace.create(input.directory, input.name);
  });
  ipcMain.handle("workspace:inspect", (_event, raw: unknown) =>
    workspace.inspect(workspaceOpenSchema.parse({ directory: raw }).directory),
  );
  ipcMain.handle("workspace:migration:inspect", (_event, raw: unknown) =>
    workspace.inspectMigration(workspaceOpenSchema.parse({ directory: raw }).directory),
  );
  ipcMain.handle("workspace:migration:execute", (_event, raw: unknown) =>
    workspace.executeMigration(workspaceOpenSchema.parse({ directory: raw }).directory),
  );
  ipcMain.handle("workspace:open", (_event, raw: unknown) =>
    workspace.open(workspaceOpenSchema.parse(raw).directory),
  );
  ipcMain.handle("files:choose", async () => {
    const selected = await chooseOpenPath({
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "帳票", extensions: ["pdf", "png", "jpg", "jpeg"] }],
    });
    return selected ? [selected] : [];
  });
  ipcMain.handle("ai:extract", async (_event, raw: unknown) => {
    const input = cloudExtractSchema.parse(raw);
    const db = workspace.database();
    const { documentId, crop, page } = input;
    if (
      db
        .prepare(
          "SELECT 1 FROM scalar_results s JOIN ocr_runs r ON s.run_id=r.id WHERE r.document_id=? AND r.is_current=1 AND s.key=?",
        )
        .get(documentId, input.key)
    )
      throw new Error("この項目キーは既に使われています。別のキーを指定してください。");
    const saved = await runOcr(
      workspace,
      { documentId, append: `ai:${page}:${input.key}`, crop },
      async (path) => {
        const destination = join(workspace.managementRoot(), "cache", `${randomUUID()}.png`);
        let cropBase64: string;
        try {
          await worker.request({ op: "crop", path, page, bbox: crop, destination });
          cropBase64 = readFileSync(destination, "base64");
        } finally {
          rmSync(destination, { force: true });
        }
        if (!db.open) throw new Error("ワークスペースが閉じられました。");
        const { result, attempts } = await ai.extractWithFallback(
          {
            ...input.primary,
            cropBase64,
            mimeType: "image/png",
            prompt: input.prompt,
            consent: { approved: true, crop },
          },
          input.fallback,
          input.timeoutMs,
        );
        return (runId) => {
          const id = insertScalar(
            db,
            runId,
            documentId,
            input.key,
            input.label,
            { text: result.text, confidence: 0.86 },
            { crop, page, attempts },
          );
          db.prepare(
            "UPDATE ocr_runs SET provider=?,model=?,usage_json=?,latency_ms=?,consented_crop_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
          ).run(
            attempts.at(-1)?.provider,
            attempts.at(-1)?.model,
            JSON.stringify({ attempts }),
            attempts.reduce((sum, item) => sum + item.latencyMs, 0),
            JSON.stringify(crop),
            runId,
          );
          return { id, attempts };
        };
      },
    );
    return {
      item: workspace.dashboard().review.find((item) => item.id === saved.id)!,
      attempts: saved.attempts,
    };
  });
  ipcMain.handle("secret:set", (_event, raw: unknown) => {
    const input = secretSchema.parse(raw);
    secrets.set(input.provider, input.apiKey);
  });
  ipcMain.handle("secret:has", (_event, raw: unknown) => secrets.has(providerSchema.parse(raw)));
  ipcMain.handle("export:choose", async (_event, suggested: unknown) => {
    if (process.env.OCR_E2E_EXPORT_PATH) return process.env.OCR_E2E_EXPORT_PATH;
    const safe = typeof suggested === "string" ? suggested.replace(/[^\p{L}\p{N}_.-]/gu, "-") : "export.csv";
    const result = await dialog.showSaveDialog({
      defaultPath: join(workspace.managementRoot(), "exports", safe.endsWith(".csv") ? safe : `${safe}.csv`),
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    return result.canceled ? null : (result.filePath ?? null);
  });
}
