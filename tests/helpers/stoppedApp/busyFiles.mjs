/**
 * Loaded into every thread of a start (`--import`): files another program holds as they are read
 * (#5195). One count for all threads, as files are read in several; `readsIn` arms it.
 */
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { getEnvironmentData, isMainThread, setEnvironmentData } from "node:worker_threads";

const SHARED = "incarnamind-test-reads";
/** How many reads there were, the first that is refused, the first that isn't any more, and which was met. */
const [READS, FROM, UNTIL, MET] = [0, 1, 2, 3];

if (isMainThread) setEnvironmentData(SHARED, new Int32Array(new SharedArrayBuffer(16)));
const shared = /** @type {Int32Array} */ (getEnvironmentData(SHARED));
const root = process.env.STOPPED_APP_ROOT ?? "";
const notes = /[\\/]said-\d+\.jsonl$/;

/** Throws when this read of a file in the case's folder is one that is refused. */
function read(path) {
  const name = typeof path === "string" ? path : "";
  if (root === "" || !name.startsWith(root) || notes.test(name)) return;
  const at = Atomics.add(shared, READS, 1) + 1;
  if (at < Atomics.load(shared, FROM) || at >= Atomics.load(shared, UNTIL)) return;
  Atomics.compareExchange(shared, MET, 0, at);
  throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${name}'`), {
    code: "EBUSY",
    errno: -16,
    syscall: "open",
    path: name,
  });
}

const reads = (flags) => flags === undefined || flags === "r" || flags === fs.constants.O_RDONLY;

for (const [target, name, isRead] of [
  [fsPromises, "readFile", () => true],
  [fsPromises, "copyFile", () => true],
  [fsPromises, "open", (args) => reads(args[1])],
  [fs, "readFileSync", () => true],
  [fs, "copyFileSync", () => true],
  [fs, "openSync", (args) => reads(args[1])],
]) {
  const original = target[name];
  target[name] =
    target === fs
      ? (...args) => {
          if (isRead(args)) read(args[0]);
          return original(...args);
        }
      : async (...args) => {
          if (isRead(args)) read(args[0]);
          return original(...args);
        };
}
const { createReadStream } = fs;
fs.createReadStream = (...args) => {
  const stream = createReadStream(...args);
  try {
    read(args[0]);
  } catch (error) {
    stream.destroy(error);
  }
  return stream;
};
syncBuiltinESMExports();
