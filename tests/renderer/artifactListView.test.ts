import { describe, expect, it } from "vitest";
import type { AiOutput } from "../../src/core/api";
import {
  artifactKindLabel,
  artifactMadeByLabel,
  artifactName,
  formatArtifactWhen,
} from "../../src/renderer/src/components/artifacts/artifact-display-labels";
import {
  ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES,
  activeArtifactListSearchQuery,
  clampArtifactListSearchQuery,
  filterArtifactsBySearchQuery,
} from "../../src/renderer/src/components/artifacts/artifact-list-search";
import {
  artifactKindOptions,
  artifactProgramOptions,
  canOpenArtifact,
  countArtifactListFilters,
  DEFAULT_ARTIFACT_LIST_SORT,
  EMPTY_ARTIFACT_LIST_FILTER,
  filterArtifactList,
  nextArtifactListSort,
  sortArtifactList,
} from "../../src/renderer/src/components/artifacts/artifact-list-view";
import { translate } from "../../src/shared/i18n";

const enT = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);
const zhT = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("zh-CN", key, params);

const SAMPLE: readonly AiOutput[] = [
  {
    id: "note:1",
    kind: "note",
    name: "Harbour brief",
    pairingId: "p-claude",
    client: "claude-code",
    program: "Claude Code",
    model: "claude-sonnet-5-5",
    createdAt: "2026-12-04T10:00:00.000Z",
    conversation: { id: "c-1", title: "Harbour Q&A", mindId: "m-1" },
    deleted: false,
    note: {
      mindId: "m-1",
      turnId: "t-1",
      created: false,
      changedCount: 2,
      waitingCount: 0,
      firstBlockId: "b-1",
      requests: ["req-1"],
    },
  },
  {
    id: "canvas:1",
    kind: "canvas",
    name: "季度图表",
    pairingId: "p-codex",
    client: "codex",
    program: "Codex",
    model: "gpt-5.4",
    createdAt: "2026-12-04T12:00:00.000Z",
    conversation: null,
    deleted: false,
    canvas: { canvasId: "cv-1", version: 1 },
  },
  {
    id: "word:1",
    kind: "word",
    name: "Board report.docx",
    pairingId: "p-claude",
    client: "claude-code",
    program: "Claude Code",
    model: "claude-opus-5-5",
    createdAt: "2026-12-04T11:00:00.000Z",
    conversation: { id: "c-1", title: "Harbour Q&A", mindId: "m-1" },
    deleted: false,
    file: {
      fileId: "f-1",
      documentId: "d-1",
      fileKind: "docx",
      size: 24_576,
      version: 1,
      savedPath: "/tmp/Board report.docx",
    },
  },
  {
    id: "file:1",
    kind: "file",
    name: "Deck slides.pptx",
    pairingId: "p-opencode",
    client: "opencode",
    program: "OpenCode",
    model: null,
    createdAt: "2026-12-03T09:00:00.000Z",
    conversation: null,
    deleted: false,
    file: {
      fileId: "f-2",
      documentId: "d-2",
      fileKind: "pptx",
      size: 102_400,
      version: 1,
      savedPath: null,
    },
  },
  {
    id: "note:deleted",
    kind: "note",
    name: "Removed draft",
    pairingId: "p-claude",
    client: "claude-code",
    program: "Claude Code",
    model: "claude-sonnet-5-5",
    createdAt: "2026-12-02T08:00:00.000Z",
    conversation: { id: "c-1", title: "Harbour Q&A", mindId: "m-1" },
    deleted: true,
    note: {
      mindId: "m-gone",
      turnId: "t-2",
      created: true,
      changedCount: 0,
      waitingCount: 0,
      firstBlockId: null,
      requests: [],
    },
  },
];

