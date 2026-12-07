import { constants } from "node:fs";
import { open } from "node:fs/promises";

/** Opened without waiting, and read only once it is a file, so a pipe put in its place never holds a move. */
const READ_NOW = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

/** Whether two paths are regular files with identical bytes. */
export async function sameFile(a: string, b: string): Promise<boolean> {
  const one = await open(a, READ_NOW);
  try {
    const two = await open(b, READ_NOW);
    try {
      const [infoOne, infoTwo] = await Promise.all([one.stat(), two.stat()]);
      if (!infoOne.isFile() || !infoTwo.isFile() || infoOne.size !== infoTwo.size) return false;
      const left = Buffer.alloc(64 * 1024);
      const right = Buffer.alloc(64 * 1024);
      for (let at = 0; at < infoOne.size; ) {
        const [read, readToo] = await Promise.all([
          one.read(left, 0, left.length, at),
          two.read(right, 0, right.length, at),
        ]);
        if (read.bytesRead !== readToo.bytesRead || read.bytesRead === 0) return false;
        if (!left.subarray(0, read.bytesRead).equals(right.subarray(0, readToo.bytesRead))) {
          return false;
        }
        at += read.bytesRead;
      }
      return true;
    } finally {
      await two.close();
    }
  } finally {
    await one.close();
  }
}
