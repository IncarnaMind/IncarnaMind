/**
 * A real workbook, as Excel or LibreOffice saved it, with a part changed as a person's own edits
 * or a damaged copy would change it (#3963): rows hidden by hand, under a filter or in a collapsed
 * group, a sheet's part gone, cut short or unable to inflate. Test data only.
 */
import { readZip } from "../../src/core/skills/zip";
import { buildZip, type ZipInput } from "./zip";

type PartChange = (xml: string) => string | null;
type XmlChange = (xml: string) => string;

/** `bytes` with each named part changed; a change that gives null leaves the part out. */
export function withParts(bytes: Buffer, changes: Record<string, PartChange>): Buffer {
  const entries = readZip(bytes, { maxBytes: 64 * 1024 * 1024, maxFiles: 1000 });
  const out: ZipInput[] = [];
  for (const entry of entries) {
    if (entry.kind !== "file") continue;
    const change = changes[entry.name];
    if (!change) {
      out.push({ name: entry.name, data: entry.data });
      continue;
    }
    const changed = change(entry.data.toString("utf8"));
    if (changed !== null) out.push({ name: entry.name, data: changed });
  }
  return buildZip(out);
}

/** A sheet's rows hidden as Excel leaves them: by hand, or as the detail rows of a collapsed group. */
export const rowsHidden =
  (hand: readonly number[], collapsed: readonly number[] = []): XmlChange =>
  (xml) =>
    xml.replace(/<row ([^>]*?)r="(\d+)"([^>]*?)(\/?)>/g, (row, before, number, after, empty) => {
      const at = Number(number);
      const flags = hand.includes(at)
        ? ' hidden="1"'
        : collapsed.includes(at)
          ? ' hidden="1" outlineLevel="1"'
          : "";
      if (!flags) return row;
      const kept = `${before}r="${number}"${after}`.replace(
        /\s(?:hidden|outlineLevel)="[^"]*"/g,
        "",
      );
      return `<row ${kept}${flags}${empty}>`;
    });

/** A sheet filtered on its first column to `shown` values, `hidden` the rows the filter leaves out. */
export const filtered =
  (ref: string, shown: readonly string[], hidden: readonly number[]): PartChange =>
  (xml) => {
    const rows = rowsHidden(hidden)(xml);
    const values = shown.map((value) => `<filter val="${value}"/>`).join("");
    const filter = `<autoFilter ref="${ref}"><filterColumn colId="0"><filters>${values}</filters></filterColumn></autoFilter>`;
    const withFilter = rows.replace(/<autoFilter[^>]*\/>|<autoFilter[\s\S]*?<\/autoFilter>/, "");
    const placed = withFilter.replace("</sheetData>", `</sheetData>${filter}`);
    return /<sheetPr[\s>/]/.test(placed)
      ? placed.replace(/<sheetPr(\s[^>]*?)?(\/?)>/, (_, attrs = "", end) => {
          const kept = attrs.replace(/\sfilterMode="[^"]*"/, "");
          return `<sheetPr${kept} filterMode="1"${end}>`;
        })
      : placed.replace(/(<worksheet[^>]*>)/, '$1<sheetPr filterMode="1"/>');
  };

/**
 * A sheet's formulas with no saved result, as a tool that writes formulas without working them
 * out leaves them (#3963).
 */
export const withoutResults: XmlChange = (xml) =>
  xml.replace(/(<f\b[^>]*\/>|<f\b[^>]*>[^<]*<\/f>)<v>[^<]*<\/v>/g, "$1");

/** A workbook's part with the named sheets hidden. */
export const sheetsHidden =
  (names: readonly string[]): XmlChange =>
  (xml) =>
    xml.replace(/<sheet ([^>]*?)\/>/g, (sheet, attrs: string) => {
      const name = /name="([^"]*)"/.exec(attrs)?.[1] ?? "";
      if (!names.includes(name)) return sheet;
      return `<sheet ${attrs.replace(/\sstate="[^"]*"/, "")} state="hidden"/>`;
    });

/** A workbook's part with the named sheets shown (visible). */
export const sheetsShown =
  (names: readonly string[]): XmlChange =>
  (xml) =>
    xml.replace(/<sheet ([^>]*?)\/>/g, (sheet, attrs: string) => {
      const name = /name="([^"]*)"/.exec(attrs)?.[1] ?? "";
      if (!names.includes(name)) return sheet;
      return `<sheet ${attrs.replace(/\sstate="[^"]*"/, "")} state="visible"/>`;
    });

