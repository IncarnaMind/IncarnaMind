/**
 * Exhaustive 25-case security matrix for `noteToCheck` (#3967, Part 1) plus free scripted
 * in-conversation Check tests on Claude Code, Codex, and OpenCode.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import {
  type AgentAccessDeps,
  AgentRefusedError,
  createAgentAccess,
  createCheckRuns,
} from "../../src/core/agents/access";
import {
  CHECK_RUN_TOOLS,
  CONVERSATION_TOOLS,
  createAskedChecks,
  type RunGrant,
  replyTargetId,
} from "../../src/core/agents/askedChecks";
import { createHandOverTurns } from "../../src/core/agents/handedFiles";
import { createAgentWorkings } from "../../src/core/agents/workings";
import { MIND_SETTINGS_FIELD, type Mind, type NoteTurnEvent } from "../../src/core/api";
import { libraryLists } from "../../src/core/library/lists";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { translate } from "../../src/shared/i18n";
import { setMindScope } from "../../src/shared/mindScope";
import { decideProposals } from "../../src/shared/proposals";
import { folderScope } from "../../src/shared/searchScope";
import { writeVerification } from "../../src/shared/verification";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

const TIDES = [
  "# Tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon.",
  "",
  "The range of a spring tide is the largest of the month.",
].join("\n");

const SPRING = "Spring tides come twice in every month.";
const NEAP = "Neap tides have the largest range of the month.";
const TWICE = "Spring tides happen twice a month";
const LARGEST = "The range of a spring tide is the largest of the month.";

const NOT_YOURS = translate("en", "agents.check.notYours");
const READ_ONLY = translate("en", "agents.problem.read-only");
const NOT_FOUND = translate("en", "agents.problem.not-found");
const NOT_SHARED = translate("en", "agents.notShared");
const CHECK_RUN = translate("en", "agents.problem.checkRun");
const BEYOND_REACH = translate("en", "agents.check.beyondReach");

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const refusal = (result: unknown): string => {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
};

const plainTextOf = (doc: ReturnType<typeof readMind>): string =>
  doc.textBetween(0, doc.content.size, "\n", " ");

async function cited(agent: Agent, quote: string): Promise<string> {
  const { passages } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "spring tides range" } }),
  );
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote })) },
    }),
  );
  const found = citations.find((each) => each.cite !== null)?.cite;
  if (!found) throw new Error(`No Passage holds “${quote}”.`);
  return found;
}

async function checkAndReport(agent: Agent, mindId: string) {
  const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
    await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
  );
  const n = (text: string) => given.sentences.find((each) => each.text === text)?.n;
  const results = given.sentences.map((sentence) => {
    if (sentence.text === SPRING) {
      return { n: sentence.n, verdict: "supported" as const, quote: TWICE };
    }
    if (sentence.text === NEAP) {
      return { n: sentence.n, verdict: "contradicted" as const, quote: LARGEST };
    }
    return { n: sentence.n, verdict: "supported" as const, quote: TWICE };
  });
  const payload = await Promise.all(
    results.map(async (each) => ({
      n: each.n,
      verdict: each.verdict,
      cites: [await cited(agent, each.quote)],
    })),
  );
  expect(n(SPRING) ?? given.sentences[0]?.n).toBeDefined();
  return structured<{ marked: number }>(
    await agent.callTool({
      name: "report_check",
      arguments: { mindId, task: given.task, results: payload },
    }),
  );
}

/**
 * Sets up a real Core with two Folders ("Coast" shared, "Secret" unshared), Documents in each,
 * a User-written Note M in Coast, another User-written Note N in Coast, an unshared Note U in
 * Secret, and helpers to run a scripted conversation / check / standalone MCP call.
 */
