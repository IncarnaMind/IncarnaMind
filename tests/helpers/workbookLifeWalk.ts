/**
 * One seeded walk of a workbook's whole life:
 *   (a) add and read (every visible cell's shown value, number formats, cross-sheet formulas,
 *       chart series, and hidden sheets/rows/columns as the setting says);
 *   (b) change outside the app as Excel saves it (figure corrected, row added in middle,
 *       column removed, sheet renamed, moved, hidden, or new hidden sheet) and re-read,
 *       rechecking Citations to cells that stayed still vs cells that changed or disappeared;
 *   (c) check a Note and a Word report against the workbook before and after the change with the
 *       scripted model so no mark stands silently on a figure the workbook no longer holds;
 *   (d) export through every workbook writer (comparison, figure schedule, direct writeXlsx)
 *       and read back with both `readWorkbook` and raw XML.
 */
import { writeFile } from "node:fs/promises";
import type { CitationRecheck, Core, Document, DocumentText, RecheckResult } from "../../src/core";
import { cellIndex } from "../../src/core/documents/formats/sheetLayout";
import { readWorkbook } from "../../src/core/documents/formats/xlsx";
import {
  readWorkbookChartPart,
  workedCellMapFromUnits,
} from "../../src/core/documents/formats/xlsxChartSource";
import { openPackage } from "../../src/core/documents/formats/zip";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { columnName, repeatedLines } from "../../src/shared/units";
import { checkingModel, type Plan } from "./checks";
import { createTempDataFolder, startCore } from "./core";
import {
  addAndProcess,
  createSourceFolder,
  linkAndProcess,
  waitForProcessing,
  writeSourceFile,
} from "./documents";
import { checkFile } from "./fileChecks";
import { connectToMind } from "./mindClient";
import { note, readMind, writeMind } from "./minds";
import { scriptedModels } from "./models";
import { random } from "./random";
import { wordFile, paragraph as wordParagraph } from "./word";
import {
  type BuiltLifeBook,
  buildLifeBook,
  createLifeModel,
  type ExpectedCell,
  type MutationKind,
  mutateLifeModel,
} from "./workbookLifeBook";
import { checkAllWorkbookExports } from "./workbookLifeExport";

export interface WorkbookLifeResult {
  seed: number;
  language: "en" | "zh-CN";
  mutations: MutationKind[];
  faults: string[];
}

type Page = DocumentText["pages"][number];
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const checked = (result: RecheckResult): CitationRecheck => {
  if ("keptInside" in result) throw new Error("Unexpected keptInside on recheck.");
  return result;
};

/** Extracts read cells from `readDocumentText` pages keyed by `sheet!row:col`. */
function indexReadPages(
  pages: readonly Page[],
): Map<string, { text: string; page: Page; line: number }> {
  const out = new Map<string, { text: string; page: Page; line: number }>();
  for (const page of pages) {
    if (page.kind !== "rows") continue;
    const { sheet = "", rows = [], column = 0 } = page.label ?? {};
    page.text.split("\n").forEach((line, at) => {
      if (at < repeatedLines(page.label)) return;
      line.split("\t").forEach((text, offset) => {
        if (text.trim() === "") return;
        const key = `${sheet}!${rows[at] ?? 0}:${column + offset}`;
        out.set(key, { text: oneLine(text), page, line: at });
      });
    });
  }
  return out;
}

