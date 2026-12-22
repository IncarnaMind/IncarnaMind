/**
 * A workbook and a deck as someone sends them on, written from two PDFs and a workbook of their
 * own (#4956's walk, for the other two kinds of file). Each holds three mistakes: a figure copied
 * wrong, a total that leaves a row out or doesn't add up, and a sentence its source contradicts.
 * Invented data.
 */
import { numCache, strCache } from "./charts";
import { xlsxPackage } from "./office";
import { buildPdf } from "./pdf";
import { para, pptxOf, rel, type SlideInput, sp, txBody, xfrm } from "./pptx";

export const TRIPS_LINE = "The scheme recorded 84,300 trips in 2025.";
export const OPERATIONS = buildPdf([
  {
    lines: [
      "Operations report 2025",
      TRIPS_LINE,
      "The first quarter had 12,100 trips and the second quarter had 24,600 trips.",
      "The third quarter had 30,900 trips and the fourth quarter had 16,700 trips.",
      "Members made 61% of all trips.",
    ],
  },
  {
    lines: [
      "Costs",
      "Maintenance cost 96,000 pounds in 2025.",
      "Rebalancing vans cost 41,500 pounds in 2025.",
      "Railway Station was the most expensive station to build.",
    ],
  },
]);
export const SURVEY = buildPdf([
  {
    lines: [
      "Rider survey 2025",
      "1,240 riders answered the survey.",
      "72% of riders were satisfied with the scheme.",
      "Riders asked most often for more docks at Railway Station.",
    ],
  },
]);

const xml = (words: string) =>
  words.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

type Cell = string | number | { formula: string; saved: number };
const sheetData = (rows: readonly (readonly Cell[])[]) =>
  `<sheetData>${rows
    .map(
      (row, at) =>
        `<row r="${at + 1}">${row
          .map((cell, column) => {
            const ref = `${String.fromCharCode(65 + column)}${at + 1}`;
            if (typeof cell === "string")
              return cell === ""
                ? ""
                : `<c r="${ref}" t="inlineStr"><is><t>${xml(cell)}</t></is></c>`;
            if (typeof cell === "number") return `<c r="${ref}" s="1"><v>${cell}</v></c>`;
            return `<c r="${ref}" s="1"><f>${cell.formula}</f><v>${cell.saved}</v></c>`;
          })
          .join("")}</row>`,
    )
    .join("")}</sheetData>`;
const COLUMNS = `<cols><col min="1" max="1" width="26" customWidth="1"/><col min="2" max="4" width="16" customWidth="1"/></cols>`;
const STYLES = `<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs>`;

const COSTS: [string, number][] = [
  ["Mill Lane", 48500],
  ["Park Gate", 39800],
  ["Market Square", 44200],
  ["Railway Station", 52000],
];
export const STATION_COSTS = xlsxPackage({
  styles: STYLES,
  sheets: [
    {
      name: "Build costs",
      xml: `${COLUMNS}${sheetData([["Station", "Build cost"], ...COSTS, ["All stations", 184500]])}`,
    },
  ],
});

const QUARTERS = ["Q1", "Q2", "Q3", "Q4"];
export const WRONG_TRIPS = 39900;
const TRIPS = [12100, 24600, WRONG_TRIPS, 16700];
const barChart = (name: string, names: readonly string[], values: readonly number[], refs = "") =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${name}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>${name}</c:v></c:tx><c:cat><c:strRef>${refs && `<c:f>${refs}!$A$2:$A$${names.length + 1}</c:f>`}${strCache(names)}</c:strRef></c:cat><c:val><c:numRef>${refs && `<c:f>${refs}!$B$2:$B$${values.length + 1}</c:f>`}${numCache(values, "#,##0")}</c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:axPos val="l"/><c:majorGridlines/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;
const DRAWING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><xdr:twoCellAnchor><xdr:from><xdr:col>5</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>12</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>16</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;
const relations = (inside: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inside}</Relationships>`;

export const WRONG_SENTENCE = "Mill Lane was the most expensive station to build.";

/** The trips typed in with a chart, the costs added up without their last row, and a notes column. */
export const workbook = (trips = TRIPS) =>
  xlsxPackage({
    styles: STYLES,
    sheets: [
      {
        name: "Trips",
        xml: `${COLUMNS}${sheetData([["Quarter", "Trips"], ...QUARTERS.map((name, at): Cell[] => [name, trips[at] ?? 0]), ["Year", { formula: "SUM(B2:B5)", saved: trips.reduce((sum, each) => sum + each, 0) }]])}<drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
      },
      {
        name: "Costs",
        xml: `${COLUMNS}${sheetData([["Station", "Build cost"], ...COSTS, ["All stations", { formula: "SUM(B2:B4)", saved: 132500 }]])}`,
      },
      {
        name: "Notes",
        xml: `<cols><col min="1" max="1" width="18" customWidth="1"/><col min="2" max="2" width="70" customWidth="1"/></cols>${sheetData(
          [
            ["Subject", "Note"],
            ["Trips", TRIPS_LINE],
            ["Riders", "72% of riders were satisfied with the scheme."],
            ["Stations", WRONG_SENTENCE],
          ],
        )}`,
      },
    ],
    parts: [
      { name: "xl/drawings/drawing1.xml", data: DRAWING },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relations(rel("rId1", "chart", "../charts/chart1.xml")),
      },
      { name: "xl/charts/chart1.xml", data: barChart("Trips", QUARTERS, trips, "Trips") },
    ],
  });

