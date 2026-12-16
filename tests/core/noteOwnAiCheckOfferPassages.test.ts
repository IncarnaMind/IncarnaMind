import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  type AgentAccessDeps,
  type AgentCheckPassage,
  type AgentCheckSentence,
  type AgentCheckTask,
  AgentRefusedError,
  createAgentAccess,
  createCheckRuns,
} from "../../src/core/agents/access";
import { CONVERSATION_TOOLS, createAskedChecks } from "../../src/core/agents/askedChecks";
import { createHandOverTurns } from "../../src/core/agents/handedFiles";
import { createAgentWorkings } from "../../src/core/agents/workings";
import type { AgentLaunch, Mind, NoteTurnEvent } from "../../src/core/api";
import { libraryLists } from "../../src/core/library/lists";
import { checkReadOf } from "../../src/shared/checkRead";
import { translate } from "../../src/shared/i18n";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { citationOf } from "../helpers/citations";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

const structured = <T>(result: Awaited<ReturnType<Agent["callTool"]>>): T =>
  (result as { structuredContent?: T }).structuredContent as T;

const extractPreloadedOffer = (prompt: string): AgentCheckTask => {
  const match = prompt.match(/<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/);
  if (!match?.[1]) {
    throw new Error(`No preloaded check offer found in prompt:\n${prompt}`);
  }
  return JSON.parse(match[1]) as AgentCheckTask;
};

const citedParagraph = (text: string, citations: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: [{ type: "text", text: `${text} ` }, ...citations],
});

beforeAll(async () => {
  await buildAgentShim();
});

async function setupHarness(
  files: { name: string; content: string }[],
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  client: "antigravity" | "goose" | "claude-code" = "antigravity",
  {
    autoDeliver = true,
    conversationFiles = false,
  }: { autoDeliver?: boolean; conversationFiles?: boolean } = {},
) {
  const runs: RunRequest[] = [];
  let runError: unknown = null;
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (c) => c === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      try {
        const effective =
          autoDeliver && request.deliverPrompt
            ? { ...request, prompt: request.deliverPrompt() }
            : request;
        return await act(await connectLegacyAgent(request.server as AgentLaunch), effective);
      } catch (error) {
        runError = error;
        throw error;
      }
    },
  };
  const { core, log } = await startAgentsCore(
    checkingModel({}, []),
    await ownAiWithFiles(adapter, conversationFiles),
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const writtenPaths: string[] = [];
  for (const file of files) {
    writtenPaths.push(await writeSourceFile(sources, file.name, file.content));
  }
  const docs = await addAndProcess(core, writtenPaths);
  const group = await core.createLibraryGroup({ name: "Harbour", description: "" });
  for (const doc of docs) {
    await core.assignDocumentGroup(doc.id, group.id);
  }
  await core.setAgentsEnabled(true);
  const paired = await core.connectAgent({
    name: client,
    client,
    folderIds: [group.id],
    propose: true,
  });
  const offConsent = core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  onTestFinished(() => offConsent());
  const mind = await core.createMind({ title: "Q3 Brief", folderId: group.id });
  const mindClient = await connectToMind(core, mind.id);

  const events: NoteTurnEvent[] = [];
  let doneCount = 0;
  let resolveDone: (() => void) | null = null;
  const off = core.on("agents.noteTurn", (event) => {
    events.push(event);
    if (event.state !== "working") {
      doneCount += 1;
      resolveDone?.();
    }
  });
  onTestFinished(() => off());

  const waitDone = async (target: number) => {
    while (doneCount < target) {
      await new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
    }
    if (runError) throw runError;
    const ended = events.filter((event) => event.state !== "working");
    if (ended[target - 1]?.state !== "landed") {
      throw new Error(
        `Expected landed, got ${JSON.stringify(ended[target - 1])}; logs=${log.lines.join(" | ")}`,
      );
    }
  };

  return {
    core,
    sources,
    docs,
    folderId: group.id,
    pairingId: paired.pairing.id,
    mindId: mind.id,
    mindClient,
    runs,
    events,
    waitDone,
  };
}

