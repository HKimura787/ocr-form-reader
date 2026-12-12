import { contextBridge, ipcRenderer } from "electron";
import type { OcrAppApi } from "./contracts";

const api: OcrAppApi = {
  healthOcr: () => ipcRenderer.invoke("ocr:health"),
  createWorkspace: (input) => ipcRenderer.invoke("workspace:create", input), openWorkspace: (input) => ipcRenderer.invoke("workspace:open", input),
  inspectWorkspace: (directory) => ipcRenderer.invoke("workspace:inspect", directory),
  inspectMigration: (directory) => ipcRenderer.invoke("workspace:migration:inspect", directory), executeMigration: (directory) => ipcRenderer.invoke("workspace:migration:execute", directory),
  chooseWorkspace: (mode) => ipcRenderer.invoke("workspace:choose", mode),
  scanProject: () => ipcRenderer.invoke("project:scan"), onTreePatches: (listener) => { const handler=(_event:Electron.IpcRendererEvent,patches:Parameters<typeof listener>[0])=>listener(patches);ipcRenderer.on("workspace:tree-patch",handler);return()=>ipcRenderer.removeListener("workspace:tree-patch",handler); }, previewUrl: (documentId, page) => ipcRenderer.invoke("file:preview-url", documentId, page), getTemplates: () => ipcRenderer.invoke("template:list"), saveTemplate: (input) => ipcRenderer.invoke("template:save", input), applyTemplate: (input) => ipcRenderer.invoke("template:apply", input),
  markDocument: (input) => ipcRenderer.invoke("document:mark", input),
  processDocument: (input) => ipcRenderer.invoke("document:process", input),
  processTable: (input) => ipcRenderer.invoke("table:process", input), cloudExtract: (input) => ipcRenderer.invoke("ai:extract", input),
  getDashboard: () => ipcRenderer.invoke("dashboard:get"), correct: (input) => ipcRenderer.invoke("result:correct", input),
  setSecret: (input) => ipcRenderer.invoke("secret:set", input), hasSecret: (provider) => ipcRenderer.invoke("secret:has", provider),
  exportCsv: (input) => ipcRenderer.invoke("export:csv", input), chooseExportPath: (name) => ipcRenderer.invoke("export:choose", name),
  previewExport: (input) => ipcRenderer.invoke("export:preview", input),
};
contextBridge.exposeInMainWorld("ocrApp", Object.freeze(api));
