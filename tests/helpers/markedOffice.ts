/**
 * A workbook and a deck whose checked words stand in the awkward places (#4972): under a frozen
 * row, in a hidden row, in a merged cell and a column far to the right; in a line that reads the
 * same twice, a group and speaker notes. Every line that holds "wrong" is one. Invented data.
 */
import { xlsxPackage } from "./office";
import { para, pptxOf, rel, sp, txBody, xfrm } from "./pptx";

const cell = (ref: string, value: string | number) =>
  typeof value === "number"
    ? `<c r="${ref}"><v>${value}</v></c>`
    : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;

export const TOP = "The first berth is wrong.";
export const HIDDEN = "The hidden berth is wrong.";
export const MERGED = "The merged berth is wrong.";
export const LOW = "The last berth is wrong.";
export const FAR = "The far berth is wrong.";

/** Row 1 frozen, row 5 hidden, B7:C8 one cell, and a line in Z60. */
export const markedWorkbook = (): Buffer => {
  const rows = new Map<number, string>([
    [1, cell("A1", "Berth") + cell("B1", "What is said of it")],
    [3, cell("A3", "North") + cell("B3", TOP)],
    [5, cell("A5", "East") + cell("B5", HIDDEN)],
    [7, cell("A7", "South") + cell("B7", MERGED)],
    [40, cell("A40", "West") + cell("B40", LOW)],
    [60, cell("A60", "Outer") + cell("Z60", FAR)],
  ]);
  const data = [...rows]
    .map(([row, cells]) => `<row r="${row}"${row === 5 ? ` hidden="1"` : ""}>${cells}</row>`)
    .join("");
  return xlsxPackage({
    styles: "",
    sheets: [
      {
        name: "Berths",
        xml: `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="12" customWidth="1"/><col min="2" max="2" width="34" customWidth="1"/><col min="26" max="26" width="34" customWidth="1"/></cols><sheetData>${data}</sheetData><mergeCells count="1"><mergeCell ref="B7:C8"/></mergeCells>`,
      },
    ],
  });
};

/** What the check says of `fullWorkbook`: 7,652,321 has no source, and the rest, with D2, whose row the first names, are contradicted. */
export const FULL_CELLS = {
  contradicted: ["8765432109876", "9876543", "1235567", "The third pier", "7649321", "The tern"],
  "not found": ["7652321"],
} as const;

/** Row 1 and column A frozen, and every marked cell full: narrow figures, a line and a wrapped one. */
export const fullWorkbook = (): Buffer => {
  const data = ["Kestrel", "Heron", "Dunlin", "Puffin", "Tern", "Avocet"].map((name, at) => {
    const row = at + 2;
    const line = at === 2 ? "The third pier closes at noon." : `The ${name} pier is open.`;
    const remark = at === 4 ? "The tern leaves from the outer pier every day at noon." : "Daily.";
    return `<row r="${row}">${cell(`A${row}`, at === 0 ? 8765432109876 : name)}${cell(`B${row}`, 1234567 + at * 1000)}${cell(`C${row}`, line)}${cell(`D${row}`, 7654321 - at * 1000)}${cell(`E${row}`, remark).replace("<c ", '<c s="1" ')}</row>`;
  });
  const widths = [12, 7.6, 27, 9.4, 22].map(
    (width, at) => `<col min="${at + 1}" max="${at + 1}" width="${width}" customWidth="1"/>`,
  );
  return xlsxPackage({
    styles: `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0" fillId="0" borderId="0"/><xf fontId="0" fillId="0" borderId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs>`,
    sheets: [
      {
        name: "Fares",
        xml: `<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols>${widths.join("")}</cols><sheetData><row r="1">${cell("A1", "Ferry")}${cell("B1", 9876543)}${cell("C1", "Notes")}${cell("D1", "Tonnes")}${cell("E1", "Remark")}</row>${data.join("")}</sheetData>`,
      },
    ],
  });
};

export const TWICE = "The quay is wrong in both places.";
export const GROUPED = "The grouped crane is wrong.";
export const NOTED = "The note on the tide is wrong.";
export const FINE = "The harbour master signs the plan.";

const box = (id: number, y: number, words: string) =>
  sp({
    id,
    name: `Box ${id}`,
    txBox: true,
    spPr: `${xfrm(900000, y, 6400000, 600000)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`,
    body: txBody(para([words]), `<a:bodyPr wrap="square"/>`),
  });
const RELATIONS = "http://schemas.openxmlformats.org/package/2006/relationships";

/** Six slides: a line written twice, a group, speaker notes, and three with nothing wrong. */
export const markedDeck = (): Buffer =>
  pptxOf({
    slides: [
      { shapes: box(2, 400000, "Harbour plan") },
      { shapes: box(2, 600000, TWICE) + box(3, 2400000, FINE) + box(4, 3900000, TWICE) },
      {
        shapes: `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="9" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="5143500"/><a:chOff x="0" y="0"/><a:chExt cx="9144000" cy="5143500"/></a:xfrm></p:grpSpPr>${box(2, 1200000, GROUPED)}</p:grpSp>`,
      },
      {
        shapes: box(2, 400000, "Tides"),
        rels: rel("rNotes", "notesSlide", "../notesSlides/notesSlide4.xml"),
      },
      { shapes: box(2, 400000, "Dredging") },
      { shapes: box(2, 400000, "Questions") },
    ],
    parts: [
      {
        name: "_rels/.rels",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${RELATIONS}">${rel("rId1", "officeDocument", "ppt/presentation.xml")}</Relationships>`,
      },
      {
        name: "ppt/notesSlides/notesSlide4.xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp({ id: 3, name: "Notes", ph: `<p:ph type="body" idx="1"/>`, body: txBody(para([NOTED])) })}</p:spTree></p:cSld></p:notes>`,
      },
    ],
  });
