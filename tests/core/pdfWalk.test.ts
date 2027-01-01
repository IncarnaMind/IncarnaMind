import { expect, test } from "vitest";
import { readFigures } from "../../src/shared/figures";
import { normaliseText } from "../../src/shared/text";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { buildPdf, widthOf } from "../helpers/pdf";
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
        const expectedRow = row.join(" ");
        if (normaliseText(read).split(expectedRow).length !== 2)
          findings.push(
            `seed ${seed}: page ${at + 1} lost, joined or repeated ${expectedRow}: ${read}`,
          );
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
      const choice = random(seed);
      const amount = 1000 + Math.floor(choice.next() * 8000);
      const kept = `The quay handled ${amount} vessels this year.`;
      const changed = `The harbour earned ${amount} pounds this year.`;
      const first = { lines: [`The harbour report covers year ${2000 + seed}.`] };
      const second = {
        placed: [{ text: kept, x: 72, y: 500 }],
        size: choice.pick([
          [842, 595],
          [612, 792],
        ] as const),
      };
      const rotation = choice.pick([0, 90, 180, 270]);
      const third = { lines: [changed], rotation };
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
      const corrected = { lines: [changed.replace(String(amount), String(amount + 1))], rotation };
      await writeSourceFile(
        folder,
        `life-${seed}.pdf`,
        buildPdf([cover, first, second, corrected]),
      );
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      expect(
        await core.recheckCitation({
          mindId: null,
          documentId: document.id,
          contentHash: document.contentHash,
          quote: kept,
          pageFrom: 2,
          pageTo: 2,
          lookElsewhere: true,
        }),
        `seed ${seed}: the Citation opens the unchanged words on their new page`,
      ).toMatchObject({
        check: "not-found",
        elsewhere: { location: { kind: "page", from: 3, to: 3 } },
      });
      expect(
        await core.recheckCitation({
          mindId: null,
          documentId: document.id,
          contentHash: document.contentHash,
          quote: changed,
          pageFrom: 3,
          pageTo: 3,
        }),
        `seed ${seed}: the Citation does not stand on the corrected figure`,
      ).toMatchObject({ check: "not-found" });
      const after = await core.listAnnotations(document.id);
      expect(
        after.find((each) => each.id === stay.id),
        `seed ${seed}: the kept words moved to page 3`,
      ).toMatchObject({ missing: false, check: "found", pageFrom: 3 });
      expect(
        after.find((each) => each.id === gone.id),
        `seed ${seed}: the old figure is gone`,
      ).toMatchObject({ missing: true, check: "not-found" });
      const remaining = choice.pick([cover, first]);
      await writeSourceFile(folder, `life-${seed}.pdf`, buildPdf([remaining, second, corrected]));
      await core.reconcileDocuments();
      await waitForProcessing(core, [document.id]);
      expect(
        await core.recheckCitation({
          mindId: null,
          documentId: document.id,
          contentHash: document.contentHash,
          quote: kept,
          pageFrom: 2,
          pageTo: 2,
        }),
        `seed ${seed}: the Citation follows the words after a page is removed`,
      ).toMatchObject({ check: "found", pageFrom: 2, pageTo: 2 });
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
      for (const [at, sentence] of sentences.entries()) {
        const passages = await core.searchPassages(String(10000 + at), {
          mode: "keyword",
          documentIds: [document.id],
          limit: 20,
        });
        expect(
          passages.some((passage) => normaliseText(passage.text).includes(sentence)),
          `${count} pages: page ${at + 1}'s sentence is absent from Passages`,
        ).toBe(true);
      }
    }
  } finally {
    await core.close();
  }
});

test("selections across lines, columns and pages keep their own words and pages", {
  timeout,
}, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  try {
    for (const seed of seeds) {
      const amount = 1000 + Math.floor(random(seed).next() * 8000);
      const line = [`The ferry carried ${amount} passengers`, "during the summer."];
      const column = ["The northern quay opened in April", "and welcomed vessels in May."];
      const page = ["The council paid for the harbour repairs", "from its own reserves this year."];
      const place = (texts: readonly string[], x: number) =>
        texts.map((text, at) => ({ text, x, y: 720 - at * 15 }));
      const path = await writeSourceFile(
        folder,
        `quotes-${seed}.pdf`,
        buildPdf([
          {
            placed: [
              ...place([...line, column[0] ?? ""], 72),
              ...place([column[1] ?? "", page[0] ?? ""], 330),
            ],
          },
          { lines: [page[1] ?? ""] },
        ]),
      );
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error(`seed ${seed}: the PDF was not added`);
      for (const [name, parts, words, to] of [
        ["line", [{ unit: 1, text: line.join("\n") }], line.join(" "), 1],
        ["column", [{ unit: 1, text: column.join("\n") }], column.join(" "), 1],
        [
          "page",
          [
            { unit: 1, text: page[0] ?? "" },
            { unit: 2, text: page[1] ?? "" },
          ],
          page.join(" "),
          2,
        ],
      ] as const) {
        const citation = await core.citeSelection({ documentId: document.id, parts: [...parts] });
        expect(citation, `seed ${seed}: ${name} quote opens its pages`).toMatchObject({
          check: "found",
          location: { kind: "page", from: 1, to },
        });
        expect(
          normaliseText(citation.quote),
          `seed ${seed}: ${name} quote has only its words`,
        ).toBe(words);
      }
    }
  } finally {
    await core.close();
  }
});

