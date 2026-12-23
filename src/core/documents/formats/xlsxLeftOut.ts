/** What stands over a sheet's cells and says something, which its Units don't hold (#5099). */
import { SAYS } from "../../../shared/inlineText";
import { couldHoldAChart } from "../largePictures";
import { EMU_PER_PX } from "./drawingml";
import { diagramLines, hasTypedBoxes, hasTypedWords } from "./drawingText";
import { OfficePackage, type Relationships } from "./officePackage";
import { child, descendants, elements, local, parseXml, textOf, type XmlElement } from "./xml";
import { openPackage } from "./zip";

export interface SheetLeftOut {
  sheet: string;
  textBoxes: number;
  /** Charts with words or numbers typed into them; one that only shows its cells repeats them. */
  charts: number;
  diagrams: number;
  /** Its pictures large enough to hold a chart, without one that stands on several sheets. */
  pictures: number;
  cellNotes: number;
  /** Whether a part of it couldn't be read, so what that holds isn't known. */
  damaged: boolean;
}

/** A sheet has no size of its own, so a picture is measured against a printed A4 page. */
const PAGE = { width: 794, height: 1123 };
/** A cell as Excel makes it, in pixels, for a picture that only names the cells it stands over. */
const CELL = { width: 64, height: 20 };

interface Found extends Omit<SheetLeftOut, "sheet" | "pictures"> {
  /** The parts of its large pictures. */
  pictures: string[];
}

const read = async (pkg: OfficePackage, part: string): Promise<XmlElement | null> => {
  const xml = await pkg.zip.readText(part);
  return xml ? parseXml(xml) : null;
};

const numberIn = (element: XmlElement | undefined, name: string): number => {
  const found = element && child(element, name);
  return Number(found ? textOf(found) : 0) || 0;
};

function pixelsOf(picture: XmlElement, anchor: XmlElement): { width: number; height: number } {
  const own = descendants(child(picture, "spPr") ?? picture, "a:ext").find(({ attrs }) => attrs.cx);
  const extent = child(anchor, "ext") ?? own;
  const size = {
    width: Number(extent?.attrs.cx ?? 0) / EMU_PER_PX,
    height: Number(extent?.attrs.cy ?? 0) / EMU_PER_PX,
  };
  if (size.width > 0 && size.height > 0) return size;
  const [from, to] = [child(anchor, "from"), child(anchor, "to")];
  return {
    width: (numberIn(to, "col") - numberIn(from, "col")) * CELL.width,
    height: (numberIn(to, "row") - numberIn(from, "row")) * CELL.height,
  };
}

/** Whether a chart holds words or numbers that no cell holds. */
const isTypedChart = (chart: XmlElement): boolean =>
  descendants(chart, "rich").some(hasTypedWords) ||
  ["strLit", "numLit"].some((name) =>
    descendants(chart, name).some((literal) => SAYS.test(textOf(literal))),
  ) ||
  ["tx", "txData"].some((name) =>
    descendants(chart, name).some((text) => {
      const typed = child(text, "v");
      return typed !== undefined && !child(text, "f") && SAYS.test(textOf(typed));
    }),
  );

/** One damaged part costs its sheet that part, not every sheet what else it holds. */
async function orDamaged(into: Found, look: () => Promise<void>): Promise<void> {
  try {
    await look();
  } catch {
    into.damaged = true;
  }
}

async function collect(
  content: XmlElement,
  anchor: XmlElement,
  pkg: OfficePackage,
  rels: Relationships,
  into: Found,
): Promise<void> {
  const inside = (name: string) => {
    const group = child(content, name);
    return group ? elements(group) : [];
  };
  switch (local(content.name)) {
    case "sp":
      // One linked to a cell shows what the cell says.
      if (!content.attrs.textlink && hasTypedWords(content)) into.textBoxes++;
      break;
    case "grpSp":
      for (const each of elements(content)) await collect(each, anchor, pkg, rels, into);
      break;
    case "AlternateContent":
      for (const each of inside("Choice")) await collect(each, anchor, pkg, rels, into);
      break;
    case "pic": {
      const blip = descendants(content, "a:blip")[0];
      const part = rels.get(blip?.attrs["r:embed"] ?? "")?.target;
      const { width, height } = pixelsOf(content, anchor);
      if (part && couldHoldAChart({ width: width / PAGE.width, height: height / PAGE.height }))
        into.pictures.push(part);
      break;
    }
    case "graphicFrame": {
      for (const chart of descendants(content, "chart")) {
        const part = rels.get(chart.attrs["r:id"] ?? "")?.target;
        const root = part && (await read(pkg, part));
        if (root && (isTypedChart(root) || (await hasTypedBoxes(pkg, part)))) into.charts++;
      }
      for (const relIds of descendants(content, "dgm:relIds"))
        if ((await diagramLines(pkg.zip, relIds, rels)).length > 0) into.diagrams++;
      break;
    }
  }
}

async function collectDrawing(pkg: OfficePackage, part: string, into: Found): Promise<void> {
  const root = await read(pkg, part);
  if (!root) return;
  const rels = await pkg.internalRelationships(part);
  for (const anchor of elements(root).filter((each) => /Anchor$/u.test(each.name)))
    for (const content of elements(anchor))
      await orDamaged(into, () => collect(content, anchor, pkg, rels, into));
}

/** A sheet's notes with words; a comment thread also keeps one, by an author named "tc=…". */
function notesIn(comments: XmlElement): number {
  const authors = descendants(comments, "author").map(textOf);
  return descendants(comments, "comment").filter((comment) => {
    const author = authors[Number(comment.attrs.authorId ?? -1)] ?? "";
    const text = child(comment, "text");
    const words = text ? descendants(text, "t").map(textOf).join("").trim() : "";
    const own = author && words.startsWith(`${author}:`) ? words.slice(author.length + 1) : words;
    return !author.startsWith("tc=") && SAYS.test(own);
  }).length;
}

/** Each sheet but the `hidden` ones left unread, in the workbook's order, with what it holds besides its cells. */
export async function sheetsLeftOut(
  bytes: Uint8Array,
  hidden: ReadonlySet<string>,
): Promise<SheetLeftOut[]> {
  const pkg = new OfficePackage(openPackage(bytes));
  const workbookPart = await pkg.mainPart("xl/workbook.xml");
  const workbook = await read(pkg, workbookPart);
  const parts = await pkg.internalRelationships(workbookPart);
  const found: { sheet: string; found: Found }[] = [];
  for (const entry of workbook ? descendants(workbook, "sheet") : []) {
    const sheet = entry.attrs.name ?? "";
    const part = parts.get(entry.attrs["r:id"] ?? "")?.target;
    if (!part || hidden.has(sheet)) continue;
    const into: Found = {
      textBoxes: 0,
      charts: 0,
      diagrams: 0,
      cellNotes: 0,
      damaged: false,
      pictures: [],
    };
    for (const { type, target } of (await pkg.internalRelationships(part)).values())
      await orDamaged(into, async () => {
        if (type.endsWith("/comments")) {
          const comments = await read(pkg, target);
          if (comments) into.cellNotes += notesIn(comments);
        } else if (type.endsWith("/drawing")) await collectDrawing(pkg, target, into);
      });
    found.push({ sheet, found: into });
  }
  const sheetsOf = (part: string) =>
    found.filter(({ found: { pictures } }) => pictures.includes(part)).length;
  return found.map(({ sheet, found: { pictures, ...counts } }) => ({
    sheet,
    ...counts,
    pictures: pictures.filter((part) => sheetsOf(part) === 1).length,
  }));
}
