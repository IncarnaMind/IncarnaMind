import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { AgentLaunch, NoteTurnEvent } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { drawPastRuleParts } from "../helpers/checkRuleParts";
import { checkingModel } from "../helpers/checks";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, readMind, writeMind } from "../helpers/minds";
import { noteNow } from "../helpers/transcript";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type Verdict = "not found" | "supported";

interface CheckPage {
  task: string;
  sentences: { n: number; text: string }[];
}

const structured = <T>(result: Awaited<ReturnType<Agent["callTool"]>>): T =>
  (result as { structuredContent?: T }).structuredContent as T;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const DOC =
  "# Northwind Q3 2026\n\nNorthwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year. Operating margin reached 18.4% across twelve hubs. The fleet grew to 1,420 delivery vehicles. Northwind employed 9,800 people in 2026. Headcount in the Rotterdam hub rose to 640. Fuel costs fell 3.1% in the quarter.\n";

const many = (count: number): string[] =>
  Array.from(
    { length: count },
    (_, i) => `Northwind Logistics hub ${i + 1} reported Q3 revenue of $${i + 10}.2 million.`,
  );

const mulberry = (initialSeed: number) => {
  let seed = initialSeed;
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

class Permit {
  waiting = false;
  private release: (() => void) | null = null;

  async wait(): Promise<void> {
    this.waiting = true;
    await new Promise<void>((resolve) => {
      this.release = resolve;
    });
    this.waiting = false;
  }

  permit(): void {
    const release = this.release;
    this.release = null;
    this.waiting = false;
    release?.();
  }
}

const expectedStateOf = (text: string): "supported" | "unsupported" =>
  [...text].reduce((hash, ch) => (hash * 31 + ch.charCodeAt(0)) | 0, 7) % 2 === 0
    ? "supported"
    : "unsupported";

const preloadOf = (prompt: string): CheckPage | null => {
  const match = prompt.match(/<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/);
  return match?.[1] ? (JSON.parse(match[1]) as CheckPage) : null;
};

async function drawPage(agent: Agent, mindId: string): Promise<CheckPage> {
  const { page: drawn } = await drawPastRuleParts(async (task) =>
    structured<{ task?: string; sentences?: { n: number; text: string }[]; more?: string }>(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId, ...(task && { task }) },
      }),
    ),
  );
  return { task: drawn?.task ?? "", sentences: drawn?.sentences ?? [] };
}

async function reportPage(
  agent: Agent,
  mindId: string,
  task: string,
  items: { n: number; verdict: Verdict; cites?: (string | { file: string; quote: string })[] }[],
) {
  const result = await agent.callTool({
    name: "report_check",
    arguments: { mindId, task, results: items },
  });
  const sc = (result as { structuredContent?: Record<string, unknown> }).structuredContent ?? {};
  return {
    isError: (result as { isError?: boolean }).isError === true,
    marked: typeof sc.marked === "number" ? sc.marked : undefined,
    unreported: Array.isArray(sc.unreported) ? (sc.unreported as number[]) : undefined,
    task: typeof sc.task === "string" ? sc.task : undefined,
    sentences: (sc.sentences as { n: number; text: string }[] | undefined) ?? [],
  };
}

