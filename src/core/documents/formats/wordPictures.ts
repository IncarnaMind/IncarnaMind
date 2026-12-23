/** The pictures of a Word file no check reads (#4992): those large enough to hold a chart, shown once. */
import type { NodeJSON } from "../../../shared/blockJson";
import { IMAGE_NODE, WORD_ATOM_NODE } from "../../api";
import { couldHoldAChart, type PictureShares } from "../largePictures";
import type { WordDocument } from "./docxImport";
import { descendants, type XmlElement } from "./xml";

const EMU_PER_POINT = 12_700;
const TWIPS_PER_POINT = 20;
const A4 = { width: 595, height: 842 };

/** A length of a VML shape's style, in points: "width:200pt". */
function styleLength(style: string, side: "width" | "height"): number {
  const found = new RegExp(`(?:^|;)\\s*${side}\\s*:\\s*([\\d.]+)(pt|in|cm|mm|px)?`, "i").exec(
    style,
  );
  const points = { pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, px: 0.75 };
  const unit = (found?.[2]?.toLowerCase() ?? "px") as keyof typeof points;
  return Number(found?.[1] ?? 0) * points[unit];
}

/** The picture a node was read from: which it is in the package, and its sides in points. */
function pictureOf(element: XmlElement): { part: string; width: number; height: number } | null {
  const [blip] = descendants(element, "a:blip");
  if (blip) {
    const [extent] = descendants(element, "wp:extent");
    return {
      part: blip.attrs["r:embed"] ?? blip.attrs["r:link"] ?? "",
      width: Number(extent?.attrs.cx ?? 0) / EMU_PER_POINT,
      height: Number(extent?.attrs.cy ?? 0) / EMU_PER_POINT,
    };
  }
  const [image] = descendants(element, "v:imagedata");
  if (!image) return null;
  const style = descendants(element, "v:shape")[0]?.attrs.style ?? "";
  return {
    part: image.attrs["r:id"] ?? "",
    width: styleLength(style, "width"),
    height: styleLength(style, "height"),
  };
}

const nodesIn = (node: NodeJSON): NodeJSON[] => [node, ...(node.content ?? []).flatMap(nodesIn)];

/** The longest of a Block's stretches of text, which its page shows as one. */
const wordsOf = (block: NodeJSON | undefined): string =>
  block
    ? nodesIn(block)
        .map((node) => node.text?.trim() ?? "")
        .reduce((most, each) => (each.length > most.length ? each : most), "")
    : "";

/** Each picture by the words nearest it, to find it by. */
export function wordPictures({
  structure: { blocks },
  root,
  places,
}: Pick<WordDocument, "structure" | "root" | "places">): string[] {
  const [size] = descendants(root, "w:pgSz");
  const sheet = {
    width: Number(size?.attrs["w:w"] ?? 0) / TWIPS_PER_POINT || A4.width,
    height: Number(size?.attrs["w:h"] ?? 0) / TWIPS_PER_POINT || A4.height,
  };
  const found = blocks.flatMap((block, index) =>
    nodesIn(block).flatMap((node) => {
      const isPicture =
        node.type === IMAGE_NODE ||
        (node.type === WORD_ATOM_NODE && node.attrs?.kind === "picture");
      const source = isPicture ? node.attrs?.source : null;
      const element = typeof source === "string" ? places.get(source) : undefined;
      const picture = element && pictureOf(element);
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
        found.filter((each) => each.part === picture.part).length === 1,
    )
    .map(({ index }) => {
      for (let away = 0; away < blocks.length; away++) {
        const words = wordsOf(blocks[index - away]) || wordsOf(blocks[index + away]);
        if (words) return words;
      }
      return "";
    });
}