/** Verifies every expected visible (or hidden-when-on) cell matches `readDocumentText` + `readWorkbook`. */
async function checkBookReading(
  label: string,
  book: BuiltLifeBook,
  pages: readonly Page[],
  doc: Document,
  readHidden: boolean,
): Promise<string[]> {
  const faults: string[] = [];
  const indexed = indexReadPages(pages);
  const expected: ExpectedCell[] = readHidden
    ? [...book.visibleCells, ...book.hiddenCells]
    : book.visibleCells;

  for (const cell of expected) {
    const key = `${cell.sheet}!${cell.row}:${cell.column}`;
    const ref = `${cell.sheet}!${columnName(cell.column)}${cell.row}`;
    if (cell.worked) {
      const cellRef = `${columnName(cell.column)}${cell.row}`;
      const workedVal = pages.find(
        (p) => p.label?.sheet === cell.sheet && p.label.worked?.[cellRef],
      )?.label?.worked?.[cellRef];
      if (!workedVal) {
        faults.push(`${label}: worked formula ${ref} was not computed (expected ${cell.shown})`);
      } else if (oneLine(workedVal) !== oneLine(cell.shown)) {
        faults.push(
          `${label}: worked formula ${ref} gave ${JSON.stringify(workedVal)}, expected ${JSON.stringify(cell.shown)}`,
        );
      }
      continue;
    }
    const found = indexed.get(key);
    if (!found) {
      faults.push(
        `${label}: cell ${ref} (${JSON.stringify(cell.shown)}) missing from readDocumentText`,
      );
    } else if (found.text !== oneLine(cell.shown)) {
      faults.push(
        `${label}: cell ${ref} read ${JSON.stringify(found.text)}, expected ${JSON.stringify(cell.shown)}`,
      );
    }
  }

  // Hidden sheets check: when hidden sheets are off, hidden sheets must be named in unreadParts and absent from pages.
  const actualHidden = [...(doc.unreadParts?.hiddenSheets ?? [])].sort();
  const wantHidden = readHidden ? [] : [...book.hiddenSheets].sort();
  if (actualHidden.join("|") !== wantHidden.join("|")) {
    faults.push(
      `${label}: unreadParts.hiddenSheets=${JSON.stringify(actualHidden)}, expected ${JSON.stringify(wantHidden)}`,
    );
  }
  if (!readHidden) {
    for (const hs of book.hiddenSheets) {
      if (pages.some((p) => p.label?.sheet === hs)) {
        faults.push(
          `${label}: hidden sheet ${hs} leaked into readDocumentText while hidden sheets are off`,
        );
      }
    }
  }

  // Hidden rows (by hand) must be reported in page.label.hiddenRows.
  for (const [sheet, wantRows] of Object.entries(book.hiddenRowsBySheet)) {
    const gotRows = [
      ...new Set(
        pages.flatMap((p) => (p.label?.sheet === sheet ? (p.label.hiddenRows ?? []) : [])),
      ),
    ].sort((a, b) => a - b);
    const sortedWant = [...wantRows].sort((a, b) => a - b);
    if (gotRows.join(",") !== sortedWant.join(",")) {
      faults.push(
        `${label}: ${sheet} hiddenRows=${JSON.stringify(gotRows)}, expected ${JSON.stringify(sortedWant)}`,
      );
    }
  }

  // Verify `readWorkbook` hidden columns and chart series (skipping hidden rows via plotVisOnly=1).
  const parsed = await readWorkbook(new Uint8Array(book.bytes), undefined, {}, readHidden);
  for (const [sheetName, cols] of Object.entries(book.hiddenColsBySheet)) {
    const sheet = parsed.sheets.find((s) => s.name === sheetName);
    if (!sheet) {
      faults.push(`${label}: readWorkbook missing sheet ${sheetName}`);
      continue;
    }
    for (const col of cols) {
      if (sheet.layout?.columns.get(col)?.hidden !== true) {
        faults.push(
          `${label}: ${sheetName} hidden column ${columnName(col)} not marked hidden in layout`,
        );
      }
    }
    // Check a formatted visible cell's layout.shown matches too.
    const mutableCell = book.visibleCells.find(
      (c) => c.sheet === sheetName && c.row === book.places.mutableRow && c.column === 1,
    );
    if (mutableCell) {
      const shown =
        sheet.layout?.shown.get(cellIndex(mutableCell.row, mutableCell.column))?.text ??
        sheet.cells.find((c) => c.row === mutableCell.row && c.column === mutableCell.column)
          ?.value ??
        "";
      if (oneLine(shown) !== oneLine(mutableCell.shown)) {
        faults.push(
          `${label}: readWorkbook layout.shown at ${sheetName}!B${mutableCell.row} gave ${JSON.stringify(shown)}, expected ${JSON.stringify(mutableCell.shown)}`,
        );
      }
    }
  }

  // Verify embedded chart reads visible series accurately (excluding hidden row).
  const pkg = openPackage(new Uint8Array(book.bytes));
  const detailSheet = parsed.sheets.find((s) => s.name === book.chart.sheet);
  const chartPart = detailSheet?.layout?.drawings.find((d) => d.kind === "chart")?.chartPart;
  if (!chartPart) {
    faults.push(`${label}: chart missing from ${book.chart.sheet}`);
  } else {
    const worked = workedCellMapFromUnits(
      pages.map((p) => ({
        label: p.label ?? null,
      })),
    );
    const chartRes = await readWorkbookChartPart(pkg, chartPart, parsed, worked);
    if (chartRes.kind !== "chart") {
      faults.push(`${label}: chart could not be read (${chartRes.kind})`);
    } else {
      const series = chartRes.data.series[0];
      const cats = chartRes.data.categories ?? [];
      if (cats.join("|") !== book.chart.categories.join("|")) {
        faults.push(
          `${label}: chart categories=${JSON.stringify(cats)}, expected ${JSON.stringify(book.chart.categories)}`,
        );
      }
      const vals = series?.values ?? [];
      if (
        vals.length !== book.chart.values.length ||
        vals.some((v, i) => v === null || Math.abs(v - (book.chart.values[i] ?? 0)) > 1e-6)
      ) {
        faults.push(
          `${label}: chart values=${JSON.stringify(vals)}, expected ${JSON.stringify(book.chart.values)}`,
        );
      }
    }
  }

  return faults;
}

