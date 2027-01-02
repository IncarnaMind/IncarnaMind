/**
 * Workbook and CSV not-found separation across shared health, button, card stage, sheet marks,
 * navigation, All, Home, and paginated FileCheckList rendering (including 1,000-row timing).
 */
import { act, createElement } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CheckItemState, ClaimCheckAttributes } from "../../src/core/api";
import type { AllItem } from "../../src/renderer/src/allItems";
import { checkWords } from "../../src/renderer/src/components/all/itemWords";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { cardStageOf } from "../../src/renderer/src/editor/checkCardStage";
import type { FileCheckMark, FileCheckView } from "../../src/renderer/src/fileCheck";
import { chooseHomeNextStep, type HomeFile } from "../../src/renderer/src/homeNextStep";
import { noteStateOf, noteStateParts } from "../../src/renderer/src/noteState";
import { cellMarksOf, openCellBox, sheetOfMark } from "../../src/renderer/src/viewer/sheetCells";
import { type ClaimCheckShown, checkedSentence } from "../../src/shared/claimChecks";
import { emptyHealth } from "../../src/shared/emptyHealth";
import { translate } from "../../src/shared/i18n";
import { countSentence, type NoteHealth } from "../../src/shared/noteHealth";
import {
  headedNotFound,
  isNotFoundCell,
  isTabularDocument,
  mostlyUncoveredCounts,
  separateWorkbookNotFound,
} from "../../src/shared/workbookNotFound";
import { mountViewerDom } from "../helpers/viewerDom";

vi.mock("../../src/renderer/src/editor/checkPlace", () => ({
  useCardPlace: () => "tab-1",
}));
vi.mock("../../src/renderer/src/viewer/usePrintedPages", () => ({
  usePrintedPages: () => null,
}));
vi.mock("../../src/renderer/src/viewer/opensInPlace", () => ({
  marksBesideText: () => false,
  opensInPlace: () => true,
  useNotDrawn: () => false,
}));

const AT = "2027-01-02T10:00:00.000Z";

function checkOf(
  id: string,
  state: ClaimCheckAttributes["state"],
  extra: Partial<ClaimCheckAttributes> = {},
): ClaimCheckAttributes {
  return {
    id,
    state,
    checkedAt: AT,
    text: `Cell ${id}`,
    evidence: null,
    excluded: [],
    ...extra,
  } as ClaimCheckAttributes;
}

function buildHealth(
  cells: readonly {
    id: string;
    state: ClaimCheckAttributes["state"];
    shown?: ClaimCheckShown;
    extra?: Partial<ClaimCheckAttributes>;
    citations?: {
      pos: number;
      check: "found" | "not-found";
      attributes: Record<string, unknown>;
    }[];
  }[],
  tabular: boolean,
): NoteHealth {
  const health = emptyHealth();
  const notFoundAt: number[] = [];
  cells.forEach((cell, index) => {
    const check = checkOf(cell.id, cell.state, cell.extra);
    const shown: ClaimCheckShown =
      cell.shown ??
      (cell.state === "supported"
        ? { state: "supported" }
        : cell.state === "contradicted"
          ? { state: "contradicted" }
          : { state: "unsupported" });
    const sentence = {
      from: index + 1,
      text: `Cell ${cell.id}`,
      claim: { shown, check },
      citations: cell.citations ?? [],
      inTable: true,
      state: checkedSentence({
        text: `Cell ${cell.id}`,
        check: shown,
        skipped: false,
        kept: false,
      }),
    };
    countSentence(health, sentence);
    if (isNotFoundCell(sentence)) notFoundAt.push(sentence.from);
  });
  return separateWorkbookNotFound(health, notFoundAt, tabular);
}

