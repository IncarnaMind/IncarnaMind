import { beforeAll, describe, expect, test } from "vitest";
import type { Document } from "../../src/core/api";
import { markdownUnits } from "../../src/core/documents/formats/text";
import { allItemsOf, shownItems } from "../../src/renderer/src/allItems";
import type { Findings } from "../../src/renderer/src/finding";
import type * as Palette from "../../src/renderer/src/palette";
import { type ScopeLibrary, scopeChoices } from "../../src/renderer/src/scope";
import type * as ObsidianViewer from "../../src/renderer/src/viewer/obsidianViewer";
import { parseObsidianNote } from "../../src/shared/obsidian";

let palette: typeof Palette;
let obsidianViewer: typeof ObsidianViewer;

beforeAll(async () => {
  const bridge = new Proxy({}, { get: () => () => () => undefined });
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
  };
  palette = await import("../../src/renderer/src/palette");
  obsidianViewer = await import("../../src/renderer/src/viewer/obsidianViewer");
});

function vaultDoc(overrides: Partial<Document> = {}): Document {
  return {
    id: "doc-1",
    name: "Overview",
    kind: "markdown",
    contentHash: "hash-1",
    path: "/vault/Overview.md",
    fileStatus: "available",
    keptByApp: false,
    linkedFolderId: "lf-1",
    size: 120,
    pageCount: null,
    status: "ready",
    progress: null,
    scan: null,
    failure: null,
    unreadParts: null,
    folderId: null,
    relativePath: "Overview.md",
    groupIds: [],
    tags: [],
    reference: null,
    fileProperties: null,
    web: null,
    textEncoding: "utf-8",
    obsidianVault: true,
    aliases: ["Field Handbook", "季度路线图"],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Obsidian aliases in Library, ⌘K and @ scope", () => {
  test("Library filter matches English and Chinese aliases without altering displayed name", () => {
    const doc = vaultDoc();
    const items = allItemsOf({
      documents: [doc],
      minds: [],
      canvases: [],
      aiOutputs: [],
      meetings: [],
      writers: new Map(),
      documentFolders: new Map(),
    });
    const baseQuery = {
      filter: "all" as const,
      folderIds: new Set<string>(),
      kinds: new Set<never>(),
    };
    expect(
      shownItems(items, { ...baseQuery, search: "Field Handbook" }).map((i) => i.name),
    ).toEqual(["Overview"]);
    expect(shownItems(items, { ...baseQuery, search: "路线图" }).map((i) => i.name)).toEqual([
      "Overview",
    ]);
  });

  test("⌘K finds a vault note by alias with empty name highlight ranges", () => {
    const doc = vaultDoc();
    const findings: Findings = {
      kinds: [
        {
          kind: {
            kind: "document",
            group: { id: "documents", title: "palette.group.documents" },
            objects: () => [],
            subscribe: () => () => {},
            open: () => {},
          },
          objects: [
            {
              ref: { kind: "document", id: doc.id },
              name: doc.name,
              aliases: doc.aliases,
              meta: "Markdown",
              icon: () => null,
            },
          ],
        },
      ],
      names: new Map([[`document:${doc.id}`, doc.name]]),
    };

    const groups = palette.nameGroups(["handbook"], findings);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.items[0]).toMatchObject({
      kind: "object",
      name: "Overview",
      ranges: [],
    });
    const ranked = palette.rankedNamesAndActions(groups, [], ["handbook"]);
    expect(ranked[0]?.items[0]?.name).toBe("Overview");
  });

  test("@ scope picker offers a vault note by its English or Chinese alias", () => {
    const doc = vaultDoc();
    const library: ScopeLibrary = {
      folders: [],
      groups: [],
      tags: [],
      documents: [doc],
    };
    const empty = { folderIds: [], tagIds: [], documentIds: [] };
    expect(scopeChoices(library, empty, "Handbook").map((c) => c.name)).toEqual(["Overview"]);
    expect(scopeChoices(library, empty, "luxiantu").map((c) => c.name)).toEqual(["Overview"]);
  });
});

describe("Obsidian viewer heading and fallback quote helpers", () => {
  test("findHeadingIndex matches exact, case-insensitive, Chinese, and missing headings", () => {
    const units = markdownUnits(
      "# Top\n\nIntro\n\n## Budget Review\n\nNumbers\n\n## 预算评估\n\n金额",
    );
    expect(obsidianViewer.findHeadingIndex(units, "Budget Review")).toBe(1);
    expect(obsidianViewer.findHeadingIndex(units, "budget review")).toBe(1);
    expect(obsidianViewer.findHeadingIndex(units, "预算评估")).toBe(2);
    expect(obsidianViewer.findHeadingIndex(units, "Renamed Heading")).toBeNull();
    expect(obsidianViewer.findHeadingIndex(units, undefined)).toBeNull();
  });

  test("fallbackObsidianHighlight finds a pre-upgrade bracketed quote in cleaned body", () => {
    const raw =
      "---\ntitle: Note\n---\n\n# Section One\n\nReview the [[Target|clean words]] before approval.";
    const parsed = parseObsidianNote(raw);
    const units = markdownUnits(parsed.body);
    const ranges = obsidianViewer.fallbackObsidianHighlight(
      parsed.body,
      units,
      ["Review the [[Target|clean words]] before approval."],
      {
        documentId: "doc-1",
        request: 1,
        citation: {
          contentHash: "h1",
          check: "found",
          checkReason: null,
          location: { kind: "section", heading: "Section One" },
        },
      },
    );
    expect(ranges).toHaveLength(1);
    const first = ranges[0];
    if (first) {
      expect(parsed.body.slice(first.start, first.end)).toBe(
        "Review the clean words before approval.",
      );
    }
  });
});
