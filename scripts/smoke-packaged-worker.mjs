import { spawn } from "node:child_process";
import path from "node:path";

const [worker, runtime, fixture, handwritingFixture] = process.argv.slice(2);
if (!worker || !runtime || !fixture) throw new Error("usage: node smoke-packaged-worker.mjs <worker> <runtime> <fixture>");
const child = spawn(worker, [], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true, env: { ...process.env, TESSERACT_CMD: path.join(runtime, "bin", process.platform === "win32" ? "tesseract.exe" : "tesseract"), TESSDATA_PREFIX: path.join(runtime, "tessdata"), PATH: `${path.join(runtime, "bin")}${path.delimiter}${process.env.PATH ?? ""}` } });
let buffer = Buffer.alloc(0);
const pending = new Map();
child.stdout.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const length = buffer.readUInt32BE(0);
    if (buffer.length < length + 4) return;
    const response = JSON.parse(buffer.subarray(4, length + 4).toString("utf8"));
    buffer = buffer.subarray(length + 4);
    pending.get(response.id)?.(response);
    pending.delete(response.id);
  }
});
function request(payload) {
  const id = crypto.randomUUID();
  const body = Buffer.from(JSON.stringify({ version: 1, id, ...payload }));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout: ${payload.op}`)), 120_000);
    pending.set(id, (response) => { clearTimeout(timer); response.ok ? resolve(response.result) : reject(new Error(response.error?.message)); });
    child.stdin.write(Buffer.concat([header, body]));
  });
}
try {
  const health = await request({ op: "health" });
  const ocr = await request({ op: "ocr", path: fixture, page: 0, bbox: { x: 0, y: 0, w: 1, h: 1 }, engine: "auto", lang: "jpn+eng" });
  if (!health.tesseract.includes("5.5.2")) throw new Error(`wrong Tesseract: ${health.tesseract}`);
  if (!["eng", "jpn", "jpn_vert"].every((lang) => health.languages.includes(lang))) throw new Error(`missing languages: ${health.languages}`);
  if (!ocr.text.includes("INV-2026-0711") || !ocr.text.includes("1,550")) throw new Error(`golden OCR mismatch: ${ocr.text}`);
  let newRecognition;
  if (handwritingFixture) {
    const handwriting = await request({ op: "handwriting", path: handwritingFixture, page: 0, bbox: { x: .176, y: .13, w: .23, h: .045 }, lang: "jpn+eng" });
    const marks = await request({ op: "marks", path: handwritingFixture, page: 0, multiple: false, choices: [
      { id: "office", bbox: {x:.07744385,y:.27644929,w:.03987982,h:.02879041} }, { id: "home", bbox: {x:.272204,y:.27697827,w:.03987982,h:.02773245} },
      { id: "hybrid", bbox: {x:.46696414,y:.27750726,w:.03987983,h:.02667447} }, { id: "other", bbox: {x:.66172429,y:.27704941,w:.03987983,h:.02759017} }
    ] });
    if (handwriting.engine !== "tesseract-handwriting" || !handwriting.text) throw new Error(`handwriting smoke failed: ${JSON.stringify(handwriting)}`);
    if (marks.engine !== "ink-edge" || marks.selected[0] !== "office") throw new Error(`marks smoke failed: ${JSON.stringify(marks)}`);
    newRecognition = { handwriting: { text: handwriting.text, confidence: handwriting.confidence, engine: handwriting.engine }, marks };
  }
  console.log(JSON.stringify({ health, golden: { invoice: "INV-2026-0711", total: "1,550", confidence: ocr.confidence, engine: ocr.engine }, newRecognition }, null, 2));
} finally {
  child.kill();
}
