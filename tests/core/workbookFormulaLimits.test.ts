/**
 * Working out a workbook's formulas cannot stop the workbook being read (#3963): text formulas
 * that would pass `MAX_FORMULA_TEXT` stop before allocating, circular references refuse in linear
 * time, and timeouts or failures leave the saved values searchable with one notice in EN and zh-CN.
 */
import { DOMParser } from "linkedom";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Document } from "../../src/core/api";
import { extractXlsx } from "../../src/core/documents/formats/xlsx";
import { MAX_FORMULA_TEXT } from "../../src/core/workbooks/values";
import { putWorkedValues } from "../../src/core/workbooks/worked";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { xlsxPackage } from "../helpers/office";

const readDocumentTextMock = vi.hoisted(() => vi.fn());
const currentLanguage = vi.hoisted(() => ({ value: "en" as "en" | "zh-CN" }));

vi.mock("../../src/renderer/src/core", () => ({
  core: { readDocumentText: readDocumentTextMock, on: () => () => undefined },
}));
vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: MessageKey, params?: MessageParams) =>
    translate(currentLanguage.value, key, params),
}));

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
  vi.unstubAllGlobals();
});

const textCell = (ref: string, value: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
const numCell = (ref: string, value: number) => `<c r="${ref}"><v>${value}</v></c>`;
const formulaCell = (ref: string, written: string) => `<c r="${ref}"><f>${written}</f></c>`;
const row = (at: number, ...cells: string[]) => `<row r="${at}">${cells.join("")}</row>`;
const sheetData = (...rows: string[]) => `<sheetData>${rows.join("")}</sheetData>`;

const TIME_BOUND_MS = 5_000;
const HEAP_BOUND_BYTES = 50 * 1024 * 1024;

async function renderNotices(
  doc: Document,
  pages: Awaited<ReturnType<ReturnType<typeof startCore>["readDocumentText"]>>,
  sheetName: string,
): Promise<{ en: string[]; zh: string[] }> {
  const hookPath = "../../src/renderer/src/viewer/WorkedValues.tsx";
  const {
    useWorkedValues,
    WorkedValuesNotice,
  }: {
    useWorkedValues(doc: Document, bytesHash?: string): Map<string, unknown> | null;
    WorkedValuesNotice: FunctionComponent<{ worked: unknown }>;
  } = await import(hookPath);

  const renderIn = async (language: "en" | "zh-CN"): Promise<string[]> => {
    currentLanguage.value = language;
    const dom = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
    const win = dom.defaultView;
    for (const [name, value] of Object.entries({
      document: dom,
      window: win,
      HTMLElement: win.HTMLElement,
      Node: win.Node,
      IS_REACT_ACT_ENVIRONMENT: true,
    }))
      vi.stubGlobal(name, value);
    readDocumentTextMock.mockResolvedValue(pages);
    const Host: FunctionComponent = () => {
      const worked = useWorkedValues(doc, doc.contentHash);
      return createElement(WorkedValuesNotice, { worked: worked?.get(sheetName) });
    };
    const container = dom.createElement("div", {});
    dom.body.append(container);
    const root = createRoot(container);
    cleanup = async () => {
      await act(() => root.unmount());
      container.remove();
    };
    await act(async () => {
      root.render(createElement(Host));
    });
    await act(async () => {
      await Promise.resolve();
    });
    const notices = [...container.querySelectorAll(".viewer-sheet-notice")].map(
      (node) => node.textContent ?? "",
    );
    await cleanup();
    cleanup = null;
    return notices;
  };

  return { en: await renderIn("en"), zh: await renderIn("zh-CN") };
}

function millionRepeatJoinedWorkbook(): Uint8Array {
  return xlsxPackage({
    sheets: [
      {
        name: "Ledger",
        xml: sheetData(
          row(
            1,
            formulaCell("A1", "REPT(&quot;a&quot;,1000000)"),
            textCell("B1", "Harbour ledger"),
            numCell("C1", 4200),
          ),
          row(2, formulaCell("A2", "REPT(A1,1000)")),
          row(3, formulaCell("A3", "CONCAT(REPT(&quot;a&quot;,20000),REPT(&quot;a&quot;,20000))")),
          row(
            4,
            formulaCell(
              "A4",
              "TEXTJOIN(&quot;,&quot;,FALSE,REPT(&quot;a&quot;,20000),REPT(&quot;a&quot;,20000))",
            ),
          ),
          row(
            5,
            formulaCell(
              "A5",
              "SUBSTITUTE(REPT(&quot;a&quot;,10000),&quot;a&quot;,&quot;bbbb&quot;)",
            ),
          ),
          row(
            6,
            formulaCell("A6", "CONCATENATE(REPT(&quot;a&quot;,20000),REPT(&quot;a&quot;,20000))"),
          ),
          row(7, formulaCell("A7", "TEXT(REPT(&quot;a&quot;,20000),&quot;@@&quot;)")),
        ),
      },
    ],
  });
}

function doublingChainWorkbook(): Uint8Array {
  const rows = [
    row(1, textCell("A1", "abcdefghij"), textCell("B1", "Beacon inventory"), numCell("C1", 9150)),
  ];
  for (let at = 2; at <= 30; at++) {
    rows.push(row(at, formulaCell(`A${at}`, `A${at - 1}&amp;A${at - 1}`)));
  }
  return xlsxPackage({ sheets: [{ name: "Chain", xml: sheetData(...rows) }] });
}

function selfReferenceWorkbook(): Uint8Array {
  return xlsxPackage({
    sheets: [
      {
        name: "Cycle",
        xml: sheetData(
          row(
            1,
            formulaCell("A1", "A1+1"),
            textCell("B1", "Lighthouse tally"),
            numCell("C1", 7800),
          ),
          row(2, formulaCell("A2", "A2&amp;&quot;x&quot;")),
        ),
      },
    ],
  });
}

describe("workbook formula limits and resilience (#3963)", () => {
  // protects=a million-character repeat joined a thousand times (plus CONCAT/TEXTJOIN/SUBSTITUTE/CONCATENATE/TEXT past MAX_FORMULA_TEXT) stops before allocating, keeps saved text searchable, and shows one notice in EN and zh-CN; fails_when=reading hangs, allocates past the bound, drops saved values, or omits the notice
  test("a repeat of a million characters joined a thousand times stops within time and memory bounds", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const path = await writeSourceFile(
      sources,
      "million-repeat.xlsx",
      millionRepeatJoinedWorkbook(),
    );

    const heapBefore = process.memoryUsage().heapUsed;
    const started = performance.now();
    const [doc] = await addAndProcess(core, [path]);
    const elapsedMs = performance.now() - started;
    const heapDelta = process.memoryUsage().heapUsed - heapBefore;

    expect(doc?.status).toBe("ready");
    expect(elapsedMs).toBeLessThan(TIME_BOUND_MS);
    expect(heapDelta).toBeLessThan(HEAP_BOUND_BYTES);

    const hits = await core.searchPassages("Harbour ledger 4200");
    expect(hits.some((hit) => hit.documentId === doc?.id && hit.text.includes("4200"))).toBe(true);

    if (!doc) throw new Error("Document was not indexed.");
    const text = await core.readDocumentText(doc.id);
    const label = text.pages[0]?.label;
    expect(label?.worked).toBeUndefined();
    expect(label?.notWorked).toEqual(["A1", "A2", "A3", "A4", "A5", "A6", "A7"]);

    const notices = await renderNotices(doc, text, "Ledger");
    expect(notices.en).toEqual([translate("en", "viewer.sheet.notWorked.other", { count: "7" })]);
    expect(notices.zh).toEqual([
      translate("zh-CN", "viewer.sheet.notWorked.other", { count: "7" }),
    ]);
    core.close();
  });

  // protects=a 30-cell doubling chain cuts off at MAX_FORMULA_TEXT instead of allocating gigabytes, keeps saved text searchable, and shows one notice in EN and zh-CN; fails_when=any worked value exceeds MAX_FORMULA_TEXT or reading exceeds time/memory bounds
  test("a chain of cells each doubling the one before cuts off at MAX_FORMULA_TEXT", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const path = await writeSourceFile(sources, "doubling-chain.xlsx", doublingChainWorkbook());

    const heapBefore = process.memoryUsage().heapUsed;
    const started = performance.now();
    const [doc] = await addAndProcess(core, [path]);
    const elapsedMs = performance.now() - started;
    const heapDelta = process.memoryUsage().heapUsed - heapBefore;

    expect(doc?.status).toBe("ready");
    expect(elapsedMs).toBeLessThan(TIME_BOUND_MS);
    expect(heapDelta).toBeLessThan(HEAP_BOUND_BYTES);

    const hits = await core.searchPassages("Beacon inventory 9150");
    expect(hits.some((hit) => hit.documentId === doc?.id && hit.text.includes("9150"))).toBe(true);

    if (!doc) throw new Error("Document was not indexed.");
    const text = await core.readDocumentText(doc.id);
    const worked = Object.entries(text.pages[0]?.label?.worked ?? {});
    const notWorked = text.pages[0]?.label?.notWorked ?? [];
    // A2..A12 reach 10 * 2^11 = 20,480 chars (<= 32,767); A13..A30 would start at 40,960 (> 32,767).
    expect(worked).toHaveLength(11);
    for (const [, value] of worked) expect(value.length).toBeLessThanOrEqual(MAX_FORMULA_TEXT);
    expect(notWorked).toHaveLength(18);
    expect(notWorked[0]).toBe("A13");
    expect(notWorked.at(-1)).toBe("A30");

    const notices = await renderNotices(doc, text, "Chain");
    expect(notices.en).toHaveLength(1);
    expect(notices.en[0]).toContain(
      translate("en", "viewer.sheet.notWorked.also", { count: "18" }),
    );
    expect(notices.zh).toHaveLength(1);
    expect(notices.zh[0]).toContain(
      translate("zh-CN", "viewer.sheet.notWorked.also", { count: "18" }),
    );
    core.close();
  });

  // protects=a formula referring to itself finishes cleanly, keeps saved values searchable, and shows one notice in EN and zh-CN; fails_when=a self-reference hangs, fails indexing, or omits the notice
  test("a formula that refers to itself keeps saved values searchable with one notice in EN and zh-CN", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const path = await writeSourceFile(sources, "self-reference.xlsx", selfReferenceWorkbook());

    const heapBefore = process.memoryUsage().heapUsed;
    const started = performance.now();
    const [doc] = await addAndProcess(core, [path]);
    const elapsedMs = performance.now() - started;
    const heapDelta = process.memoryUsage().heapUsed - heapBefore;

    expect(doc?.status).toBe("ready");
    expect(elapsedMs).toBeLessThan(TIME_BOUND_MS);
    expect(heapDelta).toBeLessThan(HEAP_BOUND_BYTES);

    const hits = await core.searchPassages("Lighthouse tally 7800");
    expect(hits.some((hit) => hit.documentId === doc?.id && hit.text.includes("7800"))).toBe(true);

    if (!doc) throw new Error("Document was not indexed.");
    const text = await core.readDocumentText(doc.id);
    const label = text.pages[0]?.label;
    expect(label?.worked).toBeUndefined();
    expect(label?.notWorked).toEqual(["A1", "A2"]);

    const notices = await renderNotices(doc, text, "Cycle");
    expect(notices.en).toEqual([translate("en", "viewer.sheet.notWorked.other", { count: "2" })]);
    expect(notices.zh).toEqual([
      translate("zh-CN", "viewer.sheet.notWorked.other", { count: "2" }),
    ]);
    core.close();
  });

  test("MAX_FORMULA_TEXT allows 32,767 characters and refuses 32,768", async () => {
    expect(MAX_FORMULA_TEXT).toBe(32_767);
    const bytes = xlsxPackage({
      sheets: [
        {
          name: "Edge",
          xml: sheetData(
            row(1, formulaCell("A1", "REPT(&quot;x&quot;,32767)"), textCell("B1", "Edge")),
            row(2, formulaCell("A2", "REPT(&quot;x&quot;,32768)")),
          ),
        },
      ],
    });
    const { units } = await extractXlsx(bytes);
    const label = units[0]?.label;
    expect(label?.worked?.A1).toHaveLength(32_767);
    expect(label?.worked?.A2).toBeUndefined();
    expect(label?.notWorked).toEqual(["A2"]);
  });

  test("when working out fails or times out, saved text stays intact and formulas are marked notWorked", async () => {
    const bytes = xlsxPackage({
      sheets: [
        {
          name: "Visible",
          xml: sheetData(row(1, textCell("A1", "Saved note"), formulaCell("B1", "Hidden!A1+1"))),
        },
        {
          name: "Hidden",
          state: "hidden",
          xml: sheetData(row(1, numCell("A1", 10))),
        },
      ],
    });
    const base = await extractXlsx(bytes, false);
    const failedUnits = base.units.map((unit) => ({
      ...unit,
      label: unit.label ? { ...unit.label, worked: undefined, notWorked: undefined } : undefined,
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await putWorkedValues(failedUnits, { hiddenSheets: ["Hidden"] }, async () => {
        throw new Error("boom");
      });
    } finally {
      warn.mockRestore();
    }
    expect(failedUnits[0]?.text).toContain("Saved note");
    expect(failedUnits[0]?.label?.worked).toBeUndefined();
    expect(failedUnits[0]?.label?.notWorked).toEqual(["B1"]);

    // Timeout path: AbortSignal.timeout(1) firing during recalculate still leaves saved text intact.
    const formulas: Record<string, string> = {};
    for (let at = 2; at <= 2000; at++) formulas[`B${at}`] = `SUM(B1:B${at - 1})`;
    const timedUnits = [
      {
        page: 1,
        kind: "rows" as const,
        text: "Still readable\t1",
        label: {
          sheet: "Slow",
          from: 1,
          to: 1,
          rows: [1],
          column: 0,
          workbook: {},
          formulas,
          worked: undefined as Record<string, string> | undefined,
          notWorked: undefined as string[] | undefined,
        },
      },
    ];
    await putWorkedValues(timedUnits, { hiddenSheets: [] }, async () => ({ sheets: [] }), 1);
    expect(timedUnits[0]?.text).toContain("Still readable");
    expect(timedUnits[0]?.label?.notWorked?.length).toBe(1999);
  });
});
