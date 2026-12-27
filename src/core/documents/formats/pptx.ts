/**
 * PowerPoint (.pptx) → Units: one per slide, in presentation order, so a
 * slide's Unit number is its slide number. A Unit holds the slide's title,
 * its text boxes, tables (a row per line, cells separated by tabs), charts'
 * titles, series and categories, SmartArt's words and images' alt text, then, after a blank
 * line, its speaker notes, which count as part of the slide (ADR-0011).
 * Anchors mark the title, each shape, table row, chart and image, and the
 * notes, so the viewer and the prompt can tell the notes apart.
 *
 * It also gives each slide's outline for the viewer: title, text, tables,
 * charts, images (as parts of the package) and notes. Ported from the
 * office-formats spike.
 */
import { type TextUnit, UnitBuilder } from "../../../shared/units";
import { cellTable, headingRowsOf, isFigure } from "../tableCells";
import {
  diagramLines,
  hasTypedBoxes,
  hasTypedLabels,
  paragraphs,
  placeholderType,
} from "./drawingText";
import type { ShownImage } from "./drawnPicture";
import { dataUrlOf, imageTypeOf } from "./images";
import { chartText as readChartText } from "./officeChart";
import { mainRootOf, OfficePackage, type Relationship, type Relationships } from "./officePackage";
import { appendSlideComments, readSlideComments, readSlideNotes } from "./pptxComments";
import {
  groupPlacing,
  numberAttr,
  type Placing,
  placeOf,
  type Rect,
  SLIDE,
  shownAs,
} from "./pptxPlaces";
import { child, descendants, elements, parseXml, type XmlElement } from "./xml";
import { openPackage, type ZipArchive } from "./zip";

const REL_SLIDE = "/slide";
const REL_IMAGE = "/image";
const REL_CHART = "/chart";

/** A merge flag as DrawingML writes it: "1", or "true" in files that spell booleans out. */
const mergedAttr = (value: string | undefined) => value === "1" || value === "true";

/**
 * Where a box sits on its slide, as the file places it: its left and top edges and its width and
 * height, each a share of the slide's width or height (0 to 1).
 */
