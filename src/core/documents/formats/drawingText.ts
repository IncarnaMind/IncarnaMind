/** The words of DrawingML shapes: a slide's, as its Units and its check read them, and a sheet's. */
import { SAYS } from "../../../shared/inlineText";
import { shiftedDigits } from "../tableCells";
import { mathText } from "./mathText";
import { type OfficePackage, type Relationships, relationshipOfType } from "./officePackage";
import { child, descendants, elements, local, parseXml, textOf, type XmlElement } from "./xml";
import type { ZipArchive } from "./zip";

/** A run's text, digits set raised or lowered written as Unicode's superscript or subscript digits. */
function runText(run: XmlElement): string {
  const text = textOf(child(run, "a:t") ?? run);
  const baseline = Number(child(run, "a:rPr")?.attrs.baseline ?? 0);
  return baseline === 0 || !Number.isFinite(baseline) ? text : shiftedDigits(text, baseline > 0);
}

/** What stands in a paragraph: a run, a line break, or an equation between them (a14:m). */
function inlineText(element: XmlElement): string {
  switch (local(element.name)) {
    case "br":
      return "\n";
    case "r":
    case "fld":
      return runText(element);
    case "m":
      return elements(element)
        .map((each) => mathText(each))
        .join("");
    case "AlternateContent": {
      const choice = child(element, "mc:Choice");
      return choice ? elements(choice).map(inlineText).join("") : "";
    }
    default:
      return "";
  }
}

/** A DrawingML text body (a:txBody or p:txBody) as lines, one per paragraph. */
export function paragraphs(txBody: XmlElement): string[] {
  return elements(txBody)
    .filter((each) => each.name === "a:p")
    .map((paragraph) => elements(paragraph).map(inlineText).join("").trim())
    .filter(Boolean);
}

/** The parts SmartArt is kept in: what it holds, and the drawing of it PowerPoint saves beside that. */
export async function diagramParts(
  zip: ZipArchive,
  relIds: XmlElement,
  rels: Relationships,
): Promise<{ data: XmlElement | null; drawing: string | null }> {
  const dataPart = rels.get(relIds.attrs["r:dm"] ?? "")?.target;
  const xml = dataPart && (await zip.readText(dataPart));
  const data = xml ? parseXml(xml) : null;
  const named = data ? descendants(data, "dsp:dataModelExt")[0]?.attrs.relId : undefined;
  const drawings = [...rels.values()].filter((rel) => rel.type.endsWith("/diagramDrawing"));
  // One that doesn't name its drawing has the slide's only one, and no way to tell among several.
  const drawing = (named && rels.get(named)) || (drawings.length === 1 ? drawings[0] : undefined);
  return { data, drawing: drawing?.target ?? null };
}

/** The points of SmartArt's data that aren't the User's words but how they are laid out. */
const LAID_OUT = new Set(["pres", "parTrans", "sibTrans", "doc"]);

/** SmartArt's words, a line per paragraph, in the order it is drawn in, or as its data has them. */
export async function diagramLines(
  zip: ZipArchive,
  relIds: XmlElement,
  rels: Relationships,
): Promise<string[]> {
  const { data, drawing } = await diagramParts(zip, relIds, rels);
  const xml = drawing && (await zip.readText(drawing));
  const linesOf = (bodies: XmlElement[]) =>
    bodies.flatMap(paragraphs).filter((line) => SAYS.test(line));
  const drawn = xml ? linesOf(descendants(parseXml(xml), "txBody")) : [];
  if (drawn.length > 0 || !data) return drawn;
  return linesOf(
    descendants(data, "pt")
      .filter((point) => !LAID_OUT.has(point.attrs.type ?? "node"))
      .flatMap((point) => child(point, "dgm:t") ?? []),
  );
}

/** Whether words were typed in here; a page number or a value the file fills in is a field. */
export const hasTypedWords = (element: XmlElement): boolean =>
  descendants(element, "a:r").some((run) => SAYS.test(textOf(child(run, "a:t") ?? run))) ||
  descendants(element, "m:t").some((text) => SAYS.test(textOf(text)));

/** Whether a label of the chart's points has words of its own, typed over the value it shows. */
export const hasTypedLabels = (chart: XmlElement): boolean =>
  descendants(chart, "dLbl").some(hasTypedWords);

const REL_CHART_SHAPES = "/chartUserShapes";

/** Whether words were typed into a box drawn over a chart, which its own part keeps apart. */
export async function hasTypedBoxes(pkg: OfficePackage, chartPart: string): Promise<boolean> {
  const shapes = relationshipOfType(await pkg.internalRelationships(chartPart), REL_CHART_SHAPES);
  const drawn = shapes && (await pkg.zip.readText(shapes.target));
  return !!drawn && textBoxesIn(parseXml(drawn)) > 0;
}

export const placeholderType = (shape: XmlElement): string | undefined => {
  const nv = elements(shape).find((each) => local(each.name).startsWith("nv"));
  const nvPr = nv && child(nv, "p:nvPr");
  const ph = nvPr && child(nvPr, "p:ph");
  return ph ? (ph.attrs.type ?? "body") : undefined;
};

/** How many boxes with words were drawn among `tree`'s shapes, its page's own placeholders aside. */
export const textBoxesIn = (tree: XmlElement): number =>
  descendants(tree, "sp").filter(
    (shape) => placeholderType(shape) === undefined && hasTypedWords(shape),
  ).length;
