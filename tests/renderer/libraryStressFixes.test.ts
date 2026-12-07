import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Sheet } from "../../src/core/documents/formats/grid";
import type { SheetLayout } from "../../src/core/documents/formats/sheetLayout";
import { fitPathSegments, placeSegments } from "../../src/renderer/src/components/all/itemWords";
import {
  AUTO_FIT_MAX_WIDTH,
  autoFitUnstatedColumns,
} from "../../src/renderer/src/viewer/sheetAutoFit";
import { translate } from "../../src/shared/i18n";
import { messages as enAll } from "../../src/shared/i18n/en/all";
import { messages as enSidebar } from "../../src/shared/i18n/en/sidebar";
import { messages as zhAll } from "../../src/shared/i18n/zh-CN/all";
import { messages as zhSidebar } from "../../src/shared/i18n/zh-CN/sidebar";

const ROOT = join(__dirname, "../..");

describe("Library stress pass defect regressions (#4226)", () => {
  test("PDF page text host blends with multiply so scaling during resize never blanks cited text", () => {
    const css = readFileSync(join(ROOT, "src/renderer/src/viewer/viewer.css"), "utf8");
    const pageRule = css.match(/\.viewer-page\s*\{[^}]*\}/);
    const textHostRule = css.match(/\.pdf-page-text\s*\{[^}]*\}/);
    expect(pageRule?.[0] ?? "").toMatch(/isolation:\s*isolate/);
    expect(textHostRule?.[0] ?? "").toMatch(/mix-blend-mode:\s*multiply/);
  });

  test("AllFilterMenu scrolls its folder list in its own bounded region without a conflicting max-h utility", () => {
    const source = readFileSync(
      join(ROOT, "src/renderer/src/components/all/AllFilterMenu.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/\$\{menuClass\}[^"`]*max-h-\[70vh\]/);
    expect(source).toContain('data-testid="all-filter-folders"');
    expect(source).toMatch(/all-filter-folders[\s\S]{0,160}overflow-y-auto/);
  });

  test("All page Chinese strings and sidebar New folder label are consistent", () => {
    expect(zhAll["all.filter.added"]).toBe(zhAll["all.addedByYou"]);
    expect(zhAll["all.filter.added"]).toBe("你添加的");
    expect(enSidebar["sidebar.newFolder"]).toBe("New folder");
    expect(zhSidebar["sidebar.newFolder"]).toBe("新建文件夹");
    expect(enAll["all.addedAt"]).toBe("Added {when}");
    expect(zhAll["all.addedAt"]).toBe("{when}添加");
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

    expect(columnSizes.get(0)).toBe(15 * 8 + 12 + 8); // "Coastal ecology", ignoring row 3 banner & row 500
    expect(columnSizes.get(1)).toBe(80); // explicit stated width kept exact
    expect(columnSizes.get(2)).toBe(AUTO_FIT_MAX_WIDTH); // capped at 320 px
    expect(columnSizes.get(3)).toBeUndefined(); // horizontally merged cell skipped
    expect(columnSizes.get(4)).toBe(16 * 8 + 12 + 8); // rightmost column still fits
  });
});