async function setupFuzz(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  paragraphs: readonly string[],
  conversationFiles = false,
) {
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      request.started?.();
      return await act(await connectLegacyAgent(request.server as AgentLaunch), request);
    },
  };
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    await ownAiWithFiles(adapter, conversationFiles),
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Northwind-Q3-2026.md", DOC),
  ]);
  if (!doc) throw new Error("Document was not created");
  const group = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(doc.id, group.id);
  await core.setAgentsEnabled(true);
  const antigravity = await core.connectAgent({
    name: "antigravity",
    client: "antigravity",
    folderIds: [group.id],
    propose: true,
  });
  await core.connectAgent({
    name: "claude-code",
    client: "claude-code",
    folderIds: [group.id],
    propose: true,
  });
  const offConsent = core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  onTestFinished(() => offConsent());
  const mind = await core.createMind({ title: "Q3 Summary", folderId: group.id });
  const mindClient = await connectToMind(core, mind.id);
  writeMind(
    mindClient,
    paragraphs.map((text) => note(text)),
  );
  await mindClient.settled();

  const events: NoteTurnEvent[] = [];
  let ends = 0;
  let resolveEnd: (() => void) | null = null;
  const offTurn = core.on("agents.noteTurn", (event) => {
    events.push(event);
    if (event.state !== "working") {
      ends += 1;
      resolveEnd?.();
    }
  });
  onTestFinished(() => offTurn());

  const checkEnds: { outcome: string }[] = [];
  const offCheck = core.on("agents.ownCheck", (event) => {
    checkEnds.push(event);
  });
  onTestFinished(() => offCheck());

  const waitEnd = async (target: number, timeout = 60_000) => {
    const start = Date.now();
    while (ends < target) {
      if (Date.now() - start > timeout) {
        throw new Error(
          `Timed out waiting for turn end ${target}: ${JSON.stringify(events.map((e) => [e.state, e.problem]))}`,
        );
      }
      await new Promise<void>((resolve) => {
        resolveEnd = resolve;
        setTimeout(resolve, 100);
      });
    }
  };

  return {
    core,
    mindId: mind.id,
    mindClient,
    folderId: group.id,
    antigravityPairingId: antigravity.pairing.id,
    events,
    checkEnds,
    waitEnd,
  };
}

const currentTextsOf = (mindClient: Awaited<ReturnType<typeof connectToMind>>): string[] => {
  const json = readMind(mindClient).toJSON() as {
    content?: { content?: { text?: string }[] }[];
  };
  return (json.content ?? []).map((block) =>
    (block.content ?? []).map((child) => child.text ?? "").join(""),
  );
};

async function inspectMarks(
  mindClient: Awaited<ReturnType<typeof connectToMind>>,
  texts: readonly string[],
) {
  const snapshot = await noteNow(mindClient);
  const byText = new Map<string, { by: string; state: string }[]>();
  for (const mark of snapshot.marks) {
    const list = byText.get(mark.check.text) ?? [];
    list.push({ by: String(mark.check.modelId), state: String(mark.check.state) });
    byText.set(mark.check.text, list);
  }
  const twice = [...byText.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([text, list]) => ({ text: text.slice(0, 32), count: list.length }));
  const unmarked = texts.filter((text) => !byText.has(text));
  const marksNotInTexts = [...byText.keys()].filter((text) => !texts.includes(text));
  const wrongState = snapshot.marks
    .filter(
      (mark) =>
        expectedStateOf(String(mark.check.text)) !==
        (String(mark.check.state) === "supported" ? "supported" : "unsupported"),
    )
    .map((mark) => ({
      text: String(mark.check.text).slice(0, 32),
      expected: expectedStateOf(String(mark.check.text)),
      actual: String(mark.check.state),
    }));
  return { twice, unmarked, marksNotInTexts, wrongState };
}

beforeAll(async () => {
  await buildAgentShim();
});

const FUZZ_SEEDS = [0, 1, 2, 3, 4, 5] as const;

