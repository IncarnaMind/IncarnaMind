/**
 * Cache invalidation invariants for report_check and its supporting caches (#4232):
 * every cache in the check path must invalidate on the exact mutation that changes its inputs,
 * including mid-Check between two reports of a running shared Check.
 */
import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  ALL_SHARED_ID,
  BLOCK_ID_ATTRIBUTE,
  type ClaimCheckAttributes,
  MIND_CHECK_READ_FIELD,
  MIND_CHECK_UNREAD_FIELD,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  type OwnAiCheckEnd,
} from "../../src/core";
import { createElement } from "../../src/core/answers/blocks";
import { createFileChecks, routeCheckContent } from "../../src/core/answers/checks/fileChecks";
import { createJudgedOutside } from "../../src/core/answers/checks/judgedOutside";
import {
  carriedMarkSignature,
  createShareStandingCache,
  skippedSignature,
} from "../../src/core/answers/checks/outsideCache";
import { markedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import { migrate } from "../../src/core/storage/migrate";
import { migrations } from "../../src/core/storage/migrations";
import { openNodeSqlite } from "../../src/core/storage/node-sqlite";
import { noteChangeCount, perNote } from "../../src/shared/memo";
import { readMindCheck } from "../../src/shared/mindCheck";
import { setMindScope } from "../../src/shared/mindScope";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { called, citeOf, mindIdOf, runner } from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

interface DrawnPayload {
  task?: string;
  sentences?: {
    n: number;
    text: string;
    cell?: string;
    row?: string;
    passages?: string[];
  }[];
  passages?: { ref: string; passageId: string; text: string }[];
  marked?: number;
  unreported?: number[];
  left?: number;
  next?: string | null;
}

function makeParagraph(id: string, text: string): Y.XmlElement {
  return createElement({
    type: "paragraph",
    attrs: { [BLOCK_ID_ATTRIBUTE]: id },
    content: [{ type: "text", text }],
  });
}

function supportedMark(id: string, text: string, request = "req-1"): ClaimCheckAttributes {
  return {
    id,
    request,
    action: "find-support",
    state: "supported",
    reason: null,
    detail: null,
    providerId: null,
    modelId: null,
    agent: "Claude Code",
    text,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-01-01T00:00:00.000Z",
    outside: true,
  };
}

function makeMarkedTable(rows: { id: string; label: string; value: string; checkId?: string }[]) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const makeRow = (row: (typeof rows)[number]) =>
    createElement({
      type: "tableRow",
      content: [
        {
          type: "tableCell",
          content: [
            {
              type: "paragraph",
              attrs: { [BLOCK_ID_ATTRIBUTE]: `${row.id}-lbl` },
              content: [{ type: "text", text: row.label }],
            },
          ],
        },
        {
          type: "tableCell",
          content: [
            {
              type: "paragraph",
              attrs: { [BLOCK_ID_ATTRIBUTE]: `${row.id}-val` },
              content: [{ type: "text", text: row.value }],
            },
          ],
        },
      ],
    });
  const table = createElement({
    type: "table",
    attrs: { [BLOCK_ID_ATTRIBUTE]: "tbl-1" },
    content: [],
  });
  table.insert(0, rows.map(makeRow));
  blocks.insert(0, [table]);
  rows.forEach((row, index) => {
    if (!row.checkId) return;
    const tr = table.get(index) as Y.XmlElement;
    const c2 = tr.get(1) as Y.XmlElement;
    const p = c2.get(0) as Y.XmlElement;
    markSentence(p, 0, row.value.length, supportedMark(row.checkId, row.value));
  });
  return { doc, blocks, table, makeRow };
}

function freshMarks(doc: Y.Doc) {
  const clone = new Y.Doc();
  try {
    Y.applyUpdate(clone, Y.encodeStateAsUpdate(doc));
    return markedSentences(clone.getXmlFragment(MIND_CONTENT_FIELD)).map((m) => ({
      id: m.check.id,
      blockId: m.element.getAttribute(BLOCK_ID_ATTRIBUTE),
      text: m.check.text,
      state: m.check.state,
    }));
  } finally {
    clone.destroy();
  }
}

