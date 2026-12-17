/**
 * A large copy written a piece at a time (#4392): the file and its recorded SHA-256 are byte for
 * byte those of one write, whatever piece a surrogate pair falls across.
 */
import { createHash } from "node:crypto";
import { mkdtemp, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeCopy } from "../../src/main/conversationFilesCopyText";
import { writeOwnerFile } from "../../src/main/conversationFilesIo";
import {
  isCopyTemp,
  WRITE_PIECE_CHARS,
  writeInPieces,
} from "../../src/main/conversationFilesWritePieces";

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
      await writeInPieces(handle, text, hash, { between, stopped: () => false }, pieceChars);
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
    const entry = await writeOwnerFile(join(dir, "big.txt"), text, "k", {
      between: async () => {
        turns += 1;
      },
      stopped: () => false,
    });
    const written = await readFile(join(dir, "big.txt"));
    expect(written.toString("utf8")).toBe(text);
    expect(entry.size).toBe(Buffer.byteLength(text, "utf8"));
    expect(entry.sha256).toBe(sha(written));
    expect(turns).toBe(4);
  });

  // protects=a write of a large copy stopped between two pieces, by a Stop, a removal or the store closing, writes no further piece and leaves no copy cut short (#4392); fails_when=the copy goes on growing after the stop, or a part of it stays on disk
  it("stops between two pieces and removes the part written", async () => {
    const dir = await folder();
    const absPath = join(dir, "big.txt");
    const text = "报告".repeat(2 * WRITE_PIECE_CHARS);
    let turns = 0;
    let sizeAtStop = -1;
    const written = await writeCopy(
      { absPath, text, contentKey: "k" },
      {
        maybeYield: async () => {
          turns += 1;
          if (turns !== 1) return;
          const [writing = ""] = (await readdir(dir)).filter(isCopyTemp);
          sizeAtStop = (await stat(join(dir, writing))).size;
        },
        isStale: () => turns >= 1,
      },
    );
    expect(written).toBeNull();
    expect(turns).toBe(1);
    expect(sizeAtStop).toBe(Buffer.byteLength("报告".repeat(WRITE_PIECE_CHARS / 2), "utf8"));
    expect(await readdir(dir)).toEqual([]);
  });

  // protects=a Stop in the turn after a large copy's last piece leaves the copy before in place, not the new one (#4392); fails_when=the new copy is put in place after the stop
  it("leaves the copy before when stopped after the last piece", async () => {
    const dir = await folder();
    const absPath = join(dir, "big.txt");
    const before = "before";
    await writeOwnerFile(absPath, before, "k0");
    const text = "x".repeat(2 * WRITE_PIECE_CHARS);
    let turns = 0;
    const written = await writeCopy(
      { absPath, text, contentKey: "k" },
      {
        maybeYield: async () => {
          turns += 1;
        },
        isStale: () => turns >= 2,
      },
    );
    expect(written).toBeNull();
    expect(turns).toBe(2);
    expect(await readFile(absPath, "utf8")).toBe(before);
    expect(await readdir(dir)).toEqual(["big.txt"]);
  });
});
