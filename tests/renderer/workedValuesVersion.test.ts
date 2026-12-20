import { DOMParser } from "linkedom";
import { act, type Context, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Document } from "../../src/core/api";

/*
 * The values worked out for a workbook's formulas with no saved result (#3963) are those of the
 * version the core read: an earlier version opened from its history shows none of them.
 */

const readDocumentText = vi.hoisted(() => vi.fn());
vi.mock("../../src/renderer/src/core", () => ({
  core: { readDocumentText, on: () => () => undefined },
}));

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
  vi.unstubAllGlobals();
});

/** The cells worked out for each sheet, as the sheet view is given them with `version` and `shownHash`. */
async function workedShown(
  version: string | null,
  shownHash?: string,
  indexedHash = "now",
): Promise<Record<string, string[]>> {
  const document = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const window = document.defaultView;
  for (const [name, value] of Object.entries({
    document,
    window,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    vi.stubGlobal(name, value);
  readDocumentText.mockResolvedValue({
    contentHash: indexedHash,
    pages: [
      { page: 1, kind: "rows", text: "Total", label: { sheet: "Totals", worked: { B2: "5" } } },
    ],
  });
  // Loaded by path, as the other component tests are: the node typecheck reads no JSX.
  const hookPath = "../../src/renderer/src/viewer/WorkedValues.tsx";
  const filePath = "../../src/renderer/src/viewer/useDocumentFile.ts";
  const {
    useWorkedValues,
  }: {
    useWorkedValues(
      doc: Document,
      bytesHash?: string,
    ): Map<string, { cells: Map<number, string> }> | null;
  } = await import(hookPath);
  const { VersionBytesContext }: { VersionBytesContext: Context<unknown> } = await import(filePath);
  const doc = { id: "doc", kind: "xlsx", contentHash: indexedHash, status: "ready" } as Document;
  let seen: Record<string, string[]> | null = null;
  const Probe: FunctionComponent = () => {
    const worked = useWorkedValues(doc, shownHash);
    if (worked)
      seen = Object.fromEntries(
        [...worked].map(([sheet, each]) => [sheet, [...each.cells.values()]]),
      );
    return null;
  };
  const container = document.createElement("div", {});
  document.body.append(container);
  const root = createRoot(container);
  cleanup = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  const probe = createElement(Probe);
  await act(async () => {
    root.render(
      version === null
        ? probe
        : createElement(
            VersionBytesContext.Provider,
            { value: { key: version, contentHash: version, bytes: new Uint8Array() } },
            probe,
          ),
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  if (!seen) throw new Error("The worked values were never given.");
  return seen;
}

test("the version shown now gets the values its reading worked out", async () => {
  expect(await workedShown(null)).toEqual({ Totals: ["5"] });
  expect(await workedShown("now")).toEqual({ Totals: ["5"] });
});

test("an earlier version opened from its history gets none", async () => {
  expect(await workedShown("earlier")).toEqual({});
});

test("same Document row with changed live bytes gets no worked values, unchanged bytes keeps them", async () => {
  const bytesPath = "../../src/renderer/src/viewer/documentBytes.ts";
  const { sha256Hex }: { sha256Hex(bytes: Uint8Array): Promise<string> } = await import(bytesPath);
  const indexedBytes = new TextEncoder().encode("indexed-v1");
  const changedBytes = new TextEncoder().encode("edited-on-disk-v2");
  const indexedHash = await sha256Hex(indexedBytes);
  const changedHash = await sha256Hex(changedBytes);
  expect(await workedShown(null, indexedHash, indexedHash)).toEqual({ Totals: ["5"] });
  expect(await workedShown(null, changedHash, indexedHash)).toEqual({});
});
