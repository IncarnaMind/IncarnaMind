/**
 * A real workbook, as Excel or LibreOffice saved it, with a part changed as a person's own edits
 * or a damaged copy would change it (#3963): rows hidden by hand, under a filter or in a collapsed
 * group, a sheet's part gone, cut short or unable to inflate. Test data only.
 */
import { readZip } from "../../src/core/skills/zip";
import { buildZip, type ZipInput } from "./zip";

type PartChange = (xml: string) => string | null;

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
  (hand: readonly number[], collapsed: readonly number[] = []): PartChange =>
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
