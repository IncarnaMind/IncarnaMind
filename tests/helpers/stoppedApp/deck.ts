/** The User's deck in the stopped app's days (#5195): one slide with one text box. */
import { openPackage } from "../../../src/core/documents/formats/zip";
import { para, pptxOf, ROOT_RELS, sp, txBody, xfrm } from "../pptx";

/** The text box's id on its slide. */
export const DECK_BOX = "3";

export const deckOf = (text: string): Uint8Array =>
  new Uint8Array(
    pptxOf({
      slides: [
        {
          shapes: sp({
            id: Number(DECK_BOX),
            name: "Body",
            spPr: xfrm(914_400, 914_400, 6_000_000, 914_400),
            body: txBody(para(text)),
          }),
        },
      ],
      parts: [ROOT_RELS],
    }),
  );

/** What the deck's slide says. */
export async function deckText(bytes: Uint8Array): Promise<string> {
  const slide = (await openPackage(bytes).readText("ppt/slides/slide1.xml")) ?? "";
  return [...slide.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(([, text]) => text).join("");
}