export interface SlidePlace {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * A box of a slide as the file holds it (#3455): its text, a table's as rows of cells joined with
 * " | ", and where it sits; null where the file gives no place of its own (a placeholder that
 * takes its layout's).
 */
export interface SlideBox {
  kind: "title" | "text" | "table" | "chart";
  lines: string[];
  place: SlidePlace | null;
}

/** A slide as the viewer's outline shows it. */
export interface SlideOutline {
  number: number;
  hidden: boolean;
  title: string | null;
  /** Text boxes, each as its paragraphs. */
  blocks: string[][];
  /** Tables, as rows of cells. */
  tables: string[][][];
  /** Covered cells (`hMerge`) matching `tables`, where a merged heading spans several columns. */
  tableCovered?: boolean[][][];
  /** Each chart's text: title, series and categories. */
  charts: string[];
  /** Images, as parts of the package, with their alt text and where each sits. */
  images: (ShownImage & { place: SlidePlace | null })[];
  /** The speaker notes, as paragraphs. */
  notes: string[];
  /** Every box of the slide in the file's order (its z-order), each with where it sits. */
  boxes: SlideBox[];
  /** What the slide says that its Unit doesn't hold, which a check names as not read (#5099). */
  unread?: { charts: number; textBoxes: number };
}

interface DeckRow {
  cells: string[];
  covered: boolean[];
  continued: boolean[];
}

interface Collected {
  title: string | null;
  blocks: string[][];
  tables: DeckRow[][];
  images: (ShownImage & { place: Rect | null })[];
  charts: string[];
  /** SmartArt, each with the block its words go into once its parts are read. */
  diagrams: { relIds: XmlElement; block: string[] }[];
  /** Charts of the kinds PowerPoint 2016 added (waterfall, funnel…), which aren't read. */
  newerCharts: number;
  /** Whether any slide footer placeholder held text (left unread). */
  hasFooter: boolean;
  /** Each box in the file's order: which of the lists above it is, and where it sits. */
  boxes: { kind: SlideBox["kind"]; at: number; place: Rect | null }[];
}

/**
 * A frame's embedded object (a worksheet, an equation of an older Office) by the picture of it the
 * file keeps, and SmartArt and newer charts, which stand beside the tables and charts of `collect`.
 */
function collectFrame(
  frame: XmlElement,
  rels: Relationships,
  into: Collected,
  place: Rect | null,
): void {
  for (const relIds of descendants(frame, "dgm:relIds")) {
    const block: string[] = [];
    into.boxes.push({ kind: "text", at: into.blocks.length, place });
    into.blocks.push(block);
    into.diagrams.push({ relIds, block });
  }
  into.newerCharts += descendants(frame, "cx:chart").length;
  for (const picture of descendants(frame, "p:pic")) collectPicture(picture, rels, into, place);
}

function collectPicture(
  picture: XmlElement,
  rels: Relationships,
  into: Collected,
  place: Rect | null,
): void {
  const blip = descendants(picture, "a:blip")[0];
  const rel = blip && rels.get(blip.attrs["r:embed"] ?? "");
  const alt = descendants(picture, "p:cNvPr")[0]?.attrs.descr ?? "";
  if (rel?.type.endsWith(REL_IMAGE))
    into.images.push({ part: rel.target, alt, place, ...shownAs(picture) });
}

/** Walks a shape tree in document order (z-order), into groups. */
function collect(
  tree: XmlElement,
  rels: Relationships,
  into: Collected,
  placing: Placing = SLIDE,
): void {
  for (const shape of elements(tree)) {
    switch (shape.name) {
      case "p:sp": {
        const txBody = child(shape, "p:txBody");
        if (!txBody) break;
        const lines = paragraphs(txBody);
        if (lines.length === 0) break;
        const type = placeholderType(shape);
        if (type === "ftr" && /[\p{L}\p{N}]/u.test(lines.join(" "))) into.hasFooter = true;
        if (type === "sldNum" || type === "dt" || type === "ftr") break;
        const place = placeOf(shape, placing);
        if ((type === "title" || type === "ctrTitle") && into.title === null) {
          into.title = lines.join(" ");
          into.boxes.push({ kind: "title", at: 0, place });
        } else {
          into.boxes.push({ kind: "text", at: into.blocks.length, place });
          into.blocks.push(lines);
        }
        break;
      }
      case "p:grpSp":
        collect(shape, rels, into, groupPlacing(shape, placing));
        break;
      case "p:graphicFrame": {
        const place = placeOf(shape, placing);
        for (const table of descendants(shape, "a:tbl")) {
          into.boxes.push({ kind: "table", at: into.tables.length, place });
          into.tables.push(
            elements(table)
              .filter((each) => each.name === "a:tr")
              .map((row) => {
                const cells: string[] = [];
                const covered: boolean[] = [];
                const continued: boolean[] = [];
                for (const cell of elements(row).filter((each) => each.name === "a:tc")) {
                  // A row names each of its grid's columns with a cell of its own; the cells a
                  // merged one covers come after it marked hMerge, so the span adds none.
                  const said = paragraphs(child(cell, "a:txBody") ?? cell).join(" ");
                  cells.push(said.replace(/[\t\n\v]+/g, " "));
                  covered.push(mergedAttr(cell.attrs.hMerge));
                  continued.push(mergedAttr(cell.attrs.vMerge));
                }
                return { cells, covered, continued };
              }),
          );
        }
        for (const chart of descendants(shape, "c:chart")) {
          const rel = rels.get(chart.attrs["r:id"] ?? "");
          if (rel?.type.endsWith(REL_CHART)) {
            into.boxes.push({ kind: "chart", at: into.charts.length, place });
            into.charts.push(rel.target);
          }
        }
        collectFrame(shape, rels, into, place);
        break;
      }
      case "p:pic":
        collectPicture(shape, rels, into, placeOf(shape, placing));
        break;
      case "mc:AlternateContent": {
        // The newer form holds the words; the fallback is a picture of them or "not available".
        const found = () => into.boxes.length + into.images.length + into.newerCharts;
        const before = found();
        for (const name of ["mc:Choice", "mc:Fallback"]) {
          const form = child(shape, name);
          if (form && found() === before) collect(form, rels, into, placing);
        }
        break;
      }
    }
  }
}

/** A chart's title, series names, and categories with their values, from the chart's caches. */
async function chartText(pkg: OfficePackage, zip: ZipArchive, part: string) {
  const xml = await zip.readText(part);
  if (!xml) return { text: "", typed: false };
  return {
    text: readChartText(xml),
    typed: hasTypedLabels(parseXml(xml)) || (await hasTypedBoxes(pkg, part)),
  };
}

/** Alt text that is only a file name ("image1.png"), which some writers put there. */
const FILE_NAME = /^[\w .-]+\.(png|jpe?g|gif|bmp|emf|wmf|svg|tiff?)$/i;

export interface PptxResult {
  units: TextUnit[];
  slides: SlideOutline[];
  /** Relationships parts that couldn't be read; the rest was read without what they name. */
  unreadable: string[];
  /** Whether any slide had non-empty footer text (left unread). */
  unreadFooters?: true;
}

export async function extractPptx(bytes: Uint8Array): Promise<PptxResult> {
  const zip = openPackage(bytes);
  const pkg = new OfficePackage(zip);
  const presentation = await pkg.mainPart("ppt/presentation.xml");
  const root = mainRootOf(
    await zip.readText(presentation),
    presentation,
    "presentation",
    "Not a PowerPoint file",
  );
  const presentationRels = await pkg.internalRelationships(presentation);
  const size = child(root, "p:sldSz");
  const slideWidth = numberAttr(size, "cx");
  const slideHeight = numberAttr(size, "cy");
  /** A rectangle as shares of the slide; null where the slide's size or the box's place is unknown. */
  const shareOf = (rect: Rect | null): SlidePlace | null =>
    rect && slideWidth && slideHeight
      ? {
          left: rect.x / slideWidth,
          top: rect.y / slideHeight,
          width: rect.cx / slideWidth,
          height: rect.cy / slideHeight,
        }
      : null;
  const list = child(root, "p:sldIdLst");
  const slideParts = (list ? elements(list) : [])
    .map((id) => presentationRels.get(id.attrs["r:id"] ?? ""))
    .filter((rel): rel is Relationship => rel?.type.endsWith(REL_SLIDE) ?? false)
    .map((rel) => rel.target);

  const commentAuthors = await readSlideComments.authors(pkg, presentationRels);
  const units: TextUnit[] = [];
  const slides: SlideOutline[] = [];
  let hasUnreadFooters = false;
  for (const [index, part] of slideParts.entries()) {
    const number = index + 1;
    const xml = await zip.readText(part);
    const root = xml ? parseXml(xml) : null;
    const rels = await pkg.internalRelationships(part);
    const tree = root ? descendants(root, "p:spTree")[0] : undefined;
    const collected: Collected = {
      title: null,
      blocks: [],
      tables: [],
      images: [],
      charts: [],
      diagrams: [],
      newerCharts: 0,
      hasFooter: false,
      boxes: [],
    };
    if (tree) {
      collect(tree, rels, collected);
      hasUnreadFooters ||= collected.hasFooter;
    }
    for (const { relIds, block } of collected.diagrams)
      block.push(...(await diagramLines(zip, relIds, rels)));
    for (const rows of collected.tables) {
      // A merge repeats the text it continues down the body's rows, not into another heading row,
      // and never a figure, which would count twice.
      const starts: string[] = [];
      const startedAt: number[] = [];
      const headingRows = headingRowsOf(
        rows.map((row) => row.cells),
        { covered: rows.map((row) => row.covered) },
      );
      for (const [at, row] of rows.entries()) {
        for (let column = 0; column < row.cells.length; column++) {
          const start = starts[column];
          if (
            row.continued[column] &&
            start &&
            !isFigure(start) &&
            (startedAt[column] ?? -1) >= headingRows
          )
            row.cells[column] = start;
        }
        for (let column = 0; column < row.cells.length; column++) {
          if (!row.continued[column]) {
            starts[column] = row.cells[column] ?? "";
            startedAt[column] = at;
          }
        }
      }
    }

    const { notes, notesBoxes } = await readSlideNotes(zip, rels);

    const builder = new UnitBuilder();
    if (collected.title) builder.add(collected.title, "title");
    for (const [at, lines] of collected.blocks.entries()) {
      builder.add(lines.join("\n"), `shape${at + 1}`);
    }
    for (const [table, rows] of collected.tables.entries()) {
      for (const [row, cells] of rows.entries()) {
        builder.add(cells.cells.join("\t"), `table${table + 1}.row${row + 1}`);
      }
    }
    const charts: string[] = [];
    let typedCharts = 0;
    for (const chart of collected.charts) {
      const { text, typed } = await chartText(pkg, zip, chart);
      charts.push(text);
      if (typed) typedCharts++;
    }
    for (const [at, text] of charts.entries()) builder.add(text, `chart${at + 1}`);
    collected.images.forEach((image, at) => {
      if (image.alt && !FILE_NAME.test(image.alt)) builder.add(image.alt, `image${at + 1}`);
    });
    if (notes.length) builder.add(notes.join("\n"), "notes", "\n\n");
    const slideComments = await appendSlideComments(builder, pkg, rels, commentAuthors);
    const hidden = root?.attrs.show === "0";
    const tables = collected.tables.flatMap(
      (rows) =>
        cellTable(
          rows.map((row) => row.cells),
          { covered: rows.map((row) => row.covered) },
        ) ?? [],
    );
    units.push({
      page: number,
      kind: "slide",
      label: {
        ...(collected.title ? { title: collected.title } : {}),
        ...(hidden ? { hidden } : {}),
        ...(tables.length > 0 ? { tables } : {}),
        ...(slideComments.length > 0 ? { comments: slideComments } : {}),
      },
      text: builder.text,
      anchors: builder.anchors,
    });
    const linesOf = (kind: SlideBox["kind"], at: number): string[] =>
      kind === "title"
        ? collected.title
          ? [collected.title]
          : []
        : kind === "text"
          ? (collected.blocks[at] ?? [])
          : kind === "table"
            ? (collected.tables[at] ?? []).map((row) => row.cells.join(" | "))
            : (charts[at] ?? "").split("\n").filter(Boolean);
    slides.push({
      number,
      hidden,
      title: collected.title,
      blocks: collected.blocks.filter((lines) => lines.length > 0),
      tables: collected.tables.map((rows) => rows.map((row) => row.cells)),
      tableCovered: collected.tables.map((rows) => rows.map((row) => row.covered)),
      charts: charts.filter(Boolean),
      images: collected.images.map((image) => ({ ...image, place: shareOf(image.place) })),
      notes,
      boxes: collected.boxes.flatMap((box) => {
        const lines = linesOf(box.kind, box.at);
        return lines.length > 0 ? [{ kind: box.kind, lines, place: shareOf(box.place) }] : [];
      }),
      unread: { charts: collected.newerCharts + typedCharts, textBoxes: notesBoxes },
    });
  }
  return {
    units,
    slides,
    unreadable: pkg.unreadable,
    ...(hasUnreadFooters && { unreadFooters: true as const }),
  };
}

/** The largest image the outline shows, in bytes. */
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

/**
 * An image part of a deck as a `data:` URL, for the outline (the viewer's
 * Content-Security-Policy allows `data:` images, not `blob:` ones). Null for
 * formats a browser can't show (EMF, WMF), SVG (left out: it can carry
 * scripts and links), and parts that are missing or too large.
 */
export async function imageDataUrl(bytes: Uint8Array, part: string): Promise<string | null> {
  const type = imageTypeOf(part);
  if (!type) return null;
  let data: Uint8Array | undefined;
  try {
    data = await openPackage(bytes).read(part, MAX_IMAGE_BYTES);
  } catch {
    return null;
  }
  if (!data) return null;
  return dataUrlOf(data, type);
}
