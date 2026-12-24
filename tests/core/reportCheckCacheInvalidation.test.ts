/**
 * Cache invalidation invariants for report_check and its supporting caches (#4232):
 * every cache in the check path must invalidate on the exact mutation that changes its inputs,
 * including mid-Check between two reports of a running shared Check.
 */
import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, it, vi } from "vitest";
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
import { createJudgedOutside, newCheckShare } from "../../src/core/answers/checks/judgedOutside";
import {
  carriedMarkSignature,
  createShareStandingCache,
  skippedSignature,
} from "../../src/core/answers/checks/outsideCache";
import {
  markedSentences,
  markSentence,
  unmarkSentence,
} from "../../src/core/answers/checks/sentences";
import * as standing from "../../src/core/answers/checks/standing";
import { createWorkbookBasisCache } from "../../src/core/answers/checks/standingCache";
import { migrate } from "../../src/core/storage/migrate";
import { migrations } from "../../src/core/storage/migrations";
import { openNodeSqlite } from "../../src/core/storage/node-sqlite";
import {
  boundedCheckParts,
  checkWithParts,
  partWithResult,
  resultFromParts,
} from "../../src/shared/claimParts";
import { readFigures } from "../../src/shared/figures";
import { noteChangeCount, perNote } from "../../src/shared/memo";
import { MIND_CHECK_KEY, readMindCheck } from "../../src/shared/mindCheck";
import { setMindScope } from "../../src/shared/mindScope";
import { namePartCitations } from "../../src/shared/signOffs";
import {
  type Verification,
  verificationOf,
  writeVerification,
} from "../../src/shared/verification";
import { workbookBases, workbookItemKey } from "../../src/shared/workbookTable";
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

function paragraphJson(id: string, text: string) {
  return {
    type: "paragraph" as const,
    attrs: { [BLOCK_ID_ATTRIBUTE]: id },
    content: text === "" ? [] : [{ type: "text" as const, text }],
  };
}

