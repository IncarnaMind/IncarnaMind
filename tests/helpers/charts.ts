/** Decks and workbooks holding one chart, and what the viewer draws of them (#4908). */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChartData } from "../../src/core/documents/formats/officeChart";
import {
  type ChartItem,
  type DeckDrawing,
  drawPptx,
  type SlideDrawing,
} from "../../src/core/documents/formats/pptxDrawing";
import { readWorkbook } from "../../src/core/documents/formats/xlsx";
import { readWorkbookChartPart } from "../../src/core/documents/formats/xlsxChartSource";
import { openPackage } from "../../src/core/documents/formats/zip";
import { OfficeChartView } from "../../src/renderer/src/viewer/charts/OfficeChartView";
import { xlsxPackage } from "./office";
import { pptxOf } from "./pptx";

const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const rel = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const relsXml = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}">${items}</Relationships>`;

export const chartTitleXml = (title: string) =>
  `<c:title><c:tx><c:rich><a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

export const strCache = (items: readonly string[]) =>
  `<c:strCache><c:ptCount val="${items.length}"/>${items
    .map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)
    .join("")}</c:strCache>`;

export const numCache = (items: readonly number[], formatCode?: string) =>
  `<c:numCache>${formatCode ? `<c:formatCode>${formatCode}</c:formatCode>` : ""}<c:ptCount val="${items.length}"/>${items
    .map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)
    .join("")}</c:numCache>`;

const slideChartFrame = (rId = "rId1") =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="914400"/><a:ext cx="8229600" cy="4572000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rId}"/></a:graphicData></a:graphic></p:graphicFrame>`;

const sheetChartDrawing = (rId = "rId1") =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><xdr:twoCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>12</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>16</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="${rId}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;

export function buildWorkbookBytes(
  sheetXml: string,
  chartXml: string,
  date1904 = false,
  dateFormat?: string,
): Uint8Array {
  const styles = `${dateFormat ? `<numFmts count="1"><numFmt numFmtId="170" formatCode="${dateFormat}"/></numFmts>` : ""}<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="${dateFormat ? 170 : 14}" applyNumberFormat="1"/></cellXfs>`;
  const bytes = xlsxPackage({
    sheets: [
      {
        name: "Data",
        xml: `${sheetXml}<drawing r:id="rId1"/>`,
        rels: rel("rId1", "drawing", "../drawings/drawing1.xml"),
      },
    ],
    styles,
    ...(date1904 ? { date1904: true } : {}),
    parts: [
      { name: "xl/drawings/drawing1.xml", data: sheetChartDrawing("rId1") },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: relsXml(rel("rId1", "chart", "../charts/chart1.xml")),
      },
      { name: "xl/charts/chart1.xml", data: chartXml },
    ],
  });
  return new Uint8Array(bytes);
}

export function buildSlideBytes(chartXml: string): Uint8Array {
  return new Uint8Array(
    pptxOf({
      slides: [
        {
          shapes: slideChartFrame("rId1"),
          rels: rel("rId1", "chart", "../charts/chart1.xml"),
        },
      ],
      parts: [{ name: "ppt/charts/chart1.xml", data: chartXml }],
    }),
  );
}

export function firstChartOf(deck: DeckDrawing): ChartItem {
  const slide = deck.slides[0];
  if (!slide || "failed" in slide) throw new Error("Expected drawn slide 1.");
  const item = (slide as SlideDrawing).items.find(
    (each): each is ChartItem => each.kind === "chart",
  );
  if (!item) throw new Error("Expected chart item on slide 1.");
  return item;
}

export const stripClipIds = (svg: string) =>
  svg.replace(/id="[^"]*"/g, 'id="c"').replace(/url\(#[^)]*\)/g, "url(#c)");

/** The chart a deck and a workbook read from the same bytes, as `ChartData`. */
export async function slideChart(bytes: Uint8Array): Promise<ChartData> {
  const { chart } = firstChartOf(await drawPptx(bytes));
  if (!chart) throw new Error("The slide's chart isn't drawn.");
  return chart;
}

export async function sheetChart(bytes: Uint8Array): Promise<ChartData> {
  const workbook = await readWorkbook(bytes, undefined, {});
  const read = await readWorkbookChartPart(openPackage(bytes), "xl/charts/chart1.xml", workbook);
  if (read.kind !== "chart") throw new Error(`The sheet's chart isn't drawn: ${read.reason}.`);
  return read.data;
}

export const chartSvg = (chart: ChartData, width = 640, height = 320) =>
  renderToStaticMarkup(createElement(OfficeChartView, { chart, width, height }));