const title = (words: string) =>
  sp({
    id: 2,
    name: "Title",
    ph: `<p:ph type="title"/>`,
    spPr: xfrm(457200, 300000, 8000000, 700000),
    body: txBody(para([words])),
  });
const lines = (...words: string[]) =>
  sp({
    id: 3,
    name: "Content",
    ph: `<p:ph type="body" idx="1"/>`,
    spPr: xfrm(457200, 1200000, 8000000, 2200000),
    body: txBody(words.map((each) => para([each])).join("")),
  });
const box = (words: string) =>
  sp({
    id: 6,
    name: "Box",
    txBox: true,
    spPr: `${xfrm(457200, 3500000, 5200000, 800000)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="DCE6F7"/></a:solidFill>`,
    body: txBody(para([words]), `<a:bodyPr wrap="square"/>`),
  });
const tableFrame = (rows: readonly (readonly string[])[]) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="1300000"/><a:ext cx="6000000" cy="2400000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid><a:gridCol w="3600000"/><a:gridCol w="2400000"/></a:tblGrid>${rows
    .map(
      (row) =>
        `<a:tr h="400000">${row.map((words) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${para([words])}</a:txBody><a:tcPr/></a:tc>`).join("")}</a:tr>`,
    )
    .join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
const chartFrame = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="1100000"/><a:ext cx="8000000" cy="3600000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rChart"/></a:graphicData></a:graphic></p:graphicFrame>`;

export const WRONG_SHARE = "78% of riders were satisfied with the scheme.";
const money = (value: number) => value.toLocaleString("en-US");

/** Ten slides: a chart, a table whose total doesn't add up, a box of text and speaker notes. */
export const deck = (share = WRONG_SHARE) => {
  const slides: (SlideInput & { notes?: string })[] = [
    { shapes: title("Bike share: the first year") },
    { shapes: title("In short") + lines(TRIPS_LINE, "Members made 61% of all trips.") },
    {
      shapes: title("Trips by quarter") + chartFrame,
      rels: rel("rChart", "chart", "../charts/chart1.xml"),
    },
    { shapes: title("What riders say") + lines("1,240 riders answered the survey.", share) },
    {
      shapes:
        title("What the stations cost") +
        tableFrame([
          ["Station", "Build cost"],
          ...COSTS.map(([name, cost]) => [name, money(cost)]),
          ["All stations", "194,500"],
        ]),
    },
    {
      shapes: title("Stations") + lines("Four stations opened in spring.") + box(WRONG_SENTENCE),
    },
    {
      shapes: title("Running costs") + lines("Maintenance cost 96,000 pounds in 2025."),
      notes: "Rebalancing vans cost 41,500 pounds in 2025.",
    },
    {
      shapes:
        title("What riders ask for") +
        lines("Riders asked most often for more docks at Railway Station."),
    },
    { shapes: title("Next year") + lines("We recommend two more stations.") },
    { shapes: title("Thank you") },
  ];
  return pptxOf({
    slides: slides.map(({ notes, ...slide }, at) =>
      notes === undefined
        ? slide
        : {
            ...slide,
            rels: `${slide.rels ?? ""}${rel("rNotes", "notesSlide", `../notesSlides/notesSlide${at + 1}.xml`)}`,
          },
    ),
    parts: [
      {
        name: "_rels/.rels",
        data: relations(rel("rId1", "officeDocument", "ppt/presentation.xml")),
      },
      {
        name: "ppt/charts/chart1.xml",
        data: barChart("Trips", QUARTERS, [12100, 24600, 30900, 16700]),
      },
      ...slides.flatMap(({ notes }, at) =>
        notes === undefined
          ? []
          : [
              {
                name: `ppt/notesSlides/notesSlide${at + 1}.xml`,
                data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${sp({ id: 3, name: "Notes", ph: `<p:ph type="body" idx="1"/>`, body: txBody(para([notes])) })}</p:spTree></p:cSld></p:notes>`,
              },
            ],
      ),
    ],
  });
};
