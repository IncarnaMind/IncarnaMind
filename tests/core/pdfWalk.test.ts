import { expect, test } from "vitest";
import { normaliseText } from "../../src/shared/text";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";
import { random } from "../helpers/random";

const [FIRST = 1, COUNT = 16] = (process.env.PDF_WALK ?? "1:16").split(":").map(Number);
if (!Number.isSafeInteger(FIRST) || FIRST < 0 || !Number.isSafeInteger(COUNT) || COUNT < 1)
  throw new Error('PDF_WALK must be "<first seed>:<count>"');
const seeds = Array.from({ length: COUNT }, (_, at) => FIRST + at);
const timeout = 60_000 + COUNT * 1_000;

test("words broken at a line end are read whole", { timeout }, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  const findings: string[] = [];
  try {
    for (const seed of seeds) {
      const noun = random(seed).pick(["harbour", "passenger", "waterfront", "accounting"]);
      const cut = Math.floor(noun.length / 2);
      const expected = `The ${noun} figures were checked.`;
      const path = await writeSourceFile(
        folder,
        `report-${seed}.pdf`,
        buildPdf([
          { lines: [`The ${noun.slice(0, cut)}-`, `${noun.slice(cut)} figures were checked.`] },
        ]),
      );
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error(`seed ${seed}: the PDF was not added`);
      const { pages } = await core.readDocumentText(document.id);
      const read = pages[0]?.text ?? "";
      if (normaliseText(read) !== expected)
        findings.push(`seed ${seed}: expected ${expected}; read ${read}`);
      const passages = await core.searchPassages(noun, {
        mode: "keyword",
        documentIds: [document.id],
      });
      const passage = passages.find((each) => normaliseText(each.text).includes(expected));
      if (!passage) findings.push(`seed ${seed}: a search for ${noun} did not find the sentence`);
      else {
        const citation = await core.citeSelection({
          documentId: document.id,
          parts: [{ unit: 1, text: `${noun.slice(0, cut)}-\n${noun.slice(cut)}` }],
        });
        if (
          citation.check !== "found" ||
          citation.location?.kind !== "page" ||
          citation.location.from !== 1
        )
          findings.push(
            `seed ${seed}: the quote ${noun} did not open on page 1: ${JSON.stringify(citation)}`,
          );
      }
    }
    expect(findings).toEqual([]);
  } finally {
    await core.close();
  }
});

test("the sentences in two columns read in their printed order", { timeout }, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  const findings: string[] = [];
  try {
    for (const seed of seeds) {
      const amount = 1200 + Math.floor(random(seed).next() * 800);
      const left = [
        `The harbour counted ${amount} boats.`,
        "The new quay opened in March.",
        "The western berth stayed closed.",
      ];
      const right = [
        "The ferry carried 410 passengers.",
        "The eastern pier opened in June.",
        "The work ended before winter.",
      ];
      const placed = [left, right].flatMap((column, at) =>
        column.map((text, line) => ({ text, x: at === 0 ? 60 : 320, y: 700 - line * 20 })),
      );
      const path = await writeSourceFile(folder, `columns-${seed}.pdf`, buildPdf([{ placed }]));
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error(`seed ${seed}: the PDF was not added`);
      const { pages } = await core.readDocumentText(document.id);
      const read = normaliseText(pages[0]?.text ?? "");
      const expected = [...left, ...right].join(" ");
      if (read !== expected) findings.push(`seed ${seed}: expected ${expected}; read ${read}`);
    }
    expect(findings).toEqual([]);
  } finally {
    await core.close();
  }
});

test("mixed language, figures and ligatures stay whole", { timeout }, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  const findings: string[] = [];
  try {
    for (const seed of seeds) {
      const amount = (10_000 + Math.floor(random(seed).next() * 90_000)).toLocaleString("en-US");
      const sentences = [
        `The final figure was -$${amount} (3.5%).`,
        "The office floor was finished in April.",
        `港口收入为${amount}元，Ferry占比为3.5%。`,
      ];
      const path = await writeSourceFile(
        folder,
        `figures-${seed}.pdf`,
        buildPdf([{ lines: sentences.slice(0, 2), chineseLines: sentences.slice(2) }], {
          symbols: [
            { as: "fi", glyph: "fi", text: "fi" },
            { as: "fl", glyph: "fl", text: "fl" },
          ],
        }),
      );
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error(`seed ${seed}: the PDF was not added`);
      const { pages } = await core.readDocumentText(document.id);
      const read = normaliseText(pages[0]?.text ?? "");
      const expected = normaliseText(sentences.join("\n"));
      if (read !== expected) findings.push(`seed ${seed}: expected ${expected}; read ${read}`);
    }
    expect(findings).toEqual([]);
  } finally {
    await core.close();
  }
});

