/** The pictures of a Word file no check reads (#4992): those large enough to hold a chart, shown once. */
import type { NodeJSON } from "../../../shared/blockJson";
import { IMAGE_NODE, WORD_ATOM_NODE } from "../../api";
import { couldHoldAChart, type PictureShares } from "../largePictures";
import type { WordDocument } from "./docxImport";
import { wordPicturesIn, wordSheet } from "./drawnPicture";

const nodesIn = (node: NodeJSON): NodeJSON[] => [node, ...(node.content ?? []).flatMap(nodesIn)];

/** The longest of a Block's stretches of text, which its page shows as one. */
const wordsOf = (block: NodeJSON | undefined): string =>
  block
    ? nodesIn(block)
        .map((node) => node.text?.trim() ?? "")
        .reduce((most, each) => (each.length > most.length ? each : most), "")
    : "";

/** A picture by the words nearest it, to find it by, and which it is in the package. */
export interface UnreadWordPicture {
  words: string;
  rel: string;
}

export function wordPictures({
  structure: { blocks },
  root,
  places,
}: Pick<WordDocument, "structure" | "root" | "places">): UnreadWordPicture[] {
  const sheet = wordSheet(root);
  const found = blocks.flatMap((block, index) =>
    nodesIn(block).flatMap((node) => {
      const isPicture =
        node.type === IMAGE_NODE ||
        (node.type === WORD_ATOM_NODE && node.attrs?.kind === "picture");
      const source = isPicture ? node.attrs?.source : null;
      const element = typeof source === "string" ? places.get(source) : undefined;
      const picture = element && wordPicturesIn(element)[0];
      return picture ? [{ ...picture, index }] : [];
    }),
  );
  const shares = ({ width, height }: PictureShares): PictureShares => ({
    width: width / sheet.width,
    height: height / sheet.height,
  });
  return found
    .filter(
      (picture) =>
        couldHoldAChart(shares(picture)) &&
        found.filter((each) => each.rel === picture.rel).length === 1,
    )
    .map(({ index, rel }) => {
      for (let away = 0; away < blocks.length; away++) {
        const words = wordsOf(blocks[index - away]) || wordsOf(blocks[index + away]);
        if (words) return { words, rel };
      }
      return { words: "", rel };
    });
}
