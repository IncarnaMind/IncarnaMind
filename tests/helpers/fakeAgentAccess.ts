import { vi } from "vitest";
import {
  type AgentAccessDeps,
  createAgentAccess,
  createCheckRuns,
} from "../../src/core/agents/access";
import type { RunGrant } from "../../src/core/agents/askedChecks";
import { createHandOverTurns } from "../../src/core/agents/handedFiles";
import { createAgentWorkings } from "../../src/core/agents/workings";
import type { OutsideAnswer } from "../../src/core/answers";
import { translate } from "../../src/shared/i18n";

const AT = "2026-11-01T00:00:00.000Z";

/**
 * The core interface outside agents use, over a Library of nothing but what `overrides` gives:
 * a pairing named Codex that reaches the Folder "coast", and IncarnaMind's Answer `outcome`.
 */
export function accessAnswering(
  outcome: OutsideAnswer,
  overrides: Partial<AgentAccessDeps> = {},
  grant?: RunGrant,
  askedIn: string | null = null,
) {
  const deps: AgentAccessDeps = {
    sorting: { list: vi.fn(), submit: vi.fn() },
    admit: (pairingId) => ({
      id: pairingId,
      name: "Codex",
      folderIds: ["coast"],
      createdAt: AT,
      propose: false,
    }),
    reachOf: (pairingId) => ({
      id: pairingId,
      name: "Codex",
      folderIds: ["coast"],
      createdAt: AT,
      propose: false,
    }),
    folders: () => [{ id: "coast", name: "Coast", parentId: null, keepInside: false }],
    wallOf: () => null,
    foldersInScope: (folderIds) => [...folderIds],
    foldersInside: (folderId) => [folderId],
    documentsIn: () => ["tides"],
    noteTranscripts: () => [],
    refreshLiveTranscripts: () => undefined,
    search: async () => [],
    // A page of the Library's own `search`, one result per Passage, so a test that fakes `search`
    // fakes what the agent's search reads.
    searchPage: async (query, documentIds, { offset, count }) => {
      const searched = await deps.search(query, documentIds(), {});
      // As the Library's own: what it reaches once its wait is over.
      const reached = new Set(documentIds());
      const found = searched.filter((passage) => reached.has(passage.documentId));
      return {
        passages: found
          .slice(offset, offset + count)
          .map((passage) => ({ ...passage, matched: 1, matches: true })),
        results: found.length,
        matchedPassages: found.length,
        matchedDocuments: new Set(found.map((passage) => passage.documentId)).size,
        unmatched: [],
      };
    },
    phraseDocuments: () => null,
    passage: () => null,
    passagesBetween: () => [],
    citationSource: () => null,
    pageTexts: () => [],
    libraryLists: () => {
      throw new Error("Not called.");
    },
    libraryVersion: () => "",
    citing: { citeQuote: () => null, locate: () => null },
    citeFile: vi.fn(),
    citedOutside: () => false,
    citedFiles: () => [],
    notCited: () => false,
    recheck: () => {
      throw new Error("Not called.");
    },
    minds: () => [],
    documentsNamed: () => [],
    duplicatedFrom: () => null,
    exampleNotes: () => [],
    exampleDocuments: () => null,
    liveDocuments: () => [],
    mindBlocks: () => {
      throw new Error("Not called.");
    },
    editMind: () => {
      throw new Error("Not called.");
    },
    editOwnMind: () => {
      throw new Error("Not called.");
    },
    checkpoint: () => undefined,
    noteChanged: () => undefined,
    show: () => undefined,
    opened: () => undefined,
    mindMarkdown: () => "",
    createMind: () => {
      throw new Error("Not called.");
    },
    notesWrittenSince: () => 0,
    answer: async () => outcome,
    checkNote: () => {
      throw new Error("Not called.");
    },
    checkRecord: async () => ({ models: [], sentences: [] }),
    checkTask: () => {
      throw new Error("Not called.");
    },
    landJudged: () => {
      throw new Error("Not called.");
    },
    giveBack: () => {
      throw new Error("Not called.");
    },
    trim: () => {
      throw new Error("Not called.");
    },
    keepTaskOnly: () => undefined,
    markTooLong: () => ({ ok: true, value: 0 }),
    checkRuns: createCheckRuns(),
    workings: createAgentWorkings(),
    handOverTurns: createHandOverTurns(),
    versions: new Map(),
    citations: {
      find: () => null,
      near: () => [],
      mint: () => {
        throw new Error("Not called.");
      },
      documentsOf: () => new Set(),
    },
    requests: { ofPairing: () => [], markRead: () => null, forMind: () => [] },
    askedChecks: {
      holds: () => false,
      end: () => undefined,
      recordReportRefusal: () => 1,
      clearReportRefusals: () => undefined,
    },
    record: () => undefined,
    say: (key, params) => translate("en", key, params),
    language: () => "en",
    clock: () => 0,
    now: () => "2026-11-01T09:00:00.000Z",
    newId: () => "id",
    reportError: () => undefined,
    canvases: {
      list: () => [],
      get: () => null,
      version: () => {
        throw new Error("Not called.");
      },
      publish: () => {
        throw new Error("Not called.");
      },
      update: () => {
        throw new Error("Not called.");
      },
    },
    canvasChanged: () => undefined,
    doneSince: () => 0,
    handedAt: () => null,
    handedNote: () => null,
    handOver: () => Promise.reject(new Error("No file is handed over here.")),
    handedCheck: () => Promise.reject(new Error("No file is handed over here.")),
    wordFile: () => Promise.reject(new Error("No Word file is written here.")),
    saveWordFile: () => Promise.reject(new Error("No Word file is saved here.")),
    checksWritten: () => false,
    ...overrides,
  };
  return createAgentAccess(deps, "pairing", grant, askedIn);
}
