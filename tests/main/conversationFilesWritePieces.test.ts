/**
 * A large copy written a piece at a time (#4392): the file and its recorded SHA-256 are byte for
 * byte those of one write, whatever piece a surrogate pair falls across.
 */
import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeOwnerFile } from "../../src/main/conversationFilesIo";
import { WRITE_PIECE_CHARS, writeInPieces } from "../../src/main/conversationFilesWritePieces";

const made: string[] = [];

afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "incarnamind-write-pieces-"));
  made.push(dir);
  return dir;
}

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

describe("a large copy written a piece at a time (#4392)", () => {
  // protects=a copy written in pieces is the same bytes, and the same SHA-256, as one written at once, with a piece boundary at every place in a text of surrogate pairs, Chinese and plain letters (#4392); fails_when=a piece ends inside a surrogate pair, or the pieces are written out of place
  it.each([2, 3, 4, 5, 7])("writes pieces of %i characters as one write", async (pieceChars) => {
    const dir = await folder();
    const text = "a😀中b🧪\n文😀😀c".repeat(5);
    const path = join(dir, "copy.txt");
    const handle = await open(path, "w");
    const hash = createHash("sha256");
    let turns = 0;
    try {
      const between = async () => {
        turns += 1;
      };
      await writeInPieces(handle, text, hash, between, pieceChars);
    } finally {
      await handle.close();
    }
    const written = await readFile(path);
    expect(written.toString("utf8")).toBe(text);
    expect(hash.digest("hex")).toBe(sha(Buffer.from(text, "utf8")));
    expect(turns).toBeGreaterThan(text.length / pieceChars - 1);
  });

  it("writes a copy over a million characters in pieces, recording its size and hash", async () => {
    const dir = await folder();
    const text = `${"x".repeat(WRITE_PIECE_CHARS - 1)}😀${"报告".repeat(WRITE_PIECE_CHARS)}`;
    let turns = 0;
    const entry = await writeOwnerFile(join(dir, "big.txt"), text, "k", async () => {
      turns += 1;
    });
    const written = await readFile(join(dir, "big.txt"));
    expect(written.toString("utf8")).toBe(text);
    expect(entry.size).toBe(Buffer.byteLength(text, "utf8"));
    expect(entry.sha256).toBe(sha(written));
    expect(turns).toBe(4);
  });
});
