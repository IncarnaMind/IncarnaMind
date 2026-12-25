import { writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { findLibreOffice } from "../../eval/word/libreoffice";
import type { CitationLocation } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { cellFindings, type Finding, labelFindings, placeFindings } from "../helpers/givenBack";
import { givenCsv } from "../helpers/givenCsv";
import { givenDeck } from "../helpers/givenDeck";
import { givenHtml, givenMarkdown, givenPlainText } from "../helpers/givenPage";
import { type GivenPrinted, printed, printedPlaces, printFindings } from "../helpers/givenPrint";
import {
  FIGURES,
  type GivenLine,
  type GivenText,
  headFindings,
  lineFindings,
  type Normal,
  openedFindings,
  type TextFinding,
} from "../helpers/givenText";
import { givenWord } from "../helpers/givenWord";
import { givenWorkbook } from "../helpers/givenWorkbook";
import { random } from "../helpers/random";

const [first = 0, count = 0] = (process.env.GIVEN_FILES ?? "0:20").split(":").map(Number);
const seeds = Array.from({ length: count }, (_, at) => first + at);

const KINDS = { xlsx: givenWorkbook, csv: givenCsv } as const;

test.each(["xlsx", "csv"] as const)("%s", { timeout: 3_600_000 }, async (kind) => {
  const out: string[] = [];
  const found: (Finding & { seed: number })[] = [];
  let figures = 0;
  let cellsSeen = 0;
  for (let at = 0; at < seeds.length; at += 20) {
    const batch = seeds
      .slice(at, at + 20)
      .map((seed) => ({ seed, file: KINDS[kind](random(seed)) }));
    const core = startCore(await createTempDataFolder());
    const folder = await createSourceFolder();
    const paths = await Promise.all(
      batch.map(({ seed, file }) => writeSourceFile(folder, `given-${seed}.${kind}`, file.bytes)),
    );
    const documents = await addAndProcess(core, paths, 120_000);
    for (const [index, { seed, file }] of batch.entries()) {
      const document = documents[index];
      if (!document || document.status !== "ready") {
        out.push(`${seed}: ${document?.status}`);
        continue;
      }
      const { pages } = await core.readDocumentText(document.id);
      const given = file.cells.filter((cell) => !file.hiddenSheets.includes(cell.sheet));
      const numbers = given.filter((cell) => cell.columnHeads);
      figures += numbers.length;
      cellsSeen += given.length;
      const pick = random(seed + 1);
      const picked = Array.from({ length: 3 }, () => pick.pick(numbers));
      for (const finding of [
        ...cellFindings(given, pages),
        ...labelFindings(given, pages),
        ...(await placeFindings(core, document.id, picked, pages)),
      ])
        found.push({ seed, ...finding });
    }
    await core.close();
  }
  report(kind, out, found, `${cellsSeen} cells, ${figures} figures`);
});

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

const TEXTS: Record<
  string,
  {
    make: (rng: ReturnType<typeof random>) => GivenText;
    isAt: (location: CitationLocation, line: GivenLine) => boolean;
    normal?: Normal;
  }
> = {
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

test.each(Object.keys(TEXTS))("%s", { timeout: 3_600_000 }, async (kind) => {
  const { make, isAt, normal } = TEXTS[kind] as (typeof TEXTS)[string];
  const out: string[] = [];
  const found: (TextFinding & { seed: number })[] = [];
  let lines = 0;
  let figures = 0;
  for (let at = 0; at < seeds.length; at += 20) {
    const batch = seeds.slice(at, at + 20).map((seed) => ({ seed, file: make(random(seed)) }));
    const core = startCore(await createTempDataFolder());
    const folder = await createSourceFolder();
    const paths = await Promise.all(
      batch.map(({ seed, file }) => writeSourceFile(folder, `given-${seed}.${kind}`, file.bytes)),
    );
    const documents = await addAndProcess(core, paths, 120_000);
    for (const [index, { seed, file }] of batch.entries()) {
      const document = documents[index];
      if (!document || document.status !== "ready") {
        out.push(`${seed}: ${document?.status}`);
        continue;
      }
      const { pages } = await core.readDocumentText(document.id);
      lines += file.lines.length;
      figures += file.lines.flatMap((line) => line.text.match(FIGURES) ?? []).length;
      const pick = random(seed + 1);
      const own = file.lines.filter(
        (line) => line.text.length < 600 && /\d{2},\d{3}/.test(line.text),
      );
      const picked = Array.from({ length: 3 }, () => pick.pick(own));
      for (const finding of [
        ...lineFindings(file, pages, normal),
        ...headFindings(file.lines, pages, normal),
        ...(await openedFindings(core, document.id, file.lines, picked, pages, isAt, normal)),
      ])
        found.push({ seed, ...finding });
    }
    await core.close();
  }
  report(kind, out, found, `${lines} lines, ${figures} figures`);
});

export const PRINTED: Record<
  string,
  (rng: ReturnType<typeof random>) => { name: string; bytes: Buffer; given: GivenPrinted[] }
> = {
  "printed Word": (rng) => {
    const { bytes, lines } = givenWord(rng);
    return {
      name: "given.docx",
      bytes,
      given: lines.flatMap(({ text, how }) =>
        (text.match(/\d{2},\d{3}(?!,|\.\d)/g) ?? []).map((figure) => ({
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
      given: shown
        .filter((cell) => cell.columnHeads && /\d{4}|\d,\d{3}/.test(cell.shown))
        .map((cell) => ({
          figure: cell.shown,
          how: cell.how,
          label: at.get(`${cell.sheet}!${cell.rowHead?.row}:${cell.rowHead?.column}`) ?? "",
        })),
    };
  },
};

const keep = process.env.GIVEN_FILES_KEEP;
const office = process.env.GIVEN_FILES_OFFICE ? findLibreOffice() : undefined;

test.runIf(office).each(Object.keys(PRINTED))("%s", { timeout: 3_600_000 }, async (kind) => {
  if (!office) return;
  const make = PRINTED[kind] as (typeof PRINTED)[string];
  const out: string[] = [];
  const found: (TextFinding & { seed: number })[] = [];
  let figures = 0;
  let onPages = 0;
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  for (let at = 0; at < seeds.length; at += 4) {
    const batch = await Promise.all(
      seeds.slice(at, at + 4).map(async (seed) => {
        const { name, bytes, given } = make(random(seed));
        return { seed, given, pdf: await printed(office, name, bytes) };
      }),
    );
    const paths = await Promise.all(
      batch.map(({ seed, pdf }) => writeSourceFile(folder, `given-${seed}.pdf`, pdf)),
    );
    const documents = await addAndProcess(core, paths, 120_000);
    for (const [index, { seed, given, pdf }] of batch.entries()) {
      const document = documents[index];
      if (!document || document.status !== "ready") {
        out.push(`${seed}: ${document?.status}`);
        continue;
      }
      const { pages } = await core.readDocumentText(document.id);
      const { findings, seen, printed: count } = await printFindings(pdf, given, pages);
      figures += given.length;
      onPages += count;
      if (findings.length > 0 && keep) {
        writeFileSync(`${keep}/given-${kind.replace(" ", "-")}-${seed}.pdf`, pdf);
        writeFileSync(
          `${keep}/given-${kind.replace(" ", "-")}-${seed}-read.txt`,
          pages.map((page) => page.text).join("\f"),
        );
      }
      const pick = random(seed + 1);
      const picked = seen.length > 0 ? Array.from({ length: 3 }, () => pick.pick(seen)) : [];
      for (const finding of [...findings, ...(await printedPlaces(core, document.id, picked))])
        found.push({ seed, ...finding });
    }
  }
  await core.close();
  report(kind.replace(" ", "-"), out, found, `${figures} figures, ${onPages} on the pages`);
});

function report(
  kind: string,
  out: string[],
  found: readonly (Omit<TextFinding, "fault"> & { fault: string; seed: number })[],
  seen: string,
) {
  const by = new Map<string, typeof found>();
  for (const each of found) {
    const key = `${each.fault} · ${kind === "xlsx" && each.fault.endsWith("label") ? "" : each.how}`;
    by.set(key, [...(by.get(key) ?? []), each]);
  }
  out.push(
    `${seeds.length} files, ${seen}, ${found.length} findings in ${new Set(found.map((f) => f.seed)).size} files`,
  );
  for (const [key, list] of [...by].sort((a, b) => b[1].length - a[1].length))
    out.push(
      `${list.length}\t${key}\t${list
        .slice(0, 3)
        .map((f) => `[${f.seed} ${f.where}] ${f.given} -> ${f.read}`)
        .join(" ;; ")}`,
    );
  writeFileSync(`/tmp/given-${kind}.txt`, out.join("\n"));
  writeFileSync(`/tmp/given-${kind}.jsonl`, found.map((each) => JSON.stringify(each)).join("\n"));
  expect(true).toBe(true);
}