async function setupFixture(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  { client = "opencode", propose = true }: { client?: OwnAiClient; propose?: boolean } = {},
) {
  let actError: unknown = null;
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    purge: async () => true,
    choosesModes: (each) => each === "claude-code",
    async run(request) {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        return await act(agent, request);
      } catch (err) {
        actError = err;
        throw err;
      }
    },
  };
  const started = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const { core } = started;
  const sources = await createSourceFolder();
  const [tides, secretDoc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", TIDES),
    await writeSourceFile(sources, "Secret.md", "# Secret\n\nSecret harbour schedules.\n"),
  ]);
  if (!tides || !secretDoc) throw new Error("Documents weren't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "Shared folder." });
  const secret = await core.createLibraryGroup({ name: "Secret", description: "Private folder." });
  await core.assignDocumentGroup(tides.id, coast.id);
  await core.assignDocumentGroup(secretDoc.id, secret.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: client === "claude-code" ? "Claude Code" : client === "codex" ? "Codex" : "OpenCode",
    client,
    folderIds: [coast.id],
    propose,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });

  const createUserNote = async (title: string, folderId: string | null, sentences: string[]) => {
    const mind = await core.createMind({ title, folderId });
    const mindClient = await connectToMind(core, mind.id);
    writeMind(
      mindClient,
      sentences.map((text) => note(text)),
    );
    await mindClient.settled();
    return { mindId: mind.id, mindClient };
  };

  const noteM = await createUserNote("User Note M", coast.id, [SPRING, NEAP]);
  const noteN = await createUserNote("User Note N", coast.id, [SPRING]);
  const noteU = await createUserNote("Unshared Note U", secret.id, [SPRING]);

  const askAndWait = async (
    mindId: string,
    words = "Check this note.",
    conversationId?: string,
  ) => {
    const ended = new Promise<NoteTurnEvent>((resolve) => {
      const off = core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") {
          off();
          resolve(event);
        }
      });
    });
    const res = await core.askInNote({
      mindId,
      words,
      pairingId: pairing.id,
      ...(conversationId && { conversationId }),
    });
    expect(res.kind).toBe("started");
    const turn = await ended;
    if (actError) {
      const err = actError;
      actError = null;
      throw err;
    }
    return { start: res, turn };
  };

  const marksOf = async (
    mindClient: Awaited<ReturnType<typeof connectToMind>>,
    folderId: string,
  ) => {
    await mindClient.settled();
    const versions = new Map(
      (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
    );
    return claimSpans(readMind(mindClient)).map((span) => ({
      text: span.sentence.text,
      state: claimCheckShown(span.check, {
        footing: "not-yet-known",
        text: span.sentence.text,
        versions,
        folderId,
        scope: null,
      }).state,
    }));
  };

  return {
    core,
    coast,
    secret,
    tides,
    secretDoc,
    pairing,
    launch,
    noteM,
    noteN,
    noteU,
    createUserNote,
    askAndWait,
    marksOf,
  };
}

