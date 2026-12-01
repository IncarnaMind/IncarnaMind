/**
 * Persistent pairing-scoped sentence Citation handles across restarts, changed-Passage detection,
 * unknown/no-cite report_check semantics, and per-pairing bounds (#4040).
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { CITATION_NODE, type Core, DATABASE_FILE } from "../../src/core";
import { createPassageCiteRegistry } from "../../src/core/agents/passageCites";
import { migrate, openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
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
  return [...text.matchAll(/\[cite:[a-z2-9]{6}\.\d+\]/g)].map((m) => m[0]);
}

async function readMarks(core: Core, mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const spans = claimSpans(readMind(client));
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
    expect(springHandle).toMatch(/^\[cite:[a-z2-9]{6}\.1\]$/);
    expect(rangeHandle).toMatch(/^\[cite:[a-z2-9]{6}\.2\]$/);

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
    expect(changedReport.next).toContain("“Tides”");
    expect(changedReport.next).toContain("changed");
    expect(changedReport.next).toContain("cited: true");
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
    first.batch(() => {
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
    });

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
    second.batch(() => {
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
    });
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
    expect(handleA).toMatch(/^\[cite:[a-z2-9]{6}\.1\]$/);

    const foundB = structured<SearchOut>(
      await agentB.callTool({ name: "search", arguments: { query: "spring tides", cited: true } }),
    );
    const passageB = foundB.passages[0];
    if (!passageB) throw new Error("Expected passage for Agent B.");
    const handleB = handlesIn(passageB.text)[0] ?? "";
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
    expect(checkTask.sentences).toHaveLength(5);

    const reported = structured<ReportedOut>(
      await agentB.callTool({
        name: "report_check",
        arguments: {
          mindId: noteMade.mindId,
          task: checkTask.task,
          results: [
            { n: 1, verdict: "supported", cites: [validHandleB] },
            { n: 2, verdict: "supported", cites: [validHandleB, "[cite:zz9999.1]"] },
            { n: 3, verdict: "supported", cites: [handleA] },
            { n: 4, verdict: "supported", cites: [] },
            { n: 5, verdict: "supported", cites: [tokenB] },
          ],
        },
      }),
    );
    expect(reported).toMatchObject({
      marked: 4,
      unconfirmed: [4, 5],
      unreported: [3],
    });
    expect(reported.next).toContain("Sentence 3");
    expect(reported.next).toContain("search or read_passages with cited: true");

    const landed = await readMarks(core, noteMade.mindId);
    expect(landed.map((each) => [each.check.state, each.check.reason])).toEqual([
      ["supported", null],
      ["supported", null],
      ["not-checked", "no-quote"],
      ["not-checked", "no-evidence"],
    ]);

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
            { n: 1, verdict: "supported", cites: [handleA] },
            { n: 2, verdict: "supported", cites: [handleB] },
          ],
        },
      }),
    );
    expect(zhReport.next).toContain("所给引用标识无效");
    expect(zhReport.next).toContain("search 或 read_passages");
    expect(zhReport.next).toContain("“Tides”");
    expect(zhReport.next).toContain("cited: true");
    expect(translate("en", "claim.reason.no-quote")).toBe(
      "Verdict hidden: the model gave no quote.",
    );
    expect(translate("zh-CN", "claim.reason.no-quote")).toBe("不显示结论：模型没有给出引文。");

    await agentA.close();
    await agentB.close();
    await core.close();
  });
});
