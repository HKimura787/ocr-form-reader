// Keep the Node test binding intact. Electron resolves its own binding beside main.js.
import { rebuild } from "@electron/rebuild";
import { createRequire } from "node:module";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const electronVersion = require("electron/package.json").version;
const sqlite = require.resolve("better-sqlite3/package.json");
const sqliteVersion = require(sqlite).version;
const buildPath = resolve(import.meta.dirname, "../dist-electron");
const modules = join(buildPath, "node_modules");
const stamp = join(modules, ".sqlite-version");
const version = [electronVersion, sqliteVersion, process.platform, process.arch].join("-");
if ((await readFile(stamp, "utf8").catch(() => "")) !== version) {
  const local = createRequire(sqlite);
  await mkdir(modules, { recursive: true });
  for (const name of ["better-sqlite3", "bindings", "file-uri-to-path"]) {
    const source = name === "file-uri-to-path" ? createRequire(local.resolve("bindings")) : local;
    const destination = join(modules, name);
    await rm(destination, { recursive: true, force: true });
    await cp(dirname(source.resolve(name + "/package.json")), destination, {
      recursive: true,
      filter: (path) => !path.endsWith("/build") && !path.endsWith("\\build"),
    });
  }
  await writeFile(
    join(buildPath, "package.json"),
    JSON.stringify({ type: "module", dependencies: { "better-sqlite3": sqliteVersion } }),
  );
  await rebuild({
    buildPath,
    projectRootPath: buildPath,
    electronVersion,
    onlyModules: ["better-sqlite3"],
    force: true,
  });
  await writeFile(stamp, version);
}
