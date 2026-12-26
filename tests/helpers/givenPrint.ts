/**
 * A made Word file or workbook printed to PDF by LibreOffice, against what the core reads of it.
 * A PDF keeps places on a page, not cells or paragraphs, so what is asked is each figure once,
 * whole, on its page and in its line, or its row of the page's tables, with its row's label,
 * wherever Poppler finds it so too.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertFile } from "../../eval/word/libreoffice";
import type { Core, DocumentText } from "../../src/core";
import type { TextFinding } from "./givenText";

export interface GivenPrinted {
  /** A figure as the page shows it. */
  figure: string;
  /** The words that name its row, or stand before it in its sentence. */
  label: string;
  how: string;
}

interface Seen {
  given: GivenPrinted;
  page: number;
  line: string;
  /** The line as it was read. */
  raw: string;
  lineAt: number;
}

export async function printed(soffice: string, name: string, bytes: Buffer): Promise<Buffer> {
  const file = join(await mkdtemp(join(tmpdir(), "given-print-")), name);
  await writeFile(file, bytes);
  const { data, problem } = await convertFile(soffice, file, "pdf", ".pdf");
  if (!data) throw new Error(`LibreOffice didn't print ${name}: ${problem}`);
  return data;
}

/**
 * The same pages stored on their side with a quarter turn to show them upright, as printers and
 * scanners store a wide page: an update at the PDF's end that gives each page anew.
 */
