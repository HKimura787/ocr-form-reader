import { app, BrowserWindow, net, protocol } from "electron";
import { extname, isAbsolute, join, relative } from "node:path";
import { realpathSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerIpc, worker, workspace } from "./ipc";

protocol.registerSchemesAsPrivileged([{ scheme: "ocr-file", privileges: { secure: true, standard: true, supportFetchAPI: true } }]);
const __dirname = join(fileURLToPath(import.meta.url), "..");
function createWindow(): void { const window = new BrowserWindow({ width: 1500, height: 960, minWidth: 1024, minHeight: 680, show: false, backgroundColor: "#f4f6f8", webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true } }); const unsubscribe=workspace.onTreePatches((patches)=>{if(!window.isDestroyed())window.webContents.send("workspace:tree-patch",patches);});window.once("closed",unsubscribe);window.once("ready-to-show", () => window.show()); window.webContents.setWindowOpenHandler(() => ({ action: "deny" })); if (process.env.VITE_DEV_SERVER_URL) window.loadURL(process.env.VITE_DEV_SERVER_URL); else window.loadFile(join(__dirname, "../dist/index.html")); }
app.whenReady().then(() => { protocol.handle("ocr-file", (request) => { try { const url = new URL(request.url); const requested = decodeURIComponent(url.pathname).replace(/^\/+/, ""); const parts = requested.replaceAll("\\", "/").split("/"); if (!requested || parts.includes(".ocr-form-reader") || parts.some((part) => part === "..") || ![".pdf", ".png", ".jpg", ".jpeg"].includes(extname(requested).toLowerCase())) return new Response("Forbidden", { status: 403 }); const root = realpathSync(workspace.root()); const candidate = realpathSync(join(root, requested)); const fromRoot = relative(root, candidate); if (fromRoot.startsWith("..") || isAbsolute(fromRoot) || !statSync(candidate).isFile()) return new Response("Forbidden", { status: 403 }); return net.fetch(pathToFileURL(candidate).toString()); } catch { return new Response("Not found", { status: 404 }); } }); registerIpc(); createWindow(); app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); }); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("before-quit", () => { worker.close(); workspace.close(); });
