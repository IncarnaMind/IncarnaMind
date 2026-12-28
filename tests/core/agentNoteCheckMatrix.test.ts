/**
 * Which Note a check by the AI's own model may take, on every kind of connection (#3967), and a
 * check asked for in a Note's conversation on Claude Code, Codex and OpenCode.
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
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, removeCreatedTitle } from "../helpers/mindClient";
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
const NO_LONGER_SHARED = translate("en", "agents.problem.noLongerShared");
const STOPPED = translate("en", "agents.problem.stopped");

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

/**
 * A Citation of `quote`: from the conversation's laid-out files when `request` has them (#4392),
 * else through search and cite.
 */
async function cited(
  agent: Agent,
  quote: string,
  request?: RunRequest,
): Promise<string | { file: string; quote: string }> {
  const folder = request ? filesFolderOf(request) : null;
  if (folder) {
    const cite = await fileCitation(folder, quote);
    if (!cite) throw new Error(`No laid-out file holds “${quote}”.`);
    return cite;
  }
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

async function checkAndReport(agent: Agent, mindId: string, request?: RunRequest) {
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
      cites: [await cited(agent, each.quote, request)],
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
  {
    client = "opencode",
    propose = true,
    files = false,
  }: { client?: OwnAiClient; propose?: boolean; files?: boolean } = {},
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
  const started = await startAgentsCore(checkingModel({}, []), await ownAiWithFiles(ownAi, files), {
    modelSetUp: false,
  });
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
    return claimSpans(readMind(mindClient), null).map((span) => ({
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
}: {
  propose?: boolean;
  grant?: RunGrant;
  folderIds?: string[];
  exampleNotes?: string[];
  askedFor?: string[];
} = {}) {
  const AT = "2026-11-30T10:00:00.000Z";
  const askedChecks = createAskedChecks(() => AT);
  for (const id of askedFor) askedChecks.asked("p1", id);
  const minds: Mind[] = [
    {
      id: "mind-m",
      title: "Note M",
      autoTitle: "",
      kind: "note" as const,
      createdAt: AT,
      updatedAt: AT,
      folderId: exampleNotes.includes("mind-m") ? null : "coast",
    },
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
        results: new Map(),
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
      near: () => [],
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

describe("which Note a check may take (#3967)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a conversation on a User-written Note can check that Note (#3967); fails_when=check_mind_yourself refuses the Note the conversation is in because the User wrote it
  it.each([false, true])(
    "Case 1: conversation on Note M (propose=true) allows checking User-created Note M, conversation files %s",
    async (files) => {
      let marked = 0;
      const fx = await setupFixture(
        async (agent, request) => {
          const res = await checkAndReport(agent, fx.noteM.mindId, request);
          marked = res.marked;
          return { kind: "finished", reply: "Checked." };
        },
        { files },
      );
      await fx.askAndWait(fx.noteM.mindId);
      expect(marked).toBe(2);
      expect(await fx.marksOf(fx.noteM.mindClient, fx.coast.id)).toEqual([
        { text: SPRING, state: "supported" },
        { text: NEAP, state: "contradicted" },
      ]);
    },
  );

  // protects=a Note whose words the AI wrote with propose_changes, accepted by the User, can be checked from its conversation; fails_when=the check is refused because create_mind didn't make the Note
  it.each([false, true])(
    "Case 2: conversation on Note M (propose=true) allows checking User-created Note M drafted via propose_changes, conversation files %s",
    async (files) => {
      let marked = 0;
      let proposedStatus = "";
      let step = 0;
      const fx = await setupFixture(
        async (agent, request) => {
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
          const res = await checkAndReport(agent, fx.noteM.mindId, request);
          marked = res.marked;
          return { kind: "finished", reply: "Checked." };
        },
        { files },
      );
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
    },
  );

  // protects=a Note the AI made with create_mind is still checked from its conversation; fails_when=the conversation's Note is refused or fewer of its sentences are marked
  it.each([false, true])(
    "Case 3: conversation on Note M (propose=true) allows checking AI-created Note M, conversation files %s",
    async (files) => {
      let aiMindId = "";
      let marked = 0;
      const fx = await setupFixture(
        async (agent, request) => {
          const res = await checkAndReport(agent, aiMindId, request);
          marked = res.marked;
          return { kind: "finished", reply: "Checked." };
        },
        { files },
      );
      const standalone = await connectLegacyAgent(fx.launch);
      const created = structured<{ mindId: string }>(
        await standalone.callTool({
          name: "create_mind",
          arguments: { title: "AI Note", folderId: fx.coast.id, markdown: SPRING },
        }),
      );
      aiMindId = created.mindId;
      await removeCreatedTitle(fx.core, aiMindId, "AI Note");
      await fx.askAndWait(aiMindId);
      expect(marked).toBe(1);
    },
  );

  // protects=a Note made from a handed-over file can be checked from its conversation; fails_when=the file's Note is refused or not marked
  it.each([false, true])(
    "Case 4: conversation on Note M (propose=true) allows checking a verified file Note M, conversation files %s",
    async (files) => {
      let marked = 0;
      const fx = await setupFixture(
        async (agent, request) => {
          const res = await checkAndReport(agent, fx.noteM.mindId, request);
          marked = res.marked;
          return { kind: "finished", reply: "Checked." };
        },
        { files },
      );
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
    },
  );

  // protects=a lent example Note in front can be checked from its conversation; fails_when=the conversation's grant refuses an example Note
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

  // protects=a read-only connection checks the Note its conversation is in and changes none of its words, even when its report suggests a change and it tries propose_changes; fails_when=the check is refused, or any word of the Note changes
  it.each([false, true])(
    "Case 6: conversation on Note M (propose=false, read-only) allows checking Note M with 0 words of Note change, conversation files %s",
    async (files) => {
      let marked = 0;
      let proposeRefused = "";
      const fx = await setupFixture(
        async (agent, request) => {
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
                  { n: springN, verdict: "supported", cites: [await cited(agent, TWICE, request)] },
                  {
                    n: neapN,
                    verdict: "contradicted",
                    cites: [await cited(agent, LARGEST, request)],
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
        { propose: false, files },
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
    },
  );

  // protects=the conversation's Note moved out of the shared Folders between check_mind_yourself and report_check gets no mark, the AI is told the Note is no longer shared with it, and the request ends as the Note no longer read (access); fails_when=a mark lands on the moved Note, or the AI is told the User stopped the request
  it.each([false, true])(
    "Case 7: conversation on Note M lands no marks when Note M leaves the shared Folders mid-run, conversation files %s",
    async (files) => {
      for (const propose of [true, false]) {
        let reported = "";
        const fx = await setupFixture(
          async (agent, request) => {
            const given = structured<{ task: string; sentences: { n: number }[] }>(
              await agent.callTool({
                name: "check_mind_yourself",
                arguments: { mindId: fx.noteM.mindId },
              }),
            );
            const cite = await cited(agent, TWICE, request);
            await fx.core.moveToFolder({ mindIds: [fx.noteM.mindId], folderId: fx.secret.id });
            reported = refusal(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: fx.noteM.mindId,
                  task: given.task,
                  results: given.sentences.map(({ n }) => ({
                    n,
                    verdict: "supported",
                    cites: [cite],
                  })),
                },
              }),
            );
            return { kind: "finished", reply: "Checked." };
          },
          { propose, files },
        );
        const { turn } = await fx.askAndWait(fx.noteM.mindId);
        expect(reported).toBe(NO_LONGER_SHARED);
        expect(turn.state).toBe("failed");
        expect(turn.problem).toBe("access");
        expect(await fx.marksOf(fx.noteM.mindClient, fx.secret.id)).toEqual([]);
      }
    },
  );

  // protects=the conversation's Note whose scope reaches unshared Documents is refused as beyond reach; fails_when=the check runs over Documents the connection can't see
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

  // protects=a conversation can't check another User-written Note in the same Folder; fails_when=the grant admits a Note other than the one the conversation is in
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

  // protects=on a read-only connection, another Note is refused as read-only; fails_when=it is admitted or refused in other words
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

  // protects=a Note the AI made with create_mind stays checkable from a conversation on another Note; fails_when=the conversation's grant takes that away
  it.each([false, true])(
    "Case 11: conversation on Note M (propose=true) still allows checking another Note N created via create_mind, conversation files %s",
    async (files) => {
      let aiNoteN = "";
      let marked = 0;
      const fx = await setupFixture(
        async (agent, request) => {
          const res = await checkAndReport(agent, aiNoteN, request);
          marked = res.marked;
          return { kind: "finished", reply: "Checked." };
        },
        { files },
      );
      const standalone = await connectLegacyAgent(fx.launch);
      const created = structured<{ mindId: string }>(
        await standalone.callTool({
          name: "create_mind",
          arguments: { title: "AI Note N", folderId: fx.coast.id, markdown: SPRING },
        }),
      );
      aiNoteN = created.mindId;
      await removeCreatedTitle(fx.core, aiNoteN, "AI Note N");
      await fx.askAndWait(fx.noteM.mindId);
      expect(marked).toBe(1);
    },
  );

  // protects=a Note the User pressed Check for stays checkable from a conversation on another Note; fails_when=the conversation's grant takes that away
  it.each([false, true])(
    "Case 12: conversation on Note M allows checking another Note N when askedChecks is active, conversation files %s",
    async (files) => {
      for (const propose of [true, false]) {
        let marked = 0;
        const fx = await setupFixture(
          async (agent, request) => {
            const res = await checkAndReport(agent, fx.noteN.mindId, request);
            marked = res.marked;
            return { kind: "finished", reply: "Checked." };
          },
          { propose, files },
        );
        await fx.core.askAgent({
          pairingId: fx.pairing.id,
          mindId: fx.noteN.mindId,
          ask: { kind: "check" },
        });
        await fx.askAndWait(fx.noteM.mindId);
        expect(marked).toBe(1);
      }
    },
  );

  // protects=a Note an earlier request of the same conversation came from isn't checkable from a request on another Note; fails_when=the grant admits every Note the conversation has been in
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

  // protects=an unshared Note is refused as not found, saying it isn't shared; fails_when=it is admitted or refused without saying why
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

  // protects=on a read-only connection, an unshared Note is refused as read-only, saying nothing of whether it exists; fails_when=the refusal shows the Note exists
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

  // protects=a stale Check press on an unshared Note doesn't admit it from a conversation; fails_when=askedChecks lets an unshared Note be checked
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

  // protects=#4392: the conversation's Note deleted mid-run stops the run as Stop does and refuses the AI's next call, with mirrored Library files on or off; fails_when=the call lands or the run does not stop
  it("stops the run and refuses the AI's next call when the Note is deleted mid-run, with the conversation's files on or off", async () => {
    for (const files of [false, true]) {
      let told = "";
      const fx = await setupFixture(
        async (agent) => {
          await fx.core.deleteMind(fx.noteM.mindId);
          told = refusal(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: fx.noteM.mindId },
            }),
          );
          return { kind: "finished", reply: "Refused." };
        },
        { files },
      );
      const { turn } = await fx.askAndWait(fx.noteM.mindId);
      expect(told, `files ${files}`).toBe(STOPPED);
      expect(turn.state).toBe("stopped");
    }
  });

  // protects=the conversation's Note soft-deleted mid-run, a missing mindId and a malformed one are refused in a conversation, and no mark lands; fails_when=any is admitted or a mark lands
  it("Case 17: conversation on Note M refuses deleted, non-existent, and malformed mindIds", async () => {
    const grant: RunGrant = {
      kind: "conversation",
      tools: CONVERSATION_TOOLS,
      front: { mindId: "mind-m", selection: null, words: "check", folder: null },
    };
    let deleted = "";
    const fx = await setupFixture(async (agent) => {
      await fx.core.deleteMind(fx.noteM.mindId);
      deleted = refusal(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: fx.noteM.mindId },
        }),
      );
      return { kind: "finished", reply: "Refused." };
    });
    const { turn } = await fx.askAndWait(fx.noteM.mindId);
    expect(deleted).toBe(STOPPED);
    expect(turn.state).toBe("stopped");
    expect(await fx.marksOf(fx.noteM.mindClient, fx.coast.id)).toEqual([]);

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

  // protects=a check run's grant checks its own Note on a read-only or a writing connection; fails_when=the check run's own Note is refused
  it("Case 18: a check run's grant allows checking its own Note M regardless of propose", async () => {
    for (const propose of [true, false]) {
      const access = directAccess({
        propose,
        grant: { kind: "check", mindId: "mind-m", tools: CHECK_RUN_TOOLS },
      });
      const task = await access.checkMindYourself({ mindId: "mind-m" });
      expect(task.mindId).toBe("mind-m");
    }
  });

  // protects=a check run's grant refuses any other Note; fails_when=a check run reaches a Note other than its own
  it("Case 19: a check run's grant refuses any other Note N or unshared Note U with checkRun", async () => {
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

  // protects=a reply check's grant takes only its reply; fails_when=it admits the reply's Note or any other id
  it("Case 20: a reply check's grant allows reply target and refuses any other id with checkRun", async () => {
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

  // protects=an outside connection checks a Note it wrote with create_mind; fails_when=it is refused
  it("Case 21: standalone MCP (propose=true) allows checking a Note written via create_mind", async () => {
    const fx = await setupFixture(async () => ({ kind: "finished", reply: "" }));
    const agent = await connectLegacyAgent(fx.launch);
    const created = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Standalone AI Note", folderId: fx.coast.id, markdown: SPRING },
      }),
    );
    await removeCreatedTitle(fx.core, created.mindId, "Standalone AI Note");
    const res = await checkAndReport(agent, created.mindId);
    expect(res.marked).toBe(1);
  });

  // protects=an outside connection can't check a User-written Note the User didn't ask it to check; fails_when=it is admitted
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

  // protects=an outside connection checks a User-written Note once the User pressed Check; fails_when=it is refused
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

  // protects=an outside connection is refused an unshared Note as not found, saying it isn't shared; fails_when=it is admitted or refused without saying why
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

  // protects=a read-only outside connection is refused any Note the User didn't ask it to check; fails_when=it is admitted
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
  it.each([
    ["claude-code", false],
    ["claude-code", true],
    ["codex", false],
    ["codex", true],
    ["opencode", false],
    ["opencode", true],
  ] as const)(
    "checks the User-written front Note in-conversation on %s and refuses another User Note, conversation files %s",
    async (client, files) => {
      let otherErr = "";
      let marked = 0;
      const fx = await setupFixture(
        async (agent, request) => {
          const res = await checkAndReport(agent, fx.noteM.mindId, request);
          marked = res.marked;
          otherErr = refusal(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: fx.noteN.mindId },
            }),
          );
          return { kind: "finished", reply: "Checked your note." };
        },
        { client, propose: true, files },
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
