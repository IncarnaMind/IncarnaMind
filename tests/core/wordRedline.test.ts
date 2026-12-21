import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { Core, Document } from "../../src/core";
import { DATABASE_FILE } from "../../src/core";
import {
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { WORD_PACKAGES_FOLDER } from "../../src/core/wordImports";
import { markValueOf } from "../../src/shared/markKeys";
import {
  readProposalAttribute,
  readProposalRef,
  resolveProposals,
} from "../../src/shared/proposals";
import { redlineChecksOf, redlineOf } from "../../src/shared/redline";
import { checkingModel } from "../helpers/checks";
import { setUpWithDocuments } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { NUMBERING, paragraph, table, wordFile } from "../helpers/word";

interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

interface ProposalSummary {
  id: string;
  deleted: string;
  inserted: string;
  blockKind?: "insert" | "delete";
  inTableCell: boolean;
  inListItem: boolean;
}

function openYDoc(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

async function waitForDocReady(
  core: Core,
  docId: string,
  expectedHash?: string,
): Promise<Document> {
  let found: Document | undefined;
  await vi.waitFor(
    async () => {
      const docs = await core.listDocuments();
      const doc = docs.find((each) => each.id === docId);
      expect(doc).toBeDefined();
      expect(doc?.status).toBe("ready");
      if (expectedHash) expect(doc?.contentHash).not.toBe(expectedHash);
      found = doc;
    },
    { timeout: 15_000, interval: 25 },
  );
  if (!found) throw new Error("Document did not become ready.");
  return found;
}

function summarizeProposals(doc: Y.Doc): {
  proposals: ProposalSummary[];
  unchangedParagraphs: string[];
  tableCells: { text: string; deleted: string; inserted: string }[];
  listItems: { text: string; deleted: string; inserted: string; blockKind?: string }[];
} {
  const byId = new Map<string, ProposalSummary>();
  const unchangedParagraphs: string[] = [];
  const tableCells: { text: string; deleted: string; inserted: string }[] = [];
  const listItems: { text: string; deleted: string; inserted: string; blockKind?: string }[] = [];

  const getOrAdd = (id: string, inTableCell: boolean, inListItem: boolean): ProposalSummary => {
    let entry = byId.get(id);
    if (!entry) {
      entry = { id, deleted: "", inserted: "", inTableCell, inListItem };
      byId.set(id, entry);
    }
    return entry;
  };

  const textOfNode = (el: Y.XmlElement): string => {
    let out = "";
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as Run[]) {
          if (typeof run.insert === "string") out += run.insert;
        }
      } else if (child instanceof Y.XmlElement) {
        out += textOfNode(child);
      }
    }
    return out;
  };

  const visit = (
    node: Y.XmlFragment | Y.XmlElement,
    inTableCell: boolean,
    inListItem: boolean,
  ): void => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const prop = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      const nowCell =
        inTableCell || child.nodeName === "tableCell" || child.nodeName === "tableHeader";
      const nowList = inListItem || child.nodeName === "listItem";

      if (prop?.id.startsWith(WORD_CHANGE_ID)) {
        const entry = getOrAdd(prop.id, nowCell, nowList);
        entry.blockKind = prop.kind;
        const text = textOfNode(child);
        if (prop.kind === "delete") entry.deleted += text;
        else entry.inserted += text;
      }

      if (child.nodeName === "tableCell" || child.nodeName === "tableHeader") {
        let del = "";
        let ins = "";
        const scanCell = (el: Y.XmlElement) => {
          for (const inner of el.toArray()) {
            if (inner instanceof Y.XmlText) {
              for (const run of inner.toDelta() as Run[]) {
                if (typeof run.insert !== "string") continue;
                if (readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes)))
                  del += run.insert;
                if (readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes)))
                  ins += run.insert;
              }
            } else if (inner instanceof Y.XmlElement) {
              scanCell(inner);
            }
          }
        };
        scanCell(child);
        tableCells.push({ text: textOfNode(child), deleted: del, inserted: ins });
      }

      if (child.nodeName === "listItem") {
        let del = "";
        let ins = "";
        const scanItem = (el: Y.XmlElement) => {
          for (const inner of el.toArray()) {
            if (inner instanceof Y.XmlText) {
              for (const run of inner.toDelta() as Run[]) {
                if (typeof run.insert !== "string") continue;
                if (readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes)))
                  del += run.insert;
                if (readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes)))
                  ins += run.insert;
              }
            } else if (inner instanceof Y.XmlElement) {
              scanItem(inner);
            }
          }
        };
        scanItem(child);
        listItems.push({
          text: textOfNode(child),
          deleted: del,
          inserted: ins,
          ...(prop && { blockKind: prop.kind }),
        });
      }

      if (child.nodeName === "paragraph" || child.nodeName === "heading") {
        let hasMarks = prop !== null;
        for (const inner of child.toArray()) {
          if (inner instanceof Y.XmlText) {
            for (const run of inner.toDelta() as Run[]) {
              if (typeof run.insert !== "string") continue;
              const delRef = readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes));
              const insRef = readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes));
              if (delRef?.id.startsWith(WORD_CHANGE_ID)) {
                hasMarks = true;
                getOrAdd(delRef.id, nowCell, nowList).deleted += run.insert;
              }
              if (insRef?.id.startsWith(WORD_CHANGE_ID)) {
                hasMarks = true;
                getOrAdd(insRef.id, nowCell, nowList).inserted += run.insert;
              }
            }
          }
        }
        if (!hasMarks && !inTableCell && !inListItem) {
          unchangedParagraphs.push(textOfNode(child));
        }
      } else {
        visit(child, nowCell, nowList);
      }
    }
  };

  visit(doc.getXmlFragment(MIND_CONTENT_FIELD), false, false);
  return { proposals: [...byId.values()], unchangedParagraphs, tableCells, listItems };
}

