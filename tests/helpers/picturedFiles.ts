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

const JPEG = readFileSync(join(__dirname, "../fixtures/scans/en-small.jpg"));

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

/** A PDF of a page each, whose pictures are the same size: true, the page's before it again. */
export const pdfRepeating = (again: readonly boolean[]): Uint8Array =>
  buildPdf(
    again.map((sameScan, at) => ({
      lines: [`Part ${at + 1} of the report on the harbour.`],
      scan: JPEG,
      sameScan,
      scanAt: [384, 216, 72, 400],
    })),
  );

const slidePicture = (part: string, width: number, height: number) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${part}"/></p:blipFill><p:spPr>${xfrm(914_400, 1_828_800, width, height)}</p:spPr></p:pic>`;

/** A deck with the same picture on each of its slides. */
export const deckRepeating = (titles: readonly string[]): Uint8Array =>
  pptxOf({
    slides: titles.map((title) => ({
      shapes: `${sp({ body: txBody(para(title)), txBox: true })}${slidePicture("rId9", 6_096_000, 3_429_000)}`,
      rels: rel("rId9", "image", "../media/image1.png"),
    })),
    parts: [{ name: "ppt/media/image1.png", data: gradientPng(320, 0) }],
  });

const wordPicture = (part: string, size: [number, number]) =>
  picture(part, "", { size }).replace(
    "</pic:pic>",
    `<pic:spPr><a:xfrm><a:ext cx="${size[0] * 12_700}" cy="${size[1] * 12_700}"/></a:xfrm></pic:spPr></pic:pic>`,
  );

/** A file of two pages of text, the second with a picture: `small`, a logo's size. */
export function picturedFile(
  format: PicturedFormat,
  [first, second]: readonly [string, string],
  {
    small = false,
    tint = 0,
    drawn,
  }: {
    small?: boolean;
    tint?: number;
    /** What the picture shows; a plain one without it. */
    drawn?: (type: "image/png" | "image/jpeg") => Uint8Array;
  } = {},
): Uint8Array {
  if (format === "pdf") {
    return buildPdf([
      { lines: [first] },
      {
        lines: [second],
        scan: drawn ? Buffer.from(drawn("image/jpeg")) : JPEG,
        scanAt: small ? [40, 20, 72, 500] : [384, 216, 72, 400],
      },
    ]);
  }
  const png = drawn ? Buffer.from(drawn("image/png")) : gradientPng(320, tint);
  if (format === "docx") {
    return wordFile({
      body: `${paragraph(first)}${paragraph(second)}<w:p>${wordPicture("rId9", small ? [40, 20] : [384, 216])}</w:p>`,
      media: { rId9: { name: "media/image1.png", data: png } },
    });
  }
  const [width, height] = small ? [300_000, 200_000] : [6_096_000, 3_429_000];
  return pptxOf({
    slides: [first, second].map((words, at) => ({
      shapes: `${sp({ body: txBody(para(words)), txBox: true, spPr: xfrm(914_400, 914_400, 9_144_000, 457_200) })}${at === 1 ? slidePicture("rId9", width, height) : ""}`,
      ...(at === 1 && { rels: rel("rId9", "image", "../media/image1.png") }),
    })),
    parts: [{ name: "ppt/media/image1.png", data: png }],
  });
}
