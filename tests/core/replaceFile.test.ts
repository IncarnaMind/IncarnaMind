import { closeSync, openSync, readdirSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { replaceFile } from "../../src/core/meetings/replaceFile";
import { createTempDataFolder } from "../helpers/core";

const bytes = (text: string) => Buffer.from(text, "utf8");
const refused = (code: string) => () => {
  throw Object.assign(new Error(`${code}: rename`), { code });
};

async function transcript(text: string) {
  const folder = await createTempDataFolder();
  const path = join(folder, "meeting.vtt");
  writeFileSync(path, text);
  return { folder, path };
}

// protects=a Transcript line said while the window reads the file is in the file on Windows, which refuses to replace a file that is open (#1741); fails_when=the write is given up, so the window and the saved Transcript end a line short, or a copy is left beside it
test.each(["EPERM", "EACCES", "EBUSY"])(
  "a file Windows won't replace (%s) takes the new lines in place",
  async (code) => {
    const { folder, path } = await transcript("one\ntwo\nthree\n");
    const reader = openSync(path, "r");
    replaceFile(path, bytes("one\ntwo\nthree\nfour\n"), refused(code));
    expect(readFileSync(path, "utf8")).toBe("one\ntwo\nthree\nfour\n");
    const held = Buffer.alloc(8);
    readSync(reader, held, 0, 8, 0);
    closeSync(reader);
    expect(held.toString("utf8")).toBe("one\ntwo\n");
    replaceFile(path, bytes("one\n"), refused(code));
    expect(readFileSync(path, "utf8")).toBe("one\n");
    expect(readdirSync(folder)).toEqual(["meeting.vtt"]);
  },
);

// protects=a write that failed for another reason, such as a full disk, is told, and leaves the lines before as they were; fails_when=it is taken for a held file, or the file loses its lines
test("a file that can't be written keeps what it had and says so", async () => {
  const { folder, path } = await transcript("one\n");
  expect(() => replaceFile(path, bytes("one\ntwo\n"), refused("ENOSPC"))).toThrow("ENOSPC");
  expect(readFileSync(path, "utf8")).toBe("one\n");
  expect(readdirSync(folder)).toEqual(["meeting.vtt"]);
});
