import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  type AgentAccessDeps,
  createAgentAccess,
  createCheckRuns,
} from "../../src/core/agents/access";
import { CONVERSATION_TOOLS, createAskedChecks } from "../../src/core/agents/askedChecks";
import { createHandOverTurns } from "../../src/core/agents/handedFiles";
import {
  parseReviseProposal,
  reviseRequestFor,
  withReviseRequest,
} from "../../src/core/agents/reviseProposal";
import { createAgentWorkings } from "../../src/core/agents/workings";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  type Mind,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { libraryLists } from "../../src/core/library/lists";
import { translate } from "../../src/shared/i18n";
import {
  pendingProposals,
  proposalRequestOf,
  recordProposalRequest,
} from "../../src/shared/proposals";

function noteWithWaitingProposal(requestId: string): Y.Doc {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const p = new Y.XmlElement("paragraph");
  blocks.insert(0, [p]);
  p.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-1");
  const text = new Y.XmlText();
  p.insert(0, [text]);
  text.insert(0, "Old words.", {
    [PROPOSAL_DELETE_MARK]: { id: "prop-1", request: requestId },
  });
  text.insert(text.length, "Waiting rewrite.", {
    [PROPOSAL_INSERT_MARK]: { id: "prop-1", request: requestId },
  });
  recordProposalRequest(doc, requestId, {
    source: "outside-agent",
    agent: "Claude Code",
    pairingId: "p1",
    createdAt: "2026-12-06T10:00:00.000Z",
  });
  return doc;
}