/** Lightweight direct `createAgentAccess` harness for lent-example & malformed-input rows. */
function directAccess({
  propose = true,
  grant,
  folderIds = ["coast"],
  exampleNotes = [],
  askedFor = [],
  deletedM = false,
}: {
  propose?: boolean;
  grant?: RunGrant;
  folderIds?: string[];
  exampleNotes?: string[];
  askedFor?: string[];
  deletedM?: boolean;
} = {}) {
  const AT = "2026-11-30T10:00:00.000Z";
  const askedChecks = createAskedChecks(() => AT);
  for (const id of askedFor) askedChecks.asked("p1", id);
  const minds: Mind[] = [
    ...(deletedM
      ? []
      : [
          {
            id: "mind-m",
            title: "Note M",
            autoTitle: "",
            kind: "note" as const,
            createdAt: AT,
            updatedAt: AT,
            folderId: exampleNotes.includes("mind-m") ? null : "coast",
          },
        ]),
    {
      id: "mind-u",
      title: "Note U",
      autoTitle: "",
      kind: "note" as const,
      createdAt: AT,
      updatedAt: AT,
      folderId: "secret",
    },
  ];
  const pairingInfo = {
    id: "p1",
    name: "OpenCode",
    folderIds,
    createdAt: AT,
    propose,
  };
  const deps: AgentAccessDeps = {
    sorting: { list: vi.fn(), submit: vi.fn() },
    admit: () => pairingInfo,
    reachOf: () => pairingInfo,
    folders: () => [
      { id: "coast", name: "Coast", parentId: null, keepInside: false },
      { id: "secret", name: "Secret", parentId: null, keepInside: false },
    ],
    wallOf: () => null,
    foldersInScope: (ids) => [...ids],
    foldersInside: (folderId) => [folderId],
    documentsIn: (ids) => (ids.includes("coast") ? ["tides"] : ["secret-doc"]),
    noteTranscripts: () => [],
    refreshLiveTranscripts: () => undefined,
    search: async () => [],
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
    exampleNotes: () => exampleNotes,
    exampleDocuments: (id) => (exampleNotes.includes(id) ? ["example-doc"] : null),
    liveDocuments: () => [],
    mindBlocks: (_mindId, look) => look(new Y.Doc().getXmlFragment("blocks")),
    editMind: () => {
      throw new Error("unused");
    },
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
    checkTask: () => ({
      ok: true,
      value: {
        task: "task-1",
        sentences: [{ n: 1, text: SPRING, cited: [] }],
        notRead: 0,
      },
    }),
    landJudged: () => ({
      ok: true,
      value: {
        marked: 1,
        unconfirmed: [],
        unreported: [],
        unknown: [],
        changesNotKept: [],
        explainIn: null,
        evidenceUnkept: [],
        changed: [],
      },
    }),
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
      mint: () => {
        throw new Error("unused");
      },
      documentsOf: () => new Set(),
    },
    requests: { ofPairing: () => [], markRead: () => null, forMind: () => [] },
    askedChecks,
    record: () => undefined,
    say: (key, params) => translate("en", key, params),
    language: () => "en",
    clock: () => Date.parse(AT),
    now: () => AT,
    newId: () => "id-1",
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
  return createAgentAccess(deps, "p1", grant);
}

