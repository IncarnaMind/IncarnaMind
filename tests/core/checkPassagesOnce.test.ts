/**
 * Per-session Passage reuse for Check button runs (#4036):
 * - A Check button session receives each Passage in full at most once; later pages name it with
 *   `held: true` and no `text`, plus one short recovery line in `how`.
 * - Passage bytes handed across a 400-sentence Check stay within 4.5x a 100-sentence Check.
 * - Asking for any held Passage via `read_passages` (`cited: true`) returns it in full and marks
 *   it held from then on.
 * - Separate sessions, and any reconnect/restart opening a new connection under the same `check`
 *   grant, start with an empty record and receive Passages in full on first sight.
 * - Pages naming held Passages stay within Antigravity's 10,000-byte bound.
 * - Conversation and standalone sessions stay untouched.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentCheckPassage, AgentPassage } from "../../src/core/agents/access";
import { ANTIGRAVITY_RESULT_BYTES, resultBoundFor } from "../../src/core/agents/hostResultLimits";
import type { ResultBound } from "../../src/core/agents/resultBound";
import {
  createSessionPassages,
  HELD_PASSAGES_LINE,
  notePassageMeta,
  sessionPassagesOf,
} from "../../src/core/agents/sessionPassages";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { citationOf } from "../helpers/citations";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import {
  type Agent,
  called,
  citeOf,
  type Given,
  mindIdOf,
  passageTextsOf,
  runner,
  supportedFrom,
} from "../helpers/ownRunShared";

const boundOverride = vi.hoisted<{ current: ResultBound | null }>(() => ({ current: null }));
vi.mock("../../src/core/agents/hostResultLimits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/agents/hostResultLimits")>();
  return {
    ...actual,
    resultBoundFor: (client: string | null | undefined) =>
      boundOverride.current ?? actual.resultBoundFor(client),
  };
});

interface GeneratedCheck {
  totalPassageTextBytes: number;
  maxPassageTextBytesPerSession: number;
  heldCount: number;
  heldLineSeen: boolean;
  duplicateFullCopiesInOneSession: number;
  maxToolResultBytes: number;
  marks: [string, string][];
}

async function runGeneratedButtonCheck(options: {
  sentenceCount: number;
  docCount: number;
  bound?: ResultBound | null;
}): Promise<GeneratedCheck> {
  boundOverride.current = options.bound ?? null;
  try {
    let totalPassageTextBytes = 0;
    let maxPassageTextBytesPerSession = 0;
    let heldCount = 0;
    let heldLineSeen = false;
    let duplicateFullCopiesInOneSession = 0;
    let maxToolResultBytes = 0;

    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const seenFullKeys = new Set<string>();
      let sessionPassageBytes = 0;
      const observe = (call: Awaited<ReturnType<typeof called>>) => {
        if (call.bytes > maxToolResultBytes) maxToolResultBytes = call.bytes;
        const passages = call.given.passages ?? [];
        const hasHeld = passages.some((p) => p.held === true);
        if (hasHeld) {
          heldCount += passages.filter((p) => p.held === true).length;
          if (call.given.how?.includes(HELD_PASSAGES_LINE)) heldLineSeen = true;
        }
        for (const p of passages) {
          if (p.held === true) {
            expect(p.text).toBeUndefined();
            continue;
          }
          const text = p.text ?? "";
          const key = `${p.passageId}\u0000${text}`;
          if (seenFullKeys.has(key)) duplicateFullCopiesInOneSession += 1;
          seenFullKeys.add(key);
          const bytes = Buffer.byteLength(text);
          sessionPassageBytes += bytes;
          totalPassageTextBytes += bytes;
        }
      };

      let call = await called(agent, "check_mind_yourself", { mindId });
      observe(call);
      let given = call.given;
      while ((given.sentences ?? []).length === 0 && given.task && given.more) {
        call = await called(agent, "check_mind_yourself", { mindId, task: given.task });
        observe(call);
        given = call.given;
      }
      while ((given.sentences ?? []).length > 0 && given.task) {
        const results = (given.sentences ?? []).map((sentence) => {
          const texts = (sentence.passages ?? []).flatMap((ref) =>
            passageTextsOf(
              given,
              given.passages?.find((each) => each.ref === ref),
            ),
          );
          const cited = sentence.cited?.[0];
          const handle =
            cited ??
            texts
              .map((text) => citeOf(text, sentence.text))
              .find((each): each is string => each !== null);
          return {
            n: sentence.n,
            verdict: handle ? "supported" : "not found",
            cites: handle ? [handle] : [],
          };
        });
        call = await called(agent, "report_check", {
          mindId,
          task: given.task,
          results,
        });
        if (call.refused) {
          call = await called(agent, "check_mind_yourself", { mindId });
        }
        observe(call);
        given = call.given;
      }
      if (sessionPassageBytes > maxPassageTextBytesPerSession) {
        maxPassageTextBytesPerSession = sessionPassageBytes;
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: run.adapter },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const docFacts: { name: string; lines: string[] }[] = Array.from(
      { length: options.docCount },
      (_, d) => ({
        name: `Harbour-Report-${String(d + 1).padStart(2, "0")}.md`,
        lines: Array.from(
          { length: 4 },
          (_, k) =>
            `Berth ${d + 1} section ${k + 1} cleared ${200 + d * 17 + k * 3} vessels during quarter ${(k % 4) + 1} under tariff schedule T${d + 1}.`,
        ),
      }),
    );
    const writtenFiles = await Promise.all(
      docFacts.map((doc) =>
        writeSourceFile(sources, doc.name, [`# ${doc.name}`, "", ...doc.lines].join("\n\n")),
      ),
    );
    const addedDocs = await addAndProcess(core, writtenFiles);
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "Port logs." });
    for (const doc of addedDocs) await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });

    const mind = await core.createMind({ title: "Quarterly summary", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    const noteLines: { text: string; docIndex: number; quote: string }[] = Array.from(
      { length: options.sentenceCount },
      (_, i) => {
        const docIndex = i % options.docCount;
        const fact = docFacts[docIndex]?.lines[i % 4] ?? "";
        return { text: fact, docIndex, quote: fact };
      },
    );
    const paragraphs = await Promise.all(
      noteLines.map(async (item) => {
        const doc = addedDocs[item.docIndex];
        if (!doc) throw new Error("Expected added Document");
        const paragraph = note(item.text);
        return {
          ...paragraph,
          content: [...(paragraph.content ?? []), await citationOf(core, doc, item.quote)],
        };
      }),
    );
    writeMind(client, paragraphs);
    await client.settled();

    const ends: { outcome: string }[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length, { timeout: 60_000 }).toBeGreaterThan(0);
    expect(ends[0]?.outcome).toBe("landed");

    await client.settled();
    const marks = claimSpans(readMind(client), null).map((span): [string, string] => [
      span.sentence.text,
      span.check.state,
    ]);
    return {
      totalPassageTextBytes,
      maxPassageTextBytesPerSession,
      heldCount,
      heldLineSeen,
      duplicateFullCopiesInOneSession,
      maxToolResultBytes,
      marks,
    };
  } finally {
    boundOverride.current = null;
  }
}

describe("Check button per-session Passage reuse (#4036)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("never hands a Passage in full twice to one session and scales linearly from 100 to 400 sentences", async () => {
    const small = await runGeneratedButtonCheck({ sentenceCount: 100, docCount: 15 });
    const large = await runGeneratedButtonCheck({ sentenceCount: 400, docCount: 60 });

    expect(small.duplicateFullCopiesInOneSession).toBe(0);
    expect(large.duplicateFullCopiesInOneSession).toBe(0);
    expect(small.heldCount).toBeGreaterThan(0);
    expect(large.heldCount).toBeGreaterThan(0);
    expect(small.heldLineSeen).toBe(true);
    expect(large.heldLineSeen).toBe(true);
    expect(small.marks.every(([, state]) => state === "supported")).toBe(true);
    expect(large.marks.every(([, state]) => state === "supported")).toBe(true);
    expect(small.marks).toHaveLength(100);
    expect(large.marks).toHaveLength(400);
    expect(large.totalPassageTextBytes).toBeLessThanOrEqual(small.totalPassageTextBytes * 4.5);
  }, 120_000);

  it("returns a held Passage in full via read_passages and treats read_passages results as held", async () => {
    const docAFacts = Array.from(
      { length: 6 },
      (_, i) => `North quay berth ${i + 1} handled ${310 + i * 5} tonnes in April.`,
    );
    const docBFacts = Array.from(
      { length: 6 },
      (_, i) => `South quay berth ${i + 1} handled ${410 + i * 5} tonnes in April.`,
    );

    let docAPassageId = "";
    let docBPassageId = "";
    let page2Passages: AgentCheckPassage[] = [];
    let page2How = "";
    let rereadSingleText = "";
    let rereadManyTexts: string[] = [];
    let page3Passages: AgentCheckPassage[] = [];

    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      // Read Document B's Passage via read_passages before Page 2 arrives: it should count as held.
      const readB = await called(agent, "read_passages", {
        passageId: docBPassageId,
        cited: true,
      });
      expect(readB.refused).toBe(false);
      expect(readB.given.passages?.[0]?.text).toContain(docBFacts[0] ?? "");

      const page1 = await called(agent, "check_mind_yourself", { mindId });
      expect(page1.given.passages?.some((p) => p.passageId === docAPassageId && p.text)).toBe(true);

      const page2 = await called(agent, "report_check", {
        mindId,
        task: page1.given.task,
        results: supportedFrom(page1.given),
      });
      page2Passages = (page2.given.passages ?? []) as AgentCheckPassage[];
      page2How = page2.given.how ?? "";

      // Simulate history compaction: ask for the held Passage again via read_passages (single + list).
      const rereadOne = await called(agent, "read_passages", {
        passageId: docAPassageId,
        cited: true,
      });
      rereadSingleText = rereadOne.given.passages?.[0]?.text ?? "";

      const rereadMany = (await agent.callTool({
        name: "read_passages",
        arguments: { passageIds: [docAPassageId, docBPassageId], cited: true },
      })) as {
        structuredContent?: { documents?: { passages: { text: string }[] }[] };
      };
      rereadManyTexts = (rereadMany.structuredContent?.documents ?? []).flatMap((doc) =>
        doc.passages.map((p) => p.text),
      );

      // Finish reporting Page 2 (which hands Page 3, still holding both Passages by name) and Page 3.
      const page3 = await called(agent, "report_check", {
        mindId,
        task: page2.given.task,
        results: supportedFrom(page2.given),
      });
      page3Passages = (page3.given.passages ?? []) as AgentCheckPassage[];
      if ((page3.given.sentences ?? []).length > 0 && page3.given.task) {
        await called(agent, "report_check", {
          mindId,
          task: page3.given.task,
          results: supportedFrom(page3.given),
        });
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: run.adapter },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [docA, docB] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "NorthQuay.md",
        ["# North Quay", "", ...docAFacts].join("\n\n"),
      ),
      await writeSourceFile(
        sources,
        "SouthQuay.md",
        ["# South Quay", "", ...docBFacts].join("\n\n"),
      ),
    ]);
    if (!docA || !docB) throw new Error("Expected both Documents");
    docAPassageId = (await citationOf(core, docA, docAFacts[0] ?? "")).attrs?.passageId ?? "";
    docBPassageId = (await citationOf(core, docB, docBFacts[0] ?? "")).attrs?.passageId ?? "";

    const folder = await core.createLibraryGroup({ name: "Quays", description: "Berths." });
    await core.assignDocumentGroup(docA.id, folder.id);
    await core.assignDocumentGroup(docB.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });

    const mind = await core.createMind({ title: "Quay notes", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    // 14 sentences: Page 1 gets 3 (all docA), Page 2 gets 10 (docA + docB), Page 3 gets 1 (docA).
    const lines = [
      ...docAFacts.slice(0, 3).map((fact) => ({ fact, doc: docA })),
      ...docAFacts.slice(3, 6).map((fact) => ({ fact, doc: docA })),
      ...docBFacts.slice(0, 6).map((fact) => ({ fact, doc: docB })),
      { fact: docAFacts[0] ?? "", doc: docA },
      { fact: docBFacts[0] ?? "", doc: docB },
    ];
    writeMind(
      client,
      await Promise.all(
        lines.map(async ({ fact, doc }) => {
          const p = note(fact);
          return { ...p, content: [...(p.content ?? []), await citationOf(core, doc, fact)] };
        }),
      ),
    );
    await client.settled();

    const ends: { outcome: string }[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(0);

    expect(page2Passages.find((p) => p.passageId === docAPassageId)).toMatchObject({
      held: true,
    });
    expect(page2Passages.find((p) => p.passageId === docAPassageId)?.text).toBeUndefined();
    expect(page2Passages.find((p) => p.passageId === docBPassageId)).toMatchObject({
      held: true,
    });
    expect(page2Passages.find((p) => p.passageId === docBPassageId)?.text).toBeUndefined();
    expect(page2How).toContain(HELD_PASSAGES_LINE);

    expect(rereadSingleText).toContain(docAFacts[0] ?? "");
    expect(rereadSingleText).toMatch(/\[:[^\]]+\]/);
    expect(rereadManyTexts.some((t) => t.includes(docAFacts[0] ?? ""))).toBe(true);
    expect(rereadManyTexts.some((t) => t.includes(docBFacts[0] ?? ""))).toBe(true);

    expect(page3Passages.every((p) => p.held === true && p.text === undefined)).toBe(true);
    await client.settled();
    expect(claimSpans(readMind(client), null).every((s) => s.check.state === "supported")).toBe(
      true,
    );
  });

  it("gives two parallel sessions each Passage in full the first time, and resets on a new connection under the same check grant", async () => {
    const facts = Array.from(
      { length: 30 },
      (_, i) => `Beacon ${i + 1} flashed ${10 + i} times per minute on the outer reef.`,
    );
    const firstPageBySession: { hasText: boolean; hasHeld: boolean }[] = [];
    let secondConnSameGrantHadFullText = false;
    let secondConnSameGrantHadHeld = false;
    let reconnDone: () => void = () => undefined;
    const waitReconn = new Promise<void>((resolve) => {
      reconnDone = resolve;
    });
    let bothDrewFirst: (() => void)[] = [];
    const waitBoth = () =>
      new Promise<void>((resolve) => {
        bothDrewFirst.push(resolve);
        if (bothDrewFirst.length === 2) {
          for (const go of bothDrewFirst) go();
          bothDrewFirst = [];
        }
      });

    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const isFirstRun = request === run.runs[0];
      const page1 = await called(agent, "check_mind_yourself", { mindId });
      const passages1 = page1.given.passages ?? [];
      firstPageBySession.push({
        hasText: passages1.length > 0 && passages1.every((p) => typeof p.text === "string"),
        hasHeld: passages1.some((p) => p.held === true),
      });
      if (firstPageBySession.length <= 2) await waitBoth();
      if (!isFirstRun) await waitReconn;

      // Report Page 1 so session 1 now holds the Passage, then open a brand-new connection using
      // the exact same check grant (simulating a program reconnect/restart under the same grant).
      let call = await called(agent, "report_check", {
        mindId,
        task: page1.given.task,
        results: supportedFrom(page1.given),
      });
      if (isFirstRun) {
        expect(call.given.passages?.some((p) => p.held === true)).toBe(true);
        const reconnected: Agent = await connectLegacyAgent(request.server);
        const reconnPage = await called(reconnected, "check_mind_yourself", { mindId });
        const reconnPassages = reconnPage.given.passages ?? [];
        secondConnSameGrantHadFullText =
          reconnPassages.length > 0 && reconnPassages.every((p) => typeof p.text === "string");
        secondConnSameGrantHadHeld = reconnPassages.some((p) => p.held === true);
        let reconnGiven: Given = reconnPage.given;
        while ((reconnGiven.sentences ?? []).length > 0 && reconnGiven.task) {
          const nextReconn = await called(reconnected, "report_check", {
            mindId,
            task: reconnGiven.task,
            results: supportedFrom(reconnGiven),
          });
          reconnGiven = nextReconn.given;
        }
        reconnDone();
      }
      let given: Given = call.given;
      while ((given.sentences ?? []).length > 0 && given.task) {
        call = await called(agent, "report_check", {
          mindId,
          task: given.task,
          results: supportedFrom(given),
        });
        if (call.refused) call = await called(agent, "check_mind_yourself", { mindId });
        given = call.given;
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: run.adapter },
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Beacons.md", ["# Beacons", "", ...facts].join("\n\n")),
    ]);
    if (!doc) throw new Error("Expected Beacons doc");
    const folder = await core.createLibraryGroup({ name: "Reef", description: "Beacons." });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });

    const mind = await core.createMind({ title: "Beacon log", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      await Promise.all(
        facts.map(async (fact) => {
          const p = note(fact);
          return { ...p, content: [...(p.content ?? []), await citationOf(core, doc, fact)] };
        }),
      ),
    );
    await client.settled();

    const ends: { outcome: string }[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    await core.checkWithOwnAi(mind.id);
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(0);

    expect(firstPageBySession).toHaveLength(2);
    expect(firstPageBySession).toEqual([
      { hasText: true, hasHeld: false },
      { hasText: true, hasHeld: false },
    ]);
    expect(secondConnSameGrantHadFullText).toBe(true);
    expect(secondConnSameGrantHadHeld).toBe(false);
  });

  it("keeps every Check page with held Passages within Antigravity's 10,000-byte bound", async () => {
    const result = await runGeneratedButtonCheck({
      sentenceCount: 25,
      docCount: 4,
      bound: resultBoundFor("antigravity"),
    });
    expect(result.duplicateFullCopiesInOneSession).toBe(0);
    expect(result.heldCount).toBeGreaterThan(0);
    expect(result.heldLineSeen).toBe(true);
    expect(result.maxToolResultBytes).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
    expect(result.marks.every(([, state]) => state === "supported")).toBe(true);
  });

  it("tracks exact windows vs whole Passages with contentHash, and leaves conversation/standalone grants untouched", () => {
    expect(sessionPassagesOf(undefined).isHeld).toBeUndefined();
    expect(
      sessionPassagesOf({
        kind: "conversation",
        tools: [],
        front: { mindId: "m1", selection: null, words: "check", folder: null },
      }).isHeld,
    ).toBeUndefined();

    const session = createSessionPassages();
    const excerpt1: AgentPassage = {
      passageId: "p1",
      documentId: "d1",
      document: "Doc.md",
      location: "p. 1",
      text: "…first excerpt…",
    };
    notePassageMeta(excerpt1, { contentHash: "hash-v1", whole: false });
    const excerpt2: AgentPassage = {
      passageId: "p1",
      documentId: "d1",
      document: "Doc.md",
      location: "p. 1",
      text: "…second excerpt…",
    };
    notePassageMeta(excerpt2, { contentHash: "hash-v1", whole: false });

    session.remember([
      { passageId: "p1", text: excerpt1.text, contentHash: "hash-v1", whole: false },
    ]);
    expect(session.isHeld(excerpt1)).toBe(true);
    expect(session.isHeld(excerpt2)).toBe(false);

    // Whole Passage delivered with hash-v1 covers any sub-window of hash-v1, but not edited hash-v2.
    session.remember([
      { passageId: "p1", text: "whole text v1", contentHash: "hash-v1", whole: true },
    ]);
    expect(session.isHeld(excerpt2)).toBe(true);

    const editedExcerpt: AgentPassage = {
      passageId: "p1",
      documentId: "d1",
      document: "Doc.md",
      location: "p. 1",
      text: "…edited excerpt…",
    };
    notePassageMeta(editedExcerpt, { contentHash: "hash-v2", whole: false });
    expect(session.isHeld(editedExcerpt)).toBe(false);
  });
});
