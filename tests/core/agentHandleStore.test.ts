/**
 * Persistent pairing-scoped sentence Citation handles across restarts, changed-Passage detection,
 * unknown/no-cite report_check semantics, and per-pairing bounds (#4040).
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { CITATION_NODE, type Core, DATABASE_FILE, type NoteTurnEvent } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  createPassageCiteRegistry,
  MAX_ENTRIES_PER_PAIRING,
} from "../../src/core/agents/passageCites";
import { passageCheckSeed, SHORT_CITE_BIGRAMS } from "../../src/core/agents/shortCiteHandles";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import { everySentence } from "../../src/core/answers/checks/sentences";
import { migrate, openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
import { sentenceKey } from "../../src/shared/mindCheck";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  createMemoryKeychain,
  createTempDataFolder,
  queryDatabase,
  startCore,
} from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";

const TIDES = [
  "# Tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon. Their range is the largest of the month.",
  "",
  "Neap tides come at the first and third quarters of the moon. Their range is the smallest of the month.",
].join("\n");

const TIDES_UPDATED = [
  "# Tides",
  "",
  "King tides arrive once each season along the outer estuary. Their surge peaks near midnight.",
  "",
  "Neap tides come at the first and third quarters of the moon. Their range is the smallest of the month.",
].join("\n");

interface SearchOut {
  passages: { passageId: string; documentId: string; text: string }[];
}

interface ReadOut {
  passages: { passageId: string; text: string }[];
}

interface CreatedOut {
  mindId: string;
  found: number;
  citations: {
    cite: string;
    check: string;
    document: string | null;
    changed: boolean;
    text?: string;
  }[];
}

interface CheckTaskOut {
  task: string;
  sentences: { n: number; text: string }[];
}

interface ReportedOut {
  marked: number;
  unconfirmed: number[];
  unreported: number[];
  next: string | null;
  how?: string;
  sentences?: { n: number; text: string }[];
}

interface CheckCitationsOut {
  citations: {
    cite: string;
    check: string;
    document: string | null;
    quote: string | null;
    changed: boolean;
    text?: string;
  }[];
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

function refusal(result: unknown): string {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
}

function handlesIn(text: string): string[] {
  return [...text.matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)].map((m) => m[0]);
}

async function readMarks(core: Core, mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const spans = claimSpans(readMind(client), null);
  client.doc.destroy();
  return spans;
}

async function citationCount(core: Core, mindId: string): Promise<number> {
  const client = await connectToMind(core, mindId);
  await client.settled();
  let count = 0;
  readMind(client).descendants((node) => {
    if (node.type.name === CITATION_NODE) count++;
  });
  client.doc.destroy();
  return count;
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("persistent sentence Citation handles (#4040)", () => {
  // protects=a handle minted by search/read_passages works in later requests, survives an app restart on the same data folder, keeps working after a same-text re-read, attaches on propose_changes after restart, and reports changed text by Document name (including in-place CJK wrap joins) instead of unknown (#4040); fails_when=restarted core rejects earlier handles, marks sentences Not checked with untrue no-evidence, or fails to name the changed Document
  it("keeps handles working across requests, restarts, and same-text re-reads, and names the Document when text changes", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();

    const openCore = async () =>
      startCore(dataDir, {
        keychain,
        agents: await agentsAdapter(dataDir),
      });

    const core1 = await openCore();
    const coast = await core1.createLibraryGroup({ name: "Coast", description: "The sea." });
    const filePath = await writeSourceFile(sources, "Tides.md", TIDES);
    const [doc] = await addAndProcess(core1, [filePath]);
    if (!doc) throw new Error("Tides wasn't added.");
    await core1.assignDocumentGroup(doc.id, coast.id);
    await core1.setAgentsEnabled(true);
    const { pairing, launch } = await core1.connectAgent({
      name: "Claude Code",
      folderIds: [coast.id],
      propose: true,
    });

    const agent1 = await connectLegacyAgent(launch);
    const found = structured<SearchOut>(
      await agent1.callTool({ name: "search", arguments: { query: "spring tides", cited: true } }),
    );
    const passage = found.passages[0];
    if (!passage) throw new Error("Expected search passage.");
    const searchHandles = handlesIn(passage.text);
    const springHandle = searchHandles[0] ?? "";
    const rangeHandle = searchHandles[1] ?? "";
    expect(springHandle).toMatch(/^\[:\d+\.1[a-z]{2}\]$/);
    expect(rangeHandle).toMatch(/^\[:\d+\.2[a-z]{2}\]$/);

    const read1 = structured<ReadOut>(
      await agent1.callTool({
        name: "read_passages",
        arguments: { documentId: doc.id, cited: true },
      }),
    );
    expect(handlesIn(read1.passages[0]?.text ?? "")[0]).toBe(springHandle);

    const created = structured<CreatedOut>(
      await agent1.callTool({
        name: "create_mind",
        arguments: {
          title: "Coast brief",
          folderId: coast.id,
          markdown: [
            `Spring tides occur twice every month ${springHandle}.`,
            `Their tidal range is the widest in the lunar cycle ${rangeHandle}.`,
          ].join("\n\n"),
        },
      }),
    );
    expect(created.found).toBe(2);
    await agent1.close();
    await core1.close();

    const core2 = await openCore();
    const agent2 = await connectLegacyAgent(launch);

    const checkTask = structured<CheckTaskOut>(
      await agent2.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: created.mindId },
      }),
    );
    expect(checkTask.sentences).toHaveLength(2);

    const reported = structured<ReportedOut>(
      await agent2.callTool({
        name: "report_check",
        arguments: {
          mindId: created.mindId,
          task: checkTask.task,
          results: [
            { n: 1, verdict: "supported", cites: [springHandle] },
            { n: 2, verdict: "supported", cites: [rangeHandle] },
          ],
        },
      }),
    );
    expect(reported).toMatchObject({ marked: 2, unconfirmed: [], unreported: [] });
    const landedMarks = await readMarks(core2, created.mindId);
    expect(landedMarks.map((each) => each.check.state)).toEqual(["supported", "supported"]);

    const readMindOut = structured<{ version: string; text: string }>(
      await agent2.callTool({
        name: "read_mind",
        arguments: { mindId: created.mindId, named: true },
      }),
    );
    const proposed = structured<{ waiting: number; found?: number; citations?: unknown[] }>(
      await agent2.callTool({
        name: "propose_changes",
        arguments: {
          mindId: created.mindId,
          version: readMindOut.version,
          changes: [{ paragraph: "¶2+", text: `Spring tides peak at new moon ${springHandle}.` }],
        },
      }),
    );
    expect(proposed.waiting).toBe(0);
    expect(await citationCount(core2, created.mindId)).toBe(3);

    const checked = structured<CheckCitationsOut>(
      await agent2.callTool({
        name: "check_citations",
        arguments: { text: `Spring tides ${springHandle}.` },
      }),
    );
    expect(checked.citations[0]).toMatchObject({
      cite: springHandle,
      check: "found",
      document: "Tides",
      changed: false,
    });
    const shownOut = structured<{ shown: true; document: string }>(
      await agent2.callTool({ name: "show_citation", arguments: { cite: springHandle } }),
    );
    expect(shownOut).toMatchObject({ shown: true, document: "Tides" });

    await agent2.close();
    await core2.close();
    {
      // Force a full same-text re-read by dropping processing_version and replacing the passage id.
      const rawDb = openDatabase(join(dataDir, DATABASE_FILE));
      rawDb.run("UPDATE documents SET processing_version = 1 WHERE id = ?", [doc.id]);
      rawDb.close();
    }
    const core3 = await openCore();
    await core3.reconcileDocuments();
    await waitForDocuments(core3, (docs) => {
      expect(docs.find((each) => each.id === doc.id)?.status).toBe("ready");
    });
    const livePassageAfterReread = queryDatabase<{ id: string }>(
      dataDir,
      "SELECT id FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position ASC",
      [doc.id],
    )[0]?.id;
    const agent3 = await connectLegacyAgent(launch);
    const checkedSame = structured<CheckCitationsOut>(
      await agent3.callTool({
        name: "check_citations",
        arguments: { text: `Spring tides ${springHandle}.` },
      }),
    );
    expect(checkedSame.citations[0]).toMatchObject({
      cite: springHandle,
      check: "found",
      document: "Tides",
      changed: false,
    });

    // Simulate an in-place Passage text rewrite (joinStoredPassages keeps passage id and content_hash).
    await agent3.close();
    await core3.close();
    {
      const rawDb = openDatabase(join(dataDir, DATABASE_FILE));
      rawDb.run("UPDATE passages SET text = ? WHERE id = ?", [
        "Completely different text in place. Second replaced sentence.",
        livePassageAfterReread ?? passage.passageId,
      ]);
      rawDb.close();
    }
    const core4 = await openCore();
    const agent4 = await connectLegacyAgent(launch);
    const checkedInPlace = structured<CheckCitationsOut>(
      await agent4.callTool({
        name: "check_citations",
        arguments: { text: `Spring tides ${springHandle}.` },
      }),
    );
    expect(checkedInPlace.citations[0]).toMatchObject({
      cite: springHandle,
      check: "not-found",
      document: "Tides",
      changed: true,
    });
    expect(checkedInPlace.citations[0]?.text).toContain("Tides");

    await writeFile(filePath, TIDES_UPDATED, "utf8");
    await core4.reconcileDocuments();
    await waitForDocuments(core4, (docs) => {
      const updated = docs.find((each) => each.id === doc.id);
      expect(updated?.status).toBe("ready");
      expect(updated?.contentHash).not.toBe(doc.contentHash);
    });

    const changedMind = structured<CreatedOut>(
      await agent4.callTool({
        name: "create_mind",
        arguments: {
          title: "Changed check",
          folderId: coast.id,
          markdown: "Spring tides happen twice every month.",
        },
      }),
    );
    const changedTask = structured<CheckTaskOut>(
      await agent4.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: changedMind.mindId },
      }),
    );
    const changedReport = structured<ReportedOut>(
      await agent4.callTool({
        name: "report_check",
        arguments: {
          mindId: changedMind.mindId,
          task: changedTask.task,
          results: [{ n: 1, verdict: "supported", cites: [springHandle] }],
        },
      }),
    );
    expect(changedReport).toMatchObject({ marked: 0, unconfirmed: [], unreported: [1] });
    // The page its result hands on gives the sentence again, and says why by its number there.
    expect(changedReport.how).toContain("“Tides”");
    expect(changedReport.how).toContain("changed");
    expect(changedReport.how).toContain("cited: true");
    expect(await readMarks(core4, changedMind.mindId)).toHaveLength(0);

    const showErr = refusal(
      await agent4.callTool({ name: "show_citation", arguments: { cite: springHandle } }),
    );
    expect(showErr).toContain("“Tides”");
    expect(showErr).toContain("changed");

    await agent4.close();
    const liveBefore = queryDatabase<{ c: number }>(
      dataDir,
      "SELECT COUNT(*) AS c FROM agent_passage_handles WHERE pairing_id = ? AND deleted_at IS NULL",
      [pairing.id],
    )[0]?.c;
    expect(liveBefore).toBeGreaterThan(0);
    await core4.disconnectAgent(pairing.id);
    const liveAfter = queryDatabase<{ c: number }>(
      dataDir,
      "SELECT COUNT(*) AS c FROM agent_passage_handles WHERE pairing_id = ? AND deleted_at IS NULL",
      [pairing.id],
    )[0]?.c;
    expect(liveAfter).toBe(0);
    await core4.close();
  });

  // protects=evicted handles past the per-pairing bound stop resolving after restart and are never reused for another Passage even if the same run prefix is picked (#4040); fails_when=evicted handles stay live or alias a newer Passage
  it("enforces the per-pairing LRU bound across restarts and never aliases evicted handles", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    migrate(db);
    let tick = 1_000;
    let idSeq = 1;
    const now = () => new Date(tick++).toISOString();
    const newId = () => `00000000-0000-4000-8000-${String(idSeq++).padStart(12, "0")}`;
    const liveText = new Map<string, { contentHash: string; text: string }>();

    const first = createPassageCiteRegistry({
      maxPerPairing: 4,
      runPrefix: "aa",
      storage: { db, now, newId },
    });
    const handles: string[] = [];
    for (let i = 1; i <= 7; i++) {
      const pid = `p-${i}`;
      const text = `Sentence ${i} in document ${i}.`;
      liveText.set(pid, { contentHash: `h-${i}`, text });
      const entry = first.indexPassage("pair-1", pid, `h-${i}`, text, {
        documentId: `d-${i}`,
        position: 0,
      });
      handles.push(entry.handle);
    }
    first.flush();

    // Restart with the exact same runPrefix to force the worst-case collision path.
    const second = createPassageCiteRegistry({
      maxPerPairing: 4,
      runPrefix: "aa",
      storage: { db, now, newId },
    });
    const lookup = (pid: string) => liveText.get(pid) ?? null;
    for (let i = 0; i < 3; i++) {
      expect(second.resolve("pair-1", handles[i] ?? "", 1, lookup)).toEqual({ status: "unknown" });
    }
    for (let i = 3; i < 7; i++) {
      const resolved = second.resolve("pair-1", handles[i] ?? "", 1, lookup);
      expect(resolved.status).toBe("ok");
      if (resolved.status === "ok") expect(resolved.passageId).toBe(`p-${i + 1}`);
    }

    const seen = new Set(handles);
    for (let i = 8; i <= 40; i++) {
      const pid = `p-${i}`;
      const text = `Fresh sentence ${i}.`;
      liveText.set(pid, { contentHash: `h-${i}`, text });
      const entry = second.indexPassage("pair-1", pid, `h-${i}`, text, {
        documentId: `d-${i}`,
        position: 0,
      });
      expect(seen.has(entry.handle)).toBe(false);
      seen.add(entry.handle);
    }
    second.flush();

    // Soft-deleted tombstones stay bounded per pairing across repeated eviction cycles.
    const bounded = createPassageCiteRegistry({
      maxPerPairing: 100,
      runPrefix: "bb",
      storage: { db, now, newId },
    });
    let seq = 0;
    for (let cycle = 0; cycle < 5; cycle++) {
      for (let i = 0; i < 150; i++) {
        seq++;
        bounded.indexPassage("pair-tomb", `tp-${seq}`, `th-${seq}`, `Cycle sentence ${seq}.`, {
          documentId: `td-${seq}`,
          position: 0,
        });
      }
      bounded.flush();
    }
    const counts = db.get<{ live: number; tombstones: number; total: number }>(
      `SELECT
         SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS live,
         SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS tombstones,
         COUNT(*) AS total
       FROM agent_passage_handles
       WHERE pairing_id = ?`,
      ["pair-tomb"],
    );
    expect(counts?.live).toBe(100);
    expect(counts?.tombstones).toBeLessThanOrEqual(100);
    expect(counts?.total).toBeLessThanOrEqual(200);
    db.close();
  });

  // protects=handles from one pairing are never taken by another, mixed known/unknown cites land the known ones while unknown-only results stay unmarked with search/read_passages guidance, no-cite verdicts mark Not checked with no-quote, and quote-not-found keeps no-evidence in both EN and ZH (#4040); fails_when=cross-pairing handles resolve, unknown cites get marked no-evidence, or no-cite shows the untrue quote-not-in-Document wording
  it("isolates pairings and distinguishes unknown cites, no-cite verdicts, and not-found quotes in EN and ZH", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const core = startCore(dataDir, {
      keychain,
      agents: await agentsAdapter(dataDir),
    });
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    const filePath = await writeSourceFile(sources, "Tides.md", TIDES);
    const [doc] = await addAndProcess(core, [filePath]);
    if (!doc) throw new Error("Tides wasn't added.");
    await core.assignDocumentGroup(doc.id, coast.id);
    await core.setAgentsEnabled(true);

    const connA = await core.connectAgent({
      name: "Agent A",
      folderIds: [coast.id],
      propose: true,
    });
    const connB = await core.connectAgent({
      name: "Agent B",
      folderIds: [coast.id],
      propose: true,
    });
    const agentA = await connectLegacyAgent(connA.launch);
    const agentB = await connectLegacyAgent(connB.launch);

    const foundA = structured<SearchOut>(
      await agentA.callTool({ name: "search", arguments: { query: "spring tides", cited: true } }),
    );
    const handleA = handlesIn(foundA.passages[0]?.text ?? "")[0] ?? "";
    expect(handleA).toMatch(/^\[:\d+\.1[a-z]{2}\]$/);

    const foundB = structured<SearchOut>(
      await agentB.callTool({ name: "search", arguments: { query: "spring tides", cited: true } }),
    );
    const passageB = foundB.passages[0];
    if (!passageB) throw new Error("Expected passage for Agent B.");
    const handleB = handlesIn(passageB.text)[0] ?? "";
    // Known 1-in-422 cross-pairing collision at the same Passage number is tested deterministically
    // below; when random UUIDs happen to match here, flip the check bigram for the unknown-cite slot.
    const unknownHandle =
      handleA !== handleB
        ? handleA
        : `[:1.1${SHORT_CITE_BIGRAMS.find((b) => b !== handleA.slice(-3, -1)) ?? "aa"}]`;
    const mintedB = structured<{ citations: { cite: string | null }[] }>(
      await agentB.callTool({
        name: "cite",
        arguments: {
          citations: [
            { passageId: passageB.passageId, quote: "Spring tides happen twice a month" },
          ],
        },
      }),
    );
    const tokenB = mintedB.citations[0]?.cite ?? "";
    expect(tokenB).toMatch(/^\[cite:[a-z2-9]{8}\]$/);

    const harborPath = await writeSourceFile(
      sources,
      "Harbour.md",
      "# Harbour\n\nNorth pier holds 14 boats every summer.\n",
    );
    const [harbor] = await addAndProcess(core, [harborPath]);
    if (!harbor) throw new Error("Harbour wasn't added.");
    await core.assignDocumentGroup(harbor.id, coast.id);
    const foundHarbor = structured<SearchOut>(
      await agentB.callTool({ name: "search", arguments: { query: "North pier", cited: true } }),
    );
    const validHandleB = handlesIn(foundHarbor.passages[0]?.text ?? "")[0] ?? "";

    const workingPath = await writeSourceFile(
      sources,
      "Working.md",
      "# Working notes\n\nDry dock opens in April.\n",
    );
    const [working] = await addAndProcess(core, [workingPath]);
    if (!working) throw new Error("Working wasn't added.");
    await core.assignDocumentGroup(working.id, coast.id);
    const foundWorking = structured<SearchOut>(
      await agentB.callTool({ name: "search", arguments: { query: "Dry dock", cited: true } }),
    );
    const mintedWorking = structured<{ citations: { cite: string | null }[] }>(
      await agentB.callTool({
        name: "cite",
        arguments: {
          citations: [
            {
              passageId: foundWorking.passages[0]?.passageId ?? "",
              quote: "Dry dock opens in April.",
            },
          ],
        },
      }),
    );
    const tokenNotCited = mintedWorking.citations[0]?.cite ?? "";
    expect(tokenNotCited).toMatch(/^\[cite:[a-z2-9]{8}\]$/);
    await core.setNotCited(working.id, true);

    await writeFile(filePath, TIDES_UPDATED, "utf8");
    await core.reconcileDocuments();
    await waitForDocuments(core, (docs) => {
      const updated = docs.find((each) => each.id === doc.id);
      expect(updated?.status).toBe("ready");
      expect(updated?.contentHash).not.toBe(doc.contentHash);
    });

    const noteMade = structured<CreatedOut>(
      await agentB.callTool({
        name: "create_mind",
        arguments: {
          title: "Mixed verdicts",
          folderId: coast.id,
          markdown: [
            "North pier holds 14 boats in summer.",
            "Summer capacity at north pier is 14 vessels.",
            "Agent A's handle must never work for Agent B.",
            "A verdict with no cite at all still marks Not checked truthfully.",
            "Dry dock opens in April.",
            "Spring tides happen twice a month.",
          ].join("\n\n"),
        },
      }),
    );

    const checkTask = structured<CheckTaskOut>(
      await agentB.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: noteMade.mindId },
      }),
    );
    expect(checkTask.sentences).toHaveLength(6);

    const reported = structured<ReportedOut>(
      await agentB.callTool({
        name: "report_check",
        arguments: {
          mindId: noteMade.mindId,
          task: checkTask.task,
          results: [
            { n: 1, verdict: "supported", cites: [validHandleB] },
            { n: 2, verdict: "supported", cites: [validHandleB, "[cite:zz9999.1]"] },
            { n: 3, verdict: "supported", cites: [unknownHandle] },
            { n: 4, verdict: "supported", cites: [] },
            { n: 5, verdict: "supported", cites: [tokenNotCited] },
            { n: 6, verdict: "supported", cites: [tokenB] },
          ],
        },
      }),
    );
    expect(reported).toMatchObject({
      marked: 4,
      unconfirmed: [4, 5],
      unreported: [3, 6],
    });
    const handedA = reported.sentences?.find(
      (each) => each.text === "Agent A's handle must never work for Agent B.",
    );
    expect(reported.how).toContain(
      translate("en", "agents.check.unknownCites.one", { sentences: String(handedA?.n) }),
    );
    expect(reported.how).toContain("Tides");
    expect(reported.next).not.toContain("wasn’t marked");

    const landed = await readMarks(core, noteMade.mindId);
    expect(landed.map((each) => [each.check.state, each.check.reason])).toEqual([
      ["supported", null],
      ["supported", null],
      ["not-checked", "no-quote"],
      ["not-checked", "no-evidence"],
    ]);

    // When the turn stops with sentences left open on unknown/changed cites, the User sees no
    // stuck "checking" mark: they stay unmarked, listed in unchecked, wholeCheck is false,
    // and the Check button/card stay ready to check the remaining sentences.
    const view = await noteCheckView(core, noteMade.mindId, "en");
    try {
      expect(view.marks.some((each) => each.check.state === "checking")).toBe(false);
      expect(view.marks.some((each) => each.check.text.includes("Agent A's handle"))).toBe(false);
      expect(view.run?.unchecked).toContain(
        sentenceKey("Agent A's handle must never work for Agent B."),
      );
      expect(view.health.unchecked).toHaveLength(2);
      expect(view.wholeCheck).toBe(false);
      expect(view.card).not.toBe("checking");
      expect(view.button?.kind).toBe("check");
    } finally {
      view.client.doc.destroy();
    }

    const nextTask = structured<CheckTaskOut>(
      await agentB.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: noteMade.mindId },
      }),
    );
    expect(nextTask.sentences.map((each) => each.text)).toContain(
      "Agent A's handle must never work for Agent B.",
    );

    await core.updateSettings({ user: { language: "zh-CN" } });
    const zhReport = structured<ReportedOut>(
      await agentB.callTool({
        name: "report_check",
        arguments: {
          mindId: noteMade.mindId,
          task: nextTask.task,
          results: [
            { n: 1, verdict: "supported", cites: [unknownHandle] },
            { n: 2, verdict: "supported", cites: [handleB] },
          ],
        },
      }),
    );
    expect(zhReport.how).toContain("所给引用不在记录中");
    expect(zhReport.how).toContain("search 或 read_passages");
    expect(zhReport.how).toContain("“Tides”");
    expect(zhReport.how).toContain("cited: true");
    expect(translate("en", "claim.reason.no-quote")).toBe(
      "Verdict hidden: the model gave no quote.",
    );
    expect(translate("zh-CN", "claim.reason.no-quote")).toBe("不显示结论：模型没有给出引文。");

    await agentA.close();
    await agentB.close();
    await core.close();
  });

  // protects=when a short handle from pairing A matches pairing B's own Passage at the same number (known 1-in-422 cross-pairing collision), it resolves strictly to B's own in-scope Passage and never to anything B may not read (#4065); fails_when=B resolves A's handle to A's out-of-scope or walled Passage
  it("resolves a colliding cross-pairing short handle strictly to B's own Passage and never to anything B may not read (#4065)", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const openCore = async () =>
      startCore(dataDir, {
        keychain,
        agents: await agentsAdapter(dataDir),
      });

    const core1 = await openCore();
    const vault = await core1.createLibraryGroup({ name: "Private Vault", description: "" });
    await core1.updateLibraryGroup(vault.id, {
      name: vault.name,
      description: vault.description,
      keepInside: true,
    });
    const coast = await core1.createLibraryGroup({ name: "Public Coast", description: "" });
    const vaultPath = await writeSourceFile(
      sources,
      "Vault.md",
      "Vault reserve is 914200 dollars.",
    );
    const coastPath = await writeSourceFile(sources, "Coast.md", "Coast reserve is 1800 dollars.");
    const [vaultDoc, coastDoc] = await addAndProcess(core1, [vaultPath, coastPath]);
    if (!vaultDoc || !coastDoc) throw new Error("Expected both Vault and Coast Documents.");
    await core1.assignDocumentGroup(vaultDoc.id, vault.id);
    await core1.assignDocumentGroup(coastDoc.id, coast.id);
    await core1.setAgentsEnabled(true);
    await core1.close();

    // Find a pairing id `pair-N` whose check seed on Coast's Passage #1 matches `pair-a`'s seed
    // on Vault's Passage #1 (the exact 1-in-422 cross-pairing collision).
    const pairAId = "pair-a";
    let pairBId = "";
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const vaultRow = db.get<{ id: string }>(
        "SELECT id FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position ASC LIMIT 1",
        [vaultDoc.id],
      );
      const coastRow = db.get<{ id: string }>(
        "SELECT id FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position ASC LIMIT 1",
        [coastDoc.id],
      );
      if (!vaultRow || !coastRow) throw new Error("Expected indexed passages for Vault and Coast.");
      const seedA = passageCheckSeed(pairAId, vaultRow.id, vaultDoc.contentHash);
      for (let k = 1; k < 5000; k++) {
        const candidate = `pair-${k}`;
        if (passageCheckSeed(candidate, coastRow.id, coastDoc.contentHash) === seedA) {
          pairBId = candidate;
          break;
        }
      }
      expect(pairBId).not.toBe("");
      const ts = "2026-04-15T10:00:00.000Z";
      db.run(
        `INSERT INTO agent_pairings (id, name, folder_ids, client, propose, share_tag_names, created_at, updated_at)
         VALUES (?, ?, ?, NULL, 1, 1, ?, ?), (?, ?, ?, NULL, 1, 1, ?, ?)`,
        [
          pairAId,
          "Agent A",
          JSON.stringify([vault.id]),
          ts,
          ts,
          pairBId,
          "Agent B",
          JSON.stringify([coast.id]),
          ts,
          ts,
        ],
      );
    } finally {
      db.close();
    }
    await keychain.set(`agent-pairing:${pairAId}`, "im_test_token_pair_a_0000000000000001");
    await keychain.set(`agent-pairing:${pairBId}`, "im_test_token_pair_b_0000000000000002");

    const core2 = await openCore();
    await core2.allowDataFlow("agents", `agent:${pairAId}`);
    await core2.allowDataFlow("agents", `agent:${pairBId}`);
    const agentA = await connectLegacyAgent(await core2.getAgentLaunch(pairAId));
    const agentB = await connectLegacyAgent(await core2.getAgentLaunch(pairBId));
    try {
      // Agent A indexes Vault (walled, outside Agent B's scope) as its Passage 1.
      const foundA = structured<SearchOut>(
        await agentA.callTool({ name: "search", arguments: { query: "914200", cited: true } }),
      );
      const handleA = handlesIn(foundA.passages[0]?.text ?? "")[0] ?? "";
      expect(handleA).toMatch(/^\[:1\.1[a-z]{2}\]$/);

      // Before Agent B indexes its own Passage 1, Agent A's handle is unknown to Agent B.
      const beforeB = structured<{ citations: { cite: string; check: string }[] }>(
        await agentB.callTool({
          name: "check_citations",
          arguments: { text: `Claim ${handleA}.` },
        }),
      );
      expect(beforeB.citations[0]?.check).not.toBe("found");

      // Agent B indexes Coast (its own in-scope Document) as its Passage 1: exact same handle string.
      const foundB = structured<SearchOut>(
        await agentB.callTool({ name: "search", arguments: { query: "1800", cited: true } }),
      );
      const handleB = handlesIn(foundB.passages[0]?.text ?? "")[0] ?? "";
      expect(handleB).toBe(handleA);

      // Using Agent A's colliding handle under Agent B resolves strictly to B's own Coast Passage,
      // and never discloses or cites Vault.
      const checkedB = structured<{
        citations: { cite: string; check: string; document?: string }[];
      }>(
        await agentB.callTool({
          name: "check_citations",
          arguments: { text: `Reserve check ${handleA}.` },
        }),
      );
      expect(checkedB.citations[0]).toMatchObject({ cite: handleA, check: "found" });
      expect(JSON.stringify(checkedB)).not.toContain("Vault");
      expect(JSON.stringify(checkedB)).not.toContain("914200");

      const shownB = structured<{ shown: boolean; document?: string }>(
        await agentB.callTool({ name: "show_citation", arguments: { cite: handleA } }),
      );
      expect(shownB).toMatchObject({ shown: true, document: "Coast" });
      expect(JSON.stringify(shownB)).not.toContain("Vault");

      const createdB = structured<CreatedOut>(
        await agentB.callTool({
          name: "create_mind",
          arguments: {
            title: "Colliding Handle Check",
            folderId: coast.id,
            markdown: `Reserve figure ${handleA}.`,
          },
        }),
      );
      const clientB = await connectToMind(core2, createdB.mindId);
      const citationsB: { documentId?: string; quote?: string }[] = [];
      try {
        await clientB.settled();
        readMind(clientB).descendants((node) => {
          if (node.type.name === CITATION_NODE) {
            citationsB.push({
              documentId:
                typeof node.attrs.documentId === "string" ? node.attrs.documentId : undefined,
              quote: typeof node.attrs.quote === "string" ? node.attrs.quote : undefined,
            });
          }
        });
      } finally {
        clientB.doc.destroy();
      }
      expect(citationsB).toHaveLength(1);
      expect(citationsB[0]?.documentId).toBe(coastDoc.id);
      expect(citationsB[0]?.quote).toBe("Coast reserve is 1800 dollars.");
      expect(JSON.stringify(citationsB)).not.toContain("Vault");
      expect(JSON.stringify(citationsB)).not.toContain("914200");
    } finally {
      await agentA.close();
      await agentB.close();
      await core2.close();
    }
  });

  // protects=when sentence splitting changes across restarts on identical Passage text, an old handle.2 returns changed instead of silently pointing at a shifted sentence (#4040); fails_when=report_check marks the sentence supported on the wrong shifted sentence
  it("reports changed when sentence-cut spans shift across a restart on identical Passage text", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const threeLine =
      "Alpha ships hold 10 tons. Beta ships hold 20 tons. Gamma ships hold 30 tons.";
    const openCore = async () =>
      startCore(dataDir, {
        keychain,
        agents: await agentsAdapter(dataDir),
      });

    const core1 = await openCore();
    const coast = await core1.createLibraryGroup({ name: "Coast", description: "The sea." });
    const [doc] = await addAndProcess(core1, [
      await writeSourceFile(sources, "Ships.md", `# Ships\n\n${threeLine}\n`),
    ]);
    if (!doc) throw new Error("Ships wasn't added.");
    await core1.assignDocumentGroup(doc.id, coast.id);
    await core1.setAgentsEnabled(true);
    const { launch } = await core1.connectAgent({
      name: "Claude Code",
      folderIds: [coast.id],
      propose: true,
    });
    const agent1 = await connectLegacyAgent(launch);
    const found = structured<SearchOut>(
      await agent1.callTool({ name: "search", arguments: { query: "Alpha ships", cited: true } }),
    );
    const handles = handlesIn(found.passages[0]?.text ?? "");
    expect(handles).toHaveLength(4);
    const betaHandle = handles[2] ?? "";
    expect(betaHandle).toMatch(/^\[:\d+\.3[a-z]{2}\]$/);
    const made = structured<CreatedOut>(
      await agent1.callTool({
        name: "create_mind",
        arguments: {
          title: "Beta ships",
          folderId: coast.id,
          markdown: "Beta ships hold 20 tons.",
        },
      }),
    );
    await agent1.close();
    await core1.close();

    const originalSegment = Intl.Segmenter.prototype.segment;
    const spy = vi.spyOn(Intl.Segmenter.prototype, "segment").mockImplementation(function (
      this: Intl.Segmenter,
      input: string,
    ) {
      if (input === threeLine) {
        const joined = "Alpha ships hold 10 tons. Beta ships hold 20 tons. ";
        const tail = "Gamma ships hold 30 tons.";
        const segments: Intl.SegmentData[] = [
          { segment: joined, index: 0, input },
          { segment: tail, index: joined.length, input },
        ];
        return {
          containing: () => undefined,
          [Symbol.iterator]: () => segments[Symbol.iterator](),
        } as unknown as Intl.Segments;
      }
      return originalSegment.call(this, input);
    });

    const core2 = await openCore();
    const agent2 = await connectLegacyAgent(launch);
    try {
      const task = structured<CheckTaskOut>(
        await agent2.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: made.mindId },
        }),
      );
      const reported = structured<ReportedOut>(
        await agent2.callTool({
          name: "report_check",
          arguments: {
            mindId: made.mindId,
            task: task.task,
            results: [{ n: 1, verdict: "supported", cites: [betaHandle] }],
          },
        }),
      );
      expect(reported).toMatchObject({ marked: 0, unconfirmed: [], unreported: [1] });
      expect(reported.how).toContain("“Ships”");
      expect(reported.how).toContain("changed");
      expect(await readMarks(core2, made.mindId)).toHaveLength(0);
    } finally {
      spy.mockRestore();
      await agent2.close();
      await core2.close();
    }
  });

  // protects=a run_analysis verdict whose backing handle was evicted stays open in unknownCites instead of marking number-not-worked-out (#4040); fails_when=report_check marks the sentence Not checked with "no quote found gives this number"
  it("leaves a run_analysis sentence open in unknownCites when its backing cite was evicted", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const runtime = createFakeAnalysisRuntime({
      answer: () => ({
        end: { kind: "done" },
        output: {
          literals: [{ value: 42, line: 1, text: "42" }],
          results: [{ kind: "figure", name: "doubled", label: "Doubled", unit: null, value: 84 }],
        },
      }),
    });
    const core = startCore(dataDir, {
      keychain,
      agents: await agentsAdapter(dataDir),
      analysisRuntime: runtime,
    });
    try {
      const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
      const [doc, csv] = await addAndProcess(core, [
        await writeSourceFile(sources, "Quay.md", "# Quay\n\nThe quay holds 42 boats.\n"),
        await writeSourceFile(sources, "Boats.csv", "quay,boats\nnorth,10\n"),
      ]);
      if (!doc || !csv) throw new Error("Documents weren't added.");
      await core.assignDocumentGroup(doc.id, coast.id);
      await core.assignDocumentGroup(csv.id, coast.id);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [coast.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const made = structured<CreatedOut>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Double quay",
              folderId: coast.id,
              markdown: "Two quays hold 84 boats.",
            },
          }),
        );
        const task = structured<CheckTaskOut>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: made.mindId } }),
        );
        const analysis = structured<{ id: string | null }>(
          await agent.callTool({
            name: "run_analysis",
            arguments: {
              title: "Double",
              inputs: [{ name: "boats", documentId: csv.id }],
              code: 'n = len(inputs["boats"])\nresult("doubled", 42 * 2)',
            },
          }),
        );
        expect(analysis.id).not.toBeNull();
        const reported = structured<ReportedOut>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: made.mindId,
              task: task.task,
              results: [
                {
                  n: 1,
                  verdict: "supported",
                  run: analysis.id,
                  cites: ["[cite:zz9999.1]"],
                },
              ],
            },
          }),
        );
        expect(reported).toMatchObject({ marked: 0, unconfirmed: [], unreported: [1] });
        expect(reported.how).toContain("Sentence 1");
        expect(reported.how).toContain("search or read_passages with cited: true");
        expect(reported.how).not.toContain("no quote cited with this sentence gives it");
        expect(reported.next).not.toContain("no quote cited with this sentence gives it");
        expect(await readMarks(core, made.mindId)).toHaveLength(0);

        // Once the agent fetches a fresh handle for the quote holding 42, the same run lands Supported.
        const fresh = structured<ReadOut>(
          await agent.callTool({
            name: "read_passages",
            arguments: { documentId: doc.id, cited: true },
          }),
        );
        const quayText = fresh.passages.find((each) => each.text.includes("42 boats"))?.text ?? "";
        const freshHandle = /(\[:\d+\.\d+[a-z]{2}\])[^\n]*42 boats/.exec(quayText)?.[1] ?? "";
        expect(freshHandle).toMatch(/^\[:\d+\.\d+[a-z]{2}\]$/);
        const recovered = structured<ReportedOut>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: made.mindId,
              task: task.task,
              results: [{ n: 1, verdict: "supported", run: analysis.id, cites: [freshHandle] }],
            },
          }),
        );
        const marks = await readMarks(core, made.mindId);
        expect(marks.map((each) => [each.check.state, each.check.reason])).toEqual([
          ["supported", null],
        ]);
        expect(recovered).toMatchObject({ marked: 1, unconfirmed: [], unreported: [] });
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=reading past MAX_ENTRIES_PER_PAIRING through MCP read_passages evicts the oldest handles and tells the AI which tool gives new ones (#4040); fails_when=oldest handles stay live past the bound or report_check omits the recovery call
  it("evicts handles past the per-pairing bound through MCP read_passages and tells the AI how to fetch new ones", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const core = startCore(dataDir, {
      keychain,
      agents: await agentsAdapter(dataDir),
    });
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    const [harbor, ledger, beacon] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harbour.md", "# Harbour\n\nNorth pier holds 14 boats.\n"),
      await writeSourceFile(sources, "Ledger.md", "# Ledger\n\nEntry 0 stands.\n"),
      await writeSourceFile(
        sources,
        "Beacon.md",
        "# Beacon\n\nSouth light flashes every 8 seconds.\n",
      ),
    ]);
    if (!harbor || !ledger || !beacon) throw new Error("Documents weren't added.");
    await core.assignDocumentGroup(harbor.id, coast.id);
    await core.assignDocumentGroup(ledger.id, coast.id);
    await core.assignDocumentGroup(beacon.id, coast.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [coast.id],
      propose: true,
    });
    await core.close();

    // Seed MAX_ENTRIES_PER_PAIRING + 5 Passages on Ledger so MCP read_passages
    // naturally crosses the real per-pairing bound in a handful of paged reads.
    const totalPassages = MAX_ENTRIES_PER_PAIRING + 5;
    {
      const rawDb = openDatabase(join(dataDir, DATABASE_FILE));
      const now = "2026-04-15T10:00:00.000Z";
      rawDb.transaction(() => {
        rawDb.run("DELETE FROM passages WHERE document_id = ?", [ledger.id]);
        for (let i = 0; i < totalPassages; i++) {
          const text = `Row ${i} is ${i + 10}.`;
          rawDb.run(
            `INSERT INTO passages (
               id, document_id, position, window_from, window_to, text, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [`ledger-p-${i}`, ledger.id, BigInt(i), BigInt(0), BigInt(text.length), text, now, now],
          );
        }
      });
      rawDb.close();
    }

    const core2 = startCore(dataDir, {
      keychain,
      agents: await agentsAdapter(dataDir),
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const earlyFound = structured<SearchOut>(
        await agent.callTool({ name: "search", arguments: { query: "North pier", cited: true } }),
      );
      const evictedHandle =
        handlesIn(earlyFound.passages[0]?.text ?? "").find((h) => /\.2[a-z]{2}\]$/.test(h)) ??
        handlesIn(earlyFound.passages[0]?.text ?? "")[0] ??
        "";
      expect(evictedHandle).toMatch(/^\[:\d+\.\d+[a-z]{2}\]$/);

      let seenPassages = 0;
      let nextFrom: string | undefined;
      let calls = 0;
      while (calls < 100) {
        calls++;
        const page = structured<{
          passages: { passageId: string; text: string }[];
          next?: string;
        }>(
          await agent.callTool({
            name: "read_passages",
            arguments: {
              documentId: ledger.id,
              cited: true,
              ...(nextFrom !== undefined && { from: nextFrom }),
            },
          }),
        );
        expect(page.passages.length).toBeGreaterThan(0);
        seenPassages += page.passages.length;
        if (!page.next) break;
        nextFrom = page.next;
      }
      expect(seenPassages).toBe(totalPassages);

      const lateFound = structured<SearchOut>(
        await agent.callTool({ name: "search", arguments: { query: "South light", cited: true } }),
      );
      const liveHandle =
        handlesIn(lateFound.passages[0]?.text ?? "").find((h) => /\.2[a-z]{2}\]$/.test(h)) ??
        handlesIn(lateFound.passages[0]?.text ?? "")[0] ??
        "";
      expect(liveHandle).toMatch(/^\[:\d+\.\d+[a-z]{2}\]$/);

      const made = structured<CreatedOut>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Bound check",
            folderId: coast.id,
            markdown: ["North pier holds 14 boats.", "South light flashes every 8 seconds."].join(
              "\n\n",
            ),
          },
        }),
      );
      const task = structured<CheckTaskOut>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: made.mindId } }),
      );
      const reported = structured<ReportedOut>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: made.mindId,
            task: task.task,
            results: [
              { n: 1, verdict: "supported", cites: [evictedHandle] },
              { n: 2, verdict: "supported", cites: [liveHandle] },
            ],
          },
        }),
      );
      expect(reported).toMatchObject({ marked: 1, unconfirmed: [], unreported: [1] });
      expect(reported.how).toContain(
        translate("en", "agents.check.unknownCites.one", { sentences: "1" }),
      );
      const marks = await readMarks(core2, made.mindId);
      expect(marks.map((each) => [each.check.text, each.check.state])).toEqual([
        ["South light flashes every 8 seconds.", "supported"],
      ]);
    } finally {
      await agent.close();
      await core2.close();
    }
  });

  // protects=a sentence a report left unmarked for an unknown cite or a Passage changed since it was read is named, with #4040's words and by Document name, by its number on the page the report's result hands on, where it comes first as a result IncarnaMind couldn't take: on a middle page, on a re-report after the Note changed, and on the last page (#3948); fails_when=the line names the sentence by its number on the page reported, either sentence is marked, or the page says the report gave it no result
  it("names unknown and changed cites by their numbers on the page a report's result hands on", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = await startCore(dataDir, {
      keychain: createMemoryKeychain(),
      agents: await agentsAdapter(dataDir),
    });
    try {
      const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
      const filePath = await writeSourceFile(sources, "Tides.md", TIDES);
      const [doc] = await addAndProcess(core, [filePath]);
      if (!doc) throw new Error("Tides wasn't added.");
      await core.assignDocumentGroup(doc.id, coast.id);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [coast.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const found = structured<SearchOut>(
        await agent.callTool({ name: "search", arguments: { query: "spring tides", cited: true } }),
      );
      const springHandle = handlesIn(found.passages[0]?.text ?? "")[0] ?? "";
      expect(springHandle).toMatch(/^\[:\d+\.1[a-z]{2}\]$/);
      // Sentences of about 380 characters, so the Note takes several pages.
      const note = Array.from(
        { length: 200 },
        (_, at) =>
          `Station ${at + 1} logged ${at * 7 + 3} high tides in March while the keeper noted ${"the gauge, the wind and the swell on the outer bar ".repeat(5)}on day ${at + 1}.`,
      );
      const created = structured<CreatedOut>(
        await agent.callTool({
          name: "create_mind",
          arguments: { title: "Station log", folderId: coast.id, markdown: note.join("\n\n") },
        }),
      );
      type Page = ReportedOut & CheckTaskOut & { how?: string; more?: string };
      const reportOf = async (
        page: CheckTaskOut,
        cites: ReadonlyMap<number, string> = new Map(),
      ): Promise<Page> =>
        structured<Page>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: created.mindId,
              task: page.task,
              results: page.sentences.map(({ n }) => {
                const cite = cites.get(n);
                return cite === undefined
                  ? { n, verdict: "not found" }
                  : { n, verdict: "supported", cites: [cite] };
              }),
            },
          }),
        );
      const changedLine = (n: number) =>
        translate("en", "agents.check.changedCites.one", {
          sentences: String(n),
          documents: "“Tides”",
        });
      const unknownLine = (n: number) =>
        translate("en", "agents.check.unknownCites.one", { sentences: String(n) });
      const markedTexts = async () =>
        new Set((await readMarks(core, created.mindId)).map((each) => each.sentence.text));
      // Whatever the report's numbers were, the handed page gives these sentences first, as 1 and
      // on, and says so in its own numbers only.
      const expectFirst = async (answer: Page, texts: readonly string[], lines: string[]) => {
        expect(answer.sentences.slice(0, texts.length).map(({ text }) => text)).toEqual(texts);
        for (const line of lines) expect(answer.how).toContain(line);
        expect(answer.next ?? "").not.toContain("wasn’t marked");
        expect(answer.how).toContain(
          translate(
            "en",
            texts.length === 1
              ? "agents.check.redoUnconfirmed.one"
              : "agents.check.redoUnconfirmed.other",
            { sentences: texts.map((_, at) => String(at + 1)).join(", ") },
          ),
        );
        expect(answer.how).not.toContain("gave it no result");
        expect(answer.how).not.toContain("gave them no result");
        const marked = await markedTexts();
        for (const text of texts) expect(marked.has(text)).toBe(false);
      };

      const first = structured<CheckTaskOut>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: created.mindId },
        }),
      );
      const middle = await reportOf(first);
      const changedOne = middle.sentences[3];
      const unknownOne = middle.sentences[5];
      if (!changedOne || !unknownOne || middle.sentences.length < 8) throw new Error("Short page.");
      expect([changedOne.n, unknownOne.n]).toEqual([4, 6]);

      await writeFile(filePath, TIDES_UPDATED, "utf8");
      await core.reconcileDocuments();
      await waitForDocuments(core, (docs) => {
        const updated = docs.find((each) => each.id === doc.id);
        expect(updated?.status).toBe("ready");
        expect(updated?.contentHash).not.toBe(doc.contentHash);
      });
      const afterMiddle = await reportOf(
        middle,
        new Map([
          [changedOne.n, springHandle],
          [unknownOne.n, "[cite:made-up]"],
        ]),
      );
      await expectFirst(
        afterMiddle,
        [changedOne.text, unknownOne.text],
        [changedLine(1), unknownLine(2)],
      );

      // The Note changes under the next page: its report is refused, and a call draws it again.
      const edited = await reportOf(afterMiddle);
      const target = edited.sentences[0];
      if (!target) throw new Error("No page after the middle one.");
      const client = await connectToMind(core, created.mindId);
      client.doc.transact(() => {
        const [found] = everySentence(client.doc.getXmlFragment("blocks"), {
          headings: true,
        }).filter((each) => each.text === target.text);
        const text = found?.element.toArray()[0];
        if (!(text instanceof Y.XmlText)) throw new Error("Sentence text missing.");
        text.insert(0, "Later, ");
      });
      await client.settled();
      client.doc.destroy();
      const refused = await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: created.mindId,
          task: edited.task,
          results: edited.sentences.map(({ n }) => ({ n, verdict: "not found" })),
        },
      });
      expect(refusal(refused)).toContain("The note changed");
      const again = structured<CheckTaskOut>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: created.mindId },
        }),
      );
      const afterRefusal = again.sentences[2];
      if (!afterRefusal || again.sentences.length < 4) throw new Error("Short page.");
      const afterRefusalAnswer = await reportOf(
        again,
        new Map([[afterRefusal.n, "[cite:made-up]"]]),
      );
      await expectFirst(afterRefusalAnswer, [afterRefusal.text], [unknownLine(1)]);

      // Through to the last page, whose result hands on a page of the one sentence left open.
      let page = afterRefusalAnswer;
      while (page.more !== undefined) page = await reportOf(page);
      const last = page.sentences[page.sentences.length - 1];
      if (!last || page.sentences.length < 3) throw new Error("Short last page.");
      expect(last.n).toBeGreaterThan(2);
      const lastAnswer = await reportOf(page, new Map([[last.n, "[cite:made-up]"]]));
      expect(lastAnswer.sentences.map(({ text }) => text)).toEqual([last.text]);
      await expectFirst(lastAnswer, [last.text], [unknownLine(1)]);
      await agent.close();
    } finally {
      await core.close();
    }
  }, 180_000);

  // protects=a saved Citation for a changed Passage keeps its Document's id so a conversation shows its name only while in the connection's reach or deleted ("Document removed"), hides it while live outside reach, and never rechecks its empty quote into found (#4040); fails_when=a changed-Passage reply Citation leaks its Document's name after the Document leaves reach or flips to found
  it("keeps documentId on a changed-Passage reply Citation and follows the connection's reach rules (conversation files switch off)", async () => {
    const sources = await createSourceFolder();
    const filePath = await writeSourceFile(sources, "Tides.md", TIDES);
    let docId = "";
    let originalHash = "";
    let coreRef: Core | null = null;

    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      purge: async () => true,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          const found = structured<SearchOut>(
            await agent.callTool({
              name: "search",
              arguments: { query: "spring tides", cited: true },
            }),
          );
          const springHandle = handlesIn(found.passages[0]?.text ?? "")[0] ?? "";
          expect(springHandle).toMatch(/^\[:\d+\.1[a-z]{2}\]$/);

          // Change the Passage on disk before the reply finishes so persistence sees status "changed".
          await writeFile(filePath, TIDES_UPDATED, "utf8");
          if (!coreRef) throw new Error("Core not ready.");
          await coreRef.reconcileDocuments();
          await waitForDocuments(coreRef, (docs) => {
            const updated = docs.find((each) => each.id === docId);
            expect(updated?.status).toBe("ready");
            expect(updated?.contentHash).not.toBe(originalHash);
          });

          return {
            kind: "finished",
            reply: `Spring tides happen twice a month ${springHandle}.`,
          };
        } finally {
          await agent.close();
        }
      },
    };

    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi, conversationFiles: false },
      { modelSetUp: false },
    );
    coreRef = core;
    try {
      const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
      const [doc] = await addAndProcess(core, [filePath]);
      if (!doc) throw new Error("Tides wasn't added.");
      docId = doc.id;
      originalHash = doc.contentHash;
      await core.assignDocumentGroup(doc.id, coast.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [coast.id],
        propose: true,
      });
      const mind = await core.createMind({ title: "Coast notes", folderId: coast.id });

      let ended: (() => void) | null = null;
      const done = new Promise<void>((resolve) => {
        ended = resolve;
      });
      const off = core.on("agents.noteTurn", (turn: NoteTurnEvent) => {
        if (turn.state !== "working") ended?.();
      });
      const started = await core.askInNote({ mindId: mind.id, words: "What do the tides say?" });
      if (started.kind !== "started") throw new Error(`Expected started, got ${started.kind}`);
      await done;
      off();

      const citationsNow = async () =>
        (await core.noteConversation(started.conversationId))[0]?.citations ?? [];

      // Still in the connection's Folders: shows Document's name as not-found with its documentId.
      expect(await citationsNow()).toEqual([
        expect.objectContaining({
          documentName: "Tides",
          quote: "",
          citation: expect.objectContaining({
            documentId: doc.id,
            documentName: "Tides",
            quote: "",
            check: "not-found",
            checkReason: null,
          }),
        }),
      ]);

      // Moved outside the connection's Folders while live: hidden (no Document name leaked).
      await core.assignDocumentGroup(doc.id, null);
      expect(await citationsNow()).toEqual([]);

      // Back in reach: shows again as not-found (never rechecked into found).
      await core.assignDocumentGroup(doc.id, coast.id);
      expect(await citationsNow()).toEqual([
        expect.objectContaining({
          documentName: "Tides",
          quote: "",
          citation: expect.objectContaining({
            documentId: doc.id,
            check: "not-found",
            checkReason: null,
          }),
        }),
      ]);

      // Deleted: shows Document's name with "Document removed", matching a kept Citation.
      await core.deleteDocument(doc.id);
      expect(await citationsNow()).toEqual([
        expect.objectContaining({
          documentName: "Tides",
          quote: "",
          citation: expect.objectContaining({
            documentId: doc.id,
            documentName: "Tides",
            check: "cant-check",
            checkReason: "document-removed",
          }),
        }),
      ]);
    } finally {
      await core.close();
    }
  });

  // protects=a failed handle-store flush keeps its batch queued until a later flush writes the rows, so handles survive a restart through the Tools and pending inserts/touches/deletes are preserved (#4040); fails_when=clearing the queue before the write drops handles after a transient DB error
  it("retains queued handles across a failed write so they still resolve after restart", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const openCore = async () =>
      startCore(dataDir, {
        keychain,
        agents: await agentsAdapter(dataDir),
      });

    const core1 = await openCore();
    const coast = await core1.createLibraryGroup({ name: "Coast", description: "The sea." });
    const filePath = await writeSourceFile(sources, "Tides.md", TIDES);
    const [doc] = await addAndProcess(core1, [filePath]);
    if (!doc) throw new Error("Tides wasn't added.");
    await core1.assignDocumentGroup(doc.id, coast.id);
    await core1.setAgentsEnabled(true);
    const { launch } = await core1.connectAgent({
      name: "Claude Code",
      folderIds: [coast.id],
      propose: true,
    });

    const agent1 = await connectLegacyAgent(launch);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let springHandle = "";
    try {
      // Fail the first write to agent_passage_handles during the search tool's record/flush.
      const blocker = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        blocker.exec(
          `CREATE TRIGGER fail_handle_write BEFORE INSERT ON agent_passage_handles
           BEGIN
             SELECT RAISE(ABORT, 'simulated handle write failure');
           END`,
        );
      } finally {
        blocker.close();
      }

      const found = structured<SearchOut>(
        await agent1.callTool({
          name: "search",
          arguments: { query: "spring tides", cited: true },
        }),
      );
      springHandle = handlesIn(found.passages[0]?.text ?? "")[0] ?? "";
      expect(springHandle).toMatch(/^\[:\d+\.1[a-z]{2}\]$/);
      expect(errorSpy).toHaveBeenCalled();

      const rowsWhileFailed = queryDatabase<{ c: number }>(
        dataDir,
        "SELECT COUNT(*) AS c FROM agent_passage_handles",
      )[0]?.c;
      expect(rowsWhileFailed).toBe(0);

      // Clear the fault so closing the app can flush the retained batch.
      const unblocker = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        unblocker.exec("DROP TRIGGER fail_handle_write");
      } finally {
        unblocker.close();
      }
    } finally {
      errorSpy.mockRestore();
      await agent1.close();
      await core1.close();
    }

    const rowsAfterClose = queryDatabase<{ c: number }>(
      dataDir,
      "SELECT COUNT(*) AS c FROM agent_passage_handles WHERE deleted_at IS NULL",
    )[0]?.c;
    expect(rowsAfterClose).toBeGreaterThan(0);

    // Reopen on the same data folder: the handle from the failed-write search still resolves.
    const core2 = await openCore();
    const agent2 = await connectLegacyAgent(launch);
    try {
      const checked = structured<CheckCitationsOut>(
        await agent2.callTool({
          name: "check_citations",
          arguments: { text: `Spring tides ${springHandle}.` },
        }),
      );
      expect(checked.citations[0]).toMatchObject({
        cite: springHandle,
        check: "found",
        document: "Tides",
        changed: false,
      });

      const created = structured<CreatedOut>(
        await agent2.callTool({
          name: "create_mind",
          arguments: {
            title: "Recovered handle",
            folderId: coast.id,
            markdown: "Spring tides happen twice every month.",
          },
        }),
      );
      const task = structured<CheckTaskOut>(
        await agent2.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: created.mindId },
        }),
      );
      const reported = structured<ReportedOut>(
        await agent2.callTool({
          name: "report_check",
          arguments: {
            mindId: created.mindId,
            task: task.task,
            results: [{ n: 1, verdict: "supported", cites: [springHandle] }],
          },
        }),
      );
      expect(reported).toMatchObject({ marked: 1, unconfirmed: [], unreported: [] });
    } finally {
      await agent2.close();
      await core2.close();
    }

    // Direct registry check: failed flush preserves pending inserts, touches, and eviction deletes.
    const unitDir = await createTempDataFolder();
    const db = openDatabase(join(unitDir, DATABASE_FILE));
    try {
      migrate(db);
      let tick = 10_000;
      let seq = 1;
      const now = () => new Date(tick++).toISOString();
      const newId = () => `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
      let failNext = false;
      const flakyDb: typeof db = {
        ...db,
        transaction(fn) {
          return db.transaction(() => {
            if (failNext) {
              failNext = false;
              throw new Error("transient write failure");
            }
            return fn();
          });
        },
      };
      const liveText = new Map<string, { contentHash: string; text: string }>();
      const reg1 = createPassageCiteRegistry({
        maxPerPairing: 2,
        runPrefix: "cc",
        storage: { db: flakyDb, now, newId },
      });
      const add = (i: number) => {
        const pid = `p-${i}`;
        const text = `Sentence ${i}.`;
        liveText.set(pid, { contentHash: `h-${i}`, text });
        return reg1.indexPassage("pair-f", pid, `h-${i}`, text, {
          documentId: `d-${i}`,
          position: 0,
        }).handle;
      };
      const h1 = add(1);
      const h2 = add(2);
      reg1.flush();

      // Touch h1 so h2 becomes oldest, then add h3 (evicting h2), and fail the flush.
      expect(reg1.resolve("pair-f", h1, 1, (id) => liveText.get(id) ?? null).status).toBe("ok");
      const h3 = add(3);
      failNext = true;
      expect(() => reg1.flush()).toThrow("transient write failure");

      // Next flush succeeds and writes the retained insert (h3), touch (h1), and delete (h2).
      reg1.flush();

      const reg2 = createPassageCiteRegistry({
        maxPerPairing: 2,
        runPrefix: "dd",
        storage: { db, now, newId },
      });
      const lookup = (id: string) => liveText.get(id) ?? null;
      expect(reg2.resolve("pair-f", h1, 1, lookup).status).toBe("ok");
      expect(reg2.resolve("pair-f", h2, 1, lookup)).toEqual({ status: "unknown" });
      expect(reg2.resolve("pair-f", h3, 1, lookup).status).toBe("ok");
    } finally {
      db.close();
    }
  });

  // protects=flush upserts on (pairing_id, handle) so a pre-existing live or tombstoned row never poisons later flushes or blocks subsequent recordActivity calls (#4040); fails_when=a conflicting (pairing_id, handle) row fails every subsequent flush and activity write
  it("upserts conflicting live or tombstoned (pairing_id, handle) rows so flush and later recordActivity succeed", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const openCore = async () =>
      startCore(dataDir, {
        keychain,
        agents: await agentsAdapter(dataDir),
      });

    // Direct registry test: pre-existing LIVE row and TOMBSTONED row on the same (pairing_id, handle).
    const unitDir = await createTempDataFolder();
    const db = openDatabase(join(unitDir, DATABASE_FILE));
    try {
      migrate(db);
      let tick = 20_000;
      let seq = 1;
      const now = () => new Date(tick++).toISOString();
      const newId = () => `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
      const liveText = new Map<string, { contentHash: string; text: string }>([
        ["p-new-live", { contentHash: "h-new-live", text: "Fresh live passage." }],
        ["p-new-tomb", { contentHash: "h-new-tomb", text: "Fresh tomb passage." }],
      ]);

      const reg = createPassageCiteRegistry({
        maxPerPairing: 10,
        runPrefix: "ee",
        storage: { db, now, newId },
      });
      const eLive = reg.indexPassage("pair-u", "p-new-live", "h-new-live", "Fresh live passage.", {
        documentId: "d-live",
        position: 0,
      });
      const eTomb = reg.indexPassage("pair-u", "p-new-tomb", "h-new-tomb", "Fresh tomb passage.", {
        documentId: "d-tomb",
        position: 1,
      });

      // Seed colliding rows directly in SQLite (one live, one tombstoned) BEFORE flush().
      db.run(
        `INSERT INTO agent_passage_handles (
           id, pairing_id, handle, passage_id, content_hash, text_hash,
           document_id, position, transcript_before, last_used, created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
          "seed-live-id",
          "pair-u",
          eLive.handle,
          "p-old-live",
          "h-old-live",
          "th-old-live",
          "d-old",
          BigInt(0),
          null,
          BigInt(1),
          now(),
          now(),
        ],
      );
      db.run(
        `INSERT INTO agent_passage_handles (
           id, pairing_id, handle, passage_id, content_hash, text_hash,
           document_id, position, transcript_before, last_used, created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          "seed-tomb-id",
          "pair-u",
          eTomb.handle,
          "p-old-tomb",
          "h-old-tomb",
          "th-old-tomb",
          "d-old",
          BigInt(0),
          null,
          BigInt(1),
          now(),
          now(),
          now(),
        ],
      );

      // Upsert replaces both rows with the batch's values and clears deleted_at.
      expect(() => reg.flush()).not.toThrow();

      const reloaded = createPassageCiteRegistry({
        maxPerPairing: 10,
        runPrefix: "ff",
        storage: { db, now, newId },
      });
      const lookup = (id: string) => liveText.get(id) ?? null;
      const resLive = reloaded.resolve("pair-u", eLive.handle, 1, lookup);
      expect(resLive.status).toBe("ok");
      if (resLive.status === "ok") expect(resLive.passageId).toBe("p-new-live");
      const resTomb = reloaded.resolve("pair-u", eTomb.handle, 1, lookup);
      expect(resTomb.status).toBe("ok");
      if (resTomb.status === "ok") expect(resTomb.passageId).toBe("p-new-tomb");
    } finally {
      db.close();
    }

    // End-to-end Tool test: a conflicting row in agent_passage_handles does not fail recordActivity
    // or block subsequent Tool calls after restart.
    const core1 = await openCore();
    const coast = await core1.createLibraryGroup({ name: "Coast", description: "The sea." });
    const filePath = await writeSourceFile(sources, "Tides.md", TIDES);
    const [doc] = await addAndProcess(core1, [filePath]);
    if (!doc) throw new Error("Tides wasn't added.");
    await core1.assignDocumentGroup(doc.id, coast.id);
    await core1.setAgentsEnabled(true);
    const { pairing, launch } = await core1.connectAgent({
      name: "Claude Code",
      folderIds: [coast.id],
      propose: true,
    });
    const agent1 = await connectLegacyAgent(launch);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // Fail the first write, seed a conflicting tombstoned row with that exact handle, then drop
      // the trigger and run another Tool call so recordActivity flushes the kept batch via upsert.
      const blocker = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        blocker.exec(
          `CREATE TRIGGER fail_once_upsert BEFORE INSERT ON agent_passage_handles
           BEGIN
             SELECT RAISE(ABORT, 'first write fails');
           END`,
        );
      } finally {
        blocker.close();
      }

      const found = structured<SearchOut>(
        await agent1.callTool({
          name: "search",
          arguments: { query: "spring tides", cited: true },
        }),
      );
      const fullTag = handlesIn(found.passages[0]?.text ?? "")[0] ?? "";
      const passageNumber = Number(/^\[:(\d+)\.\d+[a-z]{2}\]$/.exec(fullTag)?.[1] ?? "0");
      expect(passageNumber).toBeGreaterThan(0);

      const seeder = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        seeder.exec("DROP TRIGGER fail_once_upsert");
        const ts = "2026-04-15T10:00:00.000Z";
        seeder.run(
          `INSERT INTO agent_passage_handles (
             id, pairing_id, handle, number, passage_id, content_hash, text_hash,
             document_id, position, transcript_before, last_used, created_at, updated_at, deleted_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            "conflicting-tombstone",
            pairing.id,
            "stale0",
            BigInt(passageNumber),
            "stale-passage",
            "stale-hash",
            "stale-text-hash",
            doc.id,
            BigInt(0),
            null,
            BigInt(1),
            ts,
            ts,
            ts,
          ],
        );
      } finally {
        seeder.close();
      }
      errorSpy.mockClear();

      // Next Tool call triggers recordActivity + passageCites.flush() — upsert succeeds with zero error!
      await agent1.callTool({ name: "list_minds", arguments: {} });
      expect(errorSpy).not.toHaveBeenCalled();
      const recordedTools = queryDatabase<{ tool: string }>(
        dataDir,
        "SELECT tool FROM agent_activity WHERE pairing_id = ? AND deleted_at IS NULL",
        [pairing.id],
      ).map((row) => row.tool);
      expect(recordedTools).toContain("list_minds");

      await agent1.close();
      await core1.close();

      // After restart, the handle resolves to the real Tides Passage (not the stale tombstoned row).
      const core2 = await openCore();
      const agent2 = await connectLegacyAgent(launch);
      try {
        const checked = structured<CheckCitationsOut>(
          await agent2.callTool({
            name: "check_citations",
            arguments: { text: `Spring tides ${fullTag}.` },
          }),
        );
        expect(checked.citations[0]).toMatchObject({
          cite: fullTag,
          check: "found",
          document: "Tides",
          changed: false,
        });
      } finally {
        await agent2.close();
        await core2.close();
      }
    } finally {
      errorSpy.mockRestore();
    }
  });
});