describe("Preloaded conversation Check offer with Passages (#4213)", () => {
  it.each([false, true])(
    "gives the exact same cited and searched Passages as the sealed Check button run and lands verdicts without reading Passages (conversation files %s)",
    async (convFiles) => {
      const docAText =
        "# Northwind Q3 2026\n\nNorthwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year. Operating margin reached 18.4% across twelve hubs.\n";
      const docBText =
        "# Fleet Expansion\n\nThe fleet grew to 1,420 delivery vehicles in September 2026. Electric vans now make up 34% of active vehicles.\n";

      let offerTask: AgentCheckTask | null = null;
      let sealedTask: AgentCheckTask | null = null;
      const calledTools: string[] = [];

      const { core, docs, mindId, mindClient, folderId, pairingId, runs, waitDone } =
        await setupHarness(
          [
            { name: "Northwind-Q3-2026.md", content: docAText },
            { name: "Fleet-2026.md", content: docBText },
          ],
          async (agent, request) => {
            if (request.prompt.includes("The User pressed Check")) {
              if (!sealedTask) {
                sealedTask = structured<AgentCheckTask>(
                  await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
                );
              }
              return { kind: "finished", reply: "Sealed inspected." };
            }
            offerTask = extractPreloadedOffer(request.prompt);
            const results = offerTask.sentences.map((sentence) => ({
              n: sentence.n,
              verdict: "supported",
              cites: sentence.cited ?? [],
            }));
            calledTools.push("report_check");
            const reported = structured<Record<string, unknown>>(
              await agent.callTool({
                name: "report_check",
                arguments: { mindId, task: offerTask.task, results },
              }),
            );
            expect(reported.counts).toMatchObject({ supported: 2, needLook: 0, notChecked: 0 });
            return { kind: "finished", reply: "Checked directly from offered Passages." };
          },
          "antigravity",
          { conversationFiles: convFiles },
        );

      const docA = docs[0];
      const docB = docs[1];
      if (!docA || !docB) throw new Error("Expected two indexed documents");

      const quoteA =
        "Northwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year.";
      const quoteB = "The fleet grew to 1,420 delivery vehicles in September 2026.";

      writeMind(mindClient, [
        citedParagraph("Northwind reported Q3 2026 revenue of $48.2 million.", [
          await citationOf(core, docA, quoteA),
        ]),
        citedParagraph("The delivery fleet expanded to 1,420 vehicles in September 2026.", [
          await citationOf(core, docB, quoteB),
        ]),
      ]);
      await mindClient.settled();

      // First draw the sealed Check button run (using a Claude Code pairing so the sealed run executes).
      await core.connectAgent({
        name: "claude-code",
        client: "claude-code",
        folderIds: [folderId],
        propose: true,
      });
      const checkEnds: string[] = [];
      const offCheckEnd = core.on("agents.ownCheck", (event) => {
        checkEnds.push(event.outcome);
      });
      onTestFinished(() => offCheckEnd());
      const sealed = await core.checkWithOwnAi(mindId);
      expect(sealed).toMatchObject({ kind: "started" });
      await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);

      await core.askInNote({ mindId, pairingId, words: "Check this note against the documents." });
      await waitDone(1);

      expect(calledTools).toEqual(["report_check"]);
      expect(offerTask).not.toBeNull();
      expect(sealedTask).not.toBeNull();

      const stripHandleIds = (text: string) => text.replace(/\[:[^\]]+\]/g, "[:H]");
      const offerPassages = (offerTask as unknown as AgentCheckTask).passages ?? [];
      const sealedPassages = (sealedTask as unknown as AgentCheckTask).passages ?? [];
      const sealedSentences = (sealedTask as unknown as AgentCheckTask).sentences;
      const offerSentences = (offerTask as unknown as AgentCheckTask).sentences;

      expect(offerPassages.length).toBe(sealedPassages.length);
      expect(offerSentences.length).toBe(sealedSentences.length);

      for (let i = 0; i < offerSentences.length; i += 1) {
        const offerSentence = offerSentences[i] as AgentCheckSentence;
        const sealedSentence = sealedSentences[i] as AgentCheckSentence;
        expect(offerSentence.passages).toEqual(sealedSentence.passages);
        expect(offerSentence.cited?.length).toBe(sealedSentence.cited?.length);
      }
      for (let i = 0; i < offerPassages.length; i += 1) {
        const offerP = offerPassages[i] as AgentCheckPassage;
        const sealedP = sealedPassages[i] as AgentCheckPassage;
        expect(offerP.ref).toBe(sealedP.ref);
        expect(offerP.passageId).toBe(sealedP.passageId);
        expect(offerP.documentId).toBe(sealedP.documentId);
        expect(offerP.document).toBe(sealedP.document);
        expect(offerP.location).toBe(sealedP.location);
        expect(stripHandleIds(offerP.text)).toBe(stripHandleIds(sealedP.text));
        expect(offerP.text).toMatch(/\[:[^\]]+\]/);
      }

      const convRun = runs.find((r) => !r.prompt.includes("The User pressed Check"));
      expect(convRun?.prompt).toContain(
        convFiles
          ? "Its `passages` holds the cited and closest Passages for these sentences; read them first and follow its `how` rules when deciding whether to look further in `library/`."
          : "Its `passages` holds the cited and closest Passages for these sentences; read them first and follow its `how` rules when deciding whether to search further.",
      );
      const offerHow = (offerTask as unknown as AgentCheckTask).how;
      const sealedHow = (sealedTask as unknown as AgentCheckTask).how;
      if (convFiles) {
        expect(offerHow).toContain("open the Document's file in `library/`");
        expect(offerHow).not.toContain("search the Documents with `search`");
      } else {
        expect(offerHow).toBe(sealedHow);
      }
      expect(offerHow).not.toContain("without searching first");

      await mindClient.settled();
      const check = mindCheckOf(mindClient.doc);
      expect(check).not.toBeNull();
      expect(check?.unchecked).toBeUndefined();
    },
  );

  it("includes closest searched Passages for uncited sentences alongside cited Passages", async () => {
    const docAText = "# Revenue\n\nNorthwind reported Q3 revenue of $48.2 million.\n";
    const docBText = "# Headcount\n\nNorthwind employed 610 staff across Europe.\n";

    let offerTask: AgentCheckTask | null = null;

    const { core, docs, mindId, mindClient, waitDone } = await setupHarness(
      [
        { name: "Revenue.md", content: docAText },
        { name: "Headcount.md", content: docBText },
      ],
      async (agent, request) => {
        offerTask = extractPreloadedOffer(request.prompt);
        const s1 = offerTask.sentences[0];
        const s2 = offerTask.sentences[1];
        if (!s1 || !s2) throw new Error("Expected 2 sentences");

        expect(s1.cited?.length).toBe(1);
        expect(s2.cited).toBeUndefined();
        expect(s2.passages?.length).toBeGreaterThan(0);

        const headcountPassage = (offerTask.passages ?? []).find((p) =>
          p.text.includes("610 staff"),
        );
        expect(headcountPassage).toBeDefined();
        const handle2 = headcountPassage?.text.match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
        expect(handle2).toBeTruthy();

        const reported = structured<Record<string, unknown>>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: offerTask.task,
              results: [
                { n: s1.n, verdict: "supported", cites: s1.cited ?? [] },
                { n: s2.n, verdict: "supported", cites: [handle2] },
              ],
            },
          }),
        );
        expect(reported.counts).toMatchObject({
          supported: 1,
          canBeCited: 1,
          needLook: 0,
          notChecked: 0,
        });
        return { kind: "finished", reply: "Checked both sentences." };
      },
    );

    const docA = docs[0];
    const docB = docs[1];
    if (!docA || !docB) throw new Error("Expected docA and docB");

    writeMind(mindClient, [
      citedParagraph("Northwind reported Q3 revenue of $48.2 million.", [
        await citationOf(core, docA, "Northwind reported Q3 revenue of $48.2 million."),
      ]),
      note("Northwind employed 610 staff across Europe."),
    ]);
    await mindClient.settled();

    await core.askInNote({ mindId, words: "Check this note against my Documents." });
    await waitDone(1);

    const passages = (offerTask as unknown as AgentCheckTask).passages ?? [];
    expect(passages.some((p) => p.documentId === docA.id)).toBe(true);
    expect(passages.some((p) => p.documentId === docB.id)).toBe(true);
    await mindClient.settled();
    const check = mindCheckOf(mindClient.doc);
    expect(check).not.toBeNull();
    expect(check?.unchecked).toBeUndefined();
  });

  // protects=a contradicting Passage in another Document appears in the preloaded offer alongside the cited Passage (exact parity with sealed run) and is recorded in session disclosure / readBeyondEvidence (#4213); fails_when=the offer withholds contradicting Passages or drops session disclosure
  it("includes a contradicting Passage from another Document with sealed parity and records disclosure in readBeyondEvidence", async () => {
    const annualReport =
      "# Annual Report 2026\n\nNorthwind Logistics reported Q3 2026 revenue of $48.2 million in its initial filing.\n";
    const restatementMemo =
      "# Audit Restatement Memo\n\nNorthwind Logistics restated Q3 2026 revenue to $39.0 million after audit adjustments.\n";

    let offerTask: AgentCheckTask | null = null;
    let sealedTask: AgentCheckTask | null = null;

    const { core, docs, mindId, mindClient, folderId, pairingId, waitDone } = await setupHarness(
      [
        { name: "Annual-Report-2026.md", content: annualReport },
        { name: "Audit-Restatement-Memo.md", content: restatementMemo },
      ],
      async (agent, request) => {
        if (request.prompt.includes("The User pressed Check")) {
          if (!sealedTask) {
            sealedTask = structured<AgentCheckTask>(
              await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
            );
          }
          return { kind: "finished", reply: "Sealed inspected." };
        }
        offerTask = extractPreloadedOffer(request.prompt);
        const s1 = offerTask.sentences[0];
        if (!s1) throw new Error("Expected sentence 1");
        // Judge cites only the annual report in `cites`, while writing the restatement memo's figure in `reason`.
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: offerTask.task,
            results: [
              {
                n: s1.n,
                verdict: "contradicted",
                explanation:
                  "The audit restatement memo revised Q3 2026 revenue down to $39.0 million.",
                cites: s1.cited ?? [],
              },
            ],
          },
        });
        return { kind: "finished", reply: "Flagged contradiction." };
      },
    );

    const docAnnual = docs[0];
    const docRestatement = docs[1];
    if (!docAnnual || !docRestatement) throw new Error("Expected two documents");

    writeMind(mindClient, [
      citedParagraph("Northwind Logistics reported Q3 2026 revenue of $48.2 million.", [
        await citationOf(
          core,
          docAnnual,
          "Northwind Logistics reported Q3 2026 revenue of $48.2 million in its initial filing.",
        ),
      ]),
    ]);
    await mindClient.settled();

    await core.connectAgent({
      name: "claude-code",
      client: "claude-code",
      folderIds: [folderId],
      propose: true,
    });
    const checkEnds: string[] = [];
    const offCheckEnd = core.on("agents.ownCheck", (event) => {
      checkEnds.push(event.outcome);
    });
    onTestFinished(() => offCheckEnd());
    await core.checkWithOwnAi(mindId);
    await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);

    await core.askInNote({ mindId, pairingId, words: "Check this note against my Documents." });
    await waitDone(1);

    const offerPassages = (offerTask as unknown as AgentCheckTask).passages ?? [];
    const sealedPassages = (sealedTask as unknown as AgentCheckTask).passages ?? [];
    expect(offerPassages.map((p) => ({ ref: p.ref, doc: p.documentId }))).toEqual(
      sealedPassages.map((p) => ({ ref: p.ref, doc: p.documentId })),
    );
    expect(offerPassages.some((p) => p.documentId === docAnnual.id)).toBe(true);
    expect(offerPassages.some((p) => p.documentId === docRestatement.id)).toBe(true);
    expect(offerPassages.some((p) => p.text.includes("$39.0 million"))).toBe(true);

    // Session disclosure from the preloaded offer must carry into MIND_CHECK_READ_FIELD for the uncited contradicting doc.
    await mindClient.settled();
    const view = await noteCheckView(core, mindId);
    view.client.doc.destroy();
    const firstMark = view.marks[0]?.check;
    expect(firstMark?.state).toBe("contradicted");
    expect(checkReadOf(mindClient.doc, firstMark?.request ?? "")).toContain(docRestatement.id);
  });

  // protects=sending Document text in a preloaded offer records an Activity row naming the Documents even when the AI ignores the offer (#4213); fails_when=Document text leaves in the first prompt with zero Activity entries
  it("records Activity rows naming offered Documents even when the AI ignores the offer", async () => {
    const docAText = "# Harbour Schedule\n\nThe morning ferry departs at 07:40 daily.\n";
    let offerSeen: AgentCheckTask | null = null;
    const { core, docs, mindId, mindClient, pairingId, waitDone } = await setupHarness(
      [{ name: "Harbour-Schedule.md", content: docAText }],
      async (_agent, request) => {
        offerSeen = extractPreloadedOffer(request.prompt);
        // AI ignores the offer and calls no tools at all.
        return { kind: "finished", reply: "The sentence reads clearly." };
      },
    );
    const docA = docs[0];
    if (!docA) throw new Error("Expected docA");

    writeMind(mindClient, [
      citedParagraph("The morning ferry departs at 07:40 daily.", [
        await citationOf(core, docA, "The morning ferry departs at 07:40 daily."),
      ]),
    ]);
    await mindClient.settled();

    await core.askInNote({ mindId, pairingId, words: "Check this note for clarity." });
    await waitDone(1);

    expect((offerSeen as unknown as AgentCheckTask | null)?.passages?.length).toBeGreaterThan(0);
    const activity = await core.listAgentActivity(pairingId);
    const preloadRows = activity.filter((row) => row.tool === "check_mind_yourself");
    expect(preloadRows).toHaveLength(1);
    expect(preloadRows[0]?.documentIds).toContain(docA.id);
    expect(preloadRows[0]?.outcome).toBe("done");
    expect(preloadRows[0]?.count).toBeGreaterThan(0);
  });

  // protects=a run that fails before deliverPrompt sends text writes zero Activity rows for the preloaded offer (#4213); fails_when=Activity is recorded when building the request rather than when deliverPrompt runs
  it("writes zero Activity rows when a run fails before deliverPrompt sends the prompt", async () => {
    const docAText = "# Harbour Schedule\n\nThe morning ferry departs at 07:40 daily.\n";
    const { core, docs, mindId, mindClient, pairingId } = await setupHarness(
      [{ name: "Harbour-Schedule.md", content: docAText }],
      async () => ({ kind: "failed", reason: "other" }),
      "antigravity",
      { autoDeliver: false },
    );
    const docA = docs[0];
    if (!docA) throw new Error("Expected docA");

    writeMind(mindClient, [
      citedParagraph("The morning ferry departs at 07:40 daily.", [
        await citationOf(core, docA, "The morning ferry departs at 07:40 daily."),
      ]),
    ]);
    await mindClient.settled();

    const ended = new Promise<string>((resolve) => {
      const off = core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") {
          off();
          resolve(event.state);
        }
      });
    });
    await core.askInNote({ mindId, pairingId, words: "Check this note against my Documents." });
    expect(await ended).toBe("failed");

    const activity = await core.listAgentActivity(pairingId);
    expect(activity.filter((row) => row.tool === "check_mind_yourself")).toHaveLength(0);
  });

  // protects=moving a Document out of the agent's reach before prompt delivery falls back to the plain no-Passages offer and writes zero Activity rows (#4213); fails_when=out-of-reach Passage text still ships via deliverPrompt or an Activity row is written before delivery
  it.each([false, true])(
    "falls back to the plain no-Passages offer at prompt delivery if an offered Document leaves reach, with zero Activity rows (conversation files %s)",
    async (convFiles) => {
      const docAText = "# Confidential Brief\n\nProject Atlas budget is $14.5 million.\n";
      let deliveredOffer: AgentCheckTask | null = null;
      let movedDocId = "";
      let outsideFolderId = "";

      const { core, docs, mindId, mindClient, pairingId, waitDone } = await setupHarness(
        [{ name: "Confidential-Brief.md", content: docAText }],
        async (_agent, request) => {
          // Move the Document out of the shared Folder right before deliverPrompt() runs.
          await core.assignDocumentGroup(movedDocId, outsideFolderId);
          const deliveredPrompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
          deliveredOffer = extractPreloadedOffer(deliveredPrompt);
          return { kind: "finished", reply: "Delivered after move." };
        },
        "antigravity",
        { autoDeliver: false, conversationFiles: convFiles },
      );
      const docA = docs[0];
      if (!docA) throw new Error("Expected docA");
      movedDocId = docA.id;
      const outside = await core.createLibraryGroup({ name: "PrivateFolder", description: "" });
      outsideFolderId = outside.id;

      writeMind(mindClient, [
        citedParagraph("Project Atlas budget is $14.5 million.", [
          await citationOf(core, docA, "Project Atlas budget is $14.5 million."),
        ]),
      ]);
      await mindClient.settled();

      await core.askInNote({ mindId, pairingId, words: "Check this note against my Documents." });
      await waitDone(1);

      const task = deliveredOffer as unknown as AgentCheckTask | null;
      expect(task).not.toBeNull();
      expect(task?.passages).toBeUndefined();
      expect(task?.how).toContain(
        convFiles
          ? "For each sentence: read the relevant Document files in `library/`"
          : "For each sentence: search the Documents with `search`",
      );
      const activity = await core.listAgentActivity(pairingId);
      expect(activity.filter((row) => row.tool === "check_mind_yourself")).toHaveLength(0);
    },
  );

  // protects=page 2 handed back by report_check after an offered page with Passages keeps the short rulesRepeated line (#4213); fails_when=howFor repeats the full rules block on page 2
  it("uses the short rulesRepeated line on the next page handed back after an attached offer with Passages", async () => {
    const files = [
      {
        name: "Northwind-Facts.md",
        content:
          "# Northwind Facts\n\nNorthwind operated 12 regional depots across northern coastal routes in 2026.\n",
      },
    ];
    let handedHow: string | undefined;

    const { core, docs, mindId, mindClient, pairingId, waitDone } = await setupHarness(
      files,
      async (agent, request) => {
        const offer = extractPreloadedOffer(request.prompt);
        expect(offer.passages?.length).toBeGreaterThan(0);
        // Report all offered sentences; because the Note has more sentences than one page, report_check hands back the next page.
        const reported = structured<{ how?: string; sentences?: AgentCheckSentence[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: offer.task,
              results: offer.sentences.map((s) => ({
                n: s.n,
                verdict: "not found",
                explanation: "Not verified in the single sample excerpt.",
              })),
            },
          }),
        );
        handedHow = reported.how;
        return { kind: "finished", reply: "Reported page 1." };
      },
      "goose",
    );

    const docA = docs[0];
    if (!docA) throw new Error("Expected docA");
    // 95 short sentences exceeds CONVERSATION_CHECK_PAGE_SENTENCES (90), producing page 1 with Passages + handed page 2.
    const paragraphs: JSONContent[] = [
      citedParagraph("Northwind operated 12 regional depots across northern coastal routes.", [
        await citationOf(
          core,
          docA,
          "Northwind operated 12 regional depots across northern coastal routes in 2026.",
        ),
      ]),
      ...Array.from({ length: 94 }, (_, i) =>
        note(`Depot ${i + 2} logged ${200 + i} weekly sailings.`),
      ),
    ];
    writeMind(mindClient, paragraphs);
    await mindClient.settled();

    await core.askInNote({ mindId, pairingId, words: "Check this note against my Documents." });
    await waitDone(1);

    expect(handedHow).toBeDefined();
    expect(handedHow).toContain("These rules are the same as before");
  });

  it("refuses a Citation from the offer when its Document changed after the offer was prepared", async () => {
    const docAText = "# Northwind Q3\n\nNorthwind reported Q3 revenue of $48.2 million.\n";
    let reportWithHandle: Record<string, unknown> | null = null;
    let reportWithCiteToken: Record<string, unknown> | null = null;

    let sourcesDir = "";
    let docId = "";

    const { core, sources, docs, mindId, mindClient, pairingId, waitDone } = await setupHarness(
      [{ name: "Northwind-Q3.md", content: docAText }],
      async (agent, request) => {
        const offer = extractPreloadedOffer(request.prompt);
        const s1 = offer.sentences[0];
        const p1 = offer.passages?.[0];
        if (!s1 || !p1) throw new Error("Expected cited sentence and passage in offer");
        const citeToken = s1.cited?.[0];
        const sentenceHandle = p1.text.match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
        expect(citeToken).toBeTruthy();
        expect(sentenceHandle).toBeTruthy();

        const beforeHash = (await core.listDocuments()).find((d) => d.id === docId)?.contentHash;
        await writeSourceFile(
          sourcesDir,
          "Northwind-Q3.md",
          "# Northwind Q3\n\nNorthwind reported Q3 revenue of $99.9 million after restatement.\n",
        );
        await core.reconcileDocuments();
        await waitForDocuments(core, (current) => {
          const updated = current.find((d) => d.id === docId);
          expect(updated?.status).toBe("ready");
          expect(updated?.contentHash).not.toBe(beforeHash);
        });

        reportWithHandle = structured<Record<string, unknown>>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: offer.task,
              results: [{ n: s1.n, verdict: "supported", cites: [sentenceHandle] }],
            },
          }),
        );

        const nextTask =
          typeof reportWithHandle.task === "string" ? reportWithHandle.task : offer.task;
        reportWithCiteToken = structured<Record<string, unknown>>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: nextTask,
              results: [{ n: s1.n, verdict: "supported", cites: [citeToken] }],
            },
          }),
        );
        return { kind: "finished", reply: "Document changed." };
      },
    );

    sourcesDir = sources;
    const docA = docs[0];
    if (!docA) throw new Error("Expected docA");
    docId = docA.id;

    writeMind(mindClient, [
      citedParagraph("Northwind reported Q3 revenue of $48.2 million.", [
        await citationOf(core, docA, "Northwind reported Q3 revenue of $48.2 million."),
      ]),
    ]);
    await mindClient.settled();

    await core.askInNote({ mindId, pairingId, words: "Check this note against the documents." });
    await waitDone(1);

    expect(JSON.stringify(reportWithHandle)).toContain("changed");
    expect(reportWithHandle).not.toMatchObject({ counts: { supported: 1 } });
    expect(reportWithCiteToken).not.toMatchObject({ counts: { supported: 1 } });

    await mindClient.settled();
    const view = await noteCheckView(core, mindId);
    view.client.doc.destroy();
    expect(view.health.supported).toBe(0);
  });

  it.each([false, true])(
    "falls back whole to the no-Passages offer when cited Passages exceed the result bound (conversation files %s)",
    async (convFiles) => {
      const filler =
        "Detailed operational figures and regional audit commentary confirm steady quarterly volume across hubs. ".repeat(
          14,
        );
      const files = Array.from({ length: 26 }, (_, i) => ({
        name: `Region-${String(i + 1).padStart(2, "0")}.md`,
        content: `# Region ${i + 1}\n\nRegion ${i + 1} recorded quarterly output of ${100 + i} units in Q3 2026. ${filler}\n`,
      }));

      let offerTask: AgentCheckTask | null = null;
      let promptSeen = "";

      const { core, docs, mindId, mindClient, pairingId, waitDone } = await setupHarness(
        files,
        async (_agent, request) => {
          promptSeen = request.prompt;
          offerTask = extractPreloadedOffer(request.prompt);
          return { kind: "finished", reply: "Fallback verified." };
        },
        "antigravity",
        { conversationFiles: convFiles },
      );

      const blocks: JSONContent[] = [];
      const groups = [docs.slice(0, 9), docs.slice(9, 18), docs.slice(18, 26)];
      for (let g = 0; g < groups.length; g += 1) {
        const group = groups[g] ?? [];
        const cites = [];
        for (const doc of group) {
          const idx = docs.indexOf(doc);
          const line = `Region ${idx + 1} recorded quarterly output of ${100 + idx} units in Q3 2026.`;
          cites.push(await citationOf(core, doc, line));
        }
        blocks.push(
          citedParagraph(
            `Regional summary group ${g + 1} recorded steady quarterly output.`,
            cites,
          ),
        );
      }
      writeMind(mindClient, blocks);
      await mindClient.settled();

      await core.askInNote({ mindId, pairingId, words: "Check this note against the documents." });
      await waitDone(1);

      expect(offerTask).not.toBeNull();
      const task = offerTask as unknown as AgentCheckTask;
      expect(task.sentences.length).toBe(3);
      expect(task.passages).toBeUndefined();
      for (const sentence of task.sentences) {
        expect(sentence.passages).toBeUndefined();
        expect(sentence.cited).toBeUndefined();
      }
      expect(task.how).toContain(
        convFiles
          ? "For each sentence: read the relevant Document files in `library/`"
          : "For each sentence: search the Documents with `search`",
      );
      expect(promptSeen).not.toContain(
        "Its `passages` holds the cited and closest Passages for these sentences",
      );
    },
  );

  // protects=when Passage search rejects while drawing a preloaded Check offer, the offer falls back to the plain no-Passages offer instead of being dropped, while AgentRefusedError is still propagated (#4213); fails_when=a search rejection drops the whole preloaded offer or an access refusal is swallowed
  it("falls back to the plain preloaded offer when Passage search rejects during offer draw", async () => {
    const AT = "2026-12-08T10:00:00.000Z";
    const pairingInfo = {
      id: "p1",
      name: "Antigravity",
      folderIds: ["f1"],
      createdAt: AT,
      propose: true,
    };
    const minds: Mind[] = [
      {
        id: "mind-1",
        title: "Harbour Brief",
        autoTitle: "",
        kind: "note",
        createdAt: AT,
        updatedAt: AT,
        folderId: "f1",
      },
    ];
    const reported: unknown[] = [];
    const recordedActivity: unknown[] = [];
    let admitCalls = 0;
    let revokeOnSecondAdmit = false;

    const makeAccess = (search: AgentAccessDeps["search"]) => {
      const deps: AgentAccessDeps = {
        sorting: { list: vi.fn(), submit: vi.fn() },
        admit: () => {
          admitCalls += 1;
          if (revokeOnSecondAdmit && admitCalls >= 2) {
            throw new AgentRefusedError("no-folders", "Access revoked.");
          }
          return pairingInfo;
        },
        reachOf: () => pairingInfo,
        folders: () => [{ id: "f1", name: "Harbour", parentId: null, keepInside: false }],
        wallOf: () => null,
        foldersInScope: (ids) => [...ids],
        foldersInside: (folderId) => [folderId],
        documentsIn: () => ["doc-1"],
        noteTranscripts: () => [],
        refreshLiveTranscripts: () => undefined,
        search,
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
        libraryVersion: () => "v1",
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
        checkTask: (_mindId, _reach, _every, _version, draw) => {
          const id = "s1";
          const taskId = "task-1";
          if (draw?.share) {
            draw.share.all.add(id);
            draw.share.held.set(id, taskId);
            draw.share.tasks.set(taskId, {
              lines: [id],
              numbers: [1],
              givenBack: false,
            });
          }
          return {
            ok: true,
            value: {
              task: taskId,
              sentences: [
                { id, n: 1, text: "The morning ferry departs at 07:40 daily.", cited: [] },
              ],
              notRead: 0,
              drawn: { documentIds: ["doc-1"], cited: [[]] },
            },
          };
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
        record: (entry) => {
          recordedActivity.push(entry);
        },
        say: (key, params) => translate("en", key, params),
        language: () => "en",
        clock: () => Date.parse(AT),
        now: () => AT,
        newId: () => "id-1",
        reportError: (error) => {
          reported.push(error);
        },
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
      return createAgentAccess(deps, "p1", {
        kind: "conversation",
        tools: CONVERSATION_TOOLS,
        front: { mindId: "mind-1", selection: null, words: "Check this note.", folder: null },
      });
    };

    const searchError = new Error("search index offline");
    const access = makeAccess(() => Promise.reject(searchError));
    const json = await access.preloadCheckTask?.("mind-1");
    expect(json).toBeTruthy();
    const offer = JSON.parse(json ?? "") as AgentCheckTask;
    expect(offer.sentences).toHaveLength(1);
    expect(offer.passages).toBeUndefined();
    expect(offer.how).toContain("For each sentence: search the Documents with `search`");
    expect(reported).toEqual([searchError]);
    expect(access.deliverPreloadedCheckTask?.(json ?? "")).toBe(json);
    expect(recordedActivity).toHaveLength(0);

    // An AgentRefusedError during passage resolution (e.g. access revoked mid-search) must still propagate.
    admitCalls = 0;
    revokeOnSecondAdmit = true;
    const revokingAccess = makeAccess(async () => []);
    await expect(revokingAccess.preloadCheckTask?.("mind-1")).rejects.toThrow(AgentRefusedError);

    // #4253 item 2: if access is revoked after preloadCheckTask, deliverPreloadedCheckTask returns null cleanly without throwing or reporting an unexpected error.
    admitCalls = 0;
    revokeOnSecondAdmit = false;
    reported.length = 0;
    const deliverRevoked = makeAccess(() => Promise.resolve([]));
    const preloaded = await deliverRevoked.preloadCheckTask?.("mind-1");
    expect(preloaded).toBeTruthy();
    revokeOnSecondAdmit = true;
    admitCalls = 1;
    expect(deliverRevoked.deliverPreloadedCheckTask?.(preloaded ?? "", true)).toBeNull();
    expect(reported).toEqual([]);
  });

  // protects=editing a Document between preloadCheckTask and deliverPrompt drops stale Passage text and falls back to the plain offer before sending (#4253 item 1); fails_when=deliverPrompt still ships pre-edit Passage text or records disclosure activity for stale Passages
  it.each([false, true])(
    "drops stale Passage text at deliverPrompt when an offered Document is edited after draw (#4253, conversation files %s)",
    async (convFiles) => {
      const docAText = "# Northwind Q3\n\nNorthwind reported Q3 revenue of $48.2 million.\n";
      let sourcesDir = "";
      let docId = "";
      let deliveredPrompt = "";

      const { core, sources, docs, mindId, mindClient, pairingId, waitDone } = await setupHarness(
        [{ name: "Northwind-Q3.md", content: docAText }],
        async (_agent, request) => {
          expect(request.deliverPrompt).toBeDefined();
          const beforeHash = (await core.listDocuments()).find((d) => d.id === docId)?.contentHash;
          await writeSourceFile(
            sourcesDir,
            "Northwind-Q3.md",
            "# Northwind Q3\n\nNorthwind reported Q3 revenue of $99.9 million after restatement.\n",
          );
          await core.reconcileDocuments();
          await waitForDocuments(core, (current) => {
            const updated = current.find((d) => d.id === docId);
            expect(updated?.status).toBe("ready");
            expect(updated?.contentHash).not.toBe(beforeHash);
          });
          deliveredPrompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
          return { kind: "finished", reply: "Checked after edit." };
        },
        "antigravity",
        { autoDeliver: false, conversationFiles: convFiles },
      );

      sourcesDir = sources;
      const docA = docs[0];
      if (!docA) throw new Error("Expected docA");
      docId = docA.id;

      writeMind(mindClient, [
        citedParagraph("Northwind reported Q3 revenue of $48.2 million.", [
          await citationOf(core, docA, "Northwind reported Q3 revenue of $48.2 million."),
        ]),
      ]);
      await mindClient.settled();

      await core.askInNote({ mindId, pairingId, words: "Check this note against the documents." });
      await waitDone(1);

      const offer = extractPreloadedOffer(deliveredPrompt);
      expect(offer.passages).toBeUndefined();
      expect(offer.sentences).toHaveLength(1);
      expect(offer.sentences[0]?.passages).toBeUndefined();
      expect(offer.sentences[0]?.cited).toBeUndefined();
      expect(offer.how).toContain(
        convFiles
          ? "For each sentence: read the relevant Document files in `library/`"
          : "For each sentence: search the Documents with `search`",
      );
      expect(deliveredPrompt).not.toContain(
        "Its `passages` holds the cited and closest Passages for these sentences",
      );
      expect(deliveredPrompt).not.toContain("Northwind-Q3.md");

      const activity = await core.listAgentActivity(pairingId);
      expect(activity.filter((row) => row.tool === "check_mind_yourself")).toHaveLength(0);
    },
  );

  // protects=a refusal from liveReach during deliverPrompt sends the request cleanly without <preloaded-check-data> instead of throwing or falling back to stale preloadedCheckTask (#4253 item 2); fails_when=deliverPrompt throws or ships <preloaded-check-data> after pairing access is revoked
  it("delivers the request without <preloaded-check-data> when pairing access is revoked before deliverPrompt (#4253)", async () => {
    const docAText = "# Northwind Q3\n\nNorthwind reported Q3 revenue of $48.2 million.\n";
    let deliveredPrompt = "";

    const { core, docs, mindId, mindClient, pairingId, events } = await setupHarness(
      [{ name: "Northwind-Q3.md", content: docAText }],
      async (_agent, request) => {
        expect(request.deliverPrompt).toBeDefined();
        await core.setLocalOnly(true);
        deliveredPrompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        return { kind: "finished", reply: "Delivered without preload." };
      },
      "antigravity",
      { autoDeliver: false },
    );

    const docA = docs[0];
    if (!docA) throw new Error("Expected docA");
    writeMind(mindClient, [
      citedParagraph("Northwind reported Q3 revenue of $48.2 million.", [
        await citationOf(core, docA, "Northwind reported Q3 revenue of $48.2 million."),
      ]),
    ]);
    await mindClient.settled();

    await core.askInNote({ mindId, pairingId, words: "Check this note against the documents." });
    await expect
      .poll(() => events.filter((event) => event.state !== "working").length, { timeout: 10_000 })
      .toBe(1);

    expect(deliveredPrompt).toContain("Check this note against the documents.");
    expect(deliveredPrompt).not.toContain("<preloaded-check-data>");
    expect(deliveredPrompt).not.toContain("Northwind-Q3.md");

    const activity = await core.listAgentActivity(pairingId);
    expect(activity.filter((row) => row.tool === "check_mind_yourself")).toHaveLength(0);
  });

  // protects=when a Document is edited between Passage search and offer completion so deps.passage returns null, delivery drops the stale Passage instead of matching the current Document hash (#4253); fails_when=drawnVersions keeps the current Document hash when a drawn Passage is already gone
  it("drops drawn Passages when a drawn Passage is no longer live before offer completion (#4253)", async () => {
    const { createPreloadOfferState } = await import("../../src/core/agents/preloadOfferState");
    const disclosed: string[][] = [];
    const activity: unknown[] = [];
    const state = createPreloadOfferState({
      pairingId: "p1",
      readDocumentsEffect: { action: "read", scope: { kind: "documents" } },
      clipSummary: (title) => title,
      liveReach: () => new Set(["doc-1"]),
      documentsNamed: () => [{ id: "doc-1", contentHash: "hash-new" }],
      passage: () => null,
      speakersOf: () => "null",
      recordDisclosure: (ids) => disclosed.push([...ids]),
      recordActivity: (entry) => activity.push(entry),
      reportError: () => {},
    });

    const drawn = await state.preload("mind-1", undefined, async () => {
      const silent = state.takeSilent();
      if (!silent) throw new Error("Expected silent preload state");
      silent.offerShare.all.add("s1");
      silent.offerShare.held.set("s1", "t1");
      silent.offerShare.tasks.set("t1", { lines: ["s1"], numbers: [1], givenBack: false });
      const plainTask: AgentCheckTask = {
        mindId: "mind-1",
        title: "Northwind Brief",
        task: "t1",
        sentences: [{ n: 1, text: "Revenue was $48.2 million." }],
        how: "For each sentence: search the Documents with `search`.",
      };
      silent.setPlainFallback?.(plainTask, undefined);
      const taskWithPassages: AgentCheckTask = {
        ...plainTask,
        passages: [
          {
            ref: "P1",
            passageId: "gone-passage-id",
            documentId: "doc-1",
            document: "Northwind-Q3.md",
            location: "Page 1",
            text: "Stale passage drawn before edit.",
          },
        ],
      };
      if (silent.accept(taskWithPassages)) {
        silent.onAccepted?.(taskWithPassages, { disclosedDocumentIds: ["doc-1"] });
      }
      return taskWithPassages;
    });

    const delivered = state.deliver(drawn ?? "", true);
    expect(delivered).not.toBeNull();
    const parsed = JSON.parse(delivered ?? "{}") as AgentCheckTask;
    expect(parsed.passages).toBeUndefined();
    expect(delivered).not.toContain("Stale passage drawn before edit.");
    expect(disclosed).toEqual([]);
    expect(activity).toEqual([]);
  });
});