function makeParagraph(id: string, text: string): Y.XmlElement {
  return createElement(paragraphJson(id, text));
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
      leftOutOf: () => new Map(),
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

  it("open non-check transaction returns -1 from noteChangeCount and bypasses share standing cache (M03)", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    blocks.insert(0, [makeParagraph("p1", "Alpha output was 500 units.")]);
    const cache = createShareStandingCache();
    const share = {};
    expect(noteChangeCount(blocks)).toBeGreaterThanOrEqual(0);
    expect(cache.verifiedFor(share, blocks, new Set(), null)).not.toBeNull();

    let countInside = 0;
    let verifiedInside: Map<string, { sig: string; settled: boolean }> | null = new Map();
    doc.transact(() => {
      blocks.insert(1, [makeParagraph("p2", "Beta output was 600 units.")]);
      countInside = noteChangeCount(blocks);
      verifiedInside = cache.verifiedFor(share, blocks, new Set(), null);
    });
    expect(countInside).toBe(-1);
    expect(verifiedInside).toBeNull();
    doc.destroy();
  });

  it("standingCache keys per verification identity and per workbook record across rows and blocks (M04, M05, M06)", () => {
    const { doc, blocks, table } = makeMarkedTable([
      { id: "r1", label: "Revenue", value: "500", checkId: "chk-val" },
    ]);
    // Also mark column 0 ("Revenue"): without a per-cell workbook record it is kept; with one it
    // is recognized as a row label and filtered out by marksOfBlock (cachedPerBlockByRow).
    const row0 = table.get(0) as Y.XmlElement;
    const lblPara = (row0.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    markSentence(lblPara, 0, "Revenue".length, supportedMark("chk-lbl", "Revenue"));

    const baseWorkbook = {
      sheet: "S1",
      range: "A1:B2",
      checked: 0,
      unchecked: 0,
      formulaBlocks: [],
      typedBlocks: ["r1-val"],
      cells: { "r1-lbl": "S1!A2", "r1-val": "S1!B2" },
      differs: [],
    };
    const baseVer: Verification = {
      documentId: "doc-wb",
      documentName: "Schedule.xlsx",
      pages: { "r1-lbl": 1, "r1-val": 1 },
      claims: null,
      comments: false,
      sheets: { "1": 'Sheet "S1":\nRow 2: Revenue | 500' },
      workbook: baseWorkbook,
    };
    const altVer: Verification = {
      ...baseVer,
      sheets: { "1": 'Sheet "S1":\nRow 2: Revenue | 500\nRow 99: Units: USD thousands' },
      workbook: {
        ...baseWorkbook,
        cells: { "r1-lbl": "S1!A5", "r1-val": "S1!C5" },
      },
    };

    // M04: cachedPerVerification must distinguish distinct Verification objects on unchanged blocks.
    const t1 = standing.workbookTablesFromBlocks(blocks, baseVer);
    const t2 = standing.workbookTablesFromBlocks(blocks, altVer);
    expect(t1[0]?.rows[0]?.cells[1]?.cellRef).toBe("S1!B2");
    expect(t2[0]?.rows[0]?.cells[1]?.cellRef).toBe("S1!C5");
    const s1 = standing.liveSheetText(blocks, baseVer);
    const s2 = standing.liveSheetText(blocks, altVer);
    expect(s1?.["1"]).not.toBe(s2?.["1"]);

    // M05 + M06: writing a per-cell workbook verification record changes marksOfBlock without
    // touching any table element (both cachedPerBlockAndRecord and cachedPerElementAndRecord must miss).
    const beforeRecord = markedSentences(blocks).map((m) => m.check.id);
    expect(beforeRecord).toContain("chk-lbl");
    expect(beforeRecord).toContain("chk-val");

    const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    writeVerification(settings, baseVer);
    const afterRecord = markedSentences(blocks).map((m) => m.check.id);
    expect(afterRecord).not.toContain("chk-lbl");
    expect(afterRecord).toContain("chk-val");
    doc.destroy();
  });

  it("two landed reports then a change of reach, scope, Folder, skipped lines, text, or title invalidates share standing on the third draw (M07, M08, M10, M11, M12, M17)", () => {
    const createHarness = (initialKind: "note" | "workbook") => {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
      const inDoc = <T>(fn: () => T): T => {
        const box: { value: T }[] = [];
        doc.transact(() => {
          box.push({ value: fn() });
        });
        const [first] = box;
        if (!first) throw new Error("Transaction did not run");
        return first.value;
      };
      if (initialKind === "note") {
        inDoc(() => {
          blocks.insert(0, [
            makeParagraph("p1", "Alpha output was 500 units."),
            makeParagraph("p2", "Beta output was 600 units."),
            makeParagraph("p3", "Gamma output was 700 units."),
          ]);
        });
      } else {
        inDoc(() => {
          const table = createElement({
            type: "table",
            attrs: { [BLOCK_ID_ATTRIBUTE]: "tbl-wb" },
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableHeader",
                    content: [paragraphJson("h1", "Metric")],
                  },
                  {
                    type: "tableHeader",
                    content: [paragraphJson("h2", "Amount")],
                  },
                ],
              },
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [paragraphJson("u1", "Units: USD millions")],
                  },
                  {
                    type: "tableCell",
                    content: [paragraphJson("u2", "")],
                  },
                ],
              },
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [paragraphJson("r1-lbl", "Alpha")],
                  },
                  {
                    type: "tableCell",
                    content: [paragraphJson("r1-val", "500")],
                  },
                ],
              },
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [paragraphJson("r2-lbl", "Beta")],
                  },
                  {
                    type: "tableCell",
                    content: [paragraphJson("r2-val", "600")],
                  },
                ],
              },
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [paragraphJson("r3-lbl", "Gamma")],
                  },
                  {
                    type: "tableCell",
                    content: [paragraphJson("r3-val", "700")],
                  },
                ],
              },
            ],
          });
          blocks.insert(0, [table]);
          writeVerification(settings, {
            documentId: "wb-1",
            documentName: "Schedule.xlsx",
            pages: {
              h1: 1,
              h2: 1,
              u1: 1,
              u2: 1,
              "r1-lbl": 1,
              "r1-val": 1,
              "r2-lbl": 1,
              "r2-val": 1,
              "r3-lbl": 1,
              "r3-val": 1,
            },
            claims: null,
            comments: false,
            sheets: {
              "1": 'Sheet "S1":\nRow 1: Metric | Amount\nRow 2: Units: USD millions\nRow 3: Alpha | 500\nRow 4: Beta | 600\nRow 5: Gamma | 700',
            },
            workbook: {
              sheet: "S1",
              range: "A1:B5",
              checked: 0,
              unchecked: 0,
              formulaBlocks: [],
              typedBlocks: ["r1-val", "r2-val", "r3-val"],
              cells: {
                h1: "S1!A1",
                h2: "S1!B1",
                u1: "S1!A2",
                u2: "S1!B2",
                "r1-lbl": "S1!A3",
                "r1-val": "S1!B3",
                "r2-lbl": "S1!A4",
                "r2-val": "S1!B4",
                "r3-lbl": "S1!A5",
                "r3-val": "S1!B5",
              },
              differs: [],
            },
          });
        });
      }

      const state = {
        folderId: "folder-a" as string | null,
        title: "Q1 Report",
        scopeDocIds: ["doc-a"],
        versions: new Map<string, string>([
          ["doc-a", "va1"],
          ["doc-b", "vb1"],
        ]),
        reach: new Set<string>(["doc-a", "doc-b"]),
      };

      const judged = createJudgedOutside({
        leftOutOf: () => new Map(),
        content: {
          read: (_id, fn) => fn(blocks),
          edit: (_id, fn) => inDoc(() => fn(blocks)),
          readSettings: (_id, fn) => fn(settings),
          editSettings: (_id, fn) => inDoc(() => fn(settings)),
        },
        scopeOf: () => ({
          searchable: state.scopeDocIds.length,
          reading: 0,
          empty: null,
          folderId: state.folderId,
          check: {
            scope: { documentIds: [...state.scopeDocIds], excluded: new Map() },
            wanted: { folderIds: [], tagIds: [], documentIds: [] },
            marked: { kind: "folder", folderId: state.folderId, widened: false },
          },
        }),
        documentVersions: () => new Map(state.versions),
        searched: () => [...state.scopeDocIds],
        citedOutside: () => false,
        requireMind: () => undefined,
        titleOf: () => state.title,
        withResult: (check, result, at, _b, _m, sourceText = check.text) => {
          const res = resultFromParts([
            partWithResult({ kind: "fact", span: { start: 0, end: sourceText.length } }, result),
          ]);
          const { recordCites: _a, figures: _f, remainder: _r, ...basis } = check;
          return checkWithParts(
            { ...basis, checkedAt: at },
            namePartCitations(boundedCheckParts(res.parts ?? []), check.parts ?? []),
          );
        },
        keepEvidence: () => ({ ok: true }),
        retainEvidence: () => undefined,
        now: () => new Date("2026-11-30T00:00:00.000Z"),
      });

      const landOne = (
        share: ReturnType<typeof newCheckShare>,
        verdict: "supported" | "not-found",
      ) => {
        const d = judged.task(
          "m",
          state.reach,
          false,
          null,
          { share, most: 1, party: "p" },
          false,
          "run",
        );
        if (!d.ok) throw new Error(d.reason);
        const s = d.value.sentences[0];
        if (!s) throw new Error("Expected a sentence to draw");
        const r = judged.land(
          "m",
          state.reach,
          "Prog",
          d.value.task,
          [
            verdict === "supported"
              ? {
                  n: s.n,
                  verdict: "supported",
                  explanation: "ok",
                  evidence: [
                    {
                      passageId: "p-a",
                      documentId: "doc-a",
                      documentName: "A",
                      contentHash: "va1",
                      pageFrom: null,
                      pageTo: null,
                      location: null,
                      quote: s.text,
                      check: "found",
                      checkReason: null,
                    },
                  ],
                }
              : {
                  n: s.n,
                  verdict: "not-found",
                  explanation: "missing",
                  evidence: [],
                },
          ],
          null,
          share,
          "run",
          null,
        );
        if (!r.ok) throw new Error(r.reason);
        return s;
      };

      return { doc, blocks, settings, inDoc, state, judged, landOne };
    };

    // M17: nullSlot (progress) and readerSlot (draw) stay independent on one share.
    {
      const cache = createShareStandingCache();
      const share = {};
      const d = new Y.Doc();
      const b = d.getXmlFragment(MIND_CONTENT_FIELD);
      b.insert(0, [makeParagraph("p1", "Alpha output was 500 units.")]);
      const reader: standing.Reader = {
        folderId: "f1",
        title: "T",
        scope: { folderIds: [], tagIds: [], documentIds: ["doc-a"] },
        reach: new Set(["doc-a"]),
        versions: new Map([["doc-a", "v1"]]),
      };
      const rMap1 = cache.verifiedFor(share, b, new Set(), reader);
      rMap1?.set("line-1", { sig: "s1", settled: true });
      const nMap = cache.verifiedFor(share, b, new Set(), null);
      nMap?.set("line-1", { sig: "n1", settled: true });
      const rMap2 = cache.verifiedFor(share, b, new Set(), reader);
      expect(rMap2).toBe(rMap1);
      expect(rMap2?.get("line-1")?.sig).toBe("s1");
      d.destroy();
    }

    // M11 (reach): two landed reports cite doc-a, verified is warmed with doc-b in scope and both in reach, then removing doc-a from reach (all other reader fields identical) forces redraw.
    {
      const h = createHarness("note");
      h.state.scopeDocIds = ["doc-a", "doc-b"];
      const share = newCheckShare();
      const s1 = h.landOne(share, "supported");
      h.landOne(share, "supported");
      // Narrow scopeDocIds to doc-b (still in reach) and warm verified under reach={doc-a, doc-b}.
      h.state.scopeDocIds = ["doc-b"];
      const before = h.judged.task(
        "m",
        h.state.reach,
        false,
        null,
        { share, most: 5, party: "p" },
        true,
        "run",
      );
      expect(before.ok && before.value.sentences.map((x) => x.text)).toEqual([
        "Gamma output was 700 units.",
      ]);
      // Drop doc-a from reach without changing versions, scope, folderId, or title.
      h.state.reach = new Set(["doc-b"]);
      const after = h.judged.task(
        "m",
        h.state.reach,
        false,
        null,
        { share, most: 5, party: "p" },
        false,
        "run",
      );
      expect(after.ok && after.value.sentences.map((x) => x.text)).toContain(s1.text);
      h.doc.destroy();
    }

    // M10 (scope): readerSignature includes reader.scope independently of noteChangeCount, and widening scope redraws not-found marks after 2 landed reports.
    {
      const cache = createShareStandingCache();
      const share = {};
      const d = new Y.Doc();
      const b = d.getXmlFragment(MIND_CONTENT_FIELD);
      b.insert(0, [makeParagraph("p1", "Alpha output was 500 units.")]);
      const baseReader: standing.Reader = {
        folderId: "f1",
        title: "T",
        scope: { folderIds: [], tagIds: [], documentIds: ["doc-a"] },
        reach: new Set(["doc-a", "doc-b"]),
        versions: new Map([
          ["doc-a", "va1"],
          ["doc-b", "vb1"],
        ]),
      };
      const m1 = cache.verifiedFor(share, b, new Set(), baseReader);
      m1?.set("line-1", { sig: "s1", settled: true });
      const m2 = cache.verifiedFor(share, b, new Set(), {
        ...baseReader,
        scope: { folderIds: [], tagIds: [], documentIds: ["doc-a", "doc-b"] },
      });
      expect(m2).not.toBe(m1);
      expect(m2?.size).toBe(0);
      d.destroy();

      const h = createHarness("note");
      const s = newCheckShare();
      const s1 = h.landOne(s, "not-found");
      h.landOne(s, "not-found");
      h.inDoc(() => {
        setMindScope(h.doc, { folderIds: ["folder-b"], tagIds: [], documentIds: [] });
      });
      h.state.scopeDocIds = ["doc-a", "doc-b"];
      const after = h.judged.task(
        "m",
        h.state.reach,
        false,
        null,
        { share: s, most: 5, party: "p" },
        false,
        "run",
      );
      expect(after.ok && after.value.sentences.map((x) => x.text)).toContain(s1.text);
      h.doc.destroy();
    }

    // M12 (folderId): two landed not-found reports populate verified, then changing folderId forces redraw.
    {
      const h = createHarness("note");
      const share = newCheckShare();
      const s1 = h.landOne(share, "not-found");
      h.landOne(share, "not-found");
      h.state.folderId = "folder-b";
      const after = h.judged.task(
        "m",
        h.state.reach,
        false,
        null,
        { share, most: 5, party: "p" },
        false,
        "run",
      );
      expect(after.ok && after.value.sentences.map((x) => x.text)).toContain(s1.text);
      h.doc.destroy();
    }

    // Title change: two landed reports populate verified, then renaming title invalidates readerSignature so the third draw re-verifies through standing.readingOf.
    {
      const h = createHarness("note");
      const share = newCheckShare();
      h.landOne(share, "supported");
      h.landOne(share, "supported");
      // Warm verified under "Q1 Report".
      h.judged.task("m", h.state.reach, false, null, { share, most: 5, party: "p" }, true, "run");
      h.state.title = "Q2 Restated Report";
      const readingSpy = vi.spyOn(standing, "readingOf");
      try {
        h.judged.task(
          "m",
          h.state.reach,
          false,
          null,
          { share, most: 5, party: "p" },
          false,
          "run",
        );
        expect(readingSpy).toHaveBeenCalled();
      } finally {
        readingSpy.mockRestore();
      }
      h.doc.destroy();
    }

    // M07 (noteChangeCount): two landed workbook reports populate verified, then editing the unit framing row (touching no landed cell's mark) forces redraw.
    {
      const h = createHarness("workbook");
      const share = newCheckShare();
      const s1 = h.landOne(share, "supported"); // "500" (or framing line)
      const s2 = h.landOne(share, "supported");
      // Land a third if s1 was the framing line so a typed cell is in verified.
      const landedCell =
        s1.cell === "S1!B3" ? s1 : s2.cell === "S1!B3" ? s2 : h.landOne(share, "supported");
      // Trigger a draw so landedCell is cached in verified.
      h.judged.task("m", h.state.reach, false, null, { share, most: 1, party: "p" }, true, "run");
      // Edit the unit framing row text (non-check edit: bumps noteChangeCount without touching B3's mark).
      h.inDoc(() => {
        const tbl = h.blocks.get(0) as Y.XmlElement;
        const unitRow = tbl.get(1) as Y.XmlElement;
        const unitPara = (unitRow.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
        const textNode = unitPara.get(0) as Y.XmlText;
        textNode.delete(0, textNode.length);
        textNode.insert(0, "Units: USD thousands");
      });
      const after = h.judged.task(
        "m",
        h.state.reach,
        false,
        null,
        { share, most: 10, party: "p" },
        false,
        "run",
      );
      expect(after.ok && after.value.sentences.map((x) => x.cell)).toContain(landedCell.cell);
      h.doc.destroy();
    }

    // M08 (skippedSignature): two landed reports populate verified, then updating MIND_CHECK_KEY.skipped (check-only, noteChangeCount unchanged) invalidates the share standing cache so draw 3 re-verifies.
    {
      const cache = createShareStandingCache();
      const s0 = {};
      const d = new Y.Doc();
      const b = d.getXmlFragment(MIND_CONTENT_FIELD);
      b.insert(0, [makeParagraph("p1", "Alpha output was 500 units.")]);
      const m1 = cache.verifiedFor(s0, b, new Set(), null);
      m1?.set("line-1", { sig: "s1", settled: true });
      const m2 = cache.verifiedFor(s0, b, new Set(["skip-key-1"]), null);
      expect(m2).not.toBe(m1);
      expect(m2?.size).toBe(0);
      d.destroy();

      const h = createHarness("workbook");
      const share = newCheckShare();
      h.landOne(share, "supported");
      h.landOne(share, "supported");
      // Warm verified under empty skipped set.
      h.judged.task("m", h.state.reach, false, null, { share, most: 1, party: "p" }, true, "run");
      const countBefore = noteChangeCount(h.blocks);
      const ver = verificationOf(h.doc);
      if (!ver) throw new Error("Missing verification");
      const resolvedBefore = standing.resolveWorkbookBasisFromBlocks(h.blocks, ver);
      const r3SkipKey = resolvedBefore.items.get(workbookItemKey("r3-val", 0, "700"))?.skipKey;
      if (!r3SkipKey) throw new Error("Expected skipKey for r3-val");
      h.inDoc(() => {
        const cur = readMindCheck(h.settings);
        h.settings.set(MIND_CHECK_KEY, {
          ...cur,
          skipped: [...(cur?.skipped ?? []), r3SkipKey],
        });
      });
      expect(noteChangeCount(h.blocks)).toBe(countBefore);
      const readingSpy = vi.spyOn(standing, "readingOf");
      try {
        const after = h.judged.task(
          "m",
          h.state.reach,
          false,
          null,
          { share, most: 10, party: "p" },
          false,
          "run",
        );
        expect(after.ok && after.value.sentences.map((x) => x.cell)).not.toContain("S1!B5");
        expect(readingSpy).toHaveBeenCalled();
      } finally {
        readingSpy.mockRestore();
      }
      h.doc.destroy();
    }
  });

  it("carriedMarkSignature detects checkedAt, state, parts/figures/remainder, and in-place blind rewrites of reason or versions (M13, M15, M16, rvBBlindRewrite)", () => {
    const base = supportedMark("chk-1", "Alpha output was 500 units.");
    // M13: checkedAt
    expect(carriedMarkSignature([{ check: base }])).not.toBe(
      carriedMarkSignature([{ check: { ...base, checkedAt: "2026-02-02T00:00:00.000Z" } }]),
    );
    // M15: state
    expect(carriedMarkSignature([{ check: base }])).not.toBe(
      carriedMarkSignature([{ check: { ...base, state: "checking" } }]),
    );
    // M16: figures, remainder, parts
    const reading = readFigures("Alpha output was 500 units.")[0];
    if (!reading) throw new Error("Expected figure reading");
    const withParts: ClaimCheckAttributes = {
      ...base,
      figures: [
        {
          ...base,
          text: "500",
          locator: { kind: "chart", blockId: "p1", row: 0, series: 0 },
          reading,
          calculated: null,
          sourceInput: null,
          roundedFrom: null,
          difference: null,
          footing: [],
          versions: [{ documentId: "doc-a", contentHash: "va1" }],
        },
      ],
      remainder: { ...base },
      parts: [
        {
          kind: "fact",
          span: { start: 0, end: base.text.length },
          verdict: "supported",
          reason: null,
          detail: null,
          evidence: [],
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          versions: [{ documentId: "doc-a", contentHash: "va1" }],
          excluded: [],
        },
      ],
    };
    expect(carriedMarkSignature([{ check: withParts }])).not.toBe(
      carriedMarkSignature([
        {
          check: {
            ...withParts,
            figures: withParts.figures?.map((f) => ({ ...f, kept: true })),
          },
        },
      ]),
    );
    expect(carriedMarkSignature([{ check: withParts }])).not.toBe(
      carriedMarkSignature([
        {
          check: {
            ...withParts,
            remainder: withParts.remainder ? { ...withParts.remainder, kept: true } : null,
          },
        },
      ]),
    );
    expect(carriedMarkSignature([{ check: withParts }])).not.toBe(
      carriedMarkSignature([
        {
          check: {
            ...withParts,
            parts: withParts.parts?.map((p) => ({
              ...p,
              versions: [{ documentId: "doc-a", contentHash: "va0" }],
            })),
          },
        },
      ]),
    );
    expect(carriedMarkSignature([{ check: base }])).not.toBe(
      carriedMarkSignature([{ check: { ...base, reason: "library-unsettled" } }]),
    );
    expect(carriedMarkSignature([{ check: base }])).not.toBe(
      carriedMarkSignature([{ check: { ...base, fromAnswer: "ans-1" } }]),
    );
    const { outside: _outside, ...withoutOutside } = base;
    expect(carriedMarkSignature([{ check: base }])).not.toBe(
      carriedMarkSignature([{ check: withoutOutside }]),
    );
    expect(carriedMarkSignature([{ check: base }])).not.toBe(
      carriedMarkSignature([{ check: { ...base, scope: { ...base.scope, widened: true } } }]),
    );
    expect(carriedMarkSignature([{ check: base }])).not.toBe(
      carriedMarkSignature([{ check: { ...base, judgedWith: { framing: "fp-1" } } }]),
    );

    // End-to-end rvBBlindRewrite + M15: after two draws populate verified, rewriting a landed mark
    // in place with the SAME id, state, checkedAt, and kept but stale versions/parts[].versions
    // (or changing state to "checking") must cause the next draw to re-draw the sentence.
    const runInPlaceRewrite = (
      rewrite: (check: ClaimCheckAttributes) => ClaimCheckAttributes,
      peek = false,
    ): string[] => {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
      const inDoc = <T>(fn: () => T): T => {
        const box: { value: T }[] = [];
        doc.transact(() => {
          box.push({ value: fn() });
        });
        return (box[0] as { value: T }).value;
      };
      inDoc(() => blocks.insert(0, [makeParagraph("p1", "Alpha output was 500 units.")]));
      const judged = createJudgedOutside({
        leftOutOf: () => new Map(),
        content: {
          read: (_i, fn) => fn(blocks),
          edit: (_i, fn) => inDoc(() => fn(blocks)),
          readSettings: (_i, fn) => fn(settings),
          editSettings: (_i, fn) => inDoc(() => fn(settings)),
        },
        scopeOf: () => ({
          searchable: 1,
          reading: 0,
          empty: null,
          folderId: null,
          check: {
            scope: { documentIds: ["A"], excluded: new Map() },
            wanted: { folderIds: [], tagIds: [], documentIds: [] },
            marked: { kind: "folder", folderId: null, widened: false },
          },
        }),
        documentVersions: () => new Map([["A", "A1"]]),
        searched: () => ["A"],
        citedOutside: () => false,
        requireMind: () => undefined,
        titleOf: () => "Note",
        withResult: (check, result, at, _b, _m, sourceText = check.text) => {
          const res = resultFromParts([
            partWithResult({ kind: "fact", span: { start: 0, end: sourceText.length } }, result),
          ]);
          const { recordCites: _a, figures: _f, remainder: _r, ...basis } = check;
          return checkWithParts(
            { ...basis, checkedAt: at },
            namePartCitations(boundedCheckParts(res.parts ?? []), check.parts ?? []),
          );
        },
        keepEvidence: () => ({ ok: true }),
        retainEvidence: () => undefined,
        now: () => new Date("2026-11-30T00:00:00.000Z"),
      });
      const share = newCheckShare();
      const reach = new Set(["A"]);
      const d1 = judged.task("m", reach, false, null, { share, most: 5, party: "p" }, false, "run");
      if (!d1.ok || !d1.value.sentences[0]) throw new Error("Expected sentence");
      const first = d1.value.sentences[0];
      const landed = judged.land(
        "m",
        reach,
        "Prog",
        d1.value.task,
        [
          {
            n: first.n,
            verdict: "supported",
            explanation: "ok",
            evidence: [
              {
                passageId: "p",
                documentId: "A",
                documentName: "A",
                contentHash: "A1",
                pageFrom: null,
                pageTo: null,
                location: null,
                quote: first.text,
                check: "found",
                checkReason: null,
              },
            ],
          },
        ],
        null,
        share,
        "run",
        null,
      );
      if (!landed.ok) throw new Error(landed.reason);
      // Second draw warms verified for p1.
      judged.task("m", reach, false, null, { share, most: 5, party: "p" }, false, "run");
      const [m] = markedSentences(blocks);
      if (!m) throw new Error("Expected landed mark");
      inDoc(() => markSentence(m.element, m.from, m.to, rewrite(m.check)));
      if (peek) {
        const pendingAfter = landed.value.left?.pending() ?? false;
        doc.destroy();
        return pendingAfter ? ["Alpha output was 500 units."] : [];
      }
      const after = judged.task(
        "m",
        reach,
        false,
        null,
        { share, most: 5, party: "p" },
        false,
        "run",
      );
      doc.destroy();
      return after.ok ? after.value.sentences.map((s) => s.text) : [];
    };

    const stale = [{ documentId: "A", contentHash: "A0" }];
    expect(
      runInPlaceRewrite((c) => ({
        ...c,
        versions: stale,
        parts: (c.parts ?? []).map((p) => ({ ...p, versions: stale })),
      })),
    ).toEqual(["Alpha output was 500 units."]);
    expect(runInPlaceRewrite(({ parts: _p, ...c }) => ({ ...c, state: "checking" }), true)).toEqual(
      ["Alpha output was 500 units."],
    );
  });

  it("carriedMarkSignature differs when any carried-mark field changes", () => {
    const base = supportedMark("chk-1", "Alpha output was 500 units.");
    const baseSig = carriedMarkSignature([{ check: base }]);
    const cases: readonly [keyof ClaimCheckAttributes, ClaimCheckAttributes][] = [
      ["id", { ...base, id: "chk-2" }],
      ["versions", { ...base, versions: [{ documentId: "doc-a", contentHash: "h-1" }] }],
      [
        "evidence",
        {
          ...base,
          evidence: {
            passageId: "p-1",
            documentId: "doc-a",
            documentName: "Report",
            contentHash: "h-1",
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: "Alpha output was 500 units.",
            check: "found",
            checkReason: null,
          },
        },
      ],
      [
        "excluded",
        {
          ...base,
          excluded: [{ documentId: "doc-x", documentName: "Draft", reason: "own-workings" }],
        },
      ],
      ["citedCaseFound", { ...base, citedCaseFound: true }],
      ["citedCaseUnchecked", { ...base, citedCaseUnchecked: true }],
      ["recordCites", { ...base, recordCites: [{ raw: "305 U.S. 1", outcome: "supported" }] }],
      [
        "readDocuments",
        {
          ...base,
          readDocuments: [
            { documentId: "doc-a", documentName: "Report", contentHash: "h-1", locations: [] },
          ],
        },
      ],
      ["action", { ...base, action: "check-against-documents" }],
      ["citedOnly", { ...base, citedOnly: true }],
      ["read", { ...base, read: { pages: 3, of: 5 } }],
      ["text", { ...base, text: "Alpha output was 600 units." }],
      ["request", { ...base, request: "req-2" }],
      ["says", { ...base, says: "The report states 500 units." }],
      [
        "unsupported",
        { ...base, unsupported: { reason: "Not stated.", covered: null, uncovered: null } },
      ],
      [
        "calculation",
        {
          ...base,
          calculation: {
            figure: {
              label: "Output",
              formula: "500",
              inputs: [],
              value: 500,
              unit: { kind: "ratio" },
              approximate: false,
              shown: "500",
              show: { language: "en", as: null, decimals: null, scale: null },
              literals: [],
              engine: 1,
              written: null,
            },
            stated: "500",
            agrees: true,
          },
        },
      ],
      ["detail", { ...base, detail: "Provider timeout" }],
      ["agent", { ...base, agent: "Codex" }],
    ];
    for (const [field, changed] of cases) {
      expect(carriedMarkSignature([{ check: changed }]), `field=${field}`).not.toBe(baseSig);
    }
  });

  it("isPending, unlandMoved, resolveActiveBasis, and liveTables handout check invalidate cleanly (M20, M27, M28, M29, M30)", () => {
    // M20: createWorkbookBasisCache.resolveActive must key on activeSkippedItems.
    {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
      const table = createElement({
        type: "table",
        attrs: { [BLOCK_ID_ATTRIBUTE]: "tbl-m20" },
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [paragraphJson("h1", "Metric")] },
              { type: "tableHeader", content: [paragraphJson("h2", "Amount")] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [paragraphJson("u1", "Units: USD millions")] },
              { type: "tableCell", content: [paragraphJson("u2", "")] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [paragraphJson("r1-lbl", "Alpha")] },
              { type: "tableCell", content: [paragraphJson("r1-val", "500")] },
            ],
          },
        ],
      });
      blocks.insert(0, [table]);
      const ver: Verification = {
        documentId: "wb-m20",
        documentName: "S.xlsx",
        pages: { h1: 1, h2: 1, u1: 1, u2: 1, "r1-lbl": 1, "r1-val": 1 },
        claims: null,
        comments: false,
        sheets: {
          "1": 'Sheet "S1":\nRow 1: Metric | Amount\nRow 2: Units: USD millions\nRow 3: Alpha | 500',
        },
        workbook: {
          sheet: "S1",
          range: "A1:B3",
          checked: 0,
          unchecked: 0,
          formulaBlocks: [],
          typedBlocks: ["r1-val"],
          cells: {
            h1: "S1!A1",
            h2: "S1!B1",
            u1: "S1!A2",
            u2: "S1!B2",
            "r1-lbl": "S1!A3",
            "r1-val": "S1!B3",
          },
          differs: [],
        },
      };
      writeVerification(settings, ver);
      const tables = standing.workbookTablesFromBlocks(blocks, ver);
      const bases = workbookBases(tables, ver.sheets, new Set(["1"]));
      const cache = createWorkbookBasisCache(() => bases);
      const r1Key = workbookItemKey("r1-val", 0, "500");
      const emptyActive = cache.resolveActive(new Set());
      const skippedActive = cache.resolveActive(new Set([r1Key]));
      expect(emptyActive.isSkipped("r1-val", 0, "500")).toBe(false);
      expect(skippedActive.isSkipped("r1-val", 0, "500")).toBe(true);
      doc.destroy();
    }

    // M27 (isPending honors sig on peek), M28 (unlandMoved evicts verified), M29 (unlandMoved honors sig/empty).
    {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
      const inDoc = <T>(fn: () => T): T => {
        const box: { value: T }[] = [];
        doc.transact(() => {
          box.push({ value: fn() });
        });
        return (box[0] as { value: T }).value;
      };
      inDoc(() => blocks.insert(0, [makeParagraph("p1", "Alpha output was 500 units.")]));
      const judged = createJudgedOutside({
        leftOutOf: () => new Map(),
        content: {
          read: (_i, fn) => fn(blocks),
          edit: (_i, fn) => inDoc(() => fn(blocks)),
          readSettings: (_i, fn) => fn(settings),
          editSettings: (_i, fn) => inDoc(() => fn(settings)),
        },
        scopeOf: () => ({
          searchable: 1,
          reading: 0,
          empty: null,
          folderId: null,
          check: {
            scope: { documentIds: ["A"], excluded: new Map() },
            wanted: { folderIds: [], tagIds: [], documentIds: [] },
            marked: { kind: "folder", folderId: null, widened: false },
          },
        }),
        documentVersions: () => new Map([["A", "A1"]]),
        searched: () => ["A"],
        citedOutside: () => false,
        requireMind: () => undefined,
        titleOf: () => "Note",
        withResult: (check, result, at, _b, _m, sourceText = check.text) => {
          const res = resultFromParts([
            partWithResult({ kind: "fact", span: { start: 0, end: sourceText.length } }, result),
          ]);
          const { recordCites: _a, figures: _f, remainder: _r, ...basis } = check;
          return checkWithParts(
            { ...basis, checkedAt: at },
            namePartCitations(boundedCheckParts(res.parts ?? []), check.parts ?? []),
          );
        },
        keepEvidence: () => ({ ok: true }),
        retainEvidence: () => undefined,
        now: () => new Date("2026-11-30T00:00:00.000Z"),
      });
      const share = newCheckShare();
      const reach = new Set(["A"]);
      const d1 = judged.task("m", reach, false, null, { share, most: 5, party: "p" }, false, "run");
      if (!d1.ok || !d1.value.sentences[0]) throw new Error("Expected sentence");
      const first = d1.value.sentences[0];
      const landed = judged.land(
        "m",
        reach,
        "Prog",
        d1.value.task,
        [
          {
            n: first.n,
            verdict: "supported",
            explanation: "ok",
            evidence: [
              {
                passageId: "p",
                documentId: "A",
                documentName: "A",
                contentHash: "A1",
                pageFrom: null,
                pageTo: null,
                location: null,
                quote: first.text,
                check: "found",
                checkReason: null,
              },
            ],
          },
        ],
        null,
        share,
        "run",
        null,
      );
      if (!landed.ok) throw new Error(landed.reason);
      // Warm verified for p1.
      judged.task("m", reach, false, null, { share, most: 5, party: "p" }, false, "run");
      const [orig] = markedSentences(blocks);
      if (!orig) throw new Error("Expected landed mark");

      // M27: rewrite mark in place to state: "checking" and call left.pending() (skips unlandMoved, calls isPending directly against verified).
      expect(landed.value.left?.pending()).toBe(false);
      inDoc(() => {
        const { parts: _p, ...withoutParts } = orig.check;
        markSentence(orig.element, orig.from, orig.to, { ...withoutParts, state: "checking" });
      });
      expect(landed.value.left?.pending()).toBe(true);

      // Restore original mark, then remove it and call non-peek task -> unlandMoved must unland (M29) and delete verified entry (M28).
      inDoc(() => markSentence(orig.element, orig.from, orig.to, orig.check));
      inDoc(() => unmarkSentence(orig.element, orig.from, orig.to, orig.check.action));
      const afterClear = judged.task(
        "m",
        reach,
        false,
        null,
        { share, most: 5, party: "p" },
        false,
        "run",
      );
      expect(share.landed.size).toBe(0);
      expect(afterClear.ok && afterClear.value.sentences.map((s) => s.text)).toEqual([
        "Alpha output was 500 units.",
      ]);

      // M28: restore the exact original mark without bumping noteChangeCount/reader, then peek:
      // because unlandMoved evicted p1 from verified, isPending must call standing.readingOf to re-verify it.
      inDoc(() => markSentence(orig.element, orig.from, orig.to, orig.check));
      const readingSpy = vi.spyOn(standing, "readingOf");
      try {
        judged.task("m", reach, false, null, { share, most: 5, party: "p" }, true, "run");
        expect(readingSpy).toHaveBeenCalled();
      } finally {
        readingSpy.mockRestore();
      }
      doc.destroy();
    }

    // M30: editing an unmarked row above a drawn workbook cell invalidates handoutEval / unmarkedRowAboveChanged on land.
    {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
      const inDoc = <T>(fn: () => T): T => {
        const box: { value: T }[] = [];
        doc.transact(() => {
          box.push({ value: fn() });
        });
        return (box[0] as { value: T }).value;
      };
      inDoc(() => {
        const table = createElement({
          type: "table",
          attrs: { [BLOCK_ID_ATTRIBUTE]: "tbl-m30" },
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [paragraphJson("h1", "Metric")] },
                { type: "tableHeader", content: [paragraphJson("h2", "Amount")] },
              ],
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [paragraphJson("r1-lbl", "Alpha")] },
                { type: "tableCell", content: [paragraphJson("r1-val", "500")] },
              ],
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [paragraphJson("r2-lbl", "Beta")] },
                { type: "tableCell", content: [paragraphJson("r2-val", "600")] },
              ],
            },
          ],
        });
        blocks.insert(0, [table]);
        writeVerification(settings, {
          documentId: "wb-m30",
          documentName: "S.xlsx",
          pages: { h1: 1, h2: 1, "r1-lbl": 1, "r1-val": 1, "r2-lbl": 1, "r2-val": 1 },
          claims: null,
          comments: false,
          sheets: {
            "1": 'Sheet "S1":\nRow 1: Metric | Amount\nRow 2: Alpha | 500\nRow 3: Beta | 600',
          },
          workbook: {
            sheet: "S1",
            range: "A1:B3",
            checked: 0,
            unchecked: 0,
            formulaBlocks: [],
            typedBlocks: ["r1-val", "r2-val"],
            cells: {
              h1: "S1!A1",
              h2: "S1!B1",
              "r1-lbl": "S1!A2",
              "r1-val": "S1!B2",
              "r2-lbl": "S1!A3",
              "r2-val": "S1!B3",
            },
            differs: [],
          },
        });
      });
      const judged = createJudgedOutside({
        leftOutOf: () => new Map(),
        content: {
          read: (_i, fn) => fn(blocks),
          edit: (_i, fn) => inDoc(() => fn(blocks)),
          readSettings: (_i, fn) => fn(settings),
          editSettings: (_i, fn) => inDoc(() => fn(settings)),
        },
        scopeOf: () => ({
          searchable: 1,
          reading: 0,
          empty: null,
          folderId: null,
          check: {
            scope: { documentIds: ["A"], excluded: new Map() },
            wanted: { folderIds: [], tagIds: [], documentIds: [] },
            marked: { kind: "folder", folderId: null, widened: false },
          },
        }),
        documentVersions: () => new Map([["A", "A1"]]),
        searched: () => ["A"],
        citedOutside: () => false,
        requireMind: () => undefined,
        titleOf: () => "S",
        withResult: (check, result, at) => ({
          ...check,
          state: result.verdict === "supported" ? "supported" : "not-checked",
          checkedAt: at,
        }),
        keepEvidence: () => ({ ok: true }),
        retainEvidence: () => undefined,
        now: () => new Date("2026-11-30T00:00:00.000Z"),
      });
      const reach = new Set(["A"]);
      const share = newCheckShare();
      // Task 1 holds S1!B2 (unmarked); Task 2 holds ONLY S1!B3 so editing S1!B2 reaches line 1994/2009.
      const drawn1 = judged.task(
        "m",
        reach,
        false,
        null,
        { share, most: 1, party: "p" },
        false,
        "run",
      );
      if (!drawn1.ok) throw new Error(drawn1.reason);
      const drawn2 = judged.task(
        "m",
        reach,
        false,
        null,
        { share, most: 1, party: "p" },
        false,
        "run",
      );
      if (!drawn2.ok) throw new Error(drawn2.reason);
      const beta = drawn2.value.sentences.find((s) => s.cell === "S1!B3");
      if (!beta) throw new Error("Expected S1!B3 on task 2");
      // Edit unmarked row above Beta (held by task 1, not in task 2) before landing task 2.
      inDoc(() => {
        const tbl = blocks.get(0) as Y.XmlElement;
        const row1 = tbl.get(1) as Y.XmlElement;
        const p = (row1.get(1) as Y.XmlElement).get(0) as Y.XmlElement;
        const t = p.get(0) as Y.XmlText;
        t.delete(0, t.length);
        t.insert(0, "999");
      });
      const landed = judged.land(
        "m",
        reach,
        "Prog",
        drawn2.value.task,
        [{ n: beta.n, verdict: "not-found", evidence: [], explanation: null }],
        null,
        share,
        "run",
        null,
      );
      expect(landed).toEqual({ ok: false, reason: "changed" });
      doc.destroy();
    }
  });

  it("fileChecks batch persists on throw, keeps discarded or replaced checks removed, protects open batch docs from eviction, preserves the first error, and clears meta on close (M25, M26, batch safety)", () => {
    const db = openNodeSqlite(":memory:");
    migrate(db, migrations);
    let tick = 1;
    const changedIds: string[] = [];
    const checks = createFileChecks({
      db,
      now: () => `2026-01-01T00:00:${String(tick++).padStart(2, "0")}.000Z`,
      newId: () => `fc-${tick}`,
      changed: (fc) => changedIds.push(fc.id),
    });

    // M25: edits inside a throwing batch are still persisted on exit.
    const cThrow = checks.create("doc-throw", "v1");
    expect(() =>
      checks.content.batch?.(cThrow.targetId, () => {
        checks.content.edit(cThrow.targetId, (blocks) => {
          blocks.insert(0, [makeParagraph("p-throw", "Saved despite throw.")]);
        });
        throw new Error("batch-body-boom");
      }),
    ).toThrow("batch-body-boom");
    const freshReader = createFileChecks({
      db,
      now: () => "2026-01-01T00:00:00.000Z",
      newId: () => "unused",
    });
    expect(freshReader.content.read(cThrow.targetId, (blocks) => blocks.length)).toBe(1);
    freshReader.close();

    // Point 3a (discard inside batch): removed check stays removed, save skips soft-deleted row.
    const cDiscard = checks.create("doc-discard", "v1");
    changedIds.length = 0;
    checks.content.batch?.(cDiscard.targetId, () => {
      checks.content.edit(cDiscard.targetId, (blocks) => {
        blocks.insert(0, [makeParagraph("p-d", "Temp line.")]);
      });
      checks.discard(cDiscard.targetId);
    });
    expect(checks.ofTarget(cDiscard.targetId)).toBeNull();
    expect(changedIds).not.toContain(cDiscard.id);

    // Point 3a (create replacing same check inside batch): old check stays removed.
    const cOld = checks.create("doc-replace", "v1");
    let cNewId = "";
    changedIds.length = 0;
    checks.content.batch?.(cOld.targetId, () => {
      checks.content.edit(cOld.targetId, (blocks) => {
        blocks.insert(0, [makeParagraph("p-old", "Old line.")]);
      });
      cNewId = checks.create("doc-replace", "v1").targetId;
    });
    expect(checks.ofTarget(cOld.targetId)).toBeNull();
    expect(checks.ofTarget(cNewId)).not.toBeNull();
    expect(changedIds).not.toContain(cOld.id);

    // Point 3b: loading 20 other check docs (> KEPT_DOCS = 16) inside an open batch never evicts
    // the batch's own doc or drops its first deferred edit.
    const cPin = checks.create("doc-pin", "v1");
    const others = Array.from({ length: 20 }, (_, i) => checks.create(`doc-other-${i}`, "v1"));
    checks.content.batch?.(cPin.targetId, () => {
      checks.content.edit(cPin.targetId, (blocks) => {
        blocks.insert(0, [makeParagraph("p-pin-1", "First edit before loads.")]);
      });
      for (const other of others) {
        checks.content.read(other.targetId, (b) => b.length);
      }
      checks.content.edit(cPin.targetId, (blocks) => {
        blocks.insert(1, [makeParagraph("p-pin-2", "Second edit after loads.")]);
      });
    });
    const afterPin = createFileChecks({
      db,
      now: () => "2026-01-01T00:00:00.000Z",
      newId: () => "unused",
    });
    expect(afterPin.content.read(cPin.targetId, (blocks) => blocks.length)).toBe(2);
    afterPin.close();

    // Docs pinned past KEPT_DOCS (16) during concurrent batches are evicted again once a batch ends.
    const origGet = db.get.bind(db);
    const origRunForCount = db.run.bind(db);
    const docLoads: string[] = [];
    let nestedUpdateCount = 0;
    const countedDb: typeof db = {
      ...db,
      get: (sql, params) => {
        if (sql === "SELECT doc FROM file_checks WHERE id = ?" && typeof params?.[0] === "string") {
          docLoads.push(params[0]);
        }
        return origGet(sql, params);
      },
      all: db.all.bind(db),
      transaction: db.transaction.bind(db),
      close: db.close.bind(db),
      run: (sql, params) => {
        if (sql.startsWith("INSERT INTO file_check_updates")) nestedUpdateCount += 1;
        return origRunForCount(sql, params);
      },
    };
    const countedChanged: string[] = [];
    const countedChecks = createFileChecks({
      db: countedDb,
      now: () => "2026-01-01T00:00:00.000Z",
      newId: () => `fc-cnt-${tick++}`,
      changed: (fc) => countedChanged.push(fc.id),
    });
    const concurrent = Array.from({ length: 17 }, (_, i) =>
      countedChecks.create(`doc-conc-${i}`, "v1"),
    );
    docLoads.length = 0;
    const openNested = (index: number): void => {
      const target = concurrent[index];
      if (!target) return;
      countedChecks.content.batch?.(target.targetId, () => {
        countedChecks.content.edit(target.targetId, (blocks) => {
          blocks.insert(0, [makeParagraph(`p-c-${index}`, `Batch ${index}`)]);
        });
        openNested(index + 1);
      });
    };
    openNested(0);
    const lastConcurrent = concurrent[16];
    if (!lastConcurrent) throw new Error("Expected 17th check");
    docLoads.length = 0;
    expect(countedChecks.content.read(lastConcurrent.targetId, (blocks) => blocks.length)).toBe(1);
    expect(docLoads).toContain(lastConcurrent.id);

    // Nested batch on the same target saves only at the outermost end.
    const cNested = countedChecks.create("doc-nested", "v1");
    nestedUpdateCount = 0;
    countedChanged.length = 0;
    countedChecks.content.batch?.(cNested.targetId, () => {
      countedChecks.content.edit(cNested.targetId, (blocks) => {
        blocks.insert(0, [makeParagraph("p-nest-1", "Outer edit.")]);
      });
      countedChecks.content.batch?.(cNested.targetId, () => {
        countedChecks.content.edit(cNested.targetId, (blocks) => {
          blocks.insert(1, [makeParagraph("p-nest-2", "Inner edit.")]);
        });
      });
      expect(nestedUpdateCount).toBe(0);
      expect(countedChanged).toEqual([]);
    });
    expect(nestedUpdateCount).toBe(1);
    expect(countedChanged).toEqual([cNested.id]);
    const afterNested = createFileChecks({
      db,
      now: () => "2026-01-01T00:00:00.000Z",
      newId: () => "unused",
    });
    expect(afterNested.content.read(cNested.targetId, (blocks) => blocks.length)).toBe(2);
    afterNested.close();
    countedChecks.close();

    // M26: close() clears meta cache so deleted SQL rows are not returned stale.
    const cClose = checks.create("doc-close", "v1");
    expect(checks.ofTarget(cClose.targetId)).not.toBeNull();
    checks.close();
    db.run("DELETE FROM file_checks WHERE id = ?", [cClose.id]);
    expect(checks.ofTarget(cClose.targetId)).toBeNull();

    // Point 3c: when run throws and then save also throws, the first error is reported.
    const cErr = checks.create("doc-err", "v1");
    const origRun = db.run.bind(db);
    let failUpdate = false;
    const flakyDb: typeof db = {
      ...db,
      get: db.get.bind(db),
      all: db.all.bind(db),
      transaction: db.transaction.bind(db),
      close: db.close.bind(db),
      run: (sql, params) => {
        if (failUpdate && sql.startsWith("INSERT INTO file_check_updates")) {
          throw new Error("save-boom");
        }
        return origRun(sql, params);
      },
    };
    const flakyChecks = createFileChecks({
      db: flakyDb,
      now: () => "2026-01-01T00:00:00.000Z",
      newId: () => "fc-err",
    });
    expect(() =>
      flakyChecks.content.batch?.(cErr.targetId, () => {
        flakyChecks.content.edit(cErr.targetId, (blocks) => {
          blocks.insert(0, [makeParagraph("p-err", "Dirty before throw.")]);
        });
        failUpdate = true;
        throw new Error("first-body-error");
      }),
    ).toThrow("first-body-error");
    expect(() =>
      flakyChecks.content.batch?.(cErr.targetId, () => {
        flakyChecks.content.edit(cErr.targetId, (blocks) => {
          blocks.insert(0, [makeParagraph("p-err-2", "Dirty before save error.")]);
        });
      }),
    ).toThrow("save-boom");
    flakyChecks.close();
    checks.close();
    db.close();
  });
});
