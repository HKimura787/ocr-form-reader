import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { readFile, rm, writeFile, link, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, resolve, relative, isAbsolute } from "node:path";
import { WorkspaceService } from "./workspace";
import { OcrWorkerClient } from "./worker";
import { registerOperations } from "./operations";

const frontend = resolve(import.meta.dirname, "..");
const assets = join(frontend, "dist");
const port = Number(process.env.OCR_WEB_PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("OCR_WEB_PORT が不正です。");
const directory = resolve(process.env.OCR_WEB_DATA_DIR || join(homedir(), ".ocr-form-reader-web"), "forms");
mkdirSync(directory, { recursive: true, mode: 0o700 });
const root = realpathSync(directory);
const workspace = new WorkspaceService();
const worker = new OcrWorkerClient(resolve(frontend, "../backend"));
const operations = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
registerOperations((name, fn) => operations.set(name, fn), workspace, worker);

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
async function body(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  if (Number(req.headers["content-length"]) > limit) throw new RequestError(413, "ファイルが大きすぎます。");
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413, "ファイルが大きすぎます。");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function upload(req: IncomingMessage, encoded: string) {
  let name: string;
  try {
    name = decodeURIComponent(encoded);
  } catch {
    throw new RequestError(400, "ファイル名が不正です。");
  }
  if (
    !/^[^.][^/\\]*\.(pdf|png|jpe?g)$/i.test(name) ||
    /[\x00-\x1f<>:"/\\|?*]/.test(name) ||
    Buffer.byteLength(name) > 255
  )
    throw new RequestError(400, "PDF、PNG、JPEGを選択してください。");
  const bytes = await body(req, 50 * 1024 * 1024);
  const ext = extname(name).toLowerCase();
  const signature =
    ext === ".pdf"
      ? Buffer.from("%PDF-")
      : ext === ".png"
        ? Buffer.from("89504e470d0a1a0a", "hex")
        : Buffer.from("ffd8ff", "hex");
  if (!bytes.subarray(0, signature.length).equals(signature))
    throw new RequestError(400, "拡張子とファイルの形式が一致しません。");
  const path = join(workspace.managementRoot(), "cache", randomUUID() + ext);
  try {
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    const info = await worker.request<{ pageCount: number }>({ op: "inspect", path });
    if (!info.pageCount) throw new RequestError(400, "ページがありません。");
    // Publish only a complete, readable file, without replacing an existing original.
    await link(path, join(root, name));
    workspace.scanProject();
  } finally {
    await rm(path, { force: true });
  }
}

async function dispatch(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  const host = "127.0.0.1:" + req.socket.localPort;
  if (req.headers.host !== host) throw new RequestError(403, "ローカルURLから開いてください。");
  const url = req.url ?? "";
  if (req.method === "GET") {
    const file = url === "/" ? "index.html" : url.slice(1);
    if (file !== "index.html" && !/^assets\/[\w.-]+\.(js|css)$/.test(file))
      throw new RequestError(404, "Not found");
    const data = await readFile(join(assets, file));
    res.setHeader(
      "Content-Type",
      file.endsWith(".js")
        ? "text/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : "text/html; charset=utf-8",
    );
    res.end(data);
    return;
  }
  if (req.method !== "POST" || req.headers.origin !== "http://" + host || req.headers["x-formwise"] !== "1")
    throw new RequestError(403, "このリクエストは許可されていません。");
  if (!url.startsWith("/api/")) throw new RequestError(404, "Not found");
  const name = url.slice(5);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (name.startsWith("upload/")) {
    await upload(req, name.slice(7));
    res.end("null");
    return;
  }
  const operation = operations.get(name);
  if (!operation) throw new RequestError(404, "この操作には対応していません。");
  const args = JSON.parse((await body(req, 2 * 1024 * 1024)).toString("utf8"));
  if (!Array.isArray(args) || args.length > 2) throw new RequestError(400, "引数が不正です。");
  if (name === "export:csv") {
    const destination = join(workspace.managementRoot(), "cache", randomUUID() + ".csv");
    try {
      const result = (await operation(null, { ...args[0], destination })) as { rows: number };
      const csv = await readFile(destination);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("X-Row-Count", result.rows);
      res.end(csv);
    } finally {
      await rm(destination, { force: true });
    }
    return;
  }
  let result = await operation(null, ...args);
  if (name === "file:preview-url" && typeof result === "string" && result.startsWith("ocr-file://project/")) {
    const file = await realpath(join(root, decodeURIComponent(result.slice("ocr-file://project/".length))));
    const rel = relative(root, file);
    if (isAbsolute(rel) || rel.startsWith(".") || !/\.(png|jpe?g)$/i.test(rel))
      throw new RequestError(403, "原本を表示できません。");
    result =
      "data:image/" +
      (extname(file).toLowerCase() === ".png" ? "png" : "jpeg") +
      ";base64," +
      (await readFile(file, "base64"));
  }
  res.end(JSON.stringify(result ?? null));
}

const server = createServer((req, res) => {
  void dispatch(req, res).catch((error: NodeJS.ErrnoException) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.statusCode = error instanceof RequestError ? error.status : error.code === "EEXIST" ? 409 : 400;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    const message =
      error.code === "EEXIST"
        ? "同名の帳票が既にあります。別の名前で追加してください。"
        : error instanceof SyntaxError
          ? "形式が不正です。"
          : error.message.replaceAll(root, "帳票フォルダー");
    res.end(JSON.stringify({ error: message }));
  });
});
if (workspace.inspectMigration(root).required) throw new Error("Web版専用の保存先を指定してください。");
if (existsSync(join(root, ".ocr-form-reader", "workspace.json"))) workspace.open(root);
else workspace.create(root, "Web版の帳票");
function close() {
  worker.close();
  workspace.close();
}
process.once("exit", close);
function shutdown() {
  server.close(() => process.exit(0));
  server.closeAllConnections();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
if (process.send) process.once("disconnect", shutdown);
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address !== "string") console.log("Formwise http://127.0.0.1:" + address.port + "/");
});
