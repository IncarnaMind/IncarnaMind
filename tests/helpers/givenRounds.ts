/** Rounds of made files (#5198): each is read by the core and compared with what its maker put in it. */
import { writeFileSync } from "node:fs";
import type { CitationLocation, Core, Document } from "../../src/core";
import { createTempDataFolder, startCore } from "./core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { unzip } from "./docx";
import { cellFindings, hiddenFindings, labelFindings, placeFindings } from "./givenBack";
import { givenCsv } from "./givenCsv";
import { givenDeck } from "./givenDeck";
import { givenHtml, givenMarkdown, givenPlainText } from "./givenPage";
import {
  type GivenPrinted,
  printed,
  printedPlaces,
  printFindings,
  storedTurned,
} from "./givenPrint";
import {
  FIGURES,
  type GivenLine,
  type GivenText,
  headFindings,
  lineFindings,
  type Normal,
  openedFindings,
} from "./givenText";
import { givenWord, type WordLayout } from "./givenWord";
import { givenWorkbook } from "./givenWorkbook";
import { random } from "./random";
import { buildZip } from "./zip";

export interface RoundFinding {
  seed: number;
  fault: string;
  how: string;
  where: string;
  given: string;
  read: string;
}

export interface Round {
  figures: number;
  /** Made files that held words and were compared against the reader. */
  checked: number;
  findings: RoundFinding[];
}

/** Files are added this many at a time, to one Library. */
const BATCH = 20;

async function eachRead<T extends { bytes: Uint8Array }>(
  seeds: readonly number[],
  extension: string,
  make: (seed: number) => T | Promise<T>,
  hasWords: (file: T) => boolean,
  compare: (read: {
    core: Core;
    document: Document;
    seed: number;
    file: T;
  }) => Promise<{ figures: number; findings: readonly Omit<RoundFinding, "seed">[] }>,
  batchSize = BATCH,
): Promise<Round> {
  const round: Round = { figures: 0, checked: 0, findings: [] };
  for (let at = 0; at < seeds.length; at += batchSize) {
    const batch = await Promise.all(
      seeds.slice(at, at + batchSize).map(async (seed) => ({ seed, file: await make(seed) })),
    );
    const core = startCore(await createTempDataFolder());
    const folder = await createSourceFolder();
    const paths = await Promise.all(
      batch.map(({ seed, file }) =>
        writeSourceFile(folder, `given-${seed}.${extension}`, file.bytes),
      ),
    );
    const documents = await addAndProcess(core, paths, 120_000);
    for (const [index, { seed, file }] of batch.entries()) {
      const document = documents[index];
      const expectedStatus = hasWords(file) ? "ready" : "no-text";
      if (document?.status !== expectedStatus) {
        const read = `${document?.status}`;
        round.findings.push({
          seed,
          fault: "unread",
          how: "",
          where: "",
          given: expectedStatus,
          read,
        });
        continue;
      }
      if (expectedStatus === "no-text") continue;
      round.checked += 1;
      const { figures, findings } = await compare({ core, document, seed, file });
      round.figures += figures;
      round.findings.push(...findings.map((finding) => ({ seed, ...finding })));
    }
    core.close();
  }
  return round;
}

const three = <T>(seed: number, from: readonly T[]): T[] => {
  const pick = random(seed + 1);
  return from.length > 0 ? Array.from({ length: 3 }, () => pick.pick(from)) : [];
};

const SHEETS = { xlsx: givenWorkbook, csv: givenCsv } as const;

const sheetRound = (kind: keyof typeof SHEETS, seeds: readonly number[]) =>
  eachRead(
    seeds,
    kind,
    (seed) => SHEETS[kind](random(seed)),
    (file) =>
      file.cells.some(
        (cell) => !file.hiddenSheets.includes(cell.sheet) && cell.shown.trim() !== "",
      ),
    async ({ core, document, seed, file }) => {
      const { pages } = await core.readDocumentText(document.id);
      const given = file.cells.filter((cell) => !file.hiddenSheets.includes(cell.sheet));
      const numbers = given.filter((cell) => cell.columnHeads);
      return {
        figures: numbers.length,
        findings: [
          ...cellFindings(given, pages),
          ...labelFindings(given, pages),
          ...hiddenFindings(file, document.unreadParts?.hiddenSheets ?? [], pages),
          ...(await placeFindings(core, document.id, three(seed, numbers), pages)),
        ],
      };
    },
  );

