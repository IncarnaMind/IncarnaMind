import { expect, test } from "vitest";
import type { CitationRecheck, Core, RecheckResult } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { xlsxOf } from "../helpers/office";

/*
 * A Citation into a sheet the workbook hides, once its hidden sheets are no longer read (#2338):
 * the quote is still in the file, so the Citation can't be checked rather than not found, and
 * reading the hidden sheets again finds it.
 */

const checked = (result: RecheckResult): CitationRecheck => {
  if ("keptInside" in result) throw new Error("Kept inside.");
  return result;
};

async function budgetRead() {
  const library = await createSourceFolder();
  await writeSourceFile(
    library,
    "Budget 2026.xlsx",
    xlsxOf([
      { name: "Visible", rows: [["Region"], ["North"]] },
      { name: "Q3 raw", state: "hidden", rows: [["Secret"], ["1234"]] },
    ]),
  );
  const core = startCore(await createTempDataFolder());
  const [budget] = await linkAndProcess(core, library);
  if (!budget) throw new Error("No workbook.");
  await core.readHiddenSheets(budget.id);
  await waitForProcessing(core, [budget.id]);
  return { core, budget };
}

async function setReading(core: Core, documentId: string, read: boolean) {
  await core.readHiddenSheets(documentId, read);
  const [done] = await waitForProcessing(core, [documentId]);
  expect(done?.readHiddenSheets).toBe(read);
}

test("a Citation into a hidden sheet can't be checked once hidden sheets aren't read, and is found again when they are", async () => {
  const { core, budget } = await budgetRead();
  const unit = (await core.readDocumentText(budget.id)).pages.find(
    (each) => each.label?.sheet === "Q3 raw",
  );
  if (!unit) throw new Error("The hidden sheet wasn't read.");
  const cited = {
    mindId: null,
    documentId: budget.id,
    contentHash: budget.contentHash,
    pageFrom: unit.page,
    pageTo: unit.page,
    quote: "1234",
  };
  const made = checked(await core.recheckCitation(cited));
  expect(made).toMatchObject({ check: "found", location: { kind: "rows", sheet: "Q3 raw" } });

  await setReading(core, budget.id, false);
  const off = checked(await core.recheckCitation({ ...cited, location: made.location }));
  expect(off).toMatchObject({
    check: "cant-check",
    checkReason: "hidden-sheet",
    location: made.location,
  });
  // Rechecked again from what the first recheck gave, it still knows the sheet.
  expect(checked(await core.recheckCitation({ ...cited, location: off.location }))).toMatchObject({
    check: "cant-check",
    checkReason: "hidden-sheet",
  });

  await setReading(core, budget.id, true);
  expect(checked(await core.recheckCitation({ ...cited, location: off.location }))).toMatchObject({
    check: "found",
    location: { kind: "rows", sheet: "Q3 raw" },
  });
});

test("a quote not in a sheet that is read stays not found", async () => {
  const { core, budget } = await budgetRead();
  await setReading(core, budget.id, false);
  const unit = (await core.readDocumentText(budget.id)).pages.find(
    (each) => each.label?.sheet === "Visible",
  );
  if (!unit) throw new Error("No visible sheet.");
  const cited = {
    mindId: null,
    documentId: budget.id,
    contentHash: budget.contentHash,
    pageFrom: unit.page,
    pageTo: unit.page,
    quote: "South",
  };
  const made = checked(await core.recheckCitation({ ...cited, quote: "North" }));
  expect(made.location).toMatchObject({ kind: "rows", sheet: "Visible" });
  expect(checked(await core.recheckCitation({ ...cited, location: made.location }))).toMatchObject({
    check: "not-found",
    checkReason: "quote-not-on-pages",
  });
});