test("running lines, footnotes and figures do not join a page's sentences", {
  timeout,
}, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  const findings: string[] = [];
  try {
    for (const seed of seeds) {
      const amount = (10000 + Math.floor(random(seed).next() * 8000)).toLocaleString("en-US");
      const body = `Net revenue was −€${amount} (12.5%) per m².`;
      const note = "1 The figures exclude the western quay.";
      const pages = Array.from({ length: 3 }, (_, at) => ({
        placed: [
          { text: "Harbour annual report", x: 72, y: 760, size: 9 },
          { text: body, x: 72, y: 700 },
          { text: note, x: 72, y: 126, size: 8 },
          { text: String(at + 1), x: 300, y: 40, size: 9 },
        ],
        drawn: [{ rule: [72, 140, 220, 140] as const, width: 0.5 }],
      }));
      const path = await writeSourceFile(
        folder,
        `headers-${seed}.pdf`,
        buildPdf(pages, {
          symbols: [{ as: "−", glyph: "minus", text: "−" }],
        }),
      );
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error(`seed ${seed}: the PDF was not added`);
      const read = await core.readDocumentText(document.id);
      expect(read.pages, `seed ${seed}: all three pages were read`).toHaveLength(3);
      for (const page of read.pages) {
        const lines = page.text.split("\n").map(normaliseText);
        if (!lines.includes(normaliseText(body)))
          findings.push(
            `seed ${seed}: page ${page.page} altered its figure or joined a running line: ${page.text}`,
          );
        if (!lines.includes(normaliseText(note)))
          findings.push(
            `seed ${seed}: page ${page.page} lost or joined its footnote: ${page.text}`,
          );
      }
    }
    expect(findings).toEqual([]);
  } finally {
    await core.close();
  }
});

test("a Citation does not guess between repeated words in a new PDF", {
  timeout: 60_000,
}, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  try {
    const quote = "The quay handled 432 vessels this year.";
    const path = await writeSourceFile(folder, "Repeated.pdf", buildPdf([{ lines: [quote] }]));
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The PDF was not added");
    await writeSourceFile(
      folder,
      "Repeated.pdf",
      buildPdf([{ lines: ["A new report cover."] }, { lines: [quote] }, { lines: [quote] }]),
    );
    await core.reconcileDocuments();
    await waitForProcessing(core, [document.id]);
    expect(
      await core.recheckCitation({
        mindId: null,
        documentId: document.id,
        contentHash: document.contentHash,
        quote,
        pageFrom: 1,
        pageTo: 1,
        lookElsewhere: true,
      }),
    ).toMatchObject({ check: "not-found", pageFrom: 1, pageTo: 1, elsewhere: { location: null } });
  } finally {
    await core.close();
  }
});

test("an empty page between text pages does not move their words", {
  timeout: 60_000,
}, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  try {
    const path = await writeSourceFile(
      folder,
      "Blank.pdf",
      buildPdf([
        { lines: ["The ferry leaves at noon."] },
        {},
        { lines: ["The ferry returns before dusk."] },
      ]),
    );
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The PDF was not added");
    const { pages } = await core.readDocumentText(document.id);
    expect(pages.map(({ page, text }) => [page, normaliseText(text)])).toEqual([
      [1, "The ferry leaves at noon."],
      [2, ""],
      [3, "The ferry returns before dusk."],
    ]);
    const citation = await core.citeSelection({
      documentId: document.id,
      parts: [{ unit: 3, text: "The ferry returns before dusk." }],
    });
    expect(citation).toMatchObject({ check: "found", pageFrom: 3, pageTo: 3 });
  } finally {
    await core.close();
  }
});

test("a raised footnote digit stays apart from its figure", { timeout }, async () => {
  const core = startCore(await createTempDataFolder());
  const folder = await createSourceFolder();
  try {
    for (const seed of seeds) {
      const amount = 1000 + Math.floor(random(seed).next() * 8000);
      const text = `Fees paid £${amount.toLocaleString("en-US")}`;
      const path = await writeSourceFile(
        folder,
        `raised-${seed}.pdf`,
        buildPdf([
          {
            placed: [
              { text, x: 72, y: 700, size: 10 },
              { text: "1", x: 72 + widthOf(text, 10), y: 703, size: 7 },
            ],
          },
        ]),
      );
      const [document] = await addAndProcess(core, [path]);
      if (!document) throw new Error(`seed ${seed}: the PDF was not added`);
      const { pages } = await core.readDocumentText(document.id);
      const read = pages[0]?.text ?? "";
      expect(read, `seed ${seed}: the raised footnote was lost`).toBe(`${text}¹`);
      expect(
        readFigures(read).map(({ value, footnote }) => [value, footnote]),
        `seed ${seed}: the footnote joined the amount`,
      ).toEqual([[amount, "¹"]]);
    }
  } finally {
    await core.close();
  }
});