/** `bytes` with a new sheet added (visible by default, or hidden when `hidden` is true). */
export function withAddedSheet(
  bytes: Buffer,
  name: string,
  rows: readonly (readonly (string | number)[])[],
  { hidden = false }: { hidden?: boolean } = {},
): Buffer {
  const entries = readZip(bytes, { maxBytes: 64 * 1024 * 1024, maxFiles: 1000 });
  const sheetNumbers = entries
    .map((entry) => /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(entry.name)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number);
  const nextSheet = (sheetNumbers.length > 0 ? Math.max(...sheetNumbers) : 0) + 1;
  const partName = `xl/worksheets/sheet${nextSheet}.xml`;
  const workbookEntry = entries.find((entry) => entry.name === "xl/workbook.xml");
  const relsEntry = entries.find((entry) => entry.name === "xl/_rels/workbook.xml.rels");
  if (!workbookEntry || !relsEntry) throw new Error("Workbook parts missing.");
  const workbookXml = workbookEntry.data.toString("utf8");
  const relsXml = relsEntry.data.toString("utf8");
  const sheetIds = [...workbookXml.matchAll(/sheetId="(\d+)"/g)].map((m) => Number(m[1]));
  const nextSheetId = (sheetIds.length > 0 ? Math.max(...sheetIds) : 0) + 1;
  const rIds = [...relsXml.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]));
  const nextRId = `rId${(rIds.length > 0 ? Math.max(...rIds) : 0) + 1}`;
  const state = hidden ? "hidden" : "visible";
  const sheetXml = gridOf(rows)(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:A1"/><sheetData/></worksheet>',
  );
  if (sheetXml === null) throw new Error("Could not build sheet XML.");
  const out: ZipInput[] = entries
    .filter((entry) => entry.kind === "file")
    .map((entry) => {
      if (entry.name === "xl/workbook.xml") {
        return {
          name: entry.name,
          data: workbookXml.replace(
            "</sheets>",
            `<sheet name="${escapedXml(name)}" sheetId="${nextSheetId}" state="${state}" r:id="${nextRId}"/></sheets>`,
          ),
        };
      }
      if (entry.name === "xl/_rels/workbook.xml.rels") {
        return {
          name: entry.name,
          data: relsXml.replace(
            "</Relationships>",
            `<Relationship Id="${nextRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${nextSheet}.xml"/></Relationships>`,
          ),
        };
      }
      if (entry.name === "[Content_Types].xml") {
        return {
          name: entry.name,
          data: entry.data
            .toString("utf8")
            .replace(
              "</Types>",
              `<Override PartName="/${partName}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
            ),
        };
      }
      return { name: entry.name, data: entry.data };
    });
  out.push({ name: partName, data: sheetXml });
  return buildZip(out);
}

/** `bytes` with the named sheet removed from `xl/workbook.xml`. */
export function withoutSheet(bytes: Buffer, name: string): Buffer {
  return withParts(bytes, {
    "xl/workbook.xml": (xml) =>
      xml.replace(
        new RegExp(`<sheet [^>]*name="${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*\\/>`),
        "",
      ),
  });
}

/** A row of the part broken mid-way, the part still ending as a whole one does. */
export const brokenRow =
  (row: number): PartChange =>
  (xml) =>
    xml.replace(new RegExp(`(<row [^>]*?r="${row}"[^>]*>)`), "$1<c><v></c>");

/** The part's last row left without its closing tag, the part otherwise whole. */
export const lastRowUnclosed: PartChange = (xml) => xml.replace(/<\/row>(?![\s\S]*<\/row>)/, "");

/** The part left out, as a copy that lost it. */
export const gone: PartChange = () => null;

/** The part cut short inside its rows, as a copy that stopped part way. */
export const cutAfterRow =
  (row: number): PartChange =>
  (xml) => {
    const end = xml.indexOf("</row>", xml.indexOf(`<row r="${row}"`));
    return xml.slice(0, end + "</row>".length + 12);
  };

/** `bytes` with the named part's deflated bytes overwritten, so it won't inflate. */
export function corrupted(bytes: Buffer, name: string): Buffer {
  const out = Buffer.from(bytes);
  const header = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  for (let local = out.indexOf(header); local >= 0; local = out.indexOf(header, local + 4)) {
    const nameLength = out.readUInt16LE(local + 26);
    const extra = out.readUInt16LE(local + 28);
    if (out.toString("utf8", local + 30, local + 30 + nameLength) !== name) continue;
    const body = local + 30 + nameLength + extra;
    out.fill(0xff, body, body + Math.min(out.readUInt32LE(local + 18), 16));
    return out;
  }
  throw new Error(`No part ${name}.`);
}

const columnName = (index: number): string =>
  index < 26
    ? String.fromCharCode(65 + index)
    : `${columnName(Math.floor(index / 26) - 1)}${columnName(index % 26)}`;
const escapedXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A sheet's cells replaced by `rows`, its first row first: words as inline strings, numbers as numbers. */
export const gridOf =
  (rows: readonly (readonly (string | number)[])[]): PartChange =>
  (xml) => {
    const data = rows
      .map((cells, r) => {
        const said = cells
          .map((value, c) => {
            const ref = `${columnName(c)}${r + 1}`;
            return typeof value === "number"
              ? `<c r="${ref}"><v>${value}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t>${escapedXml(value)}</t></is></c>`;
          })
          .join("");
        return `<row r="${r + 1}">${said}</row>`;
      })
      .join("");
    const width = Math.max(...rows.map((cells) => cells.length));
    return xml
      .replace(/<sheetData\/>|<sheetData>[\s\S]*?<\/sheetData>/, `<sheetData>${data}</sheetData>`)
      .replace(
        /<dimension [^>]*\/>/,
        `<dimension ref="A1:${columnName(width - 1)}${rows.length}"/>`,
      )
      .replace(
        /<mergeCells[\s\S]*?<\/mergeCells>|<autoFilter[^>]*\/>|<autoFilter[\s\S]*?<\/autoFilter>/g,
        "",
      )
      .replace(/<conditionalFormatting[\s\S]*?<\/conditionalFormatting>/g, "")
      .replace(/<dataValidations[\s\S]*?<\/dataValidations>/g, "");
  };
