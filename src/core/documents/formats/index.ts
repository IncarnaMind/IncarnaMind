/**
 * Reading every format but PDF into Units (ADR-0011), with our own small ZIP
 * and XML reader and no dependency. Pure, with no Node imports: the
 * processing worker extracts with it, and the Document viewer reads files
 * with the very same code, so what it shows and highlights is what was
 * indexed. PDFs are read with pdf.js (../extract).
 */

import { parseObsidianNote } from "../../../shared/obsidian";
import type { TextUnit } from "../../../shared/units";
import type { DocumentKind, UnreadParts } from "../../api";
import { readText } from "../decode";
import { extractCsv } from "./csv";
import { extractDocx } from "./docx";
import { ExtractionError } from "./errors";
import { readHtml } from "./html";
import { obsidianUnits } from "./obsidianUnits";
import { extractPptx } from "./pptx";
import { rtfMarkdown } from "./rtf";
import { lineUnits, markdownUnits } from "./text";
import { readVtt, transcriptUnits } from "./vtt";
import { webUnits } from "./web";
import { extractXlsx } from "./xlsx";

export { ExtractionError } from "./errors";

export function textReadingIssue(
  unsure: boolean,
  damaged: boolean,
  encoding: string | null,
): Pick<UnreadParts, "characters" | "encoding"> {
  if (!unsure) return {};
  if (damaged) return { characters: true };
  return encoding ? { encoding } : { characters: true };
}

export function partsWith(
  parts: UnreadParts | null,
  more: Pick<UnreadParts, "characters" | "encoding" | "attachments" | "embedded">,
): UnreadParts | null {
  const { characters, encoding, attachments = [], embedded = [] } = more;
  if (!characters && !encoding && attachments.length === 0 && embedded.length === 0) return parts;
  return {
    ...(parts ?? { hiddenSheets: [], rowsCut: [], sheetsNotRead: [] }),
    ...(characters && { characters }),
    ...(encoding && { encoding }),
    ...(attachments.length > 0 && { attachments }),
    ...(embedded.length > 0 && { embedded }),
  };
}

/** The Units of a file of any kind but PDF (whose pages need pdf.js) and a picture (whose text is read from it). */
export async function extractUnits(
  kind: Exclude<DocumentKind, "pdf" | "image">,
  bytes: Uint8Array,
): Promise<TextUnit[]> {
  return (await readUnits(kind, bytes)).units;
}

/**
 * As `extractUnits`, with whether some of a text file's characters may not have been read right
 * (#4032): its encoding couldn't be told with confidence, or some bytes are no character in it.
 */
export async function readUnits(
  kind: Exclude<DocumentKind, "pdf" | "image">,
  bytes: Uint8Array,
  options: { obsidianVault?: boolean } = {},
): Promise<{
  units: TextUnit[];
  unsure: boolean;
  damaged: boolean;
  encoding: string | null;
  aliases?: string[];
}> {
  switch (kind) {
    case "text":
    case "markdown":
    case "rtf":
    case "html": {
      const read = kind === "rtf" || kind === "html" ? convertedText(kind, bytes) : readText(bytes);
      if (read === null) {
        throw new ExtractionError("binary", "The file holds binary data, not text.");
      }
      // The Units' offsets in the file are for the viewer; what is stored is the Unit itself.
      // A converted RTF or HTML file's own lines are words, not Markdown structure (#762).
      let aliases: string[] | undefined;
      let units: ReturnType<typeof markdownUnits>;
      if (kind === "markdown" && options.obsidianVault === true) {
        const parsed = parseObsidianNote(read.text);
        if (parsed.aliases.length > 0) aliases = parsed.aliases;
        units = obsidianUnits(read.text, parsed);
      } else {
        units =
          kind === "text"
            ? lineUnits(read.text)
            : markdownUnits(read.text, { literal: kind === "rtf" || kind === "html" });
      }
      const damaged =
        "damaged" in read ? read.damaged : read.unsure && read.text.includes("\ufffd");
      return {
        units: units.map(({ start: _start, end: _end, ...unit }) => unit),
        unsure: read.unsure,
        damaged,
        encoding: read.encoding,
        ...(aliases && { aliases }),
      };
    }
    case "docx":
      return {
        units: (await extractDocx(bytes)).units,
        unsure: false,
        damaged: false,
        encoding: null,
      };
    case "pptx":
      return {
        units: (await extractPptx(bytes)).units,
        unsure: false,
        damaged: false,
        encoding: null,
      };
    case "xlsx":
      return {
        units: (await extractXlsx(bytes)).units,
        unsure: false,
        damaged: false,
        encoding: null,
      };
    case "csv": {
      const { units, unsure, damaged, encoding } = extractCsv(bytes);
      return { units, unsure, damaged, encoding };
    }
    case "web":
      return {
        units: webUnits(new TextDecoder().decode(bytes)),
        unsure: false,
        damaged: false,
        encoding: null,
      };
    case "transcript": {
      const read = readText(bytes);
      if (read === null) {
        throw new ExtractionError("binary", "The file holds binary data, not text.");
      }
      return {
        units: transcriptUnits(readVtt(read.text)),
        unsure: read.unsure,
        damaged: read.unsure && read.text.includes("\ufffd"),
        encoding: read.encoding,
      };
    }
  }
}

/** An RTF or HTML file's text as Markdown. */
function convertedText(
  kind: "rtf" | "html",
  bytes: Uint8Array,
): { text: string; unsure: boolean; damaged: boolean; encoding: string | null } {
  if (kind === "rtf")
    return { text: rtfMarkdown(bytes), unsure: false, damaged: false, encoding: null };
  const { markdown, unsure, damaged, encoding } = readHtml(bytes);
  return { text: markdown, unsure, damaged, encoding };
}