const tFor =
  (lang: "en" | "zh-CN") =>
  (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(lang, key, params);

describe("mostly-uncovered workbook/CSV not-found separation", () => {
  test("boundary rules: 1 cell, 2 cells, exactly half, strictly over half, and non-tabular files", () => {
    expect(mostlyUncoveredCounts(0, 0, 1)).toBe(false);
    expect(mostlyUncoveredCounts(1, 0, 1)).toBe(false);
    expect(mostlyUncoveredCounts(0, 0, 2)).toBe(true);
    expect(mostlyUncoveredCounts(2, 0, 2)).toBe(false);
    expect(mostlyUncoveredCounts(1, 1, 2)).toBe(false);
    expect(mostlyUncoveredCounts(1, 0, 2)).toBe(true);

    // Exactly half (2 supported, 2 not found): stays in lookClaims.
    const half = buildHealth(
      [
        { id: "s1", state: "supported" },
        { id: "s2", state: "supported" },
        { id: "u1", state: "unsupported" },
        { id: "u2", state: "unsupported" },
      ],
      true,
    );
    expect(half.lookClaims).toEqual([3, 4]);
    expect(half.notFoundClaims).toEqual([]);

    // 2 cells in all, both not found: separated.
    const twoNotFound = buildHealth(
      [
        { id: "u1", state: "unsupported" },
        { id: "u2", state: "unsupported" },
      ],
      true,
    );
    expect(twoNotFound.lookClaims).toEqual([]);
    expect(twoNotFound.notFoundClaims).toEqual([1, 2]);

    // Non-tabular document (Note, Word, PDF, deck, text): never separated even at 100% not found.
    const nonTabular = buildHealth(
      [
        { id: "u1", state: "unsupported" },
        { id: "u2", state: "unsupported" },
        { id: "u3", state: "unsupported" },
      ],
      false,
    );
    expect(nonTabular.lookClaims).toEqual([1, 2, 3]);
    expect(nonTabular.notFoundClaims).toEqual([]);
    expect(isTabularDocument(null, "docx")).toBe(false);
    expect(isTabularDocument(null, "pdf")).toBe(false);
    expect(isTabularDocument(null, "pptx")).toBe(false);
    expect(isTabularDocument(null, "txt")).toBe(false);
    expect(isTabularDocument(null, "xlsx")).toBe(true);
    expect(isTabularDocument(null, "csv")).toBe(true);
  });

  test("everything else that needs a look stays in lookClaims while plain Not-found leaves it", () => {
    const health = buildHealth(
      [
        { id: "c1", state: "contradicted" },
        {
          id: "p1",
          state: "unsupported",
          extra: {
            unsupported: {
              word: "partly-supported",
              reason: "Part only.",
              covered: "Part A",
              uncovered: "Part B",
            },
          },
        },
        {
          id: "o1",
          state: "unsupported",
          extra: {
            unsupported: {
              word: "overstated",
              reason: "Higher than source.",
              covered: null,
              uncovered: null,
            },
          },
        },
        {
          id: "q1",
          state: "unsupported",
          citations: [{ pos: 10, check: "not-found", attributes: {} }],
        },
        {
          id: "stale",
          state: "contradicted",
          shown: { state: "needs-recheck", why: "new-version" },
        },
        { id: "nf1", state: "unsupported" },
        { id: "nf2", state: "unsupported" },
        { id: "nf3", state: "unsupported" },
        { id: "nf4", state: "unsupported" },
        { id: "nf5", state: "unsupported" },
      ],
      true,
    );
    // Positions 1..5 all stay in lookClaims; positions 6..10 move to notFoundClaims.
    expect(health.lookClaims).toEqual([1, 2, 3, 4, 5]);
    expect(health.notFoundClaims).toEqual([6, 7, 8, 9, 10]);

    // Check headedNotFound rejects sum errors and named reasons.
    expect(
      headedNotFound(
        { state: "unsupported" },
        checkOf("sum", "unsupported", {
          sums: [{ column: "Total", says: "500", adds: "400", differs: true }],
        }),
        0,
      ),
    ).toBe(false);
    expect(
      headedNotFound(
        { state: "unsupported" },
        checkOf("over", "unsupported", {
          unsupported: {
            word: "overstated",
            reason: "Overstated.",
            covered: null,
            uncovered: null,
          },
        }),
        0,
      ),
    ).toBe(false);
  });

  test.each([
    ["en", "994 not found", "3 need a look", "1 needs a look"],
    ["zh-CN", "994 处未找到", "3 处需要留意", "1 处需要留意"],
  ] as const)(
    "button, stage, and differing formula states (%s)",
    (lang, allNfLabel, threeLook, oneLook) => {
      const t = tFor(lang);
      // Every cell not found: neutral "994 not found", never "Checked", never "Partly checked".
      const onlyNf = emptyHealth();
      onlyNf.checkable = 994;
      onlyNf.checkedAt = AT;
      onlyNf.notFoundClaims = Array.from({ length: 994 }, (_, i) => i + 1);
      const nfState = noteStateOf(onlyNf);
      expect(nfState).not.toBeNull();
      expect(nfState?.notFound).toBe(994);
      expect(nfState?.tone).toBe("neutral");
      const nfStage = cardStageOf({
        progress: null,
        state: nfState,
        wholeCheck: true,
        health: onlyNf,
        problem: false,
      });
      expect(nfStage?.kind).toBe("done");
      const nfButton = checkButtonOf(
        {
          state: nfState,
          running: null,
          asked: null,
          waiting: false,
          justChecked: false,
          wholeCheck: true,
          ranToEnd: true,
          stage: nfStage,
        },
        t,
        lang,
      );
      expect(nfButton?.words).toBe(allNfLabel);
      expect(nfButton?.tone).toBe("neutral");
      expect(nfButton?.words).not.toContain("Checked");
      expect(nfButton?.words).not.toContain("Partly");
      if (!nfState) throw new Error("Expected nfState");
      expect(noteStateParts(nfState, t, lang)[0]).toBe(allNfLabel);

      // Lines really left unchecked beside only-not-found: button reads Partly checked.
      const partlyNfButton = checkButtonOf(
        {
          state: nfState,
          running: null,
          asked: null,
          waiting: false,
          justChecked: false,
          wholeCheck: false,
          ranToEnd: true,
          stage: { kind: "partly-checked", at: AT, edited: 0, sentences: 5 },
        },
        t,
        lang,
      );
      expect(partlyNfButton?.words).toBe(t("checks.head.partly"));

      // Differing formula beside 994 not-found cells: button says "1 needs a look", warning tone.
      const formulaState = noteStateOf(onlyNf, 0, 0, 1);
      expect(formulaState?.look).toBe(1);
      expect(formulaState?.notFound).toBe(994);
      const formulaButton = checkButtonOf(
        {
          state: formulaState,
          running: null,
          asked: null,
          waiting: false,
          justChecked: false,
          wholeCheck: true,
          ranToEnd: true,
        },
        t,
        lang,
      );
      expect(formulaButton?.words).toBe(oneLook);
      expect(formulaButton?.tone).toBe("warning");

      // 3 contradicted + 994 not-found: button says "3 need a look".
      const mixed = emptyHealth();
      mixed.checkable = 1042;
      mixed.supported = 45;
      mixed.checkedAt = AT;
      mixed.contradicted = [1, 2, 3];
      mixed.lookClaims = [1, 2, 3];
      mixed.notFoundClaims = Array.from({ length: 994 }, (_, i) => i + 49);
      const mixedState = noteStateOf(mixed);
      const mixedButton = checkButtonOf(
        {
          state: mixedState,
          running: null,
          asked: null,
          waiting: false,
          justChecked: false,
          wholeCheck: true,
          ranToEnd: true,
        },
        t,
        lang,
      );
      expect(mixedButton?.words).toBe(threeLook);
      expect(mixedButton?.tone).toBe("warning");
    },
  );

  test("All and Home states match for both 3-look + 994-not-found and 0-look + 994-not-found", () => {
    const t = tFor("en");
    const item = { kind: "document", id: "doc-1" } as unknown as AllItem;
    const onlyNf: CheckItemState = {
      item: { kind: "file", documentId: "doc-1" },
      targetId: "t-1",
      kind: "checked",
      done: 994,
      total: 994,
      look: 0,
      notFound: 994,
      checkedAt: AT,
    };
    expect(checkWords(item, onlyNf, t)).toEqual({ tone: "partly", text: "994 not found" });
    const homeOnlyNf: HomeFile = {
      documentId: "doc-1",
      name: "Register.xlsx",
      workbook: true,
      at: AT,
      state: onlyNf,
    };
    expect(
      chooseHomeNextStep({ note: null, file: homeOnlyNf, exported: false, saved: null }),
    ).toBeNull();

    const mixed: CheckItemState = { ...onlyNf, total: 1042, done: 1042, look: 3 };
    expect(checkWords(item, mixed, t)).toEqual({ tone: "look", text: "3 need a look" });
    const homeMixed: HomeFile = { ...homeOnlyNf, state: mixed };
    const step = chooseHomeNextStep({ note: null, file: homeMixed, exported: false, saved: null });
    expect(step).toMatchObject({ kind: "look", count: 3 });
  });

  test("sheet marks stay hidden on notFoundApart cells until everyResult is on, while cells map and Next work", async () => {
    const dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
    try {
      const { placesBeside } = await import("../../src/renderer/src/viewer/fileClaims");
      const marks: FileCheckMark[] = [
        {
          checkId: "c1",
          blockId: "b1",
          text: "Wrong 1",
          state: "contradicted",
          page: 1,
          heading: "claim.why.contradicted",
          quiet: false,
          wash: "contradicted",
        },
        {
          checkId: "c2",
          blockId: "b2",
          text: "Wrong 2",
          state: "contradicted",
          page: 1,
          heading: "claim.why.contradicted",
          quiet: false,
          wash: "contradicted",
        },
        {
          checkId: "nf1",
          blockId: "b3",
          text: "Missing 1",
          state: "look",
          notFoundApart: true,
          page: 1,
          heading: "claim.why.notFound",
          quiet: true,
          wash: "unsupported",
        },
      ];
      const file = {
        checkDoc: { targetId: "check-1" },
        marks,
        cellNames: {},
        verification: {
          workbook: {
            cells: { b1: "Sheet1!B2", b2: "Sheet1!B3", b3: "Sheet1!B4" },
            differs: [],
          },
        },
      } as unknown as FileCheckView;

      const defaultSheet = cellMarksOf(file, false, (k) => k, []);
      // Only contradicted cells carry sheet marks; not-found cell is still in `cells` so list click opens it.
      expect(defaultSheet.marks.get("Sheet1")?.size).toBe(2);
      expect(defaultSheet.cells.has("nf1")).toBe(true);

      // With Show every check result ON, the not-found cell gets its sheet mark too.
      const everySheet = cellMarksOf(file, true, (k) => k, []);
      expect(everySheet.marks.get("Sheet1")?.size).toBe(3);

      // Previous and Next go through only the 2 contradicted cells ("1 of 2", "2 of 2").
      const order = [
        { checkId: "c1", page: 1, words: "Wrong 1", rank: 0, at: 0 },
        { checkId: "c2", page: 1, words: "Wrong 2", rank: 0, at: 1 },
      ];
      expect(placesBeside(order, defaultSheet.results, "c1")).toEqual({
        next: "c2",
        previous: "c2",
        at: { place: 1, count: 2 },
      });
      expect(placesBeside(order, defaultSheet.results, "nf1")).toEqual({
        next: "c1",
        previous: "c2",
        at: null,
      });
    } finally {
      await dom.unmount();
    }
  });
});

describe("FileCheckList folded not-found disclosure and 1,000-row pagination", () => {
  let dom: ReturnType<typeof mountViewerDom> | null = null;
  afterEach(async () => {
    if (dom) {
      await dom.unmount();
      dom = null;
    }
  });

  test("starts folded, opens 50 rows at a time with Show more, and does not stall on 994 rows", async () => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
    const { FileCheckList } = await import("../../src/renderer/src/viewer/FileCheckList");
    const lookMarks: FileCheckMark[] = Array.from({ length: 3 }, (_, i) => ({
      checkId: `c-${i}`,
      blockId: `bc-${i}`,
      text: `Contradicted ${i + 1}`,
      state: "contradicted",
      page: 1,
      heading: "claim.why.contradicted",
      quiet: false,
      wash: "contradicted",
    }));
    const nfMarks: FileCheckMark[] = Array.from({ length: 994 }, (_, i) => ({
      checkId: `nf-${i}`,
      blockId: `bnf-${i}`,
      text: `Uncovered row ${i + 1}`,
      state: "look",
      notFoundApart: true,
      page: 1,
      heading: "claim.why.notFound",
      quiet: true,
      wash: "unsupported",
    }));
    const file = {
      checkDoc: {
        targetId: "check-1",
        of: { kind: "file", documentId: "doc-1", contentHash: "h" },
      },
      marks: [...lookMarks, ...nfMarks],
      cellNames: {},
      verification: {
        workbook: {
          sheet: "Suppliers",
          cells: Object.fromEntries(
            [...lookMarks, ...nfMarks].map((m, i) => [m.blockId, `Suppliers!B${i + 2}`]),
          ),
          differs: [],
          checked: 0,
          unchecked: 0,
        },
        pages: {},
        sheets: { "1": "Suppliers" },
      },
    } as unknown as FileCheckView;

    const opened: string[] = [];
    const t0 = performance.now();
    const mounted = dom;
    await act(() =>
      mounted.root.render(
        createElement(FileCheckList, {
          kind: "workbook",
          file,
          everyResult: false,
          goTo: () => {},
          onShown: () => opened.push("shown"),
        }),
      ),
    );
    const foldedMs = performance.now() - t0;

    expect(dom.container.querySelectorAll('[data-testid="file-check-item"]')).toHaveLength(3);
    const toggle = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="file-check-not-found-toggle"]',
    );
    expect(toggle?.textContent).toContain("994 not found in your Documents");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(
      dom.container.querySelectorAll('[data-testid="file-check-not-found-item"]'),
    ).toHaveLength(0);

    const t1 = performance.now();
    await act(() => toggle?.click());
    const openMs = performance.now() - t1;
    expect(
      dom.container.querySelectorAll('[data-testid="file-check-not-found-item"]'),
    ).toHaveLength(50);
    const more = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="file-check-not-found-more"]',
    );
    expect(more?.textContent).toBe("Show more");
    await act(() => more?.click());
    expect(
      dom.container.querySelectorAll('[data-testid="file-check-not-found-item"]'),
    ).toHaveLength(100);
    expect(foldedMs).toBeLessThan(1000);
    expect(openMs).toBeLessThan(1000);
  });

  test("keeps the needs-a-look list whole with no Show more even above 50 rows", async () => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
    const { FileCheckList } = await import("../../src/renderer/src/viewer/FileCheckList");
    const sixtyMarks: FileCheckMark[] = Array.from({ length: 60 }, (_, i) => ({
      checkId: `c-${i}`,
      blockId: `bc-${i}`,
      text: `Contradicted ${i + 1}`,
      state: "contradicted",
      page: 1,
      heading: "claim.why.contradicted",
      quiet: false,
      wash: "contradicted",
    }));
    const file = {
      checkDoc: {
        targetId: "check-2",
        of: { kind: "file", documentId: "doc-2", contentHash: "h" },
      },
      marks: sixtyMarks,
      cellNames: {},
      verification: { pages: {} },
    } as unknown as FileCheckView;

    const mounted = dom;
    await act(() =>
      mounted.root.render(
        createElement(FileCheckList, {
          kind: "word",
          file,
          everyResult: false,
          goTo: () => {},
          onShown: () => {},
        }),
      ),
    );
    expect(dom.container.querySelectorAll('[data-testid="file-check-item"]')).toHaveLength(60);
    expect(dom.container.querySelector('[data-testid="file-check-show-more"]')).toBeNull();
  });

  test("resolves a non-cell workbook sheet-heading mark so clicking its row opens its card on that sheet", () => {
    const file = {
      marks: [
        {
          checkId: "heading-1",
          blockId: "h-block",
          text: "Suppliers",
          state: "look",
          notFoundApart: true,
          page: 1,
          heading: "claim.state.notFound",
          quiet: true,
          wash: "unsupported",
        },
      ],
      verification: {
        pages: { "h-block": 1 },
        sheets: { "1": "Sheet: Suppliers\n" },
        workbook: { sheet: "Suppliers", cells: {} },
      },
    } as unknown as FileCheckView;

    expect(sheetOfMark(file, "heading-1")).toBe("Suppliers");
    expect(sheetOfMark(file, "missing")).toBeNull();
    expect(
      openCellBox(
        null,
        new Map(),
        {} as Parameters<typeof openCellBox>[2],
        { rows: 0, columns: 0 },
        { top: 10, left: 20, width: 600, height: 400 },
        { width: 40, height: 24 },
      ),
    ).toEqual({ top: 34, left: 60, width: 0, height: 0 });
  });
});
