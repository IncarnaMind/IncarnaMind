/**
 * Separating "a sheet left out because it is hidden" from "a sheet that could not be read" when
 * deciding whether a changed workbook may replace its last good version (#3963).
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { migrate, migrations, openDatabase } from "../../src/core/storage";
import { documentFix } from "../../src/renderer/src/documentFix";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  documentAt,
  linkAndProcess,
  sha256,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import {
  brokenRow,
  sheetsHidden,
  sheetsShown,
  withAddedSheet,
  withoutSheet,
  withParts,
} from "../helpers/workbookParts";

const FIXTURES = join(import.meta.dirname, "../fixtures");
const dcf = readFileSync(join(FIXTURES, "workbooks/dcf.xlsx"));
const SHEET2 = "xl/worksheets/sheet2.xml";
const SCRATCH_ROWS = [
  ["Note", "Value"],
  ["InternalDraftOnly", 42],
] as const;

const hasHit = async (core: ReturnType<typeof startCore>, documentId: string, query: string) =>
  (await core.searchPassages(query, { mode: "keyword", documentIds: [documentId] })).some(
    (hit) => hit.documentId === documentId,
  );

test("adding a new hidden sheet to a damaged workbook (hidden sheets off) keeps the last good version searchable, cited, and showing the damaged notice", {
  timeout: 120_000,
}, async () => {
  const core = startCore(await createTempDataFolder());
  try {
    const library = await createSourceFolder();
    const path = await writeSourceFile(library, "DCF.xlsx", dcf);
    const [initial] = await linkAndProcess(core, library);
    if (!initial) throw new Error("Nothing was linked.");
    expect(initial).toMatchObject({ status: "ready", contentHash: sha256(dcf) });

    // Cite a row on DCF from the good version (EBITDA sits after row 4).
    const pages = (await core.readDocumentText(initial.id)).pages;
    const ebitdaPage = pages.find((page) => page.text.includes("EBITDA\t"));
    if (!ebitdaPage || ebitdaPage.page === null) throw new Error("Expected EBITDA on DCF.");
    const ebitdaLine =
      ebitdaPage.text.split("\n").find((line) => line.startsWith("EBITDA\t")) ?? "";
    const cited = await core.citeSelection({
      documentId: initial.id,
      parts: [{ unit: ebitdaPage.page, text: ebitdaLine }],
    });
    expect(cited.check).toBe("found");

    // Step 1: DCF becomes damaged -> last good reading is kept, failure notice shown.
    const damaged = withParts(dcf, { [SHEET2]: brokenRow(4) });
    await writeFile(path, damaged);
    await core.reconcileDocuments();
    const [afterDamage] = await waitForProcessing(core, [initial.id]);
    expect(afterDamage).toMatchObject({
      status: "failed",
      failure: { reason: "unreadable", message: "Sheets that couldn't be read whole: DCF." },
      contentHash: sha256(dcf),
    });
    expect(afterDamage && documentFix(afterDamage)?.reason).toBe("library.fix.damaged");

    // Step 2: A new hidden sheet is added while hidden sheets stay off and DCF is still damaged.
    const withNewHidden = withAddedSheet(damaged, "Scratch", SCRATCH_ROWS, { hidden: true });
    await writeFile(path, withNewHidden);
    await core.reconcileDocuments();
    const [afterHidden] = await waitForProcessing(core, [initial.id]);

    // Last good version stays indexed, searchable, cited, and the damaged notice stays shown.
    expect(afterHidden).toMatchObject({
      status: "failed",
      failure: { reason: "unreadable", message: "Sheets that couldn't be read whole: DCF." },
      contentHash: sha256(dcf),
    });
    expect(afterHidden && documentFix(afterHidden)?.reason).toBe("library.fix.damaged");
    expect(await hasHit(core, initial.id, "EBITDA")).toBe(true);
    expect(await hasHit(core, initial.id, "InternalDraftOnly")).toBe(false);

    const rechecked = await core.recheckCitation({
      mindId: null,
      documentId: initial.id,
      contentHash: cited.contentHash,
      pageFrom: cited.pageFrom,
      pageTo: cited.pageTo,
      quote: cited.quote,
    });
    expect(rechecked).toMatchObject({ check: "found", contentHash: sha256(dcf) });
  } finally {
    core.close();
  }
});

test("hidden sheets off: adding, removing, hiding or unhiding a sheet with a newly damaged sheet keeps the last good version, while whole updates replace it", {
  timeout: 120_000,
}, async () => {
  const core = startCore(await createTempDataFolder());
  try {
    const library = await createSourceFolder();
    const withHiddenAssumptions = withParts(dcf, {
      "xl/workbook.xml": sheetsHidden(["Assumptions"]),
    });
    const sameSavePath = await writeSourceFile(library, "same-save.xlsx", withHiddenAssumptions);
    const removePath = await writeSourceFile(library, "remove-hidden.xlsx", withHiddenAssumptions);
    const unhidePath = await writeSourceFile(library, "unhide-hidden.xlsx", withHiddenAssumptions);
    const hideVisiblePath = await writeSourceFile(library, "hide-visible.xlsx", dcf);
    const alreadyDamagedBase = withParts(dcf, { [SHEET2]: brokenRow(4) });
    const alreadyDamagedPath = await writeSourceFile(
      library,
      "already-damaged.xlsx",
      alreadyDamagedBase,
    );
    const linked = await linkAndProcess(core, library);
    const sameSave = documentAt(linked, sameSavePath);
    const removeDoc = documentAt(linked, removePath);
    const unhideDoc = documentAt(linked, unhidePath);
    const hideVisibleDoc = documentAt(linked, hideVisiblePath);
    const alreadyDamaged = documentAt(linked, alreadyDamagedPath);

    // 1. Single save adds a new hidden sheet AND newly damages DCF -> keep V1.
    await writeFile(
      sameSavePath,
      withAddedSheet(
        withParts(withHiddenAssumptions, { [SHEET2]: brokenRow(4) }),
        "Scratch",
        SCRATCH_ROWS,
        { hidden: true },
      ),
    );
    // 2. Existing hidden sheet removed AND DCF newly damaged -> keep V1.
    await writeFile(
      removePath,
      withoutSheet(withParts(withHiddenAssumptions, { [SHEET2]: brokenRow(4) }), "Assumptions"),
    );
    // 3. Existing hidden sheet unhidden AND DCF newly damaged -> keep V1.
    await writeFile(
      unhidePath,
      withParts(withHiddenAssumptions, {
        "xl/workbook.xml": sheetsShown(["Assumptions"]),
        [SHEET2]: brokenRow(4),
      }),
    );
    // 4. Previously visible sheet hidden AND DCF newly damaged -> keep V1 (User never turned hidden sheets off).
    await writeFile(
      hideVisiblePath,
      withParts(dcf, {
        "xl/workbook.xml": sheetsHidden(["Assumptions"]),
        [SHEET2]: brokenRow(4),
      }),
    );
    // 5. Same sheet already damaged in V1 stays damaged + new hidden sheet added -> take V2 (no new damage).
    const sameDamagePlusHidden = withAddedSheet(
      withParts(dcf, { [SHEET2]: brokenRow(6) }),
      "Scratch",
      SCRATCH_ROWS,
      { hidden: true },
    );
    await writeFile(alreadyDamagedPath, sameDamagePlusHidden);

    await core.reconcileDocuments();
    const afterDamaged = await waitForProcessing(core, [
      sameSave.id,
      removeDoc.id,
      unhideDoc.id,
      hideVisibleDoc.id,
      alreadyDamaged.id,
    ]);

    for (const [doc, expectedHash] of [
      [sameSave, sha256(withHiddenAssumptions)],
      [removeDoc, sha256(withHiddenAssumptions)],
      [unhideDoc, sha256(withHiddenAssumptions)],
      [hideVisibleDoc, sha256(dcf)],
    ] as const) {
      const updated = afterDamaged.find((each) => each.id === doc.id);
      expect(updated, doc.name).toMatchObject({
        status: "failed",
        failure: { reason: "unreadable", message: "Sheets that couldn't be read whole: DCF." },
        contentHash: expectedHash,
      });
      expect(await hasHit(core, doc.id, "EBITDA"), doc.name).toBe(true);
    }

    expect(afterDamaged.find((each) => each.id === alreadyDamaged.id)).toMatchObject({
      status: "ready",
      failure: null,
      contentHash: sha256(sameDamagePlusHidden),
      unreadParts: expect.objectContaining({
        hiddenSheets: ["Scratch"],
        damagedSheets: ["DCF"],
      }),
    });

    // Whole updates replace the version cleanly: add hidden, hide visible, unhide, remove hidden.
    const wholeAddedHidden = withAddedSheet(dcf, "Scratch", SCRATCH_ROWS, { hidden: true });
    await writeFile(hideVisiblePath, wholeAddedHidden);
    await core.reconcileDocuments();
    const [afterWholeAdd] = await waitForProcessing(core, [hideVisibleDoc.id]);
    expect(afterWholeAdd).toMatchObject({
      status: "ready",
      failure: null,
      contentHash: sha256(wholeAddedHidden),
      unreadParts: expect.objectContaining({ hiddenSheets: ["Scratch"] }),
    });
    expect(await hasHit(core, hideVisibleDoc.id, "InternalDraftOnly")).toBe(false);

    await writeFile(hideVisiblePath, withHiddenAssumptions);
    await core.reconcileDocuments();
    const [afterWholeHide] = await waitForProcessing(core, [hideVisibleDoc.id]);
    expect(afterWholeHide).toMatchObject({
      status: "ready",
      contentHash: sha256(withHiddenAssumptions),
      unreadParts: expect.objectContaining({ hiddenSheets: ["Assumptions"] }),
    });
    expect(await hasHit(core, hideVisibleDoc.id, "Shares outstanding")).toBe(false);

    await writeFile(hideVisiblePath, dcf);
    await core.reconcileDocuments();
    const [afterWholeUnhide] = await waitForProcessing(core, [hideVisibleDoc.id]);
    expect(afterWholeUnhide).toMatchObject({
      status: "ready",
      contentHash: sha256(dcf),
      unreadParts: null,
    });
    expect(await hasHit(core, hideVisibleDoc.id, "Shares outstanding")).toBe(true);
  } finally {
    core.close();
  }
});

test("hidden sheets on: whole new hidden sheet is searched; damaged version keeps V1; off->on->off on a damaged file still keeps V1", {
  timeout: 120_000,
}, async () => {
  const core = startCore(await createTempDataFolder());
  try {
    const library = await createSourceFolder();
    const withHidden = withParts(dcf, { "xl/workbook.xml": sheetsHidden(["Assumptions"]) });
    const onPath = await writeSourceFile(library, "hidden-on.xlsx", withHidden);
    const togglePath = await writeSourceFile(library, "toggle-on-off.xlsx", withHidden);
    const linked = await linkAndProcess(core, library);
    const onDoc = documentAt(linked, onPath);
    const toggleDoc = documentAt(linked, togglePath);

    // Enable hidden sheets on `onDoc` while whole.
    await core.readHiddenSheets(onDoc.id, true);
    await waitForProcessing(core, [onDoc.id]);
    expect(await hasHit(core, onDoc.id, "Shares outstanding")).toBe(true);

    // Whole update adds a new hidden sheet while hidden sheets are ON -> searched.
    const wholeAdded = withAddedSheet(withHidden, "Scratch", SCRATCH_ROWS, { hidden: true });
    await writeFile(onPath, wholeAdded);
    await core.reconcileDocuments();
    const [afterWhole] = await waitForProcessing(core, [onDoc.id]);
    expect(afterWhole).toMatchObject({ status: "ready", contentHash: sha256(wholeAdded) });
    expect(await hasHit(core, onDoc.id, "InternalDraftOnly")).toBe(true);

    // Damaged update while hidden sheets stay ON -> keeps V1.
    const damagedWhileOn = withAddedSheet(
      withParts(wholeAdded, { [SHEET2]: brokenRow(4) }),
      "MoreHidden",
      [["Extra", 99]],
      { hidden: true },
    );
    await writeFile(onPath, damagedWhileOn);
    await core.reconcileDocuments();
    const [afterDamagedOn] = await waitForProcessing(core, [onDoc.id]);
    expect(afterDamagedOn).toMatchObject({
      status: "failed",
      failure: { reason: "unreadable", message: "Sheets that couldn't be read whole: DCF." },
      contentHash: sha256(wholeAdded),
    });
    expect(await hasHit(core, onDoc.id, "EBITDA")).toBe(true);

    // `toggleDoc` was indexed with hidden sheets OFF. File changes to damaged DCF.
    const damagedToggle = withParts(withHidden, { [SHEET2]: brokenRow(4) });
    await writeFile(togglePath, damagedToggle);
    await core.reconcileDocuments();
    const [keptBeforeToggle] = await waitForProcessing(core, [toggleDoc.id]);
    expect(keptBeforeToggle).toMatchObject({ status: "failed", contentHash: sha256(withHidden) });

    // Turning hidden sheets ON while damaged keeps V1 (never indexed hidden sheets).
    await core.readHiddenSheets(toggleDoc.id, true);
    const [keptAfterOn] = await waitForProcessing(core, [toggleDoc.id]);
    expect(keptAfterOn).toMatchObject({ status: "failed", contentHash: sha256(withHidden) });
    expect(await hasHit(core, toggleDoc.id, "Shares outstanding")).toBe(false);
    expect(await hasHit(core, toggleDoc.id, "EBITDA")).toBe(true);

    // Turning hidden sheets back OFF must STILL keep V1 because V1 never indexed hidden sheets.
    await core.readHiddenSheets(toggleDoc.id, false);
    const [keptAfterOff] = await waitForProcessing(core, [toggleDoc.id]);
    expect(keptAfterOff).toMatchObject({ status: "failed", contentHash: sha256(withHidden) });
    expect(await hasHit(core, toggleDoc.id, "EBITDA")).toBe(true);
  } finally {
    core.close();
  }
});

test("hidden sheets on -> refused damaged reading keeps last good version -> turning hidden sheets off withdraws hidden text at once", {
  timeout: 120_000,
}, async () => {
  const core = startCore(await createTempDataFolder());
  try {
    const library = await createSourceFolder();
    const withHidden = withParts(dcf, { "xl/workbook.xml": sheetsHidden(["Assumptions"]) });
    const path = await writeSourceFile(library, "withdraw-same-session.xlsx", withHidden);
    const [initial] = await linkAndProcess(core, library);
    if (!initial) throw new Error("Nothing was linked.");

    // Hidden sheets on: hidden sheet Assumptions is indexed and searchable.
    await core.readHiddenSheets(initial.id, true);
    const [indexedOn] = await waitForProcessing(core, [initial.id]);
    expect(indexedOn).toMatchObject({
      status: "ready",
      readHiddenSheets: true,
      contentHash: sha256(withHidden),
    });
    expect(await hasHit(core, initial.id, "Shares outstanding")).toBe(true);
    expect(await hasHit(core, initial.id, "EBITDA")).toBe(true);

    // File changes and DCF is damaged: new reading is refused, last good version stays searched.
    const damaged1 = withParts(withHidden, { [SHEET2]: brokenRow(4) });
    await writeFile(path, damaged1);
    await core.reconcileDocuments();
    const [refused1] = await waitForProcessing(core, [initial.id]);
    expect(refused1).toMatchObject({
      status: "failed",
      failure: { reason: "unreadable", message: "Sheets that couldn't be read whole: DCF." },
      contentHash: sha256(withHidden),
    });
    expect(await hasHit(core, initial.id, "Shares outstanding")).toBe(true);
    expect(await hasHit(core, initial.id, "EBITDA")).toBe(true);

    // A second refused damaged reading while hidden sheets stay on still keeps the last good version.
    const damaged2 = withParts(withHidden, { [SHEET2]: brokenRow(5) });
    await writeFile(path, damaged2);
    await core.reconcileDocuments();
    const [refused2] = await waitForProcessing(core, [initial.id]);
    expect(refused2).toMatchObject({
      status: "failed",
      failure: { reason: "unreadable", message: "Sheets that couldn't be read whole: DCF." },
      contentHash: sha256(withHidden),
    });
    expect(await hasHit(core, initial.id, "Shares outstanding")).toBe(true);

    // User turns hidden sheets off: the withdrawn hidden sheet's text leaves search at once.
    await core.readHiddenSheets(initial.id, false);
    const [withdrawn] = await waitForProcessing(core, [initial.id]);
    expect(withdrawn).toMatchObject({
      status: "ready",
      failure: null,
      readHiddenSheets: false,
      contentHash: sha256(damaged2),
      unreadParts: expect.objectContaining({
        hiddenSheets: ["Assumptions"],
        damagedSheets: ["DCF"],
      }),
    });
    expect(await hasHit(core, initial.id, "Shares outstanding")).toBe(false);
    expect(await hasHit(core, initial.id, "EBITDA")).toBe(false);
  } finally {
    core.close();
  }
});

test("turning hidden sheets off withdraws indexed hidden text even across a restart, but keeps V1 when V1 had no hidden sheets left", {
  timeout: 120_000,
}, async () => {
  const dataDir = await createTempDataFolder();
  const library = await createSourceFolder();
  const withHidden = withParts(dcf, { "xl/workbook.xml": sheetsHidden(["Assumptions"]) });
  const withdrawPath = await writeSourceFile(library, "withdraw-restart.xlsx", withHidden);
  const noneLeftPath = await writeSourceFile(library, "none-left.xlsx", withHidden);

  const first = startCore(dataDir);
  let withdrawId = "";
  let noneLeftId = "";
  try {
    const linked = await linkAndProcess(first, library);
    const withdrawDoc = documentAt(linked, withdrawPath);
    const noneLeftDoc = documentAt(linked, noneLeftPath);
    withdrawId = withdrawDoc.id;
    noneLeftId = noneLeftDoc.id;

    await first.readHiddenSheets(withdrawId, true);
    await first.readHiddenSheets(noneLeftId, true);
    await waitForProcessing(first, [withdrawId, noneLeftId]);
    expect(await hasHit(first, withdrawId, "Shares outstanding")).toBe(true);

    // `noneLeftDoc`: whole update unhides Assumptions (now 0 hidden sheets), then DCF breaks.
    await writeFile(noneLeftPath, dcf);
    await first.reconcileDocuments();
    const [unhidWhole] = await waitForProcessing(first, [noneLeftId]);
    expect(unhidWhole).toMatchObject({ status: "ready", contentHash: sha256(dcf) });

    await writeFile(noneLeftPath, withParts(dcf, { [SHEET2]: brokenRow(4) }));
    await first.reconcileDocuments();
    const [keptNoneLeft] = await waitForProcessing(first, [noneLeftId]);
    expect(keptNoneLeft).toMatchObject({ status: "failed", contentHash: sha256(dcf) });

    // Turning hidden sheets off when V1 had 0 hidden sheets keeps V1 (nothing hidden to withdraw).
    await first.readHiddenSheets(noneLeftId, false);
    const [stillKept] = await waitForProcessing(first, [noneLeftId]);
    expect(stillKept).toMatchObject({ status: "failed", contentHash: sha256(dcf) });
    expect(await hasHit(first, noneLeftId, "EBITDA")).toBe(true);

    // `withdrawDoc`: file changes to damaged DCF -> V1 (which indexed hidden Assumptions) is kept.
    const damaged = withParts(withHidden, { [SHEET2]: brokenRow(4) });
    await writeFile(withdrawPath, damaged);
    await first.reconcileDocuments();
    const [keptWithdraw] = await waitForProcessing(first, [withdrawId]);
    expect(keptWithdraw).toMatchObject({ status: "failed", contentHash: sha256(withHidden) });

    // User turns hidden sheets off, and the app closes before the re-read finishes.
    await first.readHiddenSheets(withdrawId, false);
  } finally {
    first.close();
  }

  // On restart, the pending withdrawal still takes the damaged version so Assumptions leaves search.
  const second = startCore(dataDir);
  try {
    const [afterRestart] = await waitForProcessing(second, [withdrawId]);
    expect(afterRestart).toMatchObject({
      status: "ready",
      failure: null,
      contentHash: sha256(withParts(withHidden, { [SHEET2]: brokenRow(4) })),
      unreadParts: expect.objectContaining({
        hiddenSheets: ["Assumptions"],
        damagedSheets: ["DCF"],
      }),
    });
    expect(await hasHit(second, withdrawId, "Shares outstanding")).toBe(false);
  } finally {
    second.close();
  }
});

test("upgrading from a pre-199 database backfills indexed_read_hidden_sheets and keeps last good readings intact", {
  timeout: 120_000,
}, async () => {
  const dataDir = await createTempDataFolder();
  const library = await createSourceFolder();
  const withHidden = withParts(dcf, { "xl/workbook.xml": sheetsHidden(["Assumptions"]) });
  const offPath = await writeSourceFile(library, "pre199-off.xlsx", dcf);
  const onPath = await writeSourceFile(library, "pre199-on.xlsx", withHidden);

  // Build a real library first, then downgrade the DB schema to pre-199 to test migration 199.
  const setup = startCore(dataDir);
  let offId = "";
  let onId = "";
  try {
    const linked = await linkAndProcess(setup, library);
    const offDoc = documentAt(linked, offPath);
    const onDoc = documentAt(linked, onPath);
    offId = offDoc.id;
    onId = onDoc.id;
    await setup.readHiddenSheets(onId, true);
    await waitForProcessing(setup, [onId]);
  } finally {
    setup.close();
  }

  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run("ALTER TABLE documents DROP COLUMN indexed_read_hidden_sheets");
    db.run("DELETE FROM schema_migrations WHERE version >= 199");
    migrate(db, migrations);
    const rows = db.all<{
      id: string;
      read_hidden_sheets: number;
      indexed_read_hidden_sheets: number;
    }>(
      "SELECT id, read_hidden_sheets, indexed_read_hidden_sheets FROM documents WHERE id IN (?, ?)",
      [offId, onId],
    );
    expect(rows.find((row) => row.id === offId)).toEqual({
      id: offId,
      read_hidden_sheets: 0,
      indexed_read_hidden_sheets: 0,
    });
    expect(rows.find((row) => row.id === onId)).toEqual({
      id: onId,
      read_hidden_sheets: 1,
      indexed_read_hidden_sheets: 1,
    });
  } finally {
    db.close();
  }

  // Reopen core: both last good readings are preserved and behave as expected on damaged changes.
  const upgraded = startCore(dataDir);
  try {
    expect(await hasHit(upgraded, offId, "EBITDA")).toBe(true);
    expect(await hasHit(upgraded, onId, "Shares outstanding")).toBe(true);

    // Adding a hidden sheet + damaging DCF on the off-workbook keeps its last good reading.
    await writeFile(
      offPath,
      withAddedSheet(withParts(dcf, { [SHEET2]: brokenRow(4) }), "Scratch", SCRATCH_ROWS, {
        hidden: true,
      }),
    );
    // Damaging DCF on the on-workbook keeps its last good reading until hidden sheets are turned off.
    const damagedOn = withParts(withHidden, { [SHEET2]: brokenRow(4) });
    await writeFile(onPath, damagedOn);
    await upgraded.reconcileDocuments();
    const [offAfter, onAfterDamage] = await waitForProcessing(upgraded, [offId, onId]);
    expect(offAfter).toMatchObject({ status: "failed", contentHash: sha256(dcf) });
    expect(await hasHit(upgraded, offId, "EBITDA")).toBe(true);
    expect(onAfterDamage).toMatchObject({ status: "failed", contentHash: sha256(withHidden) });

    await upgraded.readHiddenSheets(onId, false);
    const [onAfterWithdraw] = await waitForProcessing(upgraded, [onId]);
    expect(onAfterWithdraw).toMatchObject({
      status: "ready",
      contentHash: sha256(damagedOn),
      unreadParts: expect.objectContaining({
        hiddenSheets: ["Assumptions"],
        damagedSheets: ["DCF"],
      }),
    });
    expect(await hasHit(upgraded, onId, "Shares outstanding")).toBe(false);
  } finally {
    upgraded.close();
  }
});