async function importTwoDrafts(
  core: Core,
  filesDir: string,
  folderId: string | null,
  draft1Bytes: Buffer,
  draft2Bytes: Buffer,
  name = "Facility amendment.docx",
) {
  const dir1 = join(filesDir, "v1");
  const dir2 = join(filesDir, "v2");
  await mkdir(dir1, { recursive: true });
  await mkdir(dir2, { recursive: true });
  const path1 = join(dir1, name);
  const path2 = join(dir2, name);
  await writeFile(path1, draft1Bytes);
  await writeFile(path2, draft2Bytes);

  const first = await core.importWordFile({
    path: path1,
    origin: "own",
    folderId,
    addOriginal: true,
  });
  expect(first.ok).toBe(true);
  const docs1 = await core.listDocuments();
  const doc1 = docs1.find((d) => d.kind === "docx");
  expect(doc1).toBeDefined();
  const ready1 = await waitForDocReady(core, doc1?.id ?? "");
  expect(ready1.earlierWordVersion).toBeNull();

  const check = await core.checkWordFile(path2, folderId);
  expect(check.earlierDraft?.documentId).toBe(ready1.id);

  const second = await core.importWordFile({
    path: path2,
    origin: "own",
    folderId,
    addOriginal: true,
    newVersionOf: ready1.id,
  });
  expect(second.ok).toBe(true);
  const updated = await waitForDocReady(core, ready1.id, ready1.contentHash);
  return { doc: updated, draft1Hash: ready1.contentHash, draft2Hash: updated.contentHash };
}

