import { lengthUnitFor } from "../shared/lengthUnits";
import { type PrintPaper, paperFor } from "../shared/printDocument";
import type { PageSetup } from "./api";
import { openWordPackage } from "./documents/formats/docxPackage";
import { readPageSetup } from "./documents/formats/docxPages";
import { HEADER_AND_FOOTER_DISTANCE, MARGIN, PAPER } from "./pageDefaults";

/** Reads a Mind's page setup and regional length unit from its Word package or native paper. */
export async function readMindPageSetup(
  region: string,
  readPackage: (() => Promise<Uint8Array>) | null,
): Promise<PageSetup> {
  const paper = paperFor(region);
  const unit = lengthUnitFor(region);
  if (!readPackage) return { ...nativePageSetup(paper), unit };
  const pkg = await openWordPackage(await readPackage());
  return { ...(await readPageSetup(pkg, PAPER[paper])), unit };
}

/** The pages of a Mind that wasn't imported from Word: the native Word export's paper and margins, in one section. */
export function nativePageSetup(paper: PrintPaper): PageSetup {
  const { width, height } = PAPER[paper];
  const none = { default: null, first: null, even: null };
  return {
    source: "native",
    oddAndEven: false,
    sections: [
      {
        breakPlace: null,
        start: "nextPage",
        width,
        height,
        orientation: "portrait",
        margins: {
          top: MARGIN,
          right: MARGIN,
          bottom: MARGIN,
          left: MARGIN,
          gutter: 0,
          header: HEADER_AND_FOOTER_DISTANCE,
          footer: HEADER_AND_FOOTER_DISTANCE,
        },
        differentFirstPage: false,
        pageNumbers: { start: null, format: "decimal" },
        headers: none,
        footers: none,
      },
    ],
  };
}