/** Picks a deterministic set of mutations for this seed so all 7 mutation kinds get thorough coverage. */
function mutationsForSeed(seed: number, rng: ReturnType<typeof random>): MutationKind[] {
  const structural: MutationKind[] = [
    "row-added-middle",
    "column-removed",
    "sheet-renamed",
    "sheet-moved",
    "sheet-hidden",
    "new-hidden-sheet",
  ];
  // Always rotate through every structural mutation systematically, plus combine a second mutation half the time.
  const primary = structural[seed % structural.length] as MutationKind;
  const out: MutationKind[] = ["figure-corrected", primary];
  if (rng.next() < 0.5) {
    const extra = rng.pick(structural.filter((m) => m !== primary));
    out.push(extra);
  }
  return out;
}

/** Runs one complete seeded workbook life walk (Steps a, b, c, d). */
export async function walkWorkbookLife(seed: number): Promise<WorkbookLifeResult> {
  const rng = random(seed);
  const initialModel = createLifeModel(rng);
  const book1 = buildLifeBook(initialModel);
  const mutations = mutationsForSeed(seed, rng);
  const nextModel = mutateLifeModel(initialModel, mutations, rng);
  const book2 = buildLifeBook(nextModel);

  const faults: string[] = [];
  const plans: Record<string, Plan> = {};
  const model = checkingModel(plans);
  const core: Core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });

  try {
    await core.updateSettings({ user: { language: initialModel.language } });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });

    const library = await createSourceFolder();
    const bookName =
      initialModel.language === "zh-CN" ? `财务账目-${seed}.xlsx` : `Accounts-${seed}.xlsx`;
    const bookPath = await writeSourceFile(library, bookName, book1.bytes);
    const [initialDoc] = await linkAndProcess(core, library);
    if (initialDoc?.status !== "ready") {
      faults.push(`(a) initial add failed: status=${initialDoc?.status ?? "missing"}`);
      return { seed, language: initialModel.language, mutations, faults };
    }

    // === Step (a): Add, read, check visible cells + formats + chart + hidden setting ===
    const pages1 = (await core.readDocumentText(initialDoc.id)).pages;
    faults.push(
      ...(await checkBookReading("(a) initial hidden-off", book1, pages1, initialDoc, false)),
    );

    // Verify hidden sheet marker is NOT searchable while hidden sheets are off.
    const hiddenOffHits = await core.searchPassages(initialModel.hiddenMarker, {
      mode: "keyword",
      documentIds: [initialDoc.id],
    });
    if (hiddenOffHits.some((h) => h.text.includes(initialModel.hiddenMarker))) {
      faults.push(
        `(a) hidden sheet marker ${initialModel.hiddenMarker} found while hidden sheets are off`,
      );
    }

    // Turn hidden sheets ON -> hidden sheet cells must be read & searchable.
    await core.readHiddenSheets(initialDoc.id, true);
    const [docHiddenOn] = await waitForProcessing(core, [initialDoc.id]);
    if (docHiddenOn?.status !== "ready") {
      faults.push(`(a) readHiddenSheets(true) failed: status=${docHiddenOn?.status ?? "missing"}`);
    } else {
      const pagesOn = (await core.readDocumentText(initialDoc.id)).pages;
      faults.push(...(await checkBookReading("(a) hidden-on", book1, pagesOn, docHiddenOn, true)));
      const hiddenOnHits = await core.searchPassages(initialModel.hiddenMarker, {
        mode: "keyword",
        documentIds: [initialDoc.id],
      });
      if (!hiddenOnHits.some((h) => h.text.includes(initialModel.hiddenMarker))) {
        faults.push(
          `(a) hidden sheet marker ${initialModel.hiddenMarker} not searchable when hidden sheets are on`,
        );
      }
    }

    // Turn hidden sheets back OFF -> hidden sheet must leave search again.
    await core.readHiddenSheets(initialDoc.id, false);
    const [docHiddenOff] = await waitForProcessing(core, [initialDoc.id]);
    if (docHiddenOff?.status !== "ready") {
      faults.push(
        `(a) readHiddenSheets(false) failed: status=${docHiddenOff?.status ?? "missing"}`,
      );
      return { seed, language: initialModel.language, mutations, faults };
    }
    const afterOffHits = await core.searchPassages(initialModel.hiddenMarker, {
      mode: "keyword",
      documentIds: [initialDoc.id],
    });
    if (afterOffHits.some((h) => h.text.includes(initialModel.hiddenMarker))) {
      faults.push(
        `(a) hidden sheet marker ${initialModel.hiddenMarker} remained searchable after turning hidden sheets off`,
      );
    }

    // === Prepare Citations before Step (b) ===
    const pagesBefore = (await core.readDocumentText(initialDoc.id)).pages;
    const indexedBefore = indexReadPages(pagesBefore);

    const citeCellRow = async (sheet: string, row: number, col: number) => {
      const entry = indexedBefore.get(`${sheet}!${row}:${col}`);
      if (!entry) return null;
      const line = entry.page.text.split("\n")[entry.line] ?? "";
      return core.citeSelection({
        documentId: initialDoc.id,
        parts: [{ unit: entry.page.page, text: line }],
      });
    };

    // 1. Mutable key figure row on Detail (will change figure).
    const mutableCite = await citeCellRow(book1.model.detailName, book1.places.mutableRow, 1);
    // 2. Stable row on Detail (label + amount columns: untouched by column-removed, may shift row
    //    on row-added-middle, and may change sheet name/order on sheet-renamed / sheet-moved).
    const stableEntry = indexedBefore.get(`${book1.model.detailName}!${book1.places.stableRow}:1`);
    const stablePair = stableEntry
      ? (stableEntry.page.text.split("\n")[stableEntry.line] ?? "")
          .split("\t")
          .slice(0, 2)
          .join("\t")
      : "";
    const stableDetailCite =
      stableEntry && stablePair
        ? await core.citeSelection({
            documentId: initialDoc.id,
            parts: [{ unit: stableEntry.page.page, text: stablePair }],
          })
        : null;
    // 3. Untouched static row on Summary (always stays on Summary row 6, even when sheets move).
    const summaryStaticCite = await citeCellRow(
      book1.model.summaryName,
      book1.places.summaryStaticRow,
      1,
    );
    // 4. Extra sheet row (becomes hidden when `sheet-hidden` runs).
    const extraCite = await citeCellRow(book1.model.extraName, book1.places.extraRow, 1);
    // 5. Date cell alone on Detail row 7 (removed when `column-removed` runs).
    const dateEntry = indexedBefore.get(`${book1.model.detailName}!${book1.places.dateRow}:4`);
    const dateCite = dateEntry
      ? await core.citeSelection({
          documentId: initialDoc.id,
          parts: [{ unit: dateEntry.page.page, text: book1.places.dateShown }],
        })
      : null;

    if (
      mutableCite?.check !== "found" ||
      stableDetailCite?.check !== "found" ||
      summaryStaticCite?.check !== "found" ||
      extraCite?.check !== "found"
    ) {
      faults.push(
        `(b) initial citations failed: mutable=${mutableCite?.check} stable=${stableDetailCite?.check} summary=${summaryStaticCite?.check} extra=${extraCite?.check}`,
      );
    }

    // === Step (c) BEFORE change: Check a Note AND a Word report against the workbook ===
    const folder = await core.createLibraryGroup({ name: `Check-${seed}`, description: "" });
    await core.assignDocumentGroup(initialDoc.id, folder.id);

    const mutableSentence =
      initialModel.language === "zh-CN"
        ? `${book1.places.mutableLabel}的收入为 ${book1.places.mutableShown}。`
        : `${book1.places.mutableLabel} revenue was ${book1.places.mutableShown}.`;
    const totalSentence =
      initialModel.language === "zh-CN"
        ? `合并总收入为 ${book1.places.summaryTotalShown}。`
        : `Combined revenue totalled ${book1.places.summaryTotalShown}.`;
    const staticSentence =
      initialModel.language === "zh-CN"
        ? `${book1.model.summaryStaticLabel}为 ${book1.places.summaryStaticShown}。`
        : `${book1.model.summaryStaticLabel} was ${book1.places.summaryStaticShown}.`;

    const mutableLineBefore =
      indexedBefore
        .get(`${book1.model.detailName}!${book1.places.mutableRow}:1`)
        ?.page.text.split("\n")[
        indexedBefore.get(`${book1.model.detailName}!${book1.places.mutableRow}:1`)?.line ?? 0
      ] ?? book1.places.mutableShown;
    const summaryTotalLineBefore =
      indexedBefore
        .get(`${book1.model.summaryName}!${book1.places.summaryTotalRow}:0`)
        ?.page.text.split("\n")[
        indexedBefore.get(`${book1.model.summaryName}!${book1.places.summaryTotalRow}:0`)?.line ?? 0
      ] ?? book1.places.summaryTotalShown;
    const staticLineBefore =
      indexedBefore
        .get(`${book1.model.summaryName}!${book1.places.summaryStaticRow}:1`)
        ?.page.text.split("\n")[
        indexedBefore.get(`${book1.model.summaryName}!${book1.places.summaryStaticRow}:1`)?.line ??
          0
      ] ?? book1.places.summaryStaticShown;

    const extraSentence =
      initialModel.language === "zh-CN"
        ? `${book1.model.extraMarker}的金额为 ${book1.places.extraShown}。`
        : `${book1.model.extraMarker} amount was ${book1.places.extraShown}.`;
    const extraLineBefore =
      indexedBefore
        .get(`${book1.model.extraName}!${book1.places.extraRow}:1`)
        ?.page.text.split("\n")[
        indexedBefore.get(`${book1.model.extraName}!${book1.places.extraRow}:1`)?.line ?? 0
      ] ?? book1.places.extraShown;
    const checkExtra = mutations.includes("sheet-hidden");

    plans[mutableSentence] = {
      verdict: "supported",
      quote: mutableLineBefore,
      says: `Matches ${book1.places.mutableShown}.`,
    };
    plans[totalSentence] = {
      verdict: "supported",
      quote: summaryTotalLineBefore,
      says: `Matches ${book1.places.summaryTotalShown}.`,
    };
    plans[staticSentence] = {
      verdict: "supported",
      quote: staticLineBefore,
      says: `Matches ${book1.places.summaryStaticShown}.`,
    };
    if (checkExtra) {
      plans[extraSentence] = {
        verdict: "supported",
        quote: extraLineBefore,
        says: `Matches ${book1.places.extraShown}.`,
      };
    }

    // Note checked before workbook changes.
    const mind = await core.createMind({ title: `Note-${seed}`, folderId: folder.id });
    const mindClient = await connectToMind(core, mind.id);
    const sentences = [
      mutableSentence,
      totalSentence,
      staticSentence,
      ...(checkExtra ? [extraSentence] : []),
    ];
    writeMind(
      mindClient,
      sentences.map((s) => note(s)),
    );
    await mindClient.settled();
    const noteBeforeRes = await core.checkMind({
      requestId: `note-before-${seed}`,
      mindId: mind.id,
      mode: "changed",
    });
    await mindClient.settled();
    if (noteBeforeRes.kind !== "checked" || noteBeforeRes.checked < sentences.length) {
      faults.push(
        `(c) note check before change did not check all ${sentences.length} claims: ${JSON.stringify(noteBeforeRes)}`,
      );
    }

    // Word report checked before workbook changes.
    const reportFolder = await createSourceFolder();
    const reportPath = await writeSourceFile(
      reportFolder,
      `Report-${seed}.docx`,
      wordFile({ body: sentences.map((s) => wordParagraph(s)).join("") }),
    );
    const [reportDoc] = await addAndProcess(core, [reportPath]);
    if (reportDoc?.status !== "ready") {
      faults.push(`(c) Word report failed to add: ${reportDoc?.status ?? "missing"}`);
      return { seed, language: initialModel.language, mutations, faults };
    }
    await core.assignDocumentGroup(reportDoc.id, folder.id);
    const wordBefore = await checkFile(core, reportDoc.id);
    if (wordBefore.start.kind !== "app" || !wordBefore.client) {
      faults.push(`(c) Word report check before change failed: ${wordBefore.start.kind}`);
      return { seed, language: initialModel.language, mutations, faults };
    }
    await wordBefore.client.settled();
    const wordSpansBefore = claimSpans(readMind(wordBefore.client), null);
    if (
      wordSpansBefore.find((s) => s.sentence.text.trim() === mutableSentence)?.check.state !==
      "supported"
    ) {
      faults.push(`(c) Word report mutable claim was not supported before workbook change`);
    }

    // === Step (b): Save mutated workbook externally on disk & reconcile ===
    await writeFile(bookPath, book2.bytes);
    await core.reconcileDocuments();
    const [updatedDoc] = await waitForProcessing(core, [initialDoc.id]);
    if (updatedDoc?.status !== "ready") {
      faults.push(
        `(b) mutated workbook failed to re-read: status=${updatedDoc?.status ?? "missing"}`,
      );
      return { seed, language: initialModel.language, mutations, faults };
    }
    if (updatedDoc.contentHash === initialDoc.contentHash) {
      faults.push(`(b) mutated workbook kept old contentHash after external edit`);
    }

    const pagesAfter = (await core.readDocumentText(initialDoc.id)).pages;
    faults.push(
      ...(await checkBookReading("(b) after edit", book2, pagesAfter, updatedDoc, false)),
    );

    // Recheck Citations!
    // 1. Summary static row (always untouched & visible, even if sheet moved): MUST stay found at Summary row 6!
    if (summaryStaticCite) {
      const rSummary = checked(
        await core.recheckCitation({
          mindId: null,
          documentId: initialDoc.id,
          contentHash: summaryStaticCite.contentHash,
          pageFrom: summaryStaticCite.pageFrom,
          pageTo: summaryStaticCite.pageTo,
          location: summaryStaticCite.location,
          quote: summaryStaticCite.quote,
        }),
      );
      if (
        rSummary.check !== "found" ||
        rSummary.location?.kind !== "rows" ||
        rSummary.location.sheet !== book2.model.summaryName ||
        rSummary.location.from !== book2.places.summaryStaticRow
      ) {
        faults.push(
          `(b) stable Summary citation did not stay on ${book2.model.summaryName} row ${book2.places.summaryStaticRow}: got ${rSummary.check} ${JSON.stringify(rSummary.location)}`,
        );
      }
    }

    // 2. Detail stable row: MUST stay found on its updated sheet name and row across every
    //    mutation (including sheet-renamed alone and combined with moved/row-added/column-removed/hidden).
    if (stableDetailCite) {
      const rStable = checked(
        await core.recheckCitation({
          mindId: null,
          documentId: initialDoc.id,
          contentHash: stableDetailCite.contentHash,
          pageFrom: stableDetailCite.pageFrom,
          pageTo: stableDetailCite.pageTo,
          location: stableDetailCite.location,
          quote: stableDetailCite.quote,
        }),
      );
      if (
        rStable.check !== "found" ||
        rStable.location?.kind !== "rows" ||
        rStable.location.sheet !== book2.model.detailName ||
        rStable.location.from !== book2.places.stableRow
      ) {
        faults.push(
          `(b) untouched Detail citation did not land on ${book2.model.detailName} row ${book2.places.stableRow}: got ${rStable.check} ${JSON.stringify(rStable.location)}`,
        );
      }
    }

    // 3. Mutable figure row (figure was corrected): MUST NOT still say found!
    if (mutableCite) {
      const rMutable = checked(
        await core.recheckCitation({
          mindId: null,
          documentId: initialDoc.id,
          contentHash: mutableCite.contentHash,
          pageFrom: mutableCite.pageFrom,
          pageTo: mutableCite.pageTo,
          location: mutableCite.location,
          quote: mutableCite.quote,
        }),
      );
      if (rMutable.check === "found") {
        faults.push(
          `(b) citation to corrected figure (${book1.places.mutableShown} -> ${book2.places.mutableShown}) still says found at ${JSON.stringify(rMutable.location)}`,
        );
      }
    }

    // 4. Removed Date column cell: when `column-removed` ran, MUST say not-found!
    if (dateCite && mutations.includes("column-removed")) {
      const rDate = checked(
        await core.recheckCitation({
          mindId: null,
          documentId: initialDoc.id,
          contentHash: dateCite.contentHash,
          pageFrom: dateCite.pageFrom,
          pageTo: dateCite.pageTo,
          location: dateCite.location,
          quote: dateCite.quote,
        }),
      );
      if (rDate.check === "found") {
        faults.push(
          `(b) citation to removed Date column cell (${book1.places.dateShown}) still says found at ${JSON.stringify(rDate.location)}`,
        );
      }
    }

    // 5. Extra sheet row: when `sheet-hidden` ran, MUST report cant-check (hidden-sheet); otherwise MUST stay found!
    if (extraCite) {
      const rExtra = checked(
        await core.recheckCitation({
          mindId: null,
          documentId: initialDoc.id,
          contentHash: extraCite.contentHash,
          pageFrom: extraCite.pageFrom,
          pageTo: extraCite.pageTo,
          location: extraCite.location,
          quote: extraCite.quote,
        }),
      );
      if (mutations.includes("sheet-hidden")) {
        if (rExtra.check !== "cant-check" || rExtra.checkReason !== "hidden-sheet") {
          faults.push(
            `(b) citation to newly hidden sheet ${book2.model.extraName} gave ${rExtra.check}/${rExtra.checkReason}, expected cant-check/hidden-sheet`,
          );
        }
      } else if (
        rExtra.check !== "found" ||
        rExtra.location?.kind !== "rows" ||
        rExtra.location.sheet !== book2.model.extraName ||
        rExtra.location.from !== book2.places.extraRow
      ) {
        faults.push(
          `(b) untouched Extra citation did not stay on ${book2.model.extraName} row ${book2.places.extraRow}: got ${rExtra.check} ${JSON.stringify(rExtra.location)}`,
        );
      }
    }

    // === Step (c) AFTER change: Neither Note nor Word report may silently keep supported without telling User ===
    // 1. Before rechecking, User MUST be told the check is out of date / needs recheck!
    const notePlanAfter = await core.planMindCheck(mind.id, "changed");
    if (notePlanAfter.kind !== "ready") {
      faults.push(
        `(c) Note planMindCheck after workbook change returned ${notePlanAfter.kind}, expected ready (old supported mark stood silently)`,
      );
    }
    const [noteStateAfter, wordStateAfter] = await core.checkStates([
      { kind: "note", mindId: mind.id },
      { kind: "file", documentId: reportDoc.id },
    ]);
    if (!noteStateAfter?.outdated || noteStateAfter.outdated < 1) {
      faults.push(
        `(c) Note checkStates.outdated=${noteStateAfter?.outdated ?? 0} after workbook changed (expected >= 1)`,
      );
    }
    if (!wordStateAfter?.outdated || wordStateAfter.outdated < 1) {
      faults.push(
        `(c) Word report checkStates.outdated=${wordStateAfter?.outdated ?? 0} after workbook changed (expected >= 1)`,
      );
    }
    const scheduleAfter = await core.getFigureSchedule(mind.id);
    const mutableSchedRow = scheduleAfter.rows.find(
      (r) => r.reading.chars === book1.places.mutableShown,
    );
    if (mutableSchedRow && mutableSchedRow.shown.state === "supported") {
      faults.push(
        `(c) Figure schedule still shows supported for ${book1.places.mutableShown} after workbook changed to ${book2.places.mutableShown}`,
      );
    }

    // 2. Recheck both Note and Word report -> scripted model sees the new workbook figure and marks mutableSentence contradicted!
    const indexedAfter = indexReadPages(pagesAfter);
    const mutableEntryAfter = indexedAfter.get(
      `${book2.model.detailName}!${book2.places.mutableRow}:1`,
    );
    const mutableLineAfter = mutableEntryAfter
      ? (mutableEntryAfter.page.text.split("\n")[mutableEntryAfter.line] ??
        book2.places.mutableShown)
      : book2.places.mutableShown;
    const summaryTotalEntryAfter = indexedAfter.get(
      `${book2.model.summaryName}!${book2.places.summaryTotalRow}:0`,
    );
    const summaryTotalLineAfter = summaryTotalEntryAfter
      ? (summaryTotalEntryAfter.page.text.split("\n")[summaryTotalEntryAfter.line] ??
        book2.places.summaryTotalShown)
      : book2.places.summaryTotalShown;
    plans[mutableSentence] = {
      verdict: "contradicted",
      quote: mutableLineAfter,
      says: `Workbook now states ${book2.places.mutableShown}, not ${book1.places.mutableShown}.`,
      change: { from: book1.places.mutableShown, to: book2.places.mutableShown },
    };
    plans[totalSentence] = {
      verdict: "contradicted",
      quote: summaryTotalLineAfter,
      says: `Combined total is now ${book2.places.summaryTotalShown}, not ${book1.places.summaryTotalShown}.`,
      change: { from: book1.places.summaryTotalShown, to: book2.places.summaryTotalShown },
    };
    if (checkExtra) {
      plans[extraSentence] = {
        verdict: "unsupported",
        says: `Sheet ${book2.model.extraName} is hidden and no longer read.`,
      };
    }

    const noteRecheck = await core.checkMind({
      requestId: `note-after-${seed}`,
      mindId: mind.id,
      mode: "changed",
    });
    await mindClient.settled();
    if (noteRecheck.kind !== "checked") {
      faults.push(`(c) Note recheck failed: ${JSON.stringify(noteRecheck)}`);
    } else {
      const spansAfter = claimSpans(readMind(mindClient), null);
      const mutSpan = spansAfter.find((s) => s.sentence.text.trim() === mutableSentence);
      const totSpan = spansAfter.find((s) => s.sentence.text.trim() === totalSentence);
      const statSpan = spansAfter.find((s) => s.sentence.text.trim() === staticSentence);
      if (mutSpan?.check.state !== "contradicted") {
        faults.push(
          `(c) Note mutable claim after recheck is ${mutSpan?.check.state}, expected contradicted`,
        );
      }
      if (totSpan?.check.state !== "contradicted") {
        faults.push(
          `(c) Note cross-sheet total claim after recheck is ${totSpan?.check.state}, expected contradicted`,
        );
      }
      if (statSpan?.check.state !== "supported") {
        faults.push(
          `(c) Note static claim after recheck is ${statSpan?.check.state}, expected supported`,
        );
      }
      if (checkExtra) {
        const exSpan = spansAfter.find((s) => s.sentence.text.trim() === extraSentence);
        if (exSpan?.check.state === "supported") {
          faults.push(
            `(c) Note claim on newly hidden sheet ${book2.model.extraName} stayed supported`,
          );
        }
      }
    }

    const wordAfter = await checkFile(core, reportDoc.id);
    if (wordAfter.start.kind !== "app" || !wordAfter.client) {
      faults.push(`(c) Word report recheck failed: ${wordAfter.start.kind}`);
    } else {
      await wordAfter.client.settled();
      const wordSpansAfter = claimSpans(readMind(wordAfter.client), null);
      const mutSpan = wordSpansAfter.find((s) => s.sentence.text.trim() === mutableSentence);
      const totSpan = wordSpansAfter.find((s) => s.sentence.text.trim() === totalSentence);
      const statSpan = wordSpansAfter.find((s) => s.sentence.text.trim() === staticSentence);
      if (mutSpan?.check.state !== "contradicted") {
        faults.push(
          `(c) Word report mutable claim after recheck is ${mutSpan?.check.state}, expected contradicted`,
        );
      }
      if (totSpan?.check.state !== "contradicted") {
        faults.push(
          `(c) Word report cross-sheet total claim after recheck is ${totSpan?.check.state}, expected contradicted`,
        );
      }
      if (statSpan?.check.state !== "supported") {
        faults.push(
          `(c) Word report static claim after recheck is ${statSpan?.check.state}, expected supported`,
        );
      }
      if (checkExtra) {
        const exSpan = wordSpansAfter.find((s) => s.sentence.text.trim() === extraSentence);
        if (exSpan?.check.state === "supported") {
          faults.push(
            `(c) Word report claim on newly hidden sheet ${book2.model.extraName} stayed supported`,
          );
        }
      }
    }

    // === Step (d): Check every place the app writes a workbook ===
    faults.push(...(await checkAllWorkbookExports(core, updatedDoc, initialModel.language, rng)));
  } finally {
    core.close();
  }

  return { seed, language: initialModel.language, mutations, faults };
}