describe("Note preloaded check offer and CheckShare fuzz", () => {
  for (const seed of FUZZ_SEEDS) {
    // protects=interleaved preloaded offer reports, Check button runs and live Note edits never double-mark, mis-mark, mark stale text or leak CheckShare leases (#4213, #4392); fails_when=a sentence is marked twice, holds the wrong verdict, keeps a mark for deleted/edited text, or remains unmarked after cleanup presses
    it.each([false, true])(
      `preserves check invariants under interleaved offer, button and edit traffic (seed ${seed}, conversation files %s)`,
      async (files) => {
        const rnd = mulberry(seed + 1000);
        const initialCount = 18 + Math.floor(rnd() * 12);
        const aiPermit = new Permit();
        const btnPermits: Permit[] = [];
        let aiAlive = true;
        let btnAlive = 0;
        const cites = new Map<Agent, string | { file: string; quote: string } | undefined>();

        const citeOf = async (agent: Agent, folderId: string, request: RunRequest) => {
          if (!cites.has(agent)) {
            const folder = filesFolderOf(request);
            if (folder) {
              cites.set(
                agent,
                (await fileCitation(
                  folder,
                  "Northwind Logistics reported Q3 2026 revenue of $48.2 million",
                )) ?? undefined,
              );
            } else {
              const readRes = await agent.callTool({
                name: "read_passages",
                arguments: { folderId, part: 1, cited: true },
              });
              cites.set(agent, JSON.stringify(readRes).match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0]);
            }
          }
          return cites.get(agent);
        };

        const itemsOf = async (
          agent: Agent,
          folderId: string,
          request: RunRequest,
          sentences: { n: number; text: string }[],
          drop: (index: number) => boolean,
        ) => {
          const cite = await citeOf(agent, folderId, request);
          return sentences.flatMap((sentence, index) => {
            if (drop(index)) return [];
            return expectedStateOf(sentence.text) === "supported" && cite
              ? [{ n: sentence.n, verdict: "supported" as Verdict, cites: [cite] }]
              : [{ n: sentence.n, verdict: "not found" as Verdict }];
          });
        };

        const harness = await setupFuzz(
          async (agent, request) => {
            if (request.client === "claude-code") {
              const permit = new Permit();
              btnPermits.push(permit);
              btnAlive += 1;
              try {
                let page = await drawPage(agent, harness.mindId);
                let rounds = 0;
                while (page.sentences.length > 0 && rounds < 40) {
                  await permit.wait();
                  const reported = await reportPage(
                    agent,
                    harness.mindId,
                    page.task,
                    await itemsOf(agent, harness.folderId, request, page.sentences, () => false),
                  );
                  rounds += 1;
                  if (reported.isError) {
                    page = await drawPage(agent, harness.mindId);
                  } else {
                    page = { task: reported.task ?? "", sentences: reported.sentences };
                  }
                }
              } finally {
                btnAlive -= 1;
              }
              return { kind: "finished", reply: "" };
            }

            try {
              const offer = preloadOf(request.prompt);
              let page: CheckPage = offer ?? (await drawPage(agent, harness.mindId));
              let rounds = 0;
              while (page.sentences.length > 0 && rounds < 30) {
                await aiPermit.wait();
                const partial = rnd() < 0.3;
                const reported = await reportPage(
                  agent,
                  harness.mindId,
                  page.task,
                  await itemsOf(
                    agent,
                    harness.folderId,
                    request,
                    page.sentences,
                    (i) => partial && i % 3 === 1,
                  ),
                );
                rounds += 1;
                if (reported.isError) {
                  page = await drawPage(agent, harness.mindId);
                } else {
                  page = { task: reported.task ?? "", sentences: reported.sentences };
                }
              }
            } finally {
              aiAlive = false;
            }
            return { kind: "finished", reply: "ok" };
          },
          many(initialCount),
          files,
        );

        const currentTexts = (): string[] => currentTextsOf(harness.mindClient);

        await harness.core.askInNote({
          mindId: harness.mindId,
          pairingId: harness.antigravityPairingId,
          conversationId: null,
          words: "Check this note against the documents.",
        });
        await sleep(250);

        let presses = 0;
        let edits = 0;
        if (rnd() < 0.75) {
          await harness.core.checkWithOwnAi(harness.mindId);
          presses += 1;
          await sleep(300 + Math.floor(rnd() * 300));
        }

        for (let step = 0; step < 80 && (aiAlive || btnAlive > 0 || presses === 0); step += 1) {
          const roll = rnd();
          if (presses === 0 && roll < 0.2) {
            await harness.core.checkWithOwnAi(harness.mindId);
            presses += 1;
          } else if (roll < 0.38 && aiPermit.waiting) {
            aiPermit.permit();
          } else if (roll < 0.8) {
            const waiting = btnPermits.filter((permit) => permit.waiting);
            const chosen = waiting[Math.floor(rnd() * waiting.length)];
            chosen?.permit();
          } else if (roll < 0.9 && edits < 3) {
            const texts = currentTexts();
            const index = Math.floor(rnd() * Math.max(1, texts.length));
            const kind = Math.floor(rnd() * 4);
            editMind(harness.mindClient, (blocks) => {
              if (kind === 0) {
                return blocks.map((block, i) =>
                  i === index ? note(`Edited sentence ${seed}-${step} about Northwind.`) : block,
                );
              }
              if (kind === 1) return blocks.filter((_, i) => i !== index);
              if (kind === 2) {
                return [
                  ...blocks.slice(0, index),
                  note(`Inserted sentence ${seed}-${step} about Northwind.`),
                  ...blocks.slice(index),
                ];
              }
              return [...blocks, note(`Appended sentence ${seed}-${step} about Northwind.`)];
            });
            await harness.mindClient.settled();
            edits += 1;
          }
          await sleep(25);
        }

        for (let i = 0; i < 400 && (aiAlive || btnAlive > 0); i += 1) {
          if (aiPermit.waiting) aiPermit.permit();
          for (const permit of btnPermits) {
            if (permit.waiting) permit.permit();
          }
          await sleep(25);
        }
        await harness.waitEnd(1);

        if (presses > 0) {
          const start = Date.now();
          while (harness.checkEnds.length < 1 && Date.now() - start < 30_000) {
            for (const permit of btnPermits) {
              if (permit.waiting) permit.permit();
            }
            if (aiPermit.waiting) aiPermit.permit();
            await sleep(40);
          }
          expect(harness.checkEnds.length).toBeGreaterThanOrEqual(1);
        }

        const mid = await inspectMarks(harness.mindClient, currentTexts());
        expect(mid.twice).toEqual([]);
        expect(mid.wrongState).toEqual([]);
        expect(mid.marksNotInTexts).toEqual([]);

        let cleanupTimedOut = false;
        for (let pass = 0; pass < 3; pass += 1) {
          const before = harness.checkEnds.length;
          const snapshot = await noteNow(harness.mindClient);
          const marked = new Set(snapshot.marks.map((mark) => String(mark.check.text)));
          if (currentTexts().every((text) => marked.has(text))) break;
          const started = await harness.core.checkWithOwnAi(harness.mindId);
          if (started.kind !== "started") break;
          const start = Date.now();
          while (harness.checkEnds.length < before + 1 && Date.now() - start < 30_000) {
            for (const permit of btnPermits) {
              if (permit.waiting) permit.permit();
            }
            await sleep(40);
          }
          if (harness.checkEnds.length < before + 1) cleanupTimedOut = true;
        }

        expect(cleanupTimedOut).toBe(false);
        const after = await inspectMarks(harness.mindClient, currentTexts());
        expect(after.twice).toEqual([]);
        expect(after.wrongState).toEqual([]);
        expect(after.marksNotInTexts).toEqual([]);
        expect(after.unmarked).toEqual([]);
      },
      60_000,
    );
  }
});