describe("artifact list search, filter, sort, and labels", () => {
  it("matches names case-insensitively and across Chinese / pinyin, clamping oversized queries", () => {
    expect(filterArtifactsBySearchQuery(SAMPLE, "harbour", enT).map((item) => item.id)).toEqual([
      "note:1",
    ]);
    expect(filterArtifactsBySearchQuery(SAMPLE, "季度", zhT).map((item) => item.id)).toEqual([
      "canvas:1",
    ]);
    expect(filterArtifactsBySearchQuery(SAMPLE, "jidu", zhT).map((item) => item.id)).toEqual([
      "canvas:1",
    ]);
    expect(filterArtifactsBySearchQuery(SAMPLE, "missing", enT)).toEqual([]);

    const long = "你".repeat(ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES);
    const clamped = clampArtifactListSearchQuery(long);
    expect(clamped.length).toBeLessThanOrEqual(ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES + 1);
    expect(activeArtifactListSearchQuery(clamped)).toBeNull();
  });

  it("filters by kind, program, and search query, and sorts cleanly", () => {
    const defaultSorted = sortArtifactList(SAMPLE, DEFAULT_ARTIFACT_LIST_SORT, "en", enT);
    expect(defaultSorted.map((item) => item.id)).toEqual([
      "canvas:1",
      "word:1",
      "note:1",
      "file:1",
      "note:deleted",
    ]);

    const onlyNotesAndCanvas = {
      ...EMPTY_ARTIFACT_LIST_FILTER,
      kinds: ["note", "canvas"] as const,
    };
    expect(countArtifactListFilters(onlyNotesAndCanvas)).toBe(1);
    expect(
      sortArtifactList(
        filterArtifactList(SAMPLE, onlyNotesAndCanvas, enT),
        DEFAULT_ARTIFACT_LIST_SORT,
        "en",
        enT,
      ).map((item) => item.id),
    ).toEqual(["canvas:1", "note:1", "note:deleted"]);

    const claudeNotes = {
      kinds: ["note", "canvas"] as const,
      programs: ["Claude Code"] as const,
    };
    expect(countArtifactListFilters(claudeNotes)).toBe(2);
    const claudeOnly = filterArtifactList(SAMPLE, claudeNotes, enT);
    expect(claudeOnly.map((item) => item.id)).toEqual(["note:1", "note:deleted"]);

    const searched = filterArtifactsBySearchQuery(claudeOnly, "brief", enT);
    expect(searched.map((item) => item.id)).toEqual(["note:1"]);

    const nameAsc = nextArtifactListSort(DEFAULT_ARTIFACT_LIST_SORT, "name");
    expect(nameAsc).toEqual({ field: "name", direction: "asc" });
    const nameDesc = nextArtifactListSort(nameAsc, "name");
    expect(nameDesc).toEqual({ field: "name", direction: "desc" });
    const backToDefault = nextArtifactListSort(nameDesc, "name");
    expect(backToDefault).toEqual(DEFAULT_ARTIFACT_LIST_SORT);
    expect(sortArtifactList(SAMPLE, nameAsc, "en", enT).map((item) => item.id)).toEqual([
      "word:1",
      "file:1",
      "note:1",
      "note:deleted",
      "canvas:1",
    ]);
  });

  it("builds unique kind and program options and localized display labels", () => {
    expect(artifactKindOptions(SAMPLE, enT)).toEqual([
      { kind: "note", label: "Note", count: 2 },
      { kind: "canvas", label: "Canvas", count: 1 },
      { kind: "word", label: "Word file", count: 1 },
      { kind: "file", label: "File", count: 1 },
    ]);
    expect(artifactProgramOptions(SAMPLE, enT)).toEqual([
      { program: "Claude Code", label: "Claude Code", count: 3 },
      { program: "Codex", label: "Codex", count: 1 },
      { program: "OpenCode", label: "OpenCode", count: 1 },
    ]);

    expect(artifactKindLabel(SAMPLE[0] as AiOutput, enT)).toBe("Note");
    expect(artifactKindLabel(SAMPLE[1] as AiOutput, enT)).toBe("Canvas");
    expect(artifactKindLabel(SAMPLE[2] as AiOutput, enT)).toBe("Word file");
    expect(artifactKindLabel(SAMPLE[3] as AiOutput, enT)).toBe("PowerPoint file");

    expect(artifactKindLabel(SAMPLE[0] as AiOutput, zhT)).toBe("笔记");
    expect(artifactKindLabel(SAMPLE[1] as AiOutput, zhT)).toBe("页面");
    expect(artifactKindLabel(SAMPLE[2] as AiOutput, zhT)).toBe("Word 文件");
    expect(artifactKindLabel(SAMPLE[3] as AiOutput, zhT)).toBe("PowerPoint 文件");

    expect(artifactMadeByLabel(SAMPLE[0] as AiOutput, enT)).toBe("Claude Code · Sonnet 5.5");
    expect(artifactMadeByLabel(SAMPLE[3] as AiOutput, enT)).toBe("OpenCode");
    expect(artifactName({ ...(SAMPLE[0] as AiOutput), name: "   " }, enT)).toBe("Untitled");

    const now = new Date("2026-12-04T15:00:00.000Z");
    expect(formatArtifactWhen("2026-12-04T10:00:00.000Z", "en", now)).not.toBe("");
    expect(formatArtifactWhen("2026-12-04T10:00:00.000Z", "zh-CN", now)).not.toBe("");
  });

  it("blocks Open for deleted Notes and deleted files while allowing live items", () => {
    expect(canOpenArtifact(SAMPLE[0] as AiOutput)).toBe(true);
    expect(canOpenArtifact(SAMPLE[1] as AiOutput)).toBe(true);
    expect(canOpenArtifact(SAMPLE[2] as AiOutput)).toBe(true);
    expect(canOpenArtifact(SAMPLE[3] as AiOutput)).toBe(true);
    expect(canOpenArtifact(SAMPLE[4] as AiOutput)).toBe(false);
  });
});
