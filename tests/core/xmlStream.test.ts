import { describe, expect, test } from "vitest";
import { streamElements, textOf } from "../../src/core/documents/formats/xml";

async function* inPieces(xml: string, size: number) {
  for (let at = 0; at < xml.length; at += size) yield xml.slice(at, at + size);
}

async function textsOf(chunks: AsyncIterable<string>, lastMayBeCut = false) {
  const texts: string[] = [];
  for await (const row of streamElements(chunks, ["row"], lastMayBeCut)) {
    texts.push(`${row.attrs.r ?? ""}:${textOf(row)}`);
  }
  return texts;
}

describe("elements read out of a part that arrives in chunks", () => {
  const sheet = `<x:sheet><rows/><x:row r="1"><v>one</v></x:row> <row r="二"/><row\n r="3">${"字".repeat(40)}</row></x:sheet>`;

  test("are the same wherever the chunks are cut", async () => {
    const whole = await textsOf(inPieces(sheet, sheet.length));
    expect(whole).toEqual(["1:one", "二:", `3:${"字".repeat(40)}`]);
    for (let size = 1; size < 30; size += 1) {
      expect(await textsOf(inPieces(sheet, size))).toEqual(whole);
    }
  });

  test("say so when the last one isn't closed, or leave it out where it may be cut", async () => {
    for (const cut of ["<row r='1'>one</row><row r='2'>two", "<row r='1'>one</row><row r='2"]) {
      for (const size of [1, 7, 100]) {
        await expect(textsOf(inPieces(cut, size))).rejects.toThrow("<row> isn't closed");
        await expect(textsOf(inPieces(cut, size), true)).resolves.toEqual(["1:one"]);
      }
    }
  });

  test("one that never ends is refused once it is too large, without searching it over and over", async () => {
    async function* endless() {
      yield "<sheet><row>";
      const cells = "<c><v>1</v></c>".repeat(1000);
      for (;;) yield cells;
    }
    await expect(textsOf(endless())).rejects.toMatchObject({ reason: "too-large" });
  }, 20_000);
});