const inSection = (location: CitationLocation, { at }: GivenLine) =>
  location.kind === "section" &&
  (location.notes ? "notes" : (location.heading ?? "").replaceAll("\u205f", " ")) ===
    (at.split(" > ").at(-1) ?? "");

/** A web page's or Markdown's table row as its cells a tab apart, and a page's heading as its words. */
const cellsApart: Normal = (line) =>
  line
    .replaceAll("\u00a0", " ")
    .replace(/^#+\t/, "")
    .replace(/^\| ?/, "")
    .split(/ ?\| ?/)
    .join("\t")
    .replace(/\t+$/, "");

interface Text {
  make: (rng: ReturnType<typeof random>) => GivenText;
  isAt: (location: CitationLocation, line: GivenLine) => boolean;
  normal?: Normal;
}

const TEXTS: Record<string, Text> = {
  docx: {
    make: givenWord,
    isAt: inSection,
  },
  pptx: {
    make: givenDeck,
    isAt: (location, line) =>
      location.kind === "slide" && `${location.from}` === line.at && location.from === location.to,
  },
  html: {
    make: givenHtml,
    isAt: inSection,
    normal: cellsApart,
  },
  md: { make: givenMarkdown, isAt: inSection, normal: cellsApart },
  txt: {
    make: givenPlainText,
    isAt: (location, line) =>
      location.kind === "lines" && `${location.from}` === line.at && location.from === location.to,
  },
};

const textRound = (kind: string, seeds: readonly number[]) => {
  const { make, isAt, normal } = TEXTS[kind] as Text;
  return eachRead(
    seeds,
    kind,
    (seed) => make(random(seed)),
    (file) => file.lines.some((line) => line.text.trim() !== ""),
    async ({ core, document, seed, file }) => {
      const { pages } = await core.readDocumentText(document.id);
      const own = file.lines.filter(
        (line) => line.text.length < 600 && /\d{2},\d{3}/.test(line.text),
      );
      const picked = three(seed, own);
      return {
        figures: file.lines.flatMap((line) => line.text.match(FIGURES) ?? []).length,
        findings: [
          ...lineFindings(file, pages, normal),
          ...headFindings(file.lines, pages, normal),
          ...(await openedFindings(core, document.id, file.lines, picked, pages, isAt, normal)),
        ],
      };
    },
  );
};

export const GIVEN_KINDS = ["xlsx", "csv", "docx", "pptx", "html", "md", "txt"] as const;

/** Files of one kind, made by seed, with every difference from what their maker put in them. */
export const givenRound = (kind: GivenKind, seeds: readonly number[]): Promise<Round> =>
  kind === "xlsx" || kind === "csv" ? sheetRound(kind, seeds) : textRound(kind, seeds);

export type GivenKind = (typeof GIVEN_KINDS)[number];

/** One file of a kind, made by its seed. */
export const givenFile = (kind: GivenKind, seed: number): Buffer =>
  kind === "xlsx" || kind === "csv"
    ? SHEETS[kind](random(seed)).bytes
    : (TEXTS[kind] as Text).make(random(seed)).bytes;

/** The file saved again with one of its figures another, one that `read` holds once; null with none. */
export function withOneFigureChanged(
  bytes: Buffer,
  read: string,
): { bytes: Buffer; was: string; now: string } | null {
  const zipped = bytes.subarray(0, 2).toString() === "PK";
  const parts = zipped ? unzip(bytes) : new Map([["", bytes]]);
  const texts = [...parts].map(([name, data]) => [name, data.toString("latin1")] as const);
  const times = (text: string, figure: string) => text.split(figure).length - 1;
  for (const [was] of read.matchAll(/(?<![\d.,])\d{2},?\d{3}(?![\d.,])/g)) {
    const now = `${was.slice(0, -1)}${(Number(was.slice(-1)) + 1) % 10}`;
    const holding = texts.filter(([, text]) => times(text, was) > 0);
    const [name, text] = holding[0] ?? [];
    if (holding.length !== 1 || name === undefined || text === undefined) continue;
    if (times(text, was) !== 1 || times(read, was) !== 1 || read.includes(now)) continue;
    const changed = Buffer.from(text.replace(was, now), "latin1");
    if (!zipped) return { bytes: changed, was, now };
    const entries = [...parts].map(([part, data]) => ({
      name: part,
      data: part === name ? changed : data,
    }));
    return { bytes: buildZip(entries), was, now };
  }
  return null;
}

const PRINTED: Record<
  string,
  (
    rng: ReturnType<typeof random>,
    layout: WordLayout,
  ) => { name: string; bytes: Buffer; given: GivenPrinted[]; hasWords: boolean }
> = {
  "printed Word": (rng, layout) => {
    const { bytes, lines } = givenWord(rng, layout);
    return {
      name: "given.docx",
      bytes,
      hasWords: lines.some((line) => line.text.trim() !== ""),
      given: lines.flatMap(({ text, how }) =>
        (text.match(/(?<![\d,])\d{2},\d{3}(?!,|\.\d)/g) ?? []).map((figure) => ({
          figure,
          how,
          label: text.includes("\t")
            ? (text.split("\t").find((cell) => /^\D+ \d{1,3}$/.test(cell)) ?? "")
            : (text.slice(0, text.indexOf(figure)).match(/[^\d,.。]+$/)?.[0] ?? "").trim(),
        })),
      ),
    };
  },
  "printed Excel": (rng) => {
    const { bytes, cells, hiddenSheets } = givenWorkbook(rng);
    const shown = cells.filter((cell) => !hiddenSheets.includes(cell.sheet));
    const at = new Map(
      shown.map((cell) => [`${cell.sheet}!${cell.row}:${cell.column}`, cell.shown]),
    );
    return {
      name: "given.xlsx",
      bytes,
      hasWords: shown.some((cell) => cell.shown.trim() !== ""),
      given: shown
        .filter((cell) => cell.columnHeads && /\d{4}|\d,\d{3}/.test(cell.shown))
        .map((cell) => ({
          // A cell's words can be set apart from its figure on the page.
          figure: cell.shown.replace(/ (?:see note|见附注)$/, ""),
          how: cell.how,
          label: at.get(`${cell.sheet}!${cell.rowHead?.row}:${cell.rowHead?.column}`) ?? "",
        })),
    };
  },
};

export const PRINTED_KINDS = ["printed Word", "printed Excel"] as const;

/** The same files printed to PDF by LibreOffice, compared with what stands on the pages. */
export const printedRound = (
  office: string,
  kind: (typeof PRINTED_KINDS)[number],
  seeds: readonly number[],
  keep?: string,
): Promise<Round> =>
  eachRead(
    seeds,
    "pdf",
    async (seed) => {
      const { pick } = random(seed + 1_000_000);
      const { name, bytes, given, hasWords } = (PRINTED[kind] as (typeof PRINTED)[string])(
        random(seed),
        pick(["plain", "plain", "two columns", "landscape"] as const),
      );
      const pdf = await printed(office, name, bytes);
      return { given, hasWords, bytes: pick([0, 0, 0, 1]) ? storedTurned(pdf) : pdf };
    },
    (file) => file.hasWords,
    async ({ core, document, seed, file: { given, bytes } }) => {
      const { pages } = await core.readDocumentText(document.id);
      const { findings, seen, printed: figures } = await printFindings(bytes, given, pages);
      if (findings.length > 0 && keep) {
        const file = `${keep}/given-${kind.replace(" ", "-")}-${seed}`;
        writeFileSync(`${file}.pdf`, bytes);
        writeFileSync(`${file}-read.txt`, pages.map((page) => page.text).join("\f"));
      }
      const places = await printedPlaces(core, document.id, three(seed, seen));
      return { figures, findings: [...findings, ...places] };
    },
    4,
  );
