import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { docxOf, xlsxOf } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";
import { gradientPng } from "../../tests/helpers/png";
import { plainDeck } from "../../tests/helpers/pptx";

/** Each kind's share of every 60 Documents, so a run of any size holds every kind the app reads. */
const MIX = [
  ["pdf", 14],
  ["docx", 10],
  ["md", 8],
  ["txt", 6],
  ["xlsx", 5],
  ["pptx", 5],
  ["csv", 4],
  ["html", 3],
  ["rtf", 2],
  ["png", 3],
] as const;
export type CorpusKind = (typeof MIX)[number][0];

const PLACES = [
  "Kestrel Bay",
  "Harrow Point",
  "Millbrook",
  "Saltmarsh",
  "Ferris Quay",
  "Elm Reach",
];
const THINGS = ["ferry", "harbour wall", "rail spur", "pump house", "sea gate", "market hall"];

/** The sentence a Document's `line`th line says: every Document's lines are its own, so each can be cited. */
export function sentence(index: number, line: number): string {
  const place = PLACES[(index + line) % PLACES.length];
  const thing = THINGS[(index * 7 + line) % THINGS.length];
  return `Record ${index}-${line}: the ${thing} at ${place} logged ${(index * 13 + line * 7) % 97} visits in week ${(line % 52) + 1}.`;
}

export interface CorpusFile {
  index: number;
  kind: CorpusKind;
  /** Where it is, relative to the corpus folder. */
  path: string;
  /** Lines a Citation can quote, as the file says them. */
  lines: string[];
}

/** Spread over the mix, so any run of numbers holds every kind in about its share. */
const kindAt = (index: number): CorpusKind => {
  let at = (index * 37) % 60;
  for (const [kind, share] of MIX) {
    if (at < share) return kind;
    at -= share;
  }
  return "txt";
};

const escapeRtf = (text: string) => text.replace(/[\\{}]/g, (c) => `\\${c}`);

function bytesOf(kind: CorpusKind, title: string, lines: string[], index: number): Uint8Array {
  switch (kind) {
    case "pdf": {
      const perPage = 6;
      const pages = [];
      for (let at = 0; at < lines.length; at += perPage)
        pages.push({ lines: lines.slice(at, at + perPage) });
      return buildPdf(pages, { info: { Title: title } });
    }
    case "docx":
      return docxOf([{ text: title, heading: 1 }, ...lines.map((text) => ({ text }))]);
    case "xlsx":
      return xlsxOf([
        {
          name: "Log",
          rows: [
            ["Record", "Visits", "Note"],
            ...lines.map((line, at) => [at + 1, index + at, line]),
          ],
        },
      ]);
    case "pptx":
      return plainDeck([
        { title, lines: lines.slice(0, 3), notes: [`Spoken over ${title}.`] },
        { title: "Detail", lines: lines.slice(3) },
      ]);
    case "csv":
      return Buffer.from(
        `record,visits,note\n${lines.map((line, at) => `${at + 1},${index + at},"${line}"`).join("\n")}\n`,
      );
    case "html":
      return Buffer.from(
        `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${lines.map((line) => `<p>${line}</p>`).join("")}</body></html>`,
      );
    case "rtf":
      return Buffer.from(
        `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Times;}}\\f0 ${escapeRtf(title)}\\par ${lines.map(escapeRtf).join("\\par ")}\\par}`,
      );
    case "png":
      return gradientPng(64 + (index % 5) * 8, index);
    case "md":
      return Buffer.from(`# ${title}\n\n${lines.join("\n\n")}\n`);
    default:
      return Buffer.from(`${title}\n\n${lines.join("\n")}\n`);
  }
}

/**
 * Writes `count` Documents of every kind into `folder`, numbered from `first`, in `subfolders`
 * folders below it when given, and says what each holds. Pictures hold no line to quote. With
 * `lines`, each holds that many instead of a page or a few.
 */
export async function writeCorpus(
  folder: string,
  {
    first,
    count,
    subfolders = 0,
    prefix = "",
    lines: given,
  }: { first: number; count: number; subfolders?: number; prefix?: string; lines?: number },
): Promise<CorpusFile[]> {
  const files: CorpusFile[] = [];
  for (let index = first; index < first + count; index++) {
    const kind = kindAt(index);
    const lineCount = given ?? (kind === "pdf" ? 6 + (index % 4) * 6 : 6);
    const lines =
      kind === "png" ? [] : Array.from({ length: lineCount }, (_, line) => sentence(index, line));
    const title = `${prefix}${PLACES[index % PLACES.length]} ${THINGS[index % THINGS.length]} ${index}`;
    const below = subfolders > 0 ? `Part ${(index % subfolders) + 1}/` : "";
    const path = `${below}${title}.${kind}`;
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), bytesOf(kind, title, lines, index));
    files.push({ index, kind, path, lines });
  }
  return files;
}