describe("noteToCheck 25-case security matrix (#3967, Part 1)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // Case 1: conversation on Note M (propose=true), target own Note M (User-created) -> ALLOW
  it("Case 1: conversation on Note M (propose=true) allows checking User-created Note M", async () => {
    let marked = 0;
    const fx = await setupFixture(async (agent) => {
      const res = await checkAndReport(agent, fx.noteM.mindId);
      marked = res.marked;
      return { kind: "finished", reply: "Checked." };
    });
    await fx.askAndWait(fx.noteM.mindId);
    expect(marked).toBe(2);
    expect(await fx.marksOf(fx.noteM.mindClient, fx.coast.id)).toEqual([
      { text: SPRING, state: "supported" },
      { text: NEAP, state: "contradicted" },
    ]);
  });

  // Case 2: conversation on Note M (propose=true), target own Note M (User-created, AI drafted via propose_changes - oc-en-2 repro) -> ALLOW
  it("Case 2: conversation on Note M (propose=true) allows checking User-created Note M drafted via propose_changes", async () => {
    let marked = 0;
    let proposedStatus = "";
    let step = 0;
    const fx = await setupFixture(async (agent) => {
      step += 1;
      if (step === 1) {
        const read = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: fx.noteM.mindId, named: true },
          }),
        );
        const proposed = structured<{ status: string }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: fx.noteM.mindId,
              version: read.version,
              changes: [{ paragraph: "¶0+", text: SPRING }],
            },
          }),
        );
        proposedStatus = proposed.status;
        return { kind: "finished", reply: "Drafted." };
      }
      const res = await checkAndReport(agent, fx.noteM.mindId);
      marked = res.marked;
      return { kind: "finished", reply: "Checked." };
    });
    const empty = await fx.core.createMind({ title: "Blank User Note", folderId: fx.coast.id });
    fx.noteM.mindId = empty.id;
    const first = await fx.askAndWait(empty.id, "Draft a sentence about spring tides.");
    expect(first.turn.state).toBe("landed");
    expect(proposedStatus).toBe("applied");
    const editor = await connectToMind(fx.core, empty.id);
    editor.doc.transact(() => {
      decideProposals(editor.blocks, () => true, "accept");
    });
    await editor.settled();
    const second = await fx.askAndWait(empty.id, "Check this note.", first.turn.conversationId);
    expect(second.turn.state).toBe("landed");
    expect(marked).toBeGreaterThanOrEqual(1);
    expect(await fx.marksOf(editor, fx.coast.id)).toEqual([{ text: SPRING, state: "supported" }]);
  });

  // Case 3: conversation on Note M (propose=true), target own Note M (AI-created via create_mind) -> ALLOW
  it("Case 3: conversation on Note M (propose=true) allows checking AI-created Note M", async () => {
    let aiMindId = "";
    let marked = 0;
    const fx = await setupFixture(async (agent) => {
      const res = await checkAndReport(agent, aiMindId);
      marked = res.marked;
      return { kind: "finished", reply: "Checked." };
    });
    const standalone = await connectLegacyAgent(fx.launch);
    const created = structured<{ mindId: string }>(
      await standalone.callTool({
        name: "create_mind",
        arguments: { title: "AI Note", folderId: fx.coast.id, markdown: SPRING },
      }),
    );
    aiMindId = created.mindId;
    await fx.askAndWait(aiMindId);
    expect(marked).toBe(1);
  });

  // Case 4: conversation on Note M (propose=true), target own Note M (Verified file Note, verification !== null) -> ALLOW
  it("Case 4: conversation on Note M (propose=true) allows checking a verified file Note M", async () => {
    let marked = 0;
    const fx = await setupFixture(async (agent) => {
      const res = await checkAndReport(agent, fx.noteM.mindId);
      marked = res.marked;
      return { kind: "finished", reply: "Checked." };
    });
    const pages: Record<string, number> = {};
    for (const child of fx.noteM.mindClient.blocks.toArray()) {
      if (child instanceof Y.XmlElement) {
        const blockId = child.getAttribute("id");
        if (typeof blockId === "string" && blockId !== "") pages[blockId] = 1;
      }
    }
    fx.noteM.mindClient.doc.transact(() => {
      writeVerification(fx.noteM.mindClient.doc.getMap(MIND_SETTINGS_FIELD), {
        documentId: "verified-external-doc-1",
        documentName: "Draft.docx",
        pages,
        claims: null,
        comments: false,
      });
    });
    await fx.noteM.mindClient.settled();
    await fx.askAndWait(fx.noteM.mindId);
    expect(marked).toBe(2);
  });

  // Case 5: conversation on Note M (propose=true), target own Note M (Lent example Note) -> ALLOW
  it("Case 5: conversation on Note M (propose=true) allows checking a lent example Note M", async () => {
    const access = directAccess({
      propose: true,
      folderIds: ["coast"],
      exampleNotes: ["mind-m"],
      grant: {
        kind: "conversation",
        tools: CONVERSATION_TOOLS,
        front: { mindId: "mind-m", selection: null, words: "check", folder: null },
      },
    });
    const task = await access.checkMindYourself({ mindId: "mind-m" });
    expect(task.mindId).toBe("mind-m");
    expect(task.sentences).toHaveLength(1);
  });

  // Case 6: conversation on Note M (propose=false, read-only), target own Note M -> ALLOW & 0 words of Note change (even with change suggestion + propose_changes attempt)!
  it("Case 6: conversation on Note M (propose=false, read-only) allows checking Note M with 0 words of Note change", async () => {
    let marked = 0;
    let proposeRefused = "";
    const fx = await setupFixture(
      async (agent) => {
        const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: fx.noteM.mindId },
          }),
        );
        const springN = given.sentences.find((each) => each.text === SPRING)?.n;
        const neapN = given.sentences.find((each) => each.text === NEAP)?.n;
        expect(springN).toBeDefined();
        expect(neapN).toBeDefined();
        const res = structured<{ marked: number }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: fx.noteM.mindId,
              task: given.task,
              results: [
                { n: springN, verdict: "supported", cites: [await cited(agent, TWICE)] },
                {
                  n: neapN,
                  verdict: "contradicted",
                  cites: [await cited(agent, LARGEST)],
                  change: { replace: "Neap tides", with: "Spring tides" },
                },
              ],
            },
          }),
        );
        marked = res.marked;
        const read = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: fx.noteM.mindId, named: true },
          }),
        );
        proposeRefused = refusal(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: fx.noteM.mindId,
              version: read.version,
              changes: [{ paragraph: "¶1", text: "Rewritten." }],
            },
          }),
        );
        return { kind: "finished", reply: "Checked." };
      },
      { propose: false },
    );
    const wordsBefore = plainTextOf(readMind(fx.noteM.mindClient));
    await fx.askAndWait(fx.noteM.mindId);
    const wordsAfter = plainTextOf(readMind(fx.noteM.mindClient));
    expect(marked).toBe(2);
    expect(proposeRefused).not.toBe("");
    expect(wordsAfter).toBe(wordsBefore);
    expect(await fx.marksOf(fx.noteM.mindClient, fx.coast.id)).toEqual([
      { text: SPRING, state: "supported" },
      { text: NEAP, state: "contradicted" },
    ]);
  });

  // Case 7: conversation on Note M (propose=true/false), Note M moved out of shared Folders / revoked mid-run -> REFUSE not-found + notShared
  it("Case 7: conversation on Note M refuses with not-found when Note M leaves shared Folders mid-run", async () => {
    for (const propose of [true, false]) {
      const access = directAccess({
        propose,
        folderIds: ["coast"],
        grant: {
          kind: "conversation",
          tools: CONVERSATION_TOOLS,
          front: { mindId: "mind-u", selection: null, words: "check", folder: null },
        },
      });
      await expect(access.checkMindYourself({ mindId: "mind-u" })).rejects.toMatchObject({
        name: "AgentRefusedError",
        problem: "not-found",
        message: `${NOT_FOUND} ${NOT_SHARED}`,
      });
    }
  });

  // Case 8: conversation on Note M (propose=true/false), Note M check scope includes unshared Docs -> REFUSE outside-scope (beyondReach)
  it("Case 8: conversation on Note M refuses with beyond-reach when Note M check scope includes unshared Documents", async () => {
    for (const propose of [true, false]) {
      let err = "";
      const fx = await setupFixture(
        async (agent) => {
          err = refusal(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: fx.noteM.mindId },
            }),
          );
          return { kind: "finished", reply: "Refused." };
        },
        { propose },
      );
      fx.noteM.mindClient.doc.transact(() => {
        setMindScope(fx.noteM.mindClient.doc, folderScope(fx.secret.id));
      });
      await fx.noteM.mindClient.settled();
      await fx.askAndWait(fx.noteM.mindId);
      expect(err).toBe(BEYOND_REACH);
    }
  });

  // Case 9: conversation on Note M (propose=true), target another User-written Note N in same shared Folder -> REFUSE invalid (notYours)
  it("Case 9: conversation on Note M (propose=true) refuses checking another User-written Note N in same Folder", async () => {
    let err = "";
    const fx = await setupFixture(async (agent) => {
      err = refusal(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: fx.noteN.mindId },
        }),
      );
      return { kind: "finished", reply: "Refused." };
    });
    await fx.askAndWait(fx.noteM.mindId);
    expect(err).toBe(NOT_YOURS);
  });

  // Case 10: conversation on Note M (propose=false), target another Note N in same shared Folder -> REFUSE read-only
  it("Case 10: conversation on Note M (propose=false) refuses checking another Note N with read-only", async () => {
    let err = "";
    const fx = await setupFixture(
      async (agent) => {
        err = refusal(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: fx.noteN.mindId },
          }),
        );
        return { kind: "finished", reply: "Refused." };
      },
      { propose: false },
    );
    await fx.askAndWait(fx.noteM.mindId);
    expect(err).toBe(READ_ONLY);
  });

  // Case 11: conversation on Note M (propose=true), target another AI-written Note N (create_mind) -> ALLOW
  it("Case 11: conversation on Note M (propose=true) still allows checking another Note N created via create_mind", async () => {
    let aiNoteN = "";
    let marked = 0;
    const fx = await setupFixture(async (agent) => {
      const res = await checkAndReport(agent, aiNoteN);
      marked = res.marked;
      return { kind: "finished", reply: "Checked." };
    });
    const standalone = await connectLegacyAgent(fx.launch);
    const created = structured<{ mindId: string }>(
      await standalone.callTool({
        name: "create_mind",
        arguments: { title: "AI Note N", folderId: fx.coast.id, markdown: SPRING },
      }),
    );
    aiNoteN = created.mindId;
    await fx.askAndWait(fx.noteM.mindId);
    expect(marked).toBe(1);
  });

  // Case 12: conversation on Note M (propose=true/false), target another Note N with askedChecks active -> ALLOW
  it("Case 12: conversation on Note M allows checking another Note N when askedChecks is active", async () => {
    for (const propose of [true, false]) {
      let marked = 0;
      const fx = await setupFixture(
        async (agent) => {
          const res = await checkAndReport(agent, fx.noteN.mindId);
          marked = res.marked;
          return { kind: "finished", reply: "Checked." };
        },
        { propose },
      );
      await fx.core.askAgent({
        pairingId: fx.pairing.id,
        mindId: fx.noteN.mindId,
        ask: { kind: "check" },
      });
      await fx.askAndWait(fx.noteM.mindId);
      expect(marked).toBe(1);
    }
  });

  // Case 13: conversation on Note M (propose=true/false), target earlier Note M0 visited in same conversation thread -> REFUSE
  it("Case 13: conversation on Note M refuses checking an earlier Note M0 from the same conversation thread", async () => {
    for (const propose of [true, false]) {
      let turnCount = 0;
      let errOnEarlier = "";
      const fx = await setupFixture(
        async (agent) => {
          turnCount += 1;
          if (turnCount === 1) {
            return { kind: "finished", reply: "First turn on M0." };
          }
          errOnEarlier = refusal(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: fx.noteN.mindId },
            }),
          );
          return { kind: "finished", reply: "Second turn on M." };
        },
        { propose },
      );
      const first = await fx.askAndWait(fx.noteN.mindId, "Start on M0.");
      expect(first.start.kind).toBe("started");
      const convId = first.start.kind === "started" ? first.start.conversationId : undefined;
      await fx.askAndWait(fx.noteM.mindId, "Now on M.", convId);
      expect(errOnEarlier).toBe(propose ? NOT_YOURS : READ_ONLY);
    }
  });

  // Case 14: conversation on Note M (propose=true), target unshared Note U -> REFUSE not-found + notShared
  it("Case 14: conversation on Note M (propose=true) refuses unshared Note U with not-found + notShared", async () => {
    let err = "";
    const fx = await setupFixture(async (agent) => {
      err = refusal(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: fx.noteU.mindId },
        }),
      );
      return { kind: "finished", reply: "Refused." };
    });
    await fx.askAndWait(fx.noteM.mindId);
    expect(err).toBe(`${NOT_FOUND} ${NOT_SHARED}`);
  });

  // Case 15: conversation on Note M (propose=false), target unshared Note U -> REFUSE read-only (zero existence leak)
  it("Case 15: conversation on Note M (propose=false) refuses unshared Note U with read-only before existence check", async () => {
    let err = "";
    const fx = await setupFixture(
      async (agent) => {
        err = refusal(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: fx.noteU.mindId },
          }),
        );
        return { kind: "finished", reply: "Refused." };
      },
      { propose: false },
    );
    await fx.askAndWait(fx.noteM.mindId);
    expect(err).toBe(READ_ONLY);
  });

  // Case 16: conversation on Note M (propose=true/false), unshared Note U with stale askedChecks -> REFUSE not-found + notShared
  it("Case 16: conversation on Note M refuses unshared Note U even with stale askedChecks", async () => {
    for (const propose of [true, false]) {
      const access = directAccess({
        propose,
        folderIds: ["coast"],
        askedFor: ["mind-u"],
        grant: {
          kind: "conversation",
          tools: CONVERSATION_TOOLS,
          front: { mindId: "mind-m", selection: null, words: "check", folder: null },
        },
      });
      await expect(access.checkMindYourself({ mindId: "mind-u" })).rejects.toMatchObject({
        name: "AgentRefusedError",
        problem: "not-found",
        message: `${NOT_FOUND} ${NOT_SHARED}`,
      });
    }
  });

  // Case 17: conversation on Note M (propose=true/false), non-existent / deleted / malformed mindId -> REFUSE
  it("Case 17: conversation on Note M refuses deleted, non-existent, and malformed mindIds", async () => {
    const grant: RunGrant = {
      kind: "conversation",
      tools: CONVERSATION_TOOLS,
      front: { mindId: "mind-m", selection: null, words: "check", folder: null },
    };
    const deletedAccess = directAccess({ propose: true, grant, deletedM: true });
    await expect(deletedAccess.checkMindYourself({ mindId: "mind-m" })).rejects.toMatchObject({
      problem: "not-found",
    });

    const malformed = ["", 123, null, "x".repeat(201)] as unknown[];
    for (const propose of [true, false]) {
      const access = directAccess({ propose, grant });
      for (const badId of malformed) {
        await expect(access.checkMindYourself({ mindId: badId as string })).rejects.toBeInstanceOf(
          AgentRefusedError,
        );
      }
    }
  });

  // Case 18: Sealed check grant (Note M, propose=true/false), target own Note M -> ALLOW
  it("Case 18: sealed check grant allows checking its own Note M regardless of propose", async () => {
    for (const propose of [true, false]) {
      const access = directAccess({
        propose,
        grant: { kind: "check", mindId: "mind-m", tools: CHECK_RUN_TOOLS },
      });
      const task = await access.checkMindYourself({ mindId: "mind-m" });
      expect(task.mindId).toBe("mind-m");
    }
  });

  // Case 19: Sealed check grant (Note M, propose=true/false), target any other Note N or unshared Note U -> REFUSE invalid (checkRun)
  it("Case 19: sealed check grant refuses any other Note N or unshared Note U with checkRun", async () => {
    for (const propose of [true, false]) {
      const access = directAccess({
        propose,
        grant: { kind: "check", mindId: "mind-m", tools: CHECK_RUN_TOOLS },
      });
      for (const other of ["mind-n", "mind-u"]) {
        await expect(access.checkMindYourself({ mindId: other })).rejects.toMatchObject({
          problem: "invalid",
          message: CHECK_RUN,
        });
      }
    }
  });

  // Case 20: Sealed check grant (Reply R on Note M, propose=true/false), target reply -> ALLOW, other -> REFUSE checkRun
  it("Case 20: sealed reply check grant allows reply target and refuses any other id with checkRun", async () => {
    const replyId = replyTargetId("turn-1");
    for (const propose of [true, false]) {
      const access = directAccess({
        propose,
        grant: {
          kind: "check",
          mindId: replyId,
          reply: { turnId: "turn-1", scopeMindId: "mind-m" },
          tools: CHECK_RUN_TOOLS,
        },
      });
      const task = await access.checkMindYourself({ mindId: replyId });
      expect(task.mindId).toBe(replyId);
      await expect(access.checkMindYourself({ mindId: "mind-m" })).rejects.toMatchObject({
        problem: "invalid",
        message: CHECK_RUN,
      });
    }
  });

  // Case 21: Standalone CLI / External MCP (grant===undefined, propose=true), AI-created Note -> ALLOW
  it("Case 21: standalone MCP (propose=true) allows checking a Note written via create_mind", async () => {
    const fx = await setupFixture(async () => ({ kind: "finished", reply: "" }));
    const agent = await connectLegacyAgent(fx.launch);
    const created = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Standalone AI Note", folderId: fx.coast.id, markdown: SPRING },
      }),
    );
    const res = await checkAndReport(agent, created.mindId);
    expect(res.marked).toBe(1);
  });

  // Case 22: Standalone CLI / External MCP (grant===undefined, propose=true), User-written Note -> REFUSE invalid (notYours)
  it("Case 22: standalone MCP (propose=true) refuses checking a User-written Note without Check press", async () => {
    const fx = await setupFixture(async () => ({ kind: "finished", reply: "" }));
    const agent = await connectLegacyAgent(fx.launch);
    const err = refusal(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: fx.noteM.mindId },
      }),
    );
    expect(err).toBe(NOT_YOURS);
  });

  // Case 23: Standalone CLI / External MCP (grant===undefined, propose=true/false), User-written Note with askedChecks -> ALLOW
  it("Case 23: standalone MCP allows checking a User-written Note after Check button pressed", async () => {
    for (const propose of [true, false]) {
      const fx = await setupFixture(async () => ({ kind: "finished", reply: "" }), { propose });
      const agent = await connectLegacyAgent(fx.launch);
      await fx.core.askAgent({
        pairingId: fx.pairing.id,
        mindId: fx.noteM.mindId,
        ask: { kind: "check" },
      });
      const res = await checkAndReport(agent, fx.noteM.mindId);
      expect(res.marked).toBe(2);
    }
  });

  // Case 24: Standalone CLI / External MCP (grant===undefined, propose=true), unshared Note U -> REFUSE not-found + notShared
  it("Case 24: standalone MCP (propose=true) refuses unshared Note U with not-found + notShared", async () => {
    const fx = await setupFixture(async () => ({ kind: "finished", reply: "" }));
    const agent = await connectLegacyAgent(fx.launch);
    const err = refusal(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: fx.noteU.mindId },
      }),
    );
    expect(err).toBe(`${NOT_FOUND} ${NOT_SHARED}`);
  });

  // Case 25: Standalone CLI / External MCP (grant===undefined, propose=false), any Note without askedChecks -> REFUSE read-only
  it("Case 25: standalone MCP (propose=false) refuses any Note without askedChecks with read-only", async () => {
    const fx = await setupFixture(async () => ({ kind: "finished", reply: "" }), {
      propose: false,
    });
    const agent = await connectLegacyAgent(fx.launch);
    for (const mindId of [fx.noteM.mindId, fx.noteU.mindId]) {
      const err = refusal(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId },
        }),
      );
      expect(err).toBe(READ_ONLY);
    }
  });
});

