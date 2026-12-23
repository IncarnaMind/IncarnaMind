/** A workbook's text boxes, charts, pictures and cell notes, which stand over its cells (#5099). */
import { chartTitleXml, numCache, strCache } from "./charts";
import { type RawSheet, xlsxPackage } from "./office";
import { gradientPng } from "./png";
import { rel } from "./pptx";

const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const A = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`;
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const DIAGRAM = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
const DGM = `xmlns:dgm="${DIAGRAM}"`;
const C = `xmlns:c="${CHART}" ${A} xmlns:r="${R}"`;

/** A chart of the cells of "Dues", under a title typed by hand if given. */
export const chartOf = (label: string | null) =>
  `${XML}<c:chartSpace ${C}><c:chart>${label === null ? "" : chartTitleXml(label)}<c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:cat><c:strRef><c:f>Dues!$A$2:$A$3</c:f>${strCache(["Q1", "Q2"])}</c:strRef></c:cat><c:val><c:numRef><c:f>Dues!$B$2:$B$3</c:f>${numCache([4, 5])}</c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`;

export const cellOf = (ref: string, text: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
const linesOf = (line: string) =>
  `<sheetData><row r="1">${cellOf("A1", "Fact")}</row><row r="2">${cellOf("A2", line)}</row></sheetData>`;
const anchor = (row: number, inner: string) =>
  `<xdr:twoCellAnchor><xdr:from><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>16</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row + 15}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>${inner}<xdr:clientData/></xdr:twoCellAnchor>`;
export const shape = (text: string, textlink = "") =>
  `<xdr:sp${textlink && ` textlink="${textlink}"`}><xdr:nvSpPr><xdr:cNvPr id="3" name="TextBox"/><xdr:cNvSpPr txBox="1"/></xdr:nvSpPr><xdr:spPr/><xdr:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></xdr:txBody></xdr:sp>`;
export const chartFrame = (relId: string) =>
  `<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="${CHART}"><c:chart xmlns:c="${CHART}" r:id="${relId}"/></a:graphicData></a:graphic></xdr:graphicFrame>`;
export const picture = `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="7" name="Picture"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rPicture"/></xdr:blipFill><xdr:spPr/></xdr:pic>`;

/** SmartArt that says `book.diagram`. */
export const diagram = `<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="8" name="Diagram"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="${DIAGRAM}"><dgm:relIds ${DGM} r:dm="rDiagram"/></a:graphicData></a:graphic></xdr:graphicFrame>`;

/** A workbook whose sheet "Dues" says one line, with what stands over its cells and the notes on them. */
export function bookOf(book: {
  line: string;
  over?: readonly string[];
  notes?: readonly [author: string, text: string][];
  charts?: readonly string[];
  diagram?: string;
  /** The line of a hidden sheet, "Old". */
  hidden?: string;
  parts?: readonly { name: string; data: string }[];
}): Buffer {
  const { line, over = [], notes = [], charts = [] } = book;
  const dues: RawSheet = {
    name: "Dues",
    xml: `${linesOf(line)}<drawing r:id="rDrawing"/>`,
    rels: `<Relationship Id="rDrawing" Type="${R}/drawing" Target="../drawings/drawing1.xml"/><Relationship Id="rNotes" Type="${R}/comments" Target="../comments1.xml"/>`,
  };
  const relationships = [
    ...charts.map((_, at) => rel(`rChart${at + 1}`, "chart", `../charts/chart${at + 1}.xml`)),
    rel("rPicture", "image", "../media/image1.png"),
    rel("rDiagram", "diagramData", "../diagrams/data1.xml"),
  ].join("");
  const authors = notes.map(([author]) => `<author>${author}</author>`).join("");
  const comments = notes
    .map(
      ([, text], at) =>
        `<comment ref="A${at + 1}" authorId="${at}"><text><r><t>${text}</t></r></text></comment>`,
    )
    .join("");
  return xlsxPackage({
    sheets: [
      dues,
      ...(book.hidden
        ? [{ name: "Old", state: "hidden" as const, xml: linesOf(book.hidden) }]
        : []),
    ],
    parts: [
      {
        name: "xl/comments1.xml",
        data: `${XML}<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors>${authors}</authors><commentList>${comments}</commentList></comments>`,
      },
      {
        name: "xl/drawings/drawing1.xml",
        data: `${XML}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ${A} xmlns:r="${R}">${over.map((each, at) => anchor(at * 20 + 1, each)).join("")}</xdr:wsDr>`,
      },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`,
      },
      ...charts.map((data, at) => ({ name: `xl/charts/chart${at + 1}.xml`, data })),
      { name: "xl/media/image1.png", data: Buffer.from(gradientPng(64, 9)) },
      {
        name: "xl/diagrams/data1.xml",
        data: `${XML}<dgm:dataModel ${DGM} ${A}><dgm:ptLst><dgm:pt modelId="1"><dgm:t><a:bodyPr/><a:p><a:r><a:t>${book.diagram ?? ""}</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`,
      },
      ...(book.parts ?? []),
    ],
  });
}
