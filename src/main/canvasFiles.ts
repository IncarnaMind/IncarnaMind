/**
 * The desktop app's `CanvasFiles` (#3406): a file an outside agent named, read where it is, and the
 * bytes of each Canvas version kept in the data folder's Canvases/, each under its SHA-256. Pure
 * Node, so it is tested without Electron.
 */
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  type FileHandle,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import type { CanvasFiles, NamedFile } from "../core/adapters";
import { isHeldToRead } from "../core/heldFile";

const SHA256 = /^[0-9a-f]{64}$/;
const UNREADABLE: NamedFile = { kind: "unreadable" };
const TOO_LARGE: NamedFile = { kind: "too-large" };
/** Longer than the coarsest file time, FAT's two seconds. */
const SETTLED_MS = 3_000;

/**
 * A FIFO would hold `open` until something writes to it; the descriptor is never read before
 * fstat shows a regular file. O_NOFOLLOW is the kernel's own refusal of a link swapped in after
 * lstat; where there is none (Windows), the file opened must be the one lstat saw.
 */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** `folder`: Canvases/ in the data folder. */
export function createCanvasFiles(
  folder: string,
  platform: NodeJS.Platform = process.platform,
): CanvasFiles {
  const pathOf = (hash: string) => {
    if (!SHA256.test(hash)) throw new Error("A Canvas's file is kept by its SHA-256.");
    return join(folder, hash.slice(0, 2), hash);
  };

  // A UNC path would make Windows reach a server on the network, its own device paths among them.
  const local = (path: string) =>
    isAbsolute(path) && !(platform === "win32" && /^[\\/]{2}/.test(path));

  return {
    async lookNamed(path) {
      if (!local(path)) return null;
      try {
        const named = await lstat(path);
        if (!named.isFile()) return null;
        const { dev, ino, size, mtimeMs, ctimeMs } = named;
        return {
          stamp: [dev, ino, size, mtimeMs, ctimeMs].join(":"),
          settled: Date.now() - Math.max(mtimeMs, ctimeMs) > SETTLED_MS,
        };
      } catch {
        return null;
      }
    },

    async readNamed(path, maxBytes) {
      if (!local(path)) return UNREADABLE;
      let handle: FileHandle | undefined;
      try {
        const named = await lstat(path);
        if (!named.isFile()) return UNREADABLE;
        if (named.size > maxBytes) return TOO_LARGE;
        // Opened by the path given back, its folders' links resolved first: a link changed since
        // makes it another file than lstat saw, which is refused.
        const real = await realpath(path);
        handle = await open(real, OPEN_FLAGS);
        const opened = await handle.stat();
        if (!opened.isFile() || opened.dev !== named.dev || opened.ino !== named.ino) {
          return UNREADABLE;
        }
        if (opened.size > maxBytes) return TOO_LARGE;
        // One byte more than it says it holds: a file still being written is not taken half.
        const bytes = new Uint8Array(opened.size + 1);
        let read = 0;
        while (read < bytes.length) {
          const { bytesRead } = await handle.read(bytes, read, bytes.length - read, read);
          if (bytesRead === 0) break;
          read += bytesRead;
        }
        if (read !== opened.size) return UNREADABLE;
        return {
          kind: "read",
          bytes: bytes.subarray(0, read),
          path: real,
          file: `${opened.dev}:${opened.ino}`,
        };
      } catch (error) {
        return isHeldToRead(error) ? { kind: "unreadable", held: true } : UNREADABLE;
      } finally {
        await handle?.close().catch(() => undefined);
      }
    },

    async write(hash, bytes) {
      const file = pathOf(hash);
      const kept = await access(file).then(
        () => true,
        () => false,
      );
      if (kept) return;
      await mkdir(dirname(file), { recursive: true });
      const partial = `${file}.${randomUUID()}.part`;
      try {
        await writeFile(partial, bytes, { mode: 0o600 });
        await rename(partial, file);
      } catch (error) {
        await rm(partial, { force: true });
        throw error;
      }
    },

    async remove(hash) {
      await rm(pathOf(hash), { force: true });
    },

    async read(hash) {
      try {
        return new Uint8Array(await readFile(pathOf(hash)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
  };
}