describe("Word version redline (#1259)", () => {
  test("compares English versions with unchanged paragraphs, a table, a list, and a moved paragraph", async () => {
    const dataDir = await createTempDataFolder();
    const filesDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const folder = await core.createLibraryGroup({ name: "Credit review", description: "" });
      const draft1 = wordFile({
        numbering: NUMBERING,
        body: [
          paragraph("1. Leverage", { style: "Heading1" }),
          paragraph("1.1 Unchanged opening clause stays untouched."),
          paragraph("1.2 Moved clause that goes to the end."),
          paragraph("1.3 Leverage shall not exceed 3.5:1 on each Test Date."),
          paragraph("Deliver audited accounts within 90 days.", { numId: 1 }),
          paragraph("Deliver quarterly compliance certificates.", { numId: 1 }),
          table([
            ["Metric", "Limit"],
            ["Net debt to EBITDA", "3.50:1"],
            ["Interest cover", "4.00x"],
          ]),
        ].join(""),
      });
      const draft2 = wordFile({
        numbering: NUMBERING,
        body: [
          paragraph("1. Leverage", { style: "Heading1" }),
          paragraph("1.1 Unchanged opening clause stays untouched."),
          paragraph("1.3 Leverage shall not exceed 3.75:1 on each Test Date."),
          paragraph("Deliver audited accounts within 90 days.", { numId: 1 }),
          paragraph("Deliver monthly compliance certificates.", { numId: 1 }),
          table([
            ["Metric", "Limit"],
            ["Net debt to EBITDA", "3.75:1"],
            ["Interest cover", "4.00x"],
          ]),
          paragraph("1.2 Moved clause that goes to the end."),
        ].join(""),
      });

      const { doc, draft1Hash, draft2Hash } = await importTwoDrafts(
        core,
        filesDir,
        folder.id,
        draft1,
        draft2,
      );
      expect(doc.earlierWordVersion).toMatchObject({
        contentHash: draft1Hash,
        draftNumber: 1,
        currentDraftNumber: 2,
      });

      const { mind, reused } = await core.compareWordVersions(doc.id);
      expect(reused).toBe(false);
      expect(mind.folderId).toBe(folder.id);
      expect(mind.title).toContain("draft 1 → draft 2");

      // Reopening the same pair returns the existing Note rather than making a second one.
      const again = await core.compareWordVersions(doc.id);
      expect(again.reused).toBe(true);
      expect(again.mind.id).toBe(mind.id);

      const opened = await core.openMind(mind.id);
      const ydoc = openYDoc(opened.state);
      expect(redlineOf(ydoc)).toMatchObject({
        documentId: doc.id,
        earlierHash: draft1Hash,
        currentHash: draft2Hash,
        earlierDraft: 1,
        currentDraft: 2,
      });

      const summary = summarizeProposals(ydoc);
      expect(summary.unchangedParagraphs).toContain("1. Leverage");
      expect(summary.unchangedParagraphs).toContain(
        "1.1 Unchanged opening clause stays untouched.",
      );

      expect(
        summary.proposals.some((p) => p.deleted.includes("3.5:1") && p.inserted.includes("3.75:1")),
        JSON.stringify(summary),
      ).toBe(true);

      expect(
        summary.proposals.some(
          (p) =>
            p.blockKind === "delete" && p.deleted.includes("Moved clause that goes to the end"),
        ),
      ).toBe(true);
      expect(
        summary.proposals.some(
          (p) =>
            p.blockKind === "insert" && p.inserted.includes("Moved clause that goes to the end"),
        ),
      ).toBe(true);

      expect(summary.listItems.length).toBe(2);
      expect(summary.listItems[0]).toMatchObject({
        text: "Deliver audited accounts within 90 days.",
        deleted: "",
        inserted: "",
      });
      expect(summary.listItems[1]?.deleted).toContain("quarterly");
      expect(summary.listItems[1]?.inserted).toContain("monthly");

      const changedCells = summary.tableCells.filter((c) => c.deleted !== "" || c.inserted !== "");
      expect(changedCells).toHaveLength(1);
      expect(changedCells[0]?.deleted).toContain("3.50:1");
      expect(changedCells[0]?.inserted).toContain("3.75:1");
      expect(
        summary.tableCells.some((c) => c.text === "4.00x" && c.deleted === "" && c.inserted === ""),
      ).toBe(true);

      // Exporting the redline Note keeps draft 2's Word package look.
      const exported = await core.exportMind(mind.id, { format: "docx" });
      expect(exported.data.length).toBeGreaterThan(1000);
    } finally {
      await core.close();
    }
  });

  test("compares Chinese versions word-by-word with localized title", async () => {
    const dataDir = await createTempDataFolder();
    const filesDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      await core.updateSettings({ user: { language: "zh-CN" } });
      const draft1 = wordFile({
        body: [
          paragraph("1. 杠杆率", { style: "Heading1" }),
          paragraph("1.1 每个测试日的杠杆率不得超过 3.5:1。"),
          paragraph("2.1 公司应每季度提交合规证明。"),
        ].join(""),
      });
      const draft2 = wordFile({
        body: [
          paragraph("1. 杠杆率", { style: "Heading1" }),
          paragraph("1.1 每个测试日的杠杆率不得超过 3.75:1。"),
          paragraph("2.1 公司应每月提交合规证明。"),
        ].join(""),
      });

      const { doc } = await importTwoDrafts(
        core,
        filesDir,
        null,
        draft1,
        draft2,
        "贷款修订协议.docx",
      );
      const { mind } = await core.compareWordVersions(doc.id);
      expect(mind.title).toContain("第 1 稿 → 第 2 稿");

      const ydoc = openYDoc((await core.openMind(mind.id)).state);
      const summary = summarizeProposals(ydoc);
      expect(summary.unchangedParagraphs).toContain("1. 杠杆率");
      expect(
        summary.proposals.some((p) => p.deleted.includes("3.5:1") && p.inserted.includes("3.75:1")),
        JSON.stringify(summary),
      ).toBe(true);
      expect(
        summary.proposals.some((p) => p.deleted.includes("每季度") && p.inserted.includes("每月")),
      ).toBe(true);
    } finally {
      await core.close();
    }
  });

  test("falls back to stored text when draft 1 package is gone", async () => {
    const dataDir = await createTempDataFolder();
    const filesDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const draft1 = wordFile({ body: paragraph("Clause 1: Rate is 2.25% per annum.") });
      const draft2 = wordFile({ body: paragraph("Clause 1: Rate is 2.50% per annum.") });

      const { doc, draft1Hash } = await importTwoDrafts(core, filesDir, null, draft1, draft2);
      await rm(join(dataDir, WORD_PACKAGES_FOLDER, `${draft1Hash}.docx`), { force: true });
      const listed = (await core.listDocuments()).find((each) => each.id === doc.id);
      expect(listed?.earlierWordVersion?.contentHash).toBe(draft1Hash);

      const { mind } = await core.compareWordVersions(doc.id);
      const ydoc = openYDoc((await core.openMind(mind.id)).state);
      const summary = summarizeProposals(ydoc);
      expect(
        summary.proposals.some((p) => p.deleted.includes("2.25%") && p.inserted.includes("2.50%")),
      ).toBe(true);
    } finally {
      await core.close();
    }
  });

  test("omits earlierWordVersion when no database record remains, and reports a localized error when disk file and text are gone", async () => {
    const dataDir = await createTempDataFolder();
    const filesDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const draft1 = wordFile({ body: paragraph("Clause 1: Rate is 2.25% per annum.") });
      const draft2 = wordFile({ body: paragraph("Clause 1: Rate is 2.50% per annum.") });
      const { doc, draft1Hash } = await importTwoDrafts(core, filesDir, null, draft1, draft2);
      await rm(join(dataDir, WORD_PACKAGES_FOLDER, `${draft1Hash}.docx`), { force: true });
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        db.run("DELETE FROM document_pages WHERE document_id = ? AND content_hash = ?", [
          doc.id,
          draft1Hash,
        ]);
      } finally {
        db.close();
      }

      // Listing checks SQLite alone (zero disk I/O), so word_packages still advertises the draft,
      // and picking the command surfaces the localized error once the missing file is read.
      const withStaleRow = (await core.listDocuments()).find((each) => each.id === doc.id);
      expect(withStaleRow?.earlierWordVersion?.contentHash).toBe(draft1Hash);
      await expect(core.compareWordVersions(doc.id)).rejects.toMatchObject({
        wording: { key: "error.redline.noEarlierVersion" },
      });

      // Once retention removes the database package row as well, earlierWordVersion is null.
      const db2 = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        db2.run("DELETE FROM word_packages WHERE document_id = ? AND sha256 = ?", [
          doc.id,
          draft1Hash,
        ]);
      } finally {
        db2.close();
      }
      const listed = (await core.listDocuments()).find((each) => each.id === doc.id);
      expect(listed?.earlierWordVersion).toBeNull();
      await expect(core.compareWordVersions(doc.id)).rejects.toMatchObject({
        wording: { key: "error.redline.noEarlierVersion" },
      });
    } finally {
      await core.close();
    }
  });

  test("discards an untouched redline Note when its tab closes (#1337) and keeps one after a change", async () => {
    const dataDir = await createTempDataFolder();
    const filesDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const draft1 = wordFile({ body: paragraph("Margin is 2.25% per annum.") });
      const draft2 = wordFile({ body: paragraph("Margin is 2.50% per annum.") });
      const { doc } = await importTwoDrafts(core, filesDir, null, draft1, draft2);

      const first = await core.compareWordVersions(doc.id);
      const opened1 = await core.changeLayout("main", {
        type: "open",
        item: { kind: "mind", mindId: first.mind.id },
        where: { in: "group" },
      });
      const tab1 = opened1.groups
        .flatMap((g) => g.tabs)
        .find((t) => t.item.kind === "mind" && t.item.mindId === first.mind.id);
      expect(tab1).toBeDefined();
      await core.changeLayout("main", { type: "close", tabId: tab1?.id ?? "" });
      expect((await core.listMinds()).some((m) => m.id === first.mind.id)).toBe(false);

      const second = await core.compareWordVersions(doc.id);
      expect(second.reused).toBe(false);
      const opened2 = await core.changeLayout("main", {
        type: "open",
        item: { kind: "mind", mindId: second.mind.id },
        where: { in: "group" },
      });
      const tab2 = opened2.groups
        .flatMap((g) => g.tabs)
        .find((t) => t.item.kind === "mind" && t.item.mindId === second.mind.id);

      const mindState = await core.openMind(second.mind.id);
      const ydoc = openYDoc(mindState.state);
      const before = Y.encodeStateVector(ydoc);
      ydoc.transact(() => {
        resolveProposals(ydoc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "accept");
      });
      await core.applyMindUpdate(second.mind.id, Y.encodeStateAsUpdate(ydoc, before));

      await core.changeLayout("main", { type: "close", tabId: tab2?.id ?? "" });
      expect((await core.listMinds()).some((m) => m.id === second.mind.id)).toBe(true);
    } finally {
      await core.close();
    }
  });

  test("Check the changes checks inserted sentences in one batch and excludes every version of the reviewed Document", async () => {
    const salesClaim = "Like-for-like sales grew 4.1% in the third quarter.";
    const cashClaim = "Free cash flow was £84m in the quarter.";
    const marginClaim = "2.1 The Margin is 2.50% per annum.";
    const model = checkingModel({
      [salesClaim]: {
        verdict: "contradicted",
        quote: "Like-for-like sales grew 3.1% in the third quarter.",
        says: "The Q3 results say like-for-like sales grew 3.1%, not 4.1%.",
      },
      [cashClaim]: {
        verdict: "supported",
        quote: "Free cash flow was £84m in the quarter.",
        says: "The Q3 results confirm free cash flow was £84m.",
      },
      [marginClaim]: {
        verdict: "unsupported",
      },
    });
    const { core, documents } = await setUpWithDocuments(model, [
      {
        name: "Q3 Results.md",
        contents:
          "# Q3 Results\n\nLike-for-like sales grew 3.1% in the third quarter. Free cash flow was £84m in the quarter.\n",
      },
    ]);
    const filesDir = await createTempDataFolder();
    try {
      const q3Doc = documents[0];
      expect(q3Doc).toBeDefined();

      const draft1 = wordFile({
        body: [
          paragraph("(A) Opening recital."),
          paragraph("(B) Net debt was 3.1 times."),
          paragraph("2.1 The Margin is 2.25% per annum."),
        ].join(""),
      });
      const draft2 = wordFile({
        body: [
          paragraph(`(A) Opening recital. ${salesClaim}`),
          paragraph(`(B) Net debt was 3.1 times. ${cashClaim}`),
          paragraph(marginClaim),
        ].join(""),
      });

      const { doc } = await importTwoDrafts(core, filesDir, null, draft1, draft2);
      const { mind } = await core.compareWordVersions(doc.id);

      const checkResult = await core.checkRedlineChanges({
        requestId: "req-redline-1",
        mindId: mind.id,
      });
      expect(checkResult).toMatchObject({ kind: "checked", total: 3 });

      const ydoc = openYDoc((await core.openMind(mind.id)).state);
      const state = redlineChecksOf(ydoc);
      expect(state.checked).toBe(true);
      expect(state.checking).toBeNull();
      const entries = Object.values(state.results);
      expect(entries).toHaveLength(3);

      const sales = entries.find((e) => e.claim.includes("4.1%"));
      expect(sales?.verdict).toBe("contradicted");
      expect(sales?.evidence?.documentId).toBe(q3Doc?.id);

      const cash = entries.find((e) => e.claim.includes("£84m"));
      expect(cash?.verdict).toBe("supported");
      expect(cash?.evidence?.documentId).toBe(q3Doc?.id);

      const margin = entries.find((e) => e.claim.includes("2.50%"));
      expect(margin?.verdict).toBe("unsupported");

      // Neither draft 1 nor draft 2 of the reviewed Document may ever appear in the model's search results.
      const toolText = JSON.stringify(
        model.doStreamCalls.flatMap((call) => call.prompt.filter((m) => m.role === "tool")),
      );
      expect(toolText).toContain('document=\\"Q3 Results\\"');
      expect(toolText).not.toContain("Facility amendment");
    } finally {
      await core.close();
    }
  });
});
