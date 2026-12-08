import { describe, expect, test } from "vitest";
import type { Sheet } from "../../src/core/documents/formats/grid";
import type { SheetLayout } from "../../src/core/documents/formats/sheetLayout";
import { allItemsOf, openedOrChanged, sortedItems } from "../../src/renderer/src/allItems";
import {
  fitPathSegments,
  listColumnsClass,
  placeSegments,
} from "../../src/renderer/src/components/all/itemWords";
import { openMenuFromRightClick } from "../../src/renderer/src/components/usePopoverMenu";
import {
  AUTO_FIT_MAX_WIDTH,
  autoFitUnstatedColumns,
} from "../../src/renderer/src/viewer/sheetAutoFit";
import { translate } from "../../src/shared/i18n";
import { messages as enAll } from "../../src/shared/i18n/en/all";
import { messages as zhAll } from "../../src/shared/i18n/zh-CN/all";
import { documentOf } from "../helpers/storeDocuments";

describe("Library stress pass defect regressions (#4226)", () => {
  test("openMenuFromRightClick waits for pointerup when right button is still held, even with a point", async () => {
    const listeners = new Map<string, () => void>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      addEventListener(type: string, fn: () => void) {
        listeners.set(type, fn);
      },
    };
    try {
      let clicks = 0;
      const dataset: Record<string, string> = {};
      const button = {
        isConnected: true,
        popoverTargetElement: null,
        dataset,
        click() {
          clicks++;
        },
      } as unknown as HTMLButtonElement;

      // With right mouse button still held (buttons=2), must NOT click before pointerup.
      openMenuFromRightClick(button, 2, { x: 120, y: 240 });
      expect(clicks).toBe(0);
      expect(listeners.has("pointerup")).toBe(true);

      listeners.get("pointerup")?.();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(clicks).toBe(1);
      expect(dataset.menuAt).toBe("120,240,240");

      // With buttons=0 (keyboard or Linux/Windows mouseup-contextmenu), clicks synchronously.
      openMenuFromRightClick(button, 0, { x: 50, y: 60, above: 40 });
      expect(clicks).toBe(2);
      expect(dataset.menuAt).toBe("50,60,40");
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  test("All page Chinese strings and Added/Changed labels stay consistent", () => {
    expect(zhAll["all.filter.added"]).toBe(zhAll["all.addedByYou"]);
    expect(zhAll["all.filter.added"]).toBe("你添加的");
    expect(enAll["all.addedAt"]).toBe("Added {when}");
    expect(zhAll["all.addedAt"]).toBe("{when}添加");
    expect(enAll["all.changedAt"]).toBe("Changed {when}");
    expect(zhAll["all.changedAt"]).toBe("{when}修改");
  });

  test("Last opened sort and never-opened cell obey one timestamp rule (openedOrChanged)", () => {
    const items = allItemsOf({
      documents: [
        // Added earlier, changed later: both sort and cell use changedAt (2026-11-15) when never opened.
        documentOf("changed-later", {
          name: "Changed later",
          kind: "pdf",
          createdAt: "2026-10-01T00:00:00.000Z",
          modifiedAt: "2026-11-15T00:00:00.000Z",
        }),
        documentOf("added-mid", {
          name: "Added mid",
          kind: "pdf",
          createdAt: "2026-11-10T00:00:00.000Z",
          modifiedAt: "2026-11-10T00:00:00.000Z",
        }),
      ],
      minds: [],
      canvases: [],
      aiOutputs: [],
      meetings: [],
      writers: new Map(),
      documentFolders: new Map(),
    });
    const opened = new Map<string, string>();
    const ordered = sortedItems(items, "opened", opened, "en");
    expect(ordered.map((item) => item.key)).toEqual([
      "document:changed-later",
      "document:added-mid",
    ]);
    const [first, second] = ordered;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first && second) {
      expect(openedOrChanged(first, opened)).toBe("2026-11-15T00:00:00.000Z");
      expect(openedOrChanged(second, opened)).toBe("2026-11-10T00:00:00.000Z");
    }
    // Once opened, its opened timestamp takes precedence for both cell and sort.
    opened.set("document:added-mid", "2026-12-01T00:00:00.000Z");
    const afterOpen = sortedItems(items, "opened", opened, "en");
    expect(afterOpen.map((item) => item.key)).toEqual([
      "document:added-mid",
      "document:changed-later",
    ]);
  });

  test("listColumnsClass omits the Folder track when empty under a filter and chooses Check width stably", () => {
    const withFolderWide = listColumnsClass(true, true);
    const withFolderQuiet = listColumnsClass(true, false);
    const noFolderWide = listColumnsClass(false, true);
    const noFolderQuiet = listColumnsClass(false, false);
    expect(withFolderWide).toContain("148px");
    expect(withFolderQuiet).toContain("52px");
    expect(noFolderWide).not.toContain("148px");
    expect(noFolderQuiet).not.toContain("148px");
    expect(noFolderQuiet).toContain("52px");
  });

  test("placeSegments strips the already-filtered Folder or Linked folder prefix and keeps full tooltip path", () => {
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params);
    const groups = [
      { id: "g-linked", name: "HarbourArchive2000", boundFolderId: "d-root" },
      { id: "g-own", name: "Clients", boundFolderId: null },
    ];
    const disk = new Map([
      ["d-root", { id: "d-root", name: "HarbourArchive2000", parentId: null }],
      ["d-eco", { id: "d-eco", name: "Coastal ecology", parentId: "d-root" }],
      ["d-2023", { id: "d-2023", name: "2023", parentId: "d-eco" }],
      ["d-drafts", { id: "d-drafts", name: "Drafts", parentId: "d-2023" }],
    ]);
    const item = { folderId: "g-linked", linkedFolderId: "lf-1", placeId: "d-drafts" };

    expect(placeSegments(item, groups, disk, t, null)).toEqual({
      full: "HarbourArchive2000 · linked › Coastal ecology › 2023 › Drafts",
      segments: ["HarbourArchive2000 · linked", "Coastal ecology", "2023", "Drafts"],
    });
    expect(placeSegments(item, groups, disk, t, "g-linked")).toEqual({
      full: "HarbourArchive2000 · linked › Coastal ecology › 2023 › Drafts",
      segments: ["Coastal ecology", "2023", "Drafts"],
    });
    expect(placeSegments(item, groups, disk, t, "d-eco")).toEqual({
      full: "HarbourArchive2000 · linked › Coastal ecology › 2023 › Drafts",
      segments: ["2023", "Drafts"],
    });
    expect(placeSegments({ folderId: "g-own", placeId: null }, groups, disk, t, "g-own")).toEqual({
      full: "Clients",
      segments: [],
    });
    expect(placeSegments({ folderId: "g-own", placeId: null }, groups, disk, t, null)).toEqual({
      full: "Clients",
      segments: ["Clients"],
    });
  });

  test("fitPathSegments drops whole leading segments behind one ellipsis and never cuts mid-word", () => {
    const measure = (text: string) => text.length * 7;
    const segments = ["Coastal ecology", "2023", "Drafts"];
    expect(fitPathSegments(segments, 400, measure)).toBe("Coastal ecology › 2023 › Drafts");
    expect(fitPathSegments(segments, 140, measure)).toBe("… › 2023 › Drafts");
    expect(fitPathSegments(segments, 80, measure)).toBe("… › Drafts");
    expect(fitPathSegments(["Clients"], 40, measure)).toBe("Clients");
    expect(fitPathSegments([], 140, measure)).toBe("");
  });

  test("autoFitUnstatedColumns widens unstated columns up to 320 px while preserving stated widths and row cap", () => {
    const sheet: Sheet = {
      name: "Ledger",
      rowCount: 1200,
      columnCount: 5,
      columnWidths: [],
      merges: [],
      cells: [
        { row: 1, column: 0, value: "Department", numeric: false },
        { row: 1, column: 1, value: "Region", numeric: false },
        { row: 2, column: 0, value: "Coastal ecology", numeric: false },
        {
          row: 2,
          column: 1,
          value: "Explicit width stays fixed even when very long",
          numeric: false,
        },
        { row: 2, column: 2, value: "A".repeat(120), numeric: false },
        { row: 2, column: 3, value: "Merged banner across multiple columns", numeric: false },
        {
          row: 3,
          column: 0,
          value: "Long free-running banner over empty right cells",
          numeric: false,
        },
        { row: 2, column: 4, value: "Rightmost column", numeric: false },
        {
          row: 500,
          column: 0,
          value: "Far below first screen row should not slow or bloat",
          numeric: false,
        },
      ],
    };
    const cellIndex = (row: number, column: number) => row * 16_384 + column;
    const cells = new Map(sheet.cells.map((cell) => [cellIndex(cell.row, cell.column), cell]));
    const look: Pick<SheetLayout, "defaultColumnWidth" | "frozen" | "shown" | "styles"> = {
      defaultColumnWidth: 64,
      frozen: { rows: 0, columns: 0 },
      styles: new Map(),
      shown: new Map(),
    };
    const columnSizes = new Map<number, number>([[1, 80]]);
    const merges = new Map([[cellIndex(2, 3), { left: 3, right: 5 }]]);

    autoFitUnstatedColumns({
      sheet,
      look,
      book: null,
      cells,
      columnSizes,
      merges,
      maxColumns: 50,
      cellPadding: 6,
      defaultPoints: 11,
      cellIndex,
      canvasFont: () => "400 11pt sans-serif",
      measure: (text) => text.length * 8,
    });

    expect(columnSizes.get(0)).toBe(15 * 8 + 12 + 8);
    expect(columnSizes.get(1)).toBe(80);
    expect(columnSizes.get(2)).toBe(AUTO_FIT_MAX_WIDTH);
    expect(columnSizes.get(3)).toBeUndefined();
    expect(columnSizes.get(4)).toBe(16 * 8 + 12 + 8);
  });
});
