import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (error.code !== "ERR_UNSUPPORTED_DIR_IMPORT") throw error;
      return next(`${specifier}/index.ts`, context);
    }
  },
  load(url, context, next) {
    if (!url.endsWith(".ts")) return next(url, context);
    return {
      format: "module",
      source: transformSync(fs.readFileSync(fileURLToPath(url), "utf8"), {
        loader: "ts",
        format: "esm",
      }).code,
      shortCircuit: true,
    };
  },
});
const [dataDir, copyId, phase = "main"] = process.argv.slice(2);
const stop = () => process.kill(process.pid, "SIGKILL");
const opened = new Map();
const open = fs.openSync;
fs.openSync = (...args) => {
  const fd = open(...args);
  opened.set(fd, String(args[0]));
  return fd;
};
const sync = fs.fsyncSync;
fs.fsyncSync = (fd) => {
  sync(fd);
  if (phase === "flushed" && opened.get(fd)?.endsWith(`incarnamind.db.preparing`)) stop();
  if (phase === "folder-flushed" && opened.get(fd) === dataDir) stop();
};
const copy = fs.copyFileSync;
fs.copyFileSync = (from, to, ...args) => {
  copy(from, to, ...args);
  if (phase === "prepared" && String(to).endsWith(`incarnamind.db.preparing`)) stop();
};
const link = fs.linkSync;
fs.linkSync = (...args) => {
  link(...args);
  if (phase === "linked") stop();
};
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  rename(from, to);
  if (phase === "main" && from === `${dataDir}/incarnamind.db` && String(to).includes("Old data"))
    stop();
  if (
    phase === "shm" &&
    from === `${dataDir}/incarnamind.db-shm` &&
    String(to).includes("Old data")
  )
    stop();
  if (
    phase === "wal" &&
    from === `${dataDir}/incarnamind.db-wal` &&
    String(to).includes("Old data")
  )
    stop();
  if (phase === "marked" && String(to).endsWith("incarnamind.db.restored")) stop();
  if (phase === "installed" && String(from).endsWith("incarnamind.db.installing")) stop();
};
syncBuiltinESMExports();
const { restoreLibraryCopy } = await import("../../src/main/libraryAside.ts");
restoreLibraryCopy(dataDir, { id: copyId });
