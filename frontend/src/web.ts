import type { OcrAppApi } from "../electron/contracts";

export const isWeb = !window.ocrApp && window.location.protocol !== "file:";
const headers = { "X-Formwise": "1" };

async function post(path: string, body: BodyInit, type: string) {
  const response = await fetch("/api/" + path, {
    method: "POST",
    headers: { ...headers, "Content-Type": type },
    body,
  }).catch(() => {
    throw new Error("Web版に接続できません。起動状態を確認してください。");
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "処理できませんでした。Web版の起動状態を確認してください。");
  }
  return response;
}

export async function uploadFile(file: File) {
  if (file.size > 50 * 1024 * 1024) throw new Error("1ファイル50MBまで取り込めます。");
  await post("upload/" + encodeURIComponent(file.name), file, "application/octet-stream");
}

async function call<T>(name: string, ...args: unknown[]): Promise<T> {
  const response = await post(name, JSON.stringify(args), "application/json");
  return response.json();
}

const desktopOnly = async (): Promise<never> => {
  throw new Error("この操作はデスクトップ版で利用できます。");
};
export const webApi: OcrAppApi = {
  healthOcr: () => call("ocr:health"),
  createWorkspace: desktopOnly,
  openWorkspace: desktopOnly,
  chooseWorkspace: desktopOnly,
  inspectWorkspace: desktopOnly,
  inspectMigration: desktopOnly,
  executeMigration: desktopOnly,
  scanProject: () => call("project:scan"),
  onTreePatches: (listener) => {
    const refresh = () => listener([]);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  },
  previewUrl: (id, page = 0) => call("file:preview-url", id, page),
  getTemplates: () => call("template:list"),
  saveTemplate: (input) => call("template:save", input),
  applyTemplate: (input) => call("template:apply", input),
  markDocument: (input) => call("document:mark", input),
  processDocument: (input) => call("document:process", input),
  processTable: (input) => call("table:process", input),
  cloudExtract: desktopOnly,
  setSecret: desktopOnly,
  hasSecret: desktopOnly,
  getDashboard: () => call("dashboard:get"),
  correct: (input) => call("result:correct", input),
  previewExport: (input) => call("export:preview", input),
  chooseExportPath: async (name) => name,
  async exportCsv({ destination, ...request }) {
    const response = await post("export:csv", JSON.stringify([request]), "application/json");
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = destination;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    return { path: destination, rows: Number(response.headers.get("X-Row-Count")) };
  },
};