describe("report_check cache invalidation (#4232)", () => {
  it("Row 1: read/unread metadata writes keep perNote cached; text edits invalidate it and are seen by the next draw", async () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    blocks.insert(0, [makeParagraph("p1", "Alpha vessels totaled 500.")]);
    let reads = 0;
    const cached = perNote((frag) => {
      reads += 1;
      return frag.length;
    });
    expect(cached(blocks)).toBe(1);
    const beforeCount = noteChangeCount(blocks);

    doc.transact(() => {
      doc.getMap(MIND_CHECK_READ_FIELD).set("doc-1", "hash-1");
      doc.getMap(MIND_CHECK_UNREAD_FIELD).set("doc-2", "hash-2");
    });
    expect(noteChangeCount(blocks)).toBe(beforeCount);
    expect(cached(blocks)).toBe(1);
    expect(reads).toBe(1);

    doc.transact(() => {
      blocks.insert(1, [makeParagraph("p2", "Beta vessels totaled 610.")]);
    });
    expect(noteChangeCount(blocks)).toBe(beforeCount + 1);
    expect(cached(blocks)).toBe(2);
    expect(reads).toBe(2);
    doc.destroy();
  });

  it("Row 1: editing a Note's text mid-Check between two reports makes the next draw see the edited text", async () => {
    let editBetweenReports: (() => Promise<void>) | null = null;
    let edited = false;
    const seenDraws: string[][] = [];
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let draw = (await called(agent, "check_mind_yourself", { mindId })).given as DrawnPayload;
      let round = 0;
      while (draw.task && draw.sentences && draw.sentences.length > 0 && round < 6) {
        round += 1;
        seenDraws.push(draw.sentences.map((s) => s.text));
        const passages = new Map((draw.passages ?? []).map((p) => [p.ref, p.text]));
        const allText = [...passages.values()].join("\n");
        const citeA = citeOf(allText, "Alpha output was 500");
        const first = draw.sentences[0];
        if (!first) break;
        const toReport = round === 1 ? [first] : draw.sentences;
        const results = toReport.map((s) =>
          citeA && s.text.includes("500")
            ? { n: s.n, verdict: "supported", cites: [citeA] }
            : { n: s.n, verdict: "not found", cites: [] },
        );
        await called(agent, "report_check", { mindId, task: draw.task, results });
        if (round === 1 && !edited && editBetweenReports) {
          edited = true;
          await editBetweenReports();
        }
        draw = (await called(agent, "check_mind_yourself", { mindId })).given as DrawnPayload;
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const sources = await createSourceFolder();
    const docPath = await writeSourceFile(
      sources,
      "Alpha.md",
      "# Alpha\n\nAlpha output was 500 units.\n",
    );
    const [docA] = await addAndProcess(core, [docPath]);
    if (!docA) throw new Error("Document missing");
    const folder = await core.createLibraryGroup({ name: "Maritime", description: "" });
    await core.assignDocumentGroup(docA.id, folder.id);
    const mind = await core.createMind({ title: "Edit mid-check", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Alpha output was 500 units."), note("Beta output was 600 units.")]);
    await client.settled();

    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });

    editBetweenReports = async () => {
      writeMind(client, [
        note("Alpha output was 500 units."),
        note("Beta output was revised to 750 units."),
      ]);
      await client.settled();
    };

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (e) => ends.push(e));
    const started = await core.checkWithOwnAi(mind.id);
    expect(started.kind).toBe("started");
    await expect.poll(() => ends.length, { timeout: 15_000 }).toBe(1);
    client.doc.destroy();

    expect(
      seenDraws.slice(1).some((list) => list.some((t) => t.includes("revised to 750"))),
      `seenDraws=${JSON.stringify(seenDraws)}`,
    ).toBe(true);
  }, 60_000);

  it("Row 1: a new version of a Document opens a fresh file_checks target and never reuses the old version's marks", async () => {
    const seenTargets: string[] = [];
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      seenTargets.push(mindId);
      const draw = (await called(agent, "check_mind_yourself", { mindId })).given as DrawnPayload;
      if (draw.task && draw.sentences?.length) {
        const passages = new Map((draw.passages ?? []).map((p) => [p.ref, p.text]));
        const firstPassage = [...passages.values()][0] ?? "";
        const fallbackCite = citeOf(firstPassage, "500") ?? citeOf(firstPassage, "Register");
        const results = draw.sentences.map((s) =>
          s.cell && fallbackCite
            ? { n: s.n, verdict: "supported", cites: [fallbackCite] }
            : { n: s.n, verdict: "nothing to check" },
        );
        await called(agent, "report_check", { mindId, task: draw.task, results });
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    const sources = await createSourceFolder();
    const regPath = await writeSourceFile(
      sources,
      "Register.md",
      "# Register\n\nPort Alpha vessels 500. Port Beta vessels 777.\n",
    );
    const wbV1 = new WorkbookBuilder();
    wbV1
      .sheet("Data")
      .text("A1", "Port")
      .text("B1", "Vessels")
      .text("A2", "Port Alpha")
      .number("B2", 500);
    const wbPath = await writeSourceFile(sources, "Fleet.xlsx", wbV1.xlsx());
    const [reg, wb] = await addAndProcess(core, [regPath, wbPath]);
    if (!reg || !wb) throw new Error("Documents missing");
    const folder = await core.createLibraryGroup({ name: "Maritime", description: "" });
    await core.assignDocumentGroup(reg.id, folder.id);
    await core.assignDocumentGroup(wb.id, folder.id);
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: false,
    });

    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (e) => ends.push(e));
    const first = await core.checkItem({
      item: { kind: "file", documentId: wb.id },
      pairingId: pairing.id,
    });
    expect(first.kind).toBe("own-ai");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);

    // Replace the workbook on disk with a new figure and reconcile -> new contentHash.
    const wbV2 = new WorkbookBuilder();
    wbV2
      .sheet("Data")
      .text("A1", "Port")
      .text("B1", "Vessels")
      .text("A2", "Port Beta")
      .number("B2", 777);
    const beforeHash = (await core.listDocuments()).find((d) => d.id === wb.id)?.contentHash;
    await writeFile(wbPath, wbV2.xlsx());
    await core.reconcileDocuments();
    await waitForDocuments(core, (docs) => {
      const now = docs.find((d) => d.id === wb.id);
      expect(now?.contentHash).not.toBe(beforeHash);
      expect(now?.status).toBe("ready");
    });

    const second = await core.checkItem({
      item: { kind: "file", documentId: wb.id },
      pairingId: pairing.id,
    });
    expect(second.kind).toBe("own-ai");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(2);
    expect(seenTargets.length).toBeGreaterThanOrEqual(2);
    expect(seenTargets[0]).not.toBe(seenTargets.at(-1));
  }, 60_000);

  it("Row 3: skipping a workbook cell (nothing to check) and then unskipping it with a verdict updates basis immediately", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    const sources = await createSourceFolder();
    const regPath = await writeSourceFile(
      sources,
      "Register.md",
      "# Register\n\nPort Alpha vessels 500. Port Beta vessels 600.\n",
    );
    const wb = new WorkbookBuilder();
    wb.sheet("Data")
      .text("A1", "Port")
      .text("B1", "Vessels")
      .text("A2", "Port Alpha")
      .number("B2", 500)
      .text("A3", "Port Beta")
      .number("B3", 600);
    const wbPath = await writeSourceFile(sources, "Fleet.xlsx", wb.xlsx());
    const [regDoc, wbDoc] = await addAndProcess(core, [regPath, wbPath]);
    if (!regDoc || !wbDoc) throw new Error("Documents missing");
    const folder = await core.createLibraryGroup({ name: "Maritime", description: "" });
    await core.assignDocumentGroup(regDoc.id, folder.id);
    await core.assignDocumentGroup(wbDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const made = await core.checkItem({
      item: { kind: "file", documentId: wbDoc.id },
      pairingId: "none",
    });
    if (made.kind === "refused") throw new Error(`Check refused: ${made.made.reason}`);
    const mindId = made.targetId;
    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
    const agent = await connectLegacyAgent(launch);
    let r2Given: unknown;
    try {
      const first = (await called(agent, "check_mind_yourself", { mindId })).given as DrawnPayload;
      expect(first.task).toBeDefined();
      const sentences = first.sentences ?? [];
      const sr = (
        await called(agent, "search", {
          query: "Port Alpha vessels 500",
        })
      ).given as { passages?: { passageId: string; documentId?: string; text: string }[] };
      const regPassage = sr.passages?.find((p) => p.documentId === regDoc.id);
      expect(regPassage).toBeDefined();
      const citedRes = (
        await called(agent, "cite", {
          citations: [
            {
              passageId: regPassage?.passageId ?? "",
              quote: "Port Alpha vessels 500. Port Beta vessels 600.",
            },
          ],
        })
      ).given as { citations?: { cite: string | null }[] };
      const cite500 = citedRes.citations?.[0]?.cite ?? null;
      expect(cite500).toBeTruthy();
      const firstCell = sentences.find((s) => s.text === "500");
      const secondCell = sentences.find((s) => s.text === "600");
      expect(firstCell).toBeDefined();
      expect(secondCell).toBeDefined();
      // Report 1: skip 500 ("nothing to check"), leave 600 unreported so the Check stays open.
      const r1 = await called(agent, "report_check", {
        mindId,
        task: first.task,
        results: sentences
          .filter((s) => s.n !== secondCell?.n)
          .map((s) => ({ n: s.n, verdict: "nothing to check" })),
      });
      expect(r1.refused, r1.text).toBe(false);
      // With 500 skipped, a normal draw omits 500 and still draws 600; skip key is stored in settings.
      const afterSkip = (await called(agent, "check_mind_yourself", { mindId }))
        .given as DrawnPayload;
      expect((afterSkip.sentences ?? []).some((s) => s.text === "500")).toBe(false);
      expect((afterSkip.sentences ?? []).some((s) => s.text === "600")).toBe(true);
      const midDoc = new Y.Doc();
      const midCheck = await core.readCheckDoc({ kind: "file", documentId: wbDoc.id });
      Y.applyUpdate(midDoc, midCheck?.state ?? new Uint8Array());
      const skipsAfterSkip = readMindCheck(midDoc.getMap(MIND_SETTINGS_FIELD))?.skipped ?? [];
      expect(skipsAfterSkip.some((k) => k.startsWith("cell:"))).toBe(true);
      midDoc.destroy();
      // Report 2 on the same task: give 500 a supported verdict -> unskips it immediately.
      if (firstCell && cite500) {
        const r2 = await called(agent, "report_check", {
          mindId,
          task: first.task,
          results: [{ n: firstCell.n, verdict: "supported", cites: [cite500] }],
        });
        expect(r2.refused, r2.text).toBe(false);
        r2Given = r2.given;
      }
      // Also land remaining open cell 600.
      if (afterSkip.task && afterSkip.sentences?.length && cite500) {
        const rRest = await called(agent, "report_check", {
          mindId,
          task: afterSkip.task,
          results: afterSkip.sentences.map((s) =>
            s.cell
              ? { n: s.n, verdict: "supported", cites: [cite500] }
              : { n: s.n, verdict: "nothing to check" },
          ),
        });
        expect(rRest.refused, rRest.text).toBe(false);
      }
    } finally {
      await agent.close();
    }
    const checkDoc = await core.readCheckDoc({ kind: "file", documentId: wbDoc.id });
    expect(checkDoc).not.toBeNull();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, checkDoc?.state ?? new Uint8Array());
    const marks = markedSentences(doc.getXmlFragment(MIND_CONTENT_FIELD));
    expect(
      marks.some((m) => m.check.text === "500" && m.check.state === "supported"),
      `marks=${JSON.stringify(marks.map((m) => ({ text: m.check.text, state: m.check.state })))} r2=${JSON.stringify(r2Given)}`,
    ).toBe(true);
    expect(marks.some((m) => m.check.text === "600" && m.check.state === "supported")).toBe(true);
    const skipsAfterUnskip = readMindCheck(doc.getMap(MIND_SETTINGS_FIELD))?.skipped ?? [];
    expect(skipsAfterUnskip.some((k) => k.startsWith("cell:"))).toBe(false);
    doc.destroy();
  }, 60_000);

  it("Row 4: marking two cells in the same row and inserting a row above a marked row matches a fresh uncached read", () => {
    const { doc, blocks, table, makeRow } = makeMarkedTable([
      { id: "r1", label: "Row 1", value: "100", checkId: "chk-1" },
      { id: "r2", label: "Row 2", value: "200", checkId: "chk-2" },
    ]);
    // Prime the per-row cache.
    expect(markedSentences(blocks).map((m) => m.check.id)).toEqual(["chk-1", "chk-2"]);

    // Add a second mark in the first cell of row 1 (two reports touching the same table row).
    doc.transact(() => {
      const r1 = table.get(0) as Y.XmlElement;
      const c1 = r1.get(0) as Y.XmlElement;
      const p = c1.get(0) as Y.XmlElement;
      markSentence(p, 0, "Row 1".length, supportedMark("chk-1-lbl", "Row 1", "req-2"));
    });
    const afterSameRow = markedSentences(blocks).map((m) => ({
      id: m.check.id,
      blockId: m.element.getAttribute(BLOCK_ID_ATTRIBUTE),
      text: m.check.text,
      state: m.check.state,
    }));
    expect(afterSameRow).toEqual(freshMarks(doc));
    expect(afterSameRow.map((m) => m.id)).toEqual(["chk-1-lbl", "chk-1", "chk-2"]);

    // Insert a new marked row ABOVE row 1.
    doc.transact(() => {
      const r0 = makeRow({ id: "r0", label: "Row 0", value: "50", checkId: "chk-0" });
      table.insert(0, [r0]);
      const c2 = r0.get(1) as Y.XmlElement;
      const p = c2.get(0) as Y.XmlElement;
      markSentence(p, 0, "50".length, supportedMark("chk-0", "50", "req-3"));
    });
    const afterInsertAbove = markedSentences(blocks).map((m) => ({
      id: m.check.id,
      blockId: m.element.getAttribute(BLOCK_ID_ATTRIBUTE),
      text: m.check.text,
      state: m.check.state,
    }));
    expect(afterInsertAbove).toEqual(freshMarks(doc));
    expect(afterInsertAbove.map((m) => m.id)).toEqual(["chk-0", "chk-1-lbl", "chk-1", "chk-2"]);
    doc.destroy();
  });

  it("Row 5: mid-Check changes (Document leaves reach, Folder walled, Document new version, Note scope changes) invalidate standing cache and redraw affected marks", async () => {
    const runMidCheckScenario = async (
      kind: "reach" | "wall" | "version" | "scope",
    ): Promise<{ redrawn: boolean; seenDraws: string[][]; ends: OwnAiCheckEnd[] }> => {
      let mutateBetweenReports: (() => Promise<void>) | null = null;
      let mutated = false;
      const seenDraws: string[][] = [];

      const { adapter: ownAi } = runner(async (agent, request) => {
        const mindId = mindIdOf(request);
        let draw = (await called(agent, "check_mind_yourself", { mindId })).given as DrawnPayload;
        let round = 0;
        while (draw.task && draw.sentences && draw.sentences.length > 0 && round < 8) {
          round += 1;
          seenDraws.push(draw.sentences.map((s) => s.text));
          const passages = new Map((draw.passages ?? []).map((p) => [p.ref, p.text]));
          let allText = [...passages.values()].join("\n");
          let citeA = citeOf(allText, "Alpha output was 500");
          if (round === 1 && !citeA) {
            const sr = (
              await called(agent, "search", { query: "Alpha output was 500", cited: true })
            ).given as { passages?: { text: string }[] };
            allText = (sr.passages ?? []).map((p) => p.text).join("\n");
            citeA = citeOf(allText, "Alpha output was 500");
          }
          if (round === 1) expect(citeA).toBeTruthy();
          const citeB = citeOf(allText, "Beta output was 600");
          const first = draw.sentences[0];
          if (!first) break;
          // Report only the first sentence in round 1 so a second report runs after the mid-Check mutation.
          const toReport = round === 1 ? [first] : draw.sentences;
          const results = toReport.map((s) => {
            const cite = s.text.includes("500") ? citeA : citeB;
            return cite
              ? { n: s.n, verdict: "supported", cites: [cite] }
              : { n: s.n, verdict: "not found", cites: [] };
          });
          const rep = await called(agent, "report_check", { mindId, task: draw.task, results });
          if (round === 1) expect(rep.refused, rep.text).toBe(false);
          if (round === 1 && !mutated && mutateBetweenReports) {
            mutated = true;
            await mutateBetweenReports();
          }
          draw = (await called(agent, "check_mind_yourself", { mindId })).given as DrawnPayload;
        }
        return { kind: "finished", reply: "" };
      });

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        { ownAi },
        { modelSetUp: false },
      );
      const sources = await createSourceFolder();
      const docAPath = await writeSourceFile(
        sources,
        "AlphaReport.md",
        "# Alpha\n\nAlpha output was 500 units in 2025.\n",
      );
      const docBPath = await writeSourceFile(
        sources,
        "BetaReport.md",
        "# Beta\n\nBeta output was 600 units in 2025.\n",
      );
      const [docA, docB] = await addAndProcess(core, [docAPath, docBPath]);
      if (!docA || !docB) throw new Error("Documents missing");
      const folderA = await core.createLibraryGroup({ name: "FolderA", description: "" });
      const folderB = await core.createLibraryGroup({ name: "FolderB", description: "" });
      // For "reach", docA starts in folderB (shared) and moves to folderA (unshared) mid-Check.
      await core.assignDocumentGroup(docA.id, kind === "reach" ? folderB.id : folderA.id);
      await core.assignDocumentGroup(docB.id, folderB.id);

      const mind = await core.createMind({
        title: "Mid-check invalidation",
        folderId: kind === "wall" ? undefined : folderB.id,
      });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("Alpha output was 500 units."), note("Beta output was 600 units.")]);
      if (kind === "version" || kind === "scope") {
        setMindScope(client.doc, { folderIds: [], tagIds: [], documentIds: [docA.id, docB.id] });
      }
      await client.settled();

      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds:
          kind === "reach"
            ? [folderB.id]
            : kind === "wall"
              ? [ALL_SHARED_ID]
              : [folderA.id, folderB.id],
        propose: true,
      });

      mutateBetweenReports = async () => {
        if (kind === "reach") {
          await core.assignDocumentGroup(docA.id, folderA.id);
        } else if (kind === "wall") {
          await core.updateLibraryGroup(folderA.id, {
            name: folderA.name,
            description: folderA.description,
            keepInside: true,
          });
        } else if (kind === "version") {
          const beforeHash = (await core.listDocuments()).find(
            (d) => d.id === docA.id,
          )?.contentHash;
          await writeFile(docAPath, "# Alpha\n\nAlpha output was 999 units in 2025.\n");
          await core.reconcileDocuments();
          await waitForDocuments(core, (docs) => {
            const now = docs.find((d) => d.id === docA.id);
            expect(now?.contentHash).not.toBe(beforeHash);
            expect(now?.status).toBe("ready");
          });
        } else if (kind === "scope") {
          setMindScope(client.doc, { folderIds: [], tagIds: [], documentIds: [docB.id] });
          await client.settled();
        }
      };

      const ends: OwnAiCheckEnd[] = [];
      core.on("agents.ownCheck", (e) => ends.push(e));
      const started = await core.checkWithOwnAi(mind.id);
      expect(started.kind, `${kind}: ${JSON.stringify(started)}`).toBe("started");
      await expect.poll(() => ends.length, { timeout: 10_000 }).toBe(1);
      client.doc.destroy();

      // Sentence 1 ("Alpha output was 500 units.") was landed in round 1 citing docA;
      // after the mid-Check mutation, unlandMoved must invalidate it so round 2+ redraws it!
      const redrawn = seenDraws.slice(1).some((list) => list.some((t) => t.includes("500")));
      return { redrawn, seenDraws, ends };
    };

    for (const kind of ["reach", "wall", "version", "scope"] as const) {
      const res = await runMidCheckScenario(kind);
      expect(
        res.redrawn,
        `${kind}: seenDraws=${JSON.stringify(res.seenDraws)} ends=${JSON.stringify(res.ends)}`,
      ).toBe(true);
    }
  }, 120_000);

  it("fileChecks metadata cache stays exact across create replacement, batched save, and discard", () => {
    const db = openNodeSqlite(":memory:");
    migrate(db, migrations);
    let tick = 1;
    const checks = createFileChecks({
      db,
      now: () => `2026-01-01T00:00:0${tick++}.000Z`,
      newId: () => `fc-${tick}`,
    });
    const first = checks.create("doc-1", "v1");
    expect(checks.ofTarget(first.targetId)?.id).toBe(first.id);

    // Batched edit + editSettings writes updatedAt once.
    const updates: string[] = [];
    const tracked = createFileChecks({
      db,
      now: () => `2026-01-01T00:01:0${tick++}.000Z`,
      newId: () => `fc-${tick}`,
      changed: (fc) => updates.push(fc.updatedAt),
    });
    tracked.content.batch?.(first.targetId, () => {
      tracked.content.edit(first.targetId, (blocks) => {
        blocks.insert(0, [makeParagraph("p1", "Hello world.")]);
      });
      tracked.content.editSettings(first.targetId, (settings) => {
        settings.set("note", "ok");
      });
    });
    expect(updates).toHaveLength(1);
    expect(tracked.ofTarget(first.targetId)?.updatedAt).toBe(updates[0]);

    // Replacing the same (kind, itemId, version) evicts the old metadata from cache.
    const replaced = tracked.create("doc-1", "v1");
    expect(tracked.ofTarget(first.targetId)).toBeNull();
    expect(tracked.ofTarget(replaced.targetId)?.id).toBe(replaced.id);

    // Discard evicts metadata from cache.
    tracked.discard(replaced.targetId);
    expect(tracked.ofTarget(replaced.targetId)).toBeNull();
    tracked.close();
    checks.close();
    db.close();
  });

  it("outsideCache and batching guard kept flags, doc identity, NUL keys, void batch, and retainEvidence ordering", () => {
    // 1. routeCheckContent.batch runs the callback once even when it returns undefined.
    let batchRuns = 0;
    const routed = routeCheckContent(() => ({
      read: (_id, look) => look(new Y.Doc().getXmlFragment(MIND_CONTENT_FIELD)),
      edit: (_id, change) => change(new Y.Doc().getXmlFragment(MIND_CONTENT_FIELD)),
      readSettings: (_id, look) => look(new Y.Doc().getMap(MIND_SETTINGS_FIELD)),
      editSettings: (_id, change) => change(new Y.Doc().getMap(MIND_SETTINGS_FIELD)),
      batch: (_id, run) => run(),
    }));
    routed.batch?.("target-1", () => {
      batchRuns += 1;
      return undefined;
    });
    expect(batchRuns).toBe(1);

    // 2. skippedSignature distinguishes keys containing NUL characters.
    expect(skippedSignature(new Set(["a\u0000b", "c"]))).not.toBe(
      skippedSignature(new Set(["a", "b\u0000c"])),
    );

    // 3. carriedMarkSignature reflects kept flag toggles.
    const mark = supportedMark("chk-1", "Revenue was 500.");
    expect(carriedMarkSignature([{ check: mark }])).not.toBe(
      carriedMarkSignature([{ check: { ...mark, kept: true } }]),
    );

    // 4. createShareStandingCache invalidates when a Note reopens in a distinct Y.Doc.
    const standingCache = createShareStandingCache();
    const share = {};
    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();
    const blocks1 = doc1.getXmlFragment(MIND_CONTENT_FIELD);
    const blocks2 = doc2.getXmlFragment(MIND_CONTENT_FIELD);
    blocks1.insert(0, [makeParagraph("p1", "Alpha output was 500.")]);
    blocks2.insert(0, [makeParagraph("p1", "Alpha output was 500.")]);
    const map1 = standingCache.verifiedFor(share, blocks1, new Set(), null);
    expect(map1).not.toBeNull();
    map1?.set("line-1", { sig: "s1", settled: true });
    const map2 = standingCache.verifiedFor(share, blocks2, new Set(), null);
    expect(map2).not.toBe(map1);
    expect(map2?.size).toBe(0);
    doc1.destroy();
    doc2.destroy();

    // 5. retainEvidence runs only after batch flush succeeds, never when save throws.
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    blocks.insert(0, [
      makeParagraph("p1", "Alpha output was 500 units."),
      makeParagraph("p2", "Beta output was 600 units."),
    ]);
    const inDoc = <T>(fn: () => T): T => {
      const box: { value: T }[] = [];
      doc.transact(() => {
        box.push({ value: fn() });
      });
      const [first] = box;
      if (!first) throw new Error("Transaction did not run.");
      return first.value;
    };
    let retainCalls = 0;
    let shouldFailFlush = true;
    const judged = createJudgedOutside({
      content: {
        read: (_id, fn) => fn(blocks),
        edit: (_id, fn) => inDoc(() => fn(blocks)),
        readSettings: (_id, fn) => fn(settings),
        editSettings: (_id, fn) => inDoc(() => fn(settings)),
        batch: (_id, run) => {
          const res = run();
          if (shouldFailFlush) throw new Error("Simulated save failure");
          return res;
        },
      },
      scopeOf: () => ({
        searchable: 1,
        reading: 0,
        empty: null,
        folderId: null,
        check: {
          scope: { documentIds: ["doc-1"], excluded: new Map() },
          wanted: { folderIds: [], tagIds: [], documentIds: ["doc-1"] },
          marked: { kind: "folder", folderId: null, widened: false },
        },
      }),
      documentVersions: () => new Map([["doc-1", "h1"]]),
      searched: () => ["doc-1"],
      citedOutside: () => false,
      requireMind: () => undefined,
      withResult: (check, result) => ({
        ...check,
        state: result.verdict === "supported" ? "supported" : "not-checked",
        reason: result.verdict === "not-checked" ? result.reason : null,
        evidence: "evidence" in result ? (result.evidence ?? null) : null,
      }),
      retainEvidence: () => {
        retainCalls += 1;
      },
      now: () => new Date("2026-11-30T00:00:00Z"),
    });
    const reach = new Set(["doc-1"]);
    const drawn = judged.task("mind-1", reach);
    if (!drawn.ok) throw new Error(drawn.reason);
    const [first, second] = drawn.value.sentences;
    if (!first || !second) throw new Error("Expected two drawn sentences");
    expect(() =>
      judged.land("mind-1", reach, "Claude Code", drawn.value.task, [
        { n: first.n, verdict: "not-found", evidence: [], explanation: null },
      ]),
    ).toThrow("Simulated save failure");
    expect(retainCalls).toBe(0);

    shouldFailFlush = false;
    const retry = judged.task("mind-1", reach);
    if (!retry.ok) throw new Error(retry.reason);
    const retryFirst = retry.value.sentences[0];
    if (!retryFirst) throw new Error("Expected remaining sentence");
    const landed = judged.land("mind-1", reach, "Claude Code", retry.value.task, [
      { n: retryFirst.n, verdict: "not-found", evidence: [], explanation: null },
    ]);
    expect(landed.ok).toBe(true);
    expect(retainCalls).toBe(1);
    doc.destroy();
  });
});