export function storedTurned(pdf: Buffer): Buffer {
  const file = pdf.toString("latin1");
  let size = Number(/\/Size (\d+)/.exec(file.slice(file.lastIndexOf("trailer")))?.[1]);
  const root = /\/Root \d+ 0 R/.exec(file.slice(file.lastIndexOf("trailer")))?.[0];
  const before = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(file)?.[1];
  if (!size || !root || !before) throw new Error("The PDF has no plain trailer.");
  const objects: { number: number; body: string }[] = [];
  const stream = (body: string) => {
    objects.push({
      number: size,
      body: `<</Length ${body.length}>>\nstream\n${body}\nendstream`,
    });
    return `${size++} 0 R`;
  };
  for (const [, number, body = ""] of file.matchAll(
    /(?<=\n)(\d+) 0 obj\s*(<<\s*\/Type\s*\/Page\s*\/.*?)\s*endobj/gs,
  )) {
    const [, width, height] = /\/MediaBox\s*\[0 0 ([\d.]+) ([\d.]+)\]/.exec(body) ?? [];
    if (!width || !height) throw new Error("A page has no size.");
    const [start, end] = [stream(`q 0 1 -1 0 ${height} 0 cm`), stream("Q")];
    objects.push({
      number: Number(number),
      body: body
        .replace(/\/MediaBox\s*\[[^\]]*\]/, `/Rotate 90/MediaBox[0 0 ${height} ${width}]`)
        .replace(/\/Contents (\d+ 0 R)/, `/Contents[${start} $1 ${end}]`),
    });
  }
  let text = "\n";
  const entries = objects.map(({ number, body }) => {
    const at = pdf.length + text.length;
    text += `${number} 0 obj\n${body}\nendobj\n`;
    return `${number} 1\n${`${at}`.padStart(10, "0")} 00000 n \n`;
  });
  const table = pdf.length + text.length;
  text += `xref\n${entries.join("")}trailer\n<</Size ${size}${root}/Prev ${before}>>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(text, "latin1")]);
}

/** A raised digit is no part of the figure before it, though compatibility forms make it one. */
const plain = (text: string) =>
  text.replace(/[\u00b2\u00b3\u00b9\u2070-\u2079]+/g, " ").normalize("NFKC");
const spaced = (text: string) => plain(text).replace(/\s+/g, " ").trim();
const tight = (text: string) => plain(text).replace(/\s+/g, "");
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The pages as Poppler lays them out, each as its lines. */
async function popplerPages(pdf: Buffer): Promise<string[][]> {
  const file = join(await mkdtemp(join(tmpdir(), "given-poppler-")), "printed.pdf");
  await writeFile(file, pdf);
  return execFileSync("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\f")
    .map((page) => page.split("\n"));
}

/** Where a figure stands whole: not as part of a longer number. */
function holding(pages: readonly (readonly string[])[], figure: string): Omit<Seen, "given">[] {
  const whole = new RegExp(`(?<![\\d.,])${escaped(spaced(figure))}(?![\\d]|[.,]\\d)`, "g");
  return pages.flatMap((lines, page) =>
    lines.flatMap((raw, lineAt) => {
      const line = spaced(raw);
      return [...line.matchAll(whole)].map(() => ({ page: page + 1, line, raw, lineAt }));
    }),
  );
}

/** Poppler sees each running header on every page; the stored text keeps it once. */
export function printedFigureOccurrences(pages: readonly (readonly string[])[], figure: string) {
  const edges = new Map<string, Set<number>>();
  const atEdge = (page: number, lineAt: number) => {
    const nonempty = (pages[page - 1] ?? []).flatMap((line, at) => (line.trim() ? [at] : []));
    return nonempty.slice(0, 4).includes(lineAt) || nonempty.slice(-4).includes(lineAt);
  };
  const found = holding(pages, figure);
  for (const each of found) {
    if (!atEdge(each.page, each.lineAt)) continue;
    const numbers = edges.get(each.line) ?? new Set<number>();
    numbers.add(each.page);
    edges.set(each.line, numbers);
  }
  return found.filter((each) => {
    const numbers = edges.get(each.line);
    return (
      !atEdge(each.page, each.lineAt) ||
      !numbers ||
      numbers.size < 3 ||
      numbers.size < pages.filter((page) => page.some((line) => line.trim())).length * 0.3 ||
      each.page === Math.min(...numbers)
    );
  });
}

export async function printFindings(
  pdf: Buffer,
  given: readonly GivenPrinted[],
  pages: DocumentText["pages"],
): Promise<{ findings: TextFinding[]; seen: Seen[]; printed: number }> {
  const reference = await popplerPages(pdf);
  const ours = pages.map((page) => page.text.split("\n"));
  const findings: TextFinding[] = [];
  const seen: Seen[] = [];
  let count = 0;
  for (const each of given) {
    // Two of the same digits, one with a sign or a note's mark, can't be told apart on a page.
    if (given.filter(({ figure }) => figure.includes(each.figure)).length > 1) continue;
    const there = printedFigureOccurrences(reference, each.figure);
    const [first] = there;
    if (!first) continue;
    count++;
    const read = holding(ours, each.figure);
    const say = (fault: string, text: string) =>
      findings.push({
        fault,
        how: each.how,
        where: `page ${first.page}: ${first.line}`,
        given: each.figure,
        read: text,
      });
    const [own] = read;
    if (!own) {
      const near = ours.flat().find((line) => tight(line).includes(tight(each.figure)));
      say(near === undefined ? "lost" : "joined or cut", near ?? "");
      continue;
    }
    if (read.length > there.length) say("doubled", `${read.length} times, not ${there.length}`);
    if (read.length < there.length) {
      const cut = ours
        .flat()
        .filter((line) => holding([[line]], each.figure).length === 0)
        .find((line) => tight(line).includes(tight(each.figure)));
      say(
        cut === undefined ? "lost" : "joined or cut",
        cut ?? `${read.length} times, not ${there.length}`,
      );
    }
    if (!there.some(({ page }) => page === own.page)) say("wrong page", `${own.page}`);
    const label = tight(each.label);
    if (label === "" || !tight(first.line).includes(label)) continue;
    const rows = (pages[own.page - 1]?.label?.tables ?? []).flatMap((table) =>
      table.rows
        .map((row) => row.join(" "))
        .filter((row) => holding([[row]], each.figure).length > 0),
    );
    if ([...read.map(({ line }) => line), ...rows].some((line) => tight(line).includes(label)))
      seen.push({ given: each, ...own });
    else say("row label", own.line);
  }
  return { findings, seen, printed: count };
}

/** A Citation of a printed line opens its page. */
export async function printedPlaces(
  core: Core,
  documentId: string,
  picked: readonly Seen[],
): Promise<TextFinding[]> {
  const found: TextFinding[] = [];
  for (const { given, page, raw } of picked) {
    const cited = await core.citeSelection({ documentId, parts: [{ unit: page, text: raw }] });
    const { location } = cited;
    if (cited.check !== "found" || location?.kind !== "page" || location.from !== page)
      found.push({
        fault: "place",
        how: given.how,
        where: `page ${page}: ${raw}`,
        given: given.figure,
        read: `${cited.check} ${JSON.stringify(location)}`,
      });
  }
  return found;
}
