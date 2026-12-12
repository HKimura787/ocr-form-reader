import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { existsSync } from "node:fs";

type WorkerResponse = { id: string; ok: boolean; result?: unknown; error?: { message: string } };
export class OcrWorkerClient {
  constructor(
    private readonly backendDirectory: string,
    private readonly packagedResources?: string,
  ) {}
  private process: ChildProcessWithoutNullStreams | null = null;
  private buffer = Buffer.alloc(0);
  private pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  request<T>(payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const process = this.ensureProcess();
    const id = randomUUID();
    const body = Buffer.from(JSON.stringify({ ...payload, id, version: 1 }), "utf8");
    const header = Buffer.alloc(4);
    header.writeUInt32BE(body.length);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("OCR workerがタイムアウトしました。"));
      }, 120_000);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      const abort = () => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("OCR処理をキャンセルしました。"));
      };
      signal?.addEventListener("abort", abort, { once: true });
      process.stdin.write(Buffer.concat([header, body]));
    });
  }
  close(): void {
    this.buffer = Buffer.alloc(0);
    this.process?.kill();
    this.process = null;
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error("OCR workerを終了しました。"));
    }
    this.pending.clear();
  }
  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.process && !this.process.killed) return this.process;
    const backend = this.backendDirectory;
    const workerPath = this.packagedResources
      ? join(this.packagedResources, "worker", process.platform === "win32" ? "ocr-worker.exe" : "ocr-worker")
      : join(backend, "worker", "worker.py");
    const venvPython = join(
      backend,
      ".venv",
      process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
    );
    const executable = this.packagedResources
      ? workerPath
      : process.env.OCR_WORKER_PYTHON ||
        (existsSync(venvPython) ? venvPython : process.platform === "win32" ? "python" : "python3");
    const args = this.packagedResources ? [] : [workerPath];
    const tesseractRoot = this.packagedResources
      ? join(this.packagedResources, "tesseract")
      : join(backend, "dist", "runtime", "tesseract");
    const tesseractBin = join(tesseractRoot, "bin");
    const tesseractCommand = join(tesseractBin, process.platform === "win32" ? "tesseract.exe" : "tesseract");
    const child = spawn(executable, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: {
        PATH: `${tesseractBin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
        SystemRoot: process.env.SystemRoot ?? "",
        WINDIR: process.env.WINDIR ?? "",
        TEMP: process.env.TEMP ?? "",
        TMP: process.env.TMP ?? "",
        USERPROFILE: process.env.USERPROFILE ?? "",
        ...(this.packagedResources || existsSync(tesseractCommand)
          ? { TESSERACT_CMD: tesseractCommand, TESSDATA_PREFIX: join(tesseractRoot, "tessdata") }
          : {}),
        TESSERACT_LANG: process.env.TESSERACT_LANG ?? "jpn+eng",
        PYTHONIOENCODING: "utf-8",
      },
    });
    this.process = child;
    child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    child.stderr.on("data", () => {
      /* stderr intentionally not forwarded: it may contain local paths */
    });
    const fail = (message: string) => {
      if (this.process !== child) return;
      this.process = null;
      this.buffer = Buffer.alloc(0);
      for (const item of this.pending.values()) {
        clearTimeout(item.timer);
        item.reject(new Error(message));
      }
      this.pending.clear();
    };
    child.once("error", () => fail("OCR workerを起動できません。Python実行環境を確認してください。"));
    child.once("exit", () => fail("OCR workerが予期せず終了しました。"));
    return child;
  }
  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32BE(0);
      if (length > 16 * 1024 * 1024) {
        this.close();
        return;
      }
      if (this.buffer.length < 4 + length) return;
      const body = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      try {
        const response = JSON.parse(body.toString("utf8")) as WorkerResponse;
        const pending = this.pending.get(response.id);
        if (!pending) continue;
        clearTimeout(pending.timer);
        this.pending.delete(response.id);
        if (response.ok) pending.resolve(response.result);
        else pending.reject(new Error(response.error?.message ?? "OCR worker error"));
      } catch {
        this.close();
      }
    }
  }
}