describe("in-conversation Check on Claude Code, Codex, and OpenCode (#3967)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=asking to check a User-written Note inside its conversation lands marks on Claude Code, Codex, and OpenCode while still refusing other User-written Notes (#3967); fails_when=any of the three CLIs is refused on its own front Note or allowed on another User Note
  it.each(["claude-code", "codex", "opencode"] as const)(
    "checks the User-written front Note in-conversation on %s and refuses another User Note",
    async (client) => {
      let otherErr = "";
      let marked = 0;
      const fx = await setupFixture(
        async (agent) => {
          const res = await checkAndReport(agent, fx.noteM.mindId);
          marked = res.marked;
          otherErr = refusal(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: fx.noteN.mindId },
            }),
          );
          return { kind: "finished", reply: "Checked your note." };
        },
        { client, propose: true },
      );

      const { turn } = await fx.askAndWait(
        fx.noteM.mindId,
        "Check this note against my documents.",
      );
      expect(turn.state).toBe("landed");
      expect(marked).toBe(2);
      expect(otherErr).toBe(NOT_YOURS);
      expect(await fx.marksOf(fx.noteM.mindClient, fx.coast.id)).toEqual([
        { text: SPRING, state: "supported" },
        { text: NEAP, state: "contradicted" },
      ]);
    },
  );
});
