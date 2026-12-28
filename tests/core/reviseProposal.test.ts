import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  type AgentAccessDeps,
  createAgentAccess,
  createCheckRuns,
} from "../../src/core/agents/access";
import { CONVERSATION_TOOLS, createAskedChecks } from "../../src/core/agents/askedChecks";
import { createHandOverTurns } from "../../src/core/agents/handedFiles";
import { parseReviseProposal, reviseTargetFor } from "../../src/core/agents/reviseProposal";
import { createAgentWorkings } from "../../src/core/agents/workings";
import {
  BLOCK_ID_ATTRIBUTE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  type Mind,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { libraryLists } from "../../src/core/library/lists";
import { blockProposal, setProposal } from "../../src/core/proposals/write";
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
    [GENERATED_MARK]: {},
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

  test("finds the revision only for a matching conversation grant and Note", () => {
    const grant = {
      kind: "conversation" as const,
      tools: CONVERSATION_TOOLS,
      front: {
        mindId: "mind-1",
        reviseProposal: { request: "req-9", ids: ["p1"] },
      },
    };
    expect(reviseTargetFor(grant, "mind-1")).toEqual({ request: "req-9", ids: ["p1"] });
    expect(reviseTargetFor(grant, "mind-other")).toBeUndefined();
    expect(reviseTargetFor({ kind: "check" }, "mind-1")).toBeUndefined();
    expect(reviseTargetFor(undefined, "mind-1")).toBeUndefined();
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

  test("ordinary write that captures no revision does not inherit a later turn's revision during naming (#4196 access.ts:9471)", async () => {
    const AT = "2026-12-06T10:00:00.000Z";
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const pIns = new Y.XmlElement("paragraph");
    blocks.insert(0, [pIns]);
    pIns.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-ins");
    setProposal(pIns, blockProposal({ id: "prop-1", request: "req-waiting" }, "insert", ""));
    const tIns = new Y.XmlText();
    pIns.insert(0, [tIns]);
    tIns.insert(0, "Waiting added paragraph.");
    const p2 = new Y.XmlElement("paragraph");
    blocks.insert(blocks.length, [p2]);
    p2.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-2");
    const t2 = new Y.XmlText();
    p2.insert(0, [t2]);
    t2.insert(0, "Second paragraph.");
    recordProposalRequest(doc, "req-waiting", {
      source: "outside-agent",
      agent: "Claude Code",
      pairingId: "p1",
      createdAt: AT,
    });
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
    // Ordinary turn: NO reviseProposal at start of proposeChanges!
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
        words: "Edit paragraph 1",
        selection: null,
        folder: "coast",
      },
    };
    let nextId = 0;
    let admitCount = 0;
    const deps: AgentAccessDeps = {
      admit: () => {
        admitCount += 1;
        // On readmit after async waits, simulate the AI taking a queued card follow-up turn.
        if (admitCount >= 3) {
          grant.front = {
            mindId: "mind-1",
            words: "Revise waiting card",
            selection: null,
            folder: "coast",
            reviseProposal: { request: "req-waiting", ids: ["prop-1"] },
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
    // Ordinary write read "Second paragraph." as ¶1 (skipping the waiting inserted blk-ins).
    // When a queued revision for prop-1 takes front during async waits, namingOf must keep the
    // captured absence (null) so blk-ins is not promoted to ¶1 (shifting "Second paragraph." to ¶2).
    const proposed = await access.proposeChanges({
      mindId: "mind-1",
      version: read.version,
      changes: [{ paragraph: "¶1", text: "Second paragraph updated." }],
    });
    expect(proposed.status).toBe("applied");
    // Waiting inserted proposal prop-1 must remain untouched on blk-ins, and blk-2 holds the update.
    const waiting = pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD));
    expect(waiting.some((each) => each.id === "prop-1")).toBe(true);
    expect((blocks.get(0) as Y.XmlElement).toString()).toContain("Waiting added paragraph.");
    expect((blocks.get(1) as Y.XmlElement).toString()).toContain(" updated");
  });

  test("revision scopes ownership to reviseProposal.ids and does not reject a sibling card from the same request (#4196 access.ts:13680, reviseProposal.ts:48)", async () => {
    const AT = "2026-12-06T10:00:00.000Z";
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const addPara = (id: string, propId: string, oldText: string, newText: string) => {
      const p = new Y.XmlElement("paragraph");
      blocks.insert(blocks.length, [p]);
      p.setAttribute(BLOCK_ID_ATTRIBUTE, id);
      const t = new Y.XmlText();
      p.insert(0, [t]);
      t.insert(0, oldText, { [PROPOSAL_DELETE_MARK]: { id: propId, request: "req-shared" } });
      t.insert(t.length, newText, {
        [PROPOSAL_DELETE_MARK]: null,
        [PROPOSAL_INSERT_MARK]: { id: propId, request: "req-shared" },
        [GENERATED_MARK]: {},
      });
    };
    addPara("blk-1", "prop-1", "First old.", "First waiting.");
    addPara("blk-2", "prop-2", "Second old.", "Second waiting.");
    recordProposalRequest(doc, "req-shared", {
      source: "outside-agent",
      agent: "Claude Code",
      pairingId: "p1",
      createdAt: AT,
    });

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
    const grant = {
      kind: "conversation" as const,
      tools: CONVERSATION_TOOLS,
      front: {
        mindId: "mind-1",
        words: "Revise only card 1",
        selection: null,
        folder: "coast",
        reviseProposal: { request: "req-shared", ids: ["prop-1"] },
      },
    };
    let nextId = 0;
    const deps: AgentAccessDeps = {
      admit: () => pairingInfo,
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
    // Attempting to rewrite ¶2 (which holds sibling card prop-2 from the SAME request) must NOT
    // treat prop-2 as owned or reject prop-2!
    await expect(
      access.proposeChanges({
        mindId: "mind-1",
        version: read.version,
        changes: [{ paragraph: "¶2", text: "Hijacked second." }],
      }),
    ).rejects.toThrow();
    const stillWaiting = pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD));
    expect(stillWaiting.map((each) => each.id).sort()).toEqual(["prop-1", "prop-2"]);

    // Rewriting ¶1 (prop-1, which IS in reviseProposal.ids) succeeds and leaves prop-2 intact!
    const ok = await access.proposeChanges({
      mindId: "mind-1",
      version: read.version,
      changes: [{ paragraph: "¶1", text: "First revised." }],
    });
    expect(ok.status).toBe("waiting");
    const after = pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD));
    expect(after.some((each) => each.id === "prop-2")).toBe(true);
    expect(after.some((each) => each.id === "prop-1")).toBe(false);
  });

  // protects=revising a waiting proposal whose insertion run holds User words without GENERATED_MARK succeeds and keeps the User's words instead of throwing "would change the User's text"; fails_when=usersBlocks skips unmarked User text inside PROPOSAL_INSERT_MARK while resolveProposalText keeps it
  test("revising a waiting proposal preserves User words inside a proposalInsert run without GENERATED_MARK", async () => {
    const AT = "2026-12-06T10:00:00.000Z";
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    blocks.insert(0, [p]);
    p.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-1");
    const t = new Y.XmlText();
    p.insert(0, [t]);
    t.insert(0, "Old words.", {
      [PROPOSAL_DELETE_MARK]: { id: "prop-1", request: "req-waiting" },
    });
    t.insert(t.length, "Waiting ", {
      [PROPOSAL_DELETE_MARK]: null,
      [PROPOSAL_INSERT_MARK]: { id: "prop-1", request: "req-waiting" },
      [GENERATED_MARK]: {},
    });
    t.insert(t.length, "UserTyped", {
      [PROPOSAL_INSERT_MARK]: { id: "prop-1", request: "req-waiting" },
    });
    t.insert(t.length, "rewrite.", {
      [PROPOSAL_INSERT_MARK]: { id: "prop-1", request: "req-waiting" },
      [GENERATED_MARK]: {},
    });
    recordProposalRequest(doc, "req-waiting", {
      source: "outside-agent",
      agent: "Claude Code",
      pairingId: "p1",
      createdAt: AT,
    });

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
    const grant = {
      kind: "conversation" as const,
      tools: CONVERSATION_TOOLS,
      front: {
        mindId: "mind-1",
        words: "Try different wording",
        selection: null,
        folder: "coast",
        reviseProposal: { request: "req-waiting", ids: ["prop-1"] },
      },
    };
    let nextId = 0;
    const deps: AgentAccessDeps = {
      admit: () => pairingInfo,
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
      editMind: (_mindId, edit) => doc.transact(() => edit(doc.getXmlFragment(MIND_CONTENT_FIELD))),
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
    const revised = await access.proposeChanges({
      mindId: "mind-1",
      version: read.version,
      changes: [{ paragraph: "¶1", text: "Fresh rewrite." }],
    });
    expect(revised.status).toBe("waiting");
    const fullText = (doc.getXmlFragment(MIND_CONTENT_FIELD).get(0) as Y.XmlElement).toString();
    expect(fullText).toContain("UserTyped");
  });
});