function gate() {
  let open = () => {};
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  let reached = () => {};
  const at = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return { shut, at, open: () => open(), reached: () => reached() };
}

describe("Preloaded check offer join invariants", () => {
  // protects=reporting only unclaimed sentences of an overlapping offer does not flag sentences held by the Check button as unreported (#4213); fails_when=unreported includes sentences whose share.held owner is the button's task
  it("omits sentences held by another run from unreported when reporting on an overlapping offer", async () => {
    const offerArrived = gate();
    const buttonHeld = gate();
    const convReported = gate();
    let buttonTexts: string[] = [];
    let convUnreported: number[] | undefined;

    const harness = await setupFuzz(async (agent, request) => {
      const readRes = await agent.callTool({
        name: "read_passages",
        arguments: { folderId: harness.folderId, part: 1, cited: true },
      });
      const handle = JSON.stringify(readRes).match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
      if (request.client === "claude-code") {
        const page = await drawPage(agent, harness.mindId);
        if (buttonTexts.length === 0) {
          buttonTexts = page.sentences.map((s) => s.text);
          buttonHeld.reached();
          await convReported.shut;
        }
        let current = page;
        while (current.sentences.length > 0) {
          const reported = await reportPage(
            agent,
            harness.mindId,
            current.task,
            current.sentences.map((s) => ({
              n: s.n,
              verdict: "supported" as Verdict,
              ...(handle ? { cites: [handle] } : {}),
            })),
          );
          current = { task: reported.task ?? "", sentences: reported.sentences };
        }
        return { kind: "finished", reply: "" };
      }
      const offer = preloadOf(request.prompt);
      expect(offer).not.toBeNull();
      offerArrived.reached();
      await buttonHeld.at;
      const heldSet = new Set(buttonTexts);
      const unclaimed = (offer?.sentences ?? []).filter((s) => !heldSet.has(s.text));
      expect(unclaimed.length).toBeGreaterThan(0);
      const reported = await reportPage(
        agent,
        harness.mindId,
        offer?.task ?? "",
        unclaimed.map((s) => ({
          n: s.n,
          verdict: "supported" as Verdict,
          ...(handle ? { cites: [handle] } : {}),
        })),
      );
      convUnreported = reported.unreported;
      convReported.open();
      return { kind: "finished", reply: "Reported unclaimed." };
    }, many(40));

    await harness.core.askInNote({
      mindId: harness.mindId,
      pairingId: harness.antigravityPairingId,
      conversationId: null,
      words: "Check this note against the documents.",
    });
    await offerArrived.at;
    // Insert one sentence at the top so the button's 3-sentence first draw holds [S0, S1, S2]
    // while the preloaded offer holds [S1, S2, S3] (partial overlap with S3 unclaimed).
    editMind(harness.mindClient, (blocks) => [
      note("Northwind Logistics hub 0 reported Q3 revenue of $9.2 million."),
      ...blocks,
    ]);
    await harness.mindClient.settled();
    const started = await harness.core.checkWithOwnAi(harness.mindId);
    expect(started.kind).toBe("started");
    await harness.waitEnd(1);
    await expect.poll(() => harness.checkEnds.length, { timeout: 20_000 }).toBe(1);
    expect(convUnreported ?? []).toEqual([]);
  }, 30_000);

  // protects=a report on an offer that another run partly holds tells the AI which of its sentences that run marks, so it neither reports them as missing nor tries them again (#4249); fails_when=the held sentences are dropped from the report without a word
  it("names the reported sentences another run holds and says that run marks them", async () => {
    const offerArrived = gate();
    const buttonHeld = gate();
    const convReported = gate();
    let buttonStarted = false;
    let buttonTexts: string[] = [];
    let heldNumbers: number[] = [];
    let convResult = "";
    let convMarked: number | undefined;

    const harness = await setupFuzz(async (agent, request) => {
      const readRes = await agent.callTool({
        name: "read_passages",
        arguments: { folderId: harness.folderId, part: 1, cited: true },
      });
      const handle = JSON.stringify(readRes).match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
      const supported = (sentences: readonly { n: number }[]) =>
        sentences.map((s) => ({
          n: s.n,
          verdict: "supported" as Verdict,
          ...(handle ? { cites: [handle] } : {}),
        }));
      if (request.client === "claude-code") {
        // One button run draws while the conversation waits; the others draw after its report.
        const first = !buttonStarted;
        buttonStarted = true;
        if (!first) await convReported.shut;
        const page = await drawPage(agent, harness.mindId);
        if (first) {
          buttonTexts = page.sentences.map((s) => s.text);
          buttonHeld.reached();
          await convReported.shut;
        }
        let current = page;
        while (current.sentences.length > 0) {
          const reported = await reportPage(
            agent,
            harness.mindId,
            current.task,
            supported(current.sentences),
          );
          current = { task: reported.task ?? "", sentences: reported.sentences };
        }
        return { kind: "finished", reply: "" };
      }
      const offer = preloadOf(request.prompt);
      offerArrived.reached();
      await buttonHeld.at;
      const heldSet = new Set(buttonTexts);
      heldNumbers = (offer?.sentences ?? []).filter((s) => heldSet.has(s.text)).map((s) => s.n);
      const result = await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: harness.mindId,
          task: offer?.task ?? "",
          results: supported(offer?.sentences ?? []),
        },
      });
      convResult = JSON.stringify(result);
      const sc = (result as { structuredContent?: { marked?: number } }).structuredContent;
      convMarked = sc?.marked;
      convReported.open();
      return { kind: "finished", reply: "Reported the offer." };
    }, many(40));

    await harness.core.askInNote({
      mindId: harness.mindId,
      pairingId: harness.antigravityPairingId,
      conversationId: null,
      words: "Check this note against the documents.",
    });
    await offerArrived.at;
    // One sentence at the top: the button's first page holds [S0, S1, S2], the offer [S1, S2, S3].
    editMind(harness.mindClient, (blocks) => [
      note("Northwind Logistics hub 0 reported Q3 revenue of $9.2 million."),
      ...blocks,
    ]);
    await harness.mindClient.settled();
    await harness.core.checkWithOwnAi(harness.mindId);
    await harness.waitEnd(1);

    expect(heldNumbers).toEqual([1, 2]);
    expect(convMarked).toBe(1);
    expect(convResult).toContain(
      "Sentences 1–2 are being checked by another run, which marks them: nothing needs reporting for them.",
    );
  }, 30_000);

  // protects=an unused preloaded offer does not advance the conversation's check sentence numbering (#4213); fails_when=real numbering is mutated during preload and new sentences start past 1
  it("keeps sentence numbering at 1 when an earlier preloaded offer was ignored and the Note changed", async () => {
    let turn = 0;
    let drawnNumbers: number[] = [];
    let conversationId: string | null = null;

    const harness = await setupFuzz(async (agent, request) => {
      turn += 1;
      if (turn === 1) {
        expect(preloadOf(request.prompt)).not.toBeNull();
        return { kind: "finished", reply: "Skipped check." };
      }
      const drawn = await drawPage(agent, harness.mindId);
      drawnNumbers = drawn.sentences.map((s) => s.n);
      return { kind: "finished", reply: "Drew fresh." };
    }, many(3));

    const first = await harness.core.askInNote({
      mindId: harness.mindId,
      pairingId: harness.antigravityPairingId,
      conversationId: null,
      words: "Check this note against the documents.",
    });
    if (first.kind === "started") conversationId = first.conversationId;
    await harness.waitEnd(1);

    writeMind(harness.mindClient, [
      note("Replacement sentence one about Northwind."),
      note("Replacement sentence two about Northwind."),
      note("Replacement sentence three about Northwind."),
    ]);
    await harness.mindClient.settled();

    await harness.core.askInNote({
      mindId: harness.mindId,
      pairingId: harness.antigravityPairingId,
      conversationId,
      words: "Tell me about the note.",
    });
    await harness.waitEnd(2);
    expect(drawnNumbers).toEqual([1, 2, 3]);
  }, 30_000);

  // protects=preloading is skipped when a live CheckShare is already active on the Note (#4213); fails_when=peekShare guard is dropped and a stale offer is preloaded while the Check button is running
  it("skips preloading a check offer when the Check button is already running on the Note", async () => {
    const buttonRunning = gate();
    const convCheckedPrompt = gate();
    let sawOffer = false;

    const harness = await setupFuzz(async (agent, request) => {
      if (request.client === "claude-code") {
        let page = await drawPage(agent, harness.mindId);
        buttonRunning.reached();
        await convCheckedPrompt.shut;
        while (page.sentences.length > 0) {
          const reported = await reportPage(
            agent,
            harness.mindId,
            page.task,
            page.sentences.map((s) => ({ n: s.n, verdict: "not found" as Verdict })),
          );
          page = { task: reported.task ?? "", sentences: reported.sentences };
        }
        return { kind: "finished", reply: "" };
      }
      sawOffer = preloadOf(request.prompt) !== null;
      convCheckedPrompt.open();
      return { kind: "finished", reply: "Saw active check." };
    }, many(6));

    const started = await harness.core.checkWithOwnAi(harness.mindId);
    expect(started.kind).toBe("started");
    await buttonRunning.at;

    await harness.core.askInNote({
      mindId: harness.mindId,
      pairingId: harness.antigravityPairingId,
      conversationId: null,
      words: "Check this note against the documents.",
    });
    await harness.waitEnd(1);
    await expect.poll(() => harness.checkEnds.length, { timeout: 20_000 }).toBe(1);
    expect(sawOffer).toBe(false);
  }, 30_000);

  // protects=claiming an offer registers its task on turnChecks so ending the conversation after a post-join refusal gives back its held sentences to an active Check button (#4213); fails_when=hears.onShareTask is dropped and offer sentences stay stranded in liveShare.held while the button finishes
  it("gives back held offer sentences to an active Check button when the conversation ends after an invalid report", async () => {
    const offerArrived = gate();
    const buttonHeld = gate();
    const convEnded = gate();
    let firstWorker = true;

    const harness = await setupFuzz(async (agent, request) => {
      if (request.client === "claude-code") {
        const isFirst = firstWorker;
        firstWorker = false;
        let page = await drawPage(agent, harness.mindId);
        if (isFirst) buttonHeld.reached();
        await convEnded.shut;
        while (page.sentences.length > 0) {
          const reported = await reportPage(
            agent,
            harness.mindId,
            page.task,
            page.sentences.map((s) => ({ n: s.n, verdict: "not found" as Verdict })),
          );
          page = { task: reported.task ?? "", sentences: reported.sentences };
        }
        return { kind: "finished", reply: "" };
      }
      const offer = preloadOf(request.prompt);
      expect(offer).not.toBeNull();
      offerArrived.reached();
      await buttonHeld.at;
      const bad = await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: harness.mindId,
          task: offer?.task ?? "",
          results: Array.from({ length: 5000 }, (_, i) => ({ n: i + 1, verdict: "not found" })),
        },
      });
      expect((bad as { isError?: boolean }).isError).toBe(true);
      return { kind: "finished", reply: "Stopped after refusal." };
    }, many(40));

    await harness.core.askInNote({
      mindId: harness.mindId,
      pairingId: harness.antigravityPairingId,
      conversationId: null,
      words: "Check this note against the documents.",
    });
    await offerArrived.at;
    const started = await harness.core.checkWithOwnAi(harness.mindId);
    expect(started.kind).toBe("started");
    await harness.waitEnd(1);
    convEnded.open();
    await expect.poll(() => harness.checkEnds.length, { timeout: 20_000 }).toBe(1);

    const texts = currentTextsOf(harness.mindClient);
    const result = await inspectMarks(harness.mindClient, texts);
    expect(result.twice).toEqual([]);
    expect(result.unmarked).toEqual([]);
  }, 30_000);

  // protects=claiming a multi-page offer merges offer.allLines into liveShare.all so checking progress reflects the whole Note even when report_check pauses before drawing page 2 (#4213); fails_when=allLines merge is dropped and total stops at the first page size
  it("reports total sentences for the full Note when claiming the first page of a multi-page offer", async () => {
    const totalSentences = 120;
    let offerPageSize = 0;

    const harness = await setupFuzz(async (agent, request) => {
      const offer = preloadOf(request.prompt);
      expect(offer).not.toBeNull();
      offerPageSize = offer?.sentences.length ?? 0;
      expect(offerPageSize).toBeGreaterThan(0);
      expect(offerPageSize).toBeLessThan(totalSentences);
      // A Chinese explanation on an English Note sets asksFirst so report_check returns without
      // drawing page 2, exposing whether offer.allLines populated liveShare.all.
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: harness.mindId,
          task: offer?.task ?? "",
          results: (offer?.sentences ?? []).map((s) => ({
            n: s.n,
            verdict: "not found",
            explanation: "文档中没有提到这条内容。",
          })),
        },
      });
      return { kind: "finished", reply: "Reported page 1." };
    }, many(totalSentences));

    await harness.core.askInNote({
      mindId: harness.mindId,
      pairingId: harness.antigravityPairingId,
      conversationId: null,
      words: "Check this note against the documents.",
    });
    await harness.waitEnd(1);

    const checkingEvents = harness.events.filter(
      (
        event,
      ): event is NoteTurnEvent & { doing: { kind: "checking"; done: number; total: number } } =>
        event.doing?.kind === "checking",
    );
    expect(checkingEvents.length).toBeGreaterThan(0);
    expect(checkingEvents.some((event) => event.doing.total === totalSentences)).toBe(true);
  }, 30_000);
});