test("a table continued on the next page keeps each row and its heading", { timeout }, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  const findings: string[] = [];
  try {
    for (const seed of seeds) {
      const value = 1000 + Math.floor(random(seed).next() * 8000);
      const headings = ["Item", "Income", "Cost"];
      const rows = [
        ["East", `${value}`, "500"],
        ["West", `${value + 1}`, "600"],
      ];
      const page = (row: string[]) => ({
        placed: [headings, row].flatMap((cells, line) =>
          cells.map((text, column) => ({ text, x: 72 + column * 140, y: 700 - line * 25 })),
        ),
      });
      const path = await writeSourceFile(folder, `table-${seed}.pdf`, buildPdf(rows.map(page)));
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error(`seed ${seed}: the PDF was not added`);
      const { pages } = await core.readDocumentText(document.id);
      for (const [at, row] of rows.entries()) {
        const read = pages[at]?.text ?? "";
        for (const cell of row)
          if (!read.includes(cell))
            findings.push(`seed ${seed}: page ${at + 1} lost ${cell}: ${read}`);
        const hasHeadings = headings.every(
          (heading) =>
            read.includes(heading) ||
            pages[at]?.label?.tables?.some((table) => table.headings.includes(heading)),
        );
        if (!hasHeadings)
          findings.push(`seed ${seed}: page ${at + 1} lost its table headings: ${read}`);
      }
    }
    expect(findings).toEqual([]);
  } finally {
    await core.close();
  }
});

test("a changed PDF keeps the right words and says when a highlight is gone", {
  timeout,
}, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  try {
    for (const seed of seeds) {
      const amount = 1000 + Math.floor(random(seed).next() * 8000);
      const kept = `The quay handled ${amount} vessels this year.`;
      const changed = `The harbour earned ${amount} pounds this year.`;
      const first = { lines: [`The harbour report covers year ${2000 + seed}.`] };
      const second = { placed: [{ text: kept, x: 72, y: 500 }], size: [842, 595] as const };
      const third = { lines: [changed], rotation: 90 };
      const path = await writeSourceFile(
        folder,
        `life-${seed}.pdf`,
        buildPdf([first, second, third]),
      );
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error(`seed ${seed}: the PDF was not added`);
      const stay = await core.createAnnotation({
        documentId: document.id,
        parts: [{ unit: 2, text: kept }],
        colour: "yellow",
      });
      const gone = await core.createAnnotation({
        documentId: document.id,
        parts: [{ unit: 3, text: changed }],
        colour: "pink",
      });
      const cover = { lines: ["A new report cover."] };
      await writeSourceFile(
        folder,
        `life-${seed}.pdf`,
        buildPdf([
          cover,
          first,
          second,
          { lines: [changed.replace(String(amount), String(amount + 1))], rotation: 90 },
        ]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      const after = await core.listAnnotations(document.id);
      expect(
        after.find((each) => each.id === stay.id),
        `seed ${seed}: the kept words moved to page 3`,
      ).toMatchObject({ missing: false, check: "found", pageFrom: 3 });
      expect(
        after.find((each) => each.id === gone.id),
        `seed ${seed}: the old figure is gone`,
      ).toMatchObject({ missing: true, check: "not-found" });
      await writeSourceFile(folder, `life-${seed}.pdf`, buildPdf([cover, second]));
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      const removed = await core.listAnnotations(document.id);
      expect(
        removed.find((each) => each.id === stay.id),
        `seed ${seed}: the kept words moved to page 2`,
      ).toMatchObject({ missing: false, check: "found", pageFrom: 2 });
      expect(
        removed.find((each) => each.id === gone.id),
        `seed ${seed}: the removed words stay missing`,
      ).toMatchObject({ missing: true, check: "not-found" });
    }
  } finally {
    await core.close();
  }
});

test("every page of a short or long PDF is read on its own page", {
  timeout: 120_000,
}, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  try {
    for (const count of [1, 30, 300]) {
      const sentences = Array.from(
        { length: count },
        (_, at) => `The harbour ledger records ${10000 + at} vessels.`,
      );
      const path = await writeSourceFile(
        folder,
        `length-${count}.pdf`,
        buildPdf(sentences.map((text) => ({ lines: [text] }))),
      );
      const [document] = await addAndProcess(core, [path], 90_000);
      if (!document) throw new Error(`${count} pages: the PDF was not added`);
      const { pages } = await core.readDocumentText(document.id);
      expect(
        pages.map(({ page, text }) => [page, normaliseText(text)]),
        `${count} pages: a sentence was lost or put on another page`,
      ).toEqual(sentences.map((sentence, at) => [at + 1, sentence]));
    }
  } finally {
    await core.close();
  }
});
