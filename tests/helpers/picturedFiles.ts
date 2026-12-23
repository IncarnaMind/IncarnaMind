/** A deck, a Word file and a PDF that say something in their own text and more in a picture (#5038). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FakeScanLine } from "../../src/core/documents/scan/fake";
import { buildPdf } from "./pdf";
import { gradientPng } from "./png";
import { para, pptxOf, rel, sp, txBody, xfrm } from "./pptx";
import { paragraph, picture, wordFile } from "./word";

export const PICTURED_FORMATS = ["pptx", "docx", "pdf"] as const;
export type PicturedFormat = (typeof PICTURED_FORMATS)[number];

const JPEG = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-small.jpg"));

/** A table as the text reader reads one: each cell a line of its own, `rows` from the top down. */
export function tableLines(
  rows: readonly (readonly [string, string])[],
  unsure: readonly string[] = [],
): FakeScanLine[] {
  return rows.flatMap((cells, row) =>
    cells.map((text, column) => {
      const [left, right] = column === 0 ? [0.06, 0.5] : [0.66, 0.9];
      const [top, bottom] = [0.1 + row * 0.15, 0.18 + row * 0.15];
      return {
        text,
        quad: [left, top, right, top, right, bottom, left, bottom],
        unsure: unsure.filter((word) => text.includes(word)),
      };
    }),
  );
}

const slidePicture = (part: string, width: number, height: number) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${part}"/></p:blipFill><p:spPr>${xfrm(914_400, 1_828_800, width, height)}</p:spPr></p:pic>`;

/** A file of two pages of text, the second with a picture: `small`, a logo's size. */
export function picturedFile(
  format: PicturedFormat,
  [first, second]: readonly [string, string],
  { small = false, tint = 0 }: { small?: boolean; tint?: number } = {},
): Uint8Array {
  if (format === "pdf") {
    return buildPdf([
      { lines: [first] },
      { lines: [second], scan: JPEG, scanAt: small ? [40, 20, 72, 500] : [300, 200, 72, 400] },
    ]);
  }
  const png = gradientPng(320, tint);
  if (format === "docx") {
    return wordFile({
      body: `${paragraph(first)}${paragraph(second)}<w:p>${picture("rId9", "", { size: small ? [40, 20] : [360, 240] })}</w:p>`,
      media: { rId9: { name: "media/image1.png", data: png } },
    });
  }
  const [width, height] = small ? [300_000, 200_000] : [6_096_000, 3_429_000];
  return pptxOf({
    slides: [first, second].map((words, at) => ({
      shapes: `${sp({ body: txBody(para(words)), txBox: true })}${at === 1 ? slidePicture("rId9", width, height) : ""}`,
      ...(at === 1 && { rels: rel("rId9", "image", "../media/image1.png") }),
    })),
    parts: [{ name: "ppt/media/image1.png", data: png }],
  });
}