describe("Change Card follow-up revision helpers", () => {
  test("validates reviseProposal payloads", () => {
    expect(parseReviseProposal(undefined)).toBeUndefined();
    expect(parseReviseProposal({ request: "req-1", ids: ["p1", "p2"] })).toEqual({
      request: "req-1",
      ids: ["p1", "p2"],
    });
    expect(() => parseReviseProposal({ request: "", ids: ["p1"] })).toThrow(InvalidInputError);
    expect(() => parseReviseProposal({ request: "req-1", ids: [] })).toThrow(InvalidInputError);
    expect(() => parseReviseProposal("bad")).toThrow(InvalidInputError);
  });

  test("extracts reviseProposal request only for a matching conversation grant and Note", () => {
    const grant = {
      kind: "conversation" as const,
      tools: CONVERSATION_TOOLS,
      front: {
        mindId: "mind-1",
        reviseProposal: { request: "req-9", ids: ["p1"] },
      },
    };
    expect(reviseRequestFor(grant, "mind-1")).toBe("req-9");
    expect(reviseRequestFor(grant, "mind-other")).toBeUndefined();
    expect(reviseRequestFor({ kind: "check" }, "mind-1")).toBeUndefined();
    expect(reviseRequestFor(undefined, "mind-1")).toBeUndefined();

    const base = new Set(["a"]);
    const joined = withReviseRequest(base, "req-9");
    expect([...joined]).toEqual(["a", "req-9"]);
    expect([...base]).toEqual(["a"]);
    expect(withReviseRequest(base, undefined)).toBe(base);
  });

  test("captures reviseProposal before async waits so taking a normal question mid-call cannot apply the revision without review", async () => {
    const AT = "2026-12-06T10:00:00.000Z";
    const doc = noteWithWaitingProposal("req-waiting");
    const minds: Mind[] = [
      {
        id: "mind-1",
        title: "Tide notes",
        autoTitle: "",
        kind: "note",
        createdAt: AT,
        updatedAt: AT,
        folderId: "coast",
      },
    ];
    const pairingInfo = {
      id: "p1",
      name: "Claude Code",
      folderIds: ["coast"],
      createdAt: AT,
      propose: true,
    };
    const grant: {
      kind: "conversation";
      tools: typeof CONVERSATION_TOOLS;
      front: {
        mindId: string;
        words: string;
        selection: null;
        folder: string | null;
        reviseProposal?: { request: string; ids: string[] };
      };
    } = {
      kind: "conversation",
      tools: CONVERSATION_TOOLS,
      front: {
        mindId: "mind-1",
        words: "Change this proposed edit: make it shorter",
        selection: null,
        folder: "coast",
        reviseProposal: { request: "req-waiting", ids: ["prop-1"] },
      },
    };
    let nextId = 0;
    let admitCount = 0;
    const deps: AgentAccessDeps = {
      sorting: { list: vi.fn(), submit: vi.fn() },
      admit: () => {
        admitCount += 1;
        // On readmit after visualsFor/resolveInlineFileCitations awaits, simulate a queued normal
        // question being taken on the conversation grant (clearing front.reviseProposal).
        if (admitCount >= 3) {
          grant.front = {
            mindId: "mind-1",
            words: "Normal follow-up question",
            selection: null,
            folder: "coast",
          };
        }
        return pairingInfo;
      },
      reachOf: () => pairingInfo,
      folders: () => [{ id: "coast", name: "Coast", parentId: null, keepInside: false }],
      wallOf: () => null,
      foldersInScope: (ids) => [...ids],
      foldersInside: (folderId) => [folderId],
      documentsIn: () => [],
      noteTranscripts: () => [],
      refreshLiveTranscripts: () => undefined,
      search: async () => [],
      searchPage: async () => ({
        passages: [],
        results: 0,
        matchedPassages: 0,
        matchedDocuments: 0,
        unmatched: [],
      }),
      phraseDocuments: () => null,
      passage: () => null,
      passagesBetween: () => [],
      citationSource: () => null,
      pageTexts: () => [],
      libraryLists: () =>
        libraryLists({
          source: { kind: "library" },
          documents: [],
          folders: [],
          folderOf: new Map(),
          tagNames: new Map(),
          notes: [],
        }),
      libraryVersion: () => "",
      citing: { citeQuote: () => null, locate: () => null },
      citeFile: vi.fn(),
      citedOutside: () => false,
      citedFiles: () => [],
      notCited: () => false,
      recheck: () => {
        throw new Error("unused");
      },
      minds: () => minds,
      documentsNamed: () => [],
      duplicatedFrom: () => null,
      exampleNotes: () => [],
      exampleDocuments: () => null,
      liveDocuments: () => [],
      mindBlocks: (_mindId, look) => look(doc.getXmlFragment(MIND_CONTENT_FIELD)),
      editMind: (_mindId, edit) => edit(doc.getXmlFragment(MIND_CONTENT_FIELD)),
      editOwnMind: () => {
        throw new Error("unused");
      },
      checkpoint: () => undefined,
      noteChanged: () => undefined,
      show: () => undefined,
      opened: () => undefined,
      mindMarkdown: () => "",
      createMind: () => {
        throw new Error("unused");
      },
      notesWrittenSince: () => 0,
      answer: async () => ({ asked: false, reason: "not-ready" }),
      checkNote: () => {
        throw new Error("unused");
      },
      checkRecord: async () => ({ models: [], sentences: [] }),
      checkTask: () => {
        throw new Error("unused");
      },
      landJudged: () => {
        throw new Error("unused");
      },
      giveBack: () => undefined,
      trim: () => undefined,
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
          throw new Error("unused");
        },
        documentsOf: () => new Set(),
      },
      requests: { ofPairing: () => [], markRead: () => null, forMind: () => [] },
      askedChecks: createAskedChecks(() => AT),
      record: () => undefined,
      say: (key, params) => translate("en", key, params),
      language: () => "en",
      clock: () => Date.parse(AT),
      now: () => AT,
      newId: () => `new-${++nextId}`,
      reportError: () => undefined,
      canvases: {
        list: () => [],
        get: () => null,
        version: () => {
          throw new Error("unused");
        },
        publish: () => {
          throw new Error("unused");
        },
        update: () => {
          throw new Error("unused");
        },
      },
      canvasChanged: () => undefined,
      doneSince: () => 0,
      handedAt: () => null,
      handedNote: () => null,
      handOver: () => Promise.reject(new Error("unused")),
      handedCheck: () => Promise.reject(new Error("unused")),
      wordFile: () => Promise.reject(new Error("unused")),
      saveWordFile: () => Promise.reject(new Error("unused")),
      checksWritten: () => false,
    };

    const access = createAgentAccess(deps, "p1", grant);
    const read = (await access.readMind({ mindId: "mind-1", named: true })) as {
      version: string;
    };
    const proposed = await access.proposeChanges({
      mindId: "mind-1",
      version: read.version,
      changes: [{ paragraph: "¶1", text: "Shorter revised line." }],
    });
    expect(proposed.status).toBe("waiting");
    // Must NOT be marked as requested: "edit" (which applies at turn end without review).
    const waiting = pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD));
    expect(waiting).toHaveLength(1);
    const made = waiting[0] ? proposalRequestOf(doc, waiting[0].request) : null;
    expect(made?.source === "outside-agent" ? made.requested : undefined).toBeUndefined();
  });
});
