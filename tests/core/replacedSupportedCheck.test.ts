/**
 * Supported marks with confirmed `replaced` quotes (#4376):
 * - `report_check` confirms `replaced` quotes as Citations (found in their Document, not one of the
 *   supporting `cites` Documents), dropping invalid ones without failing the report.
 * - Check record (CSV and PDF HTML, EN and ZH) fills "What it says" and lists the replaced Document
 *   only when a supported mark has at least one visible confirmed `replaced` quote.
 * - Supported marks with an explanation and no confirmed `replaced` quote, or older stored marks,
 *   show no explanation line.
 * - A replaced Document behind a wall or outside reach hides the replaced quote, its Document name,
 *   and the explanation.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Editor } from "@tiptap/core";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { CLAIM_CHECK_MARK, type ClaimCheckAttributes, MIND_CONTENT_FIELD } from "../../src/core";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { readClaimCheck } from "../../src/shared/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { replyingModel } from "../helpers/models";

function structured<T>(result: unknown): T {
  const res = result as {
    isError?: boolean;
    structuredContent?: T;
    content?: { type: string; text?: string }[];
  };
  if (res.isError) {
    throw new Error(res.content?.map((c) => c.text ?? "").join("\n") || "MCP tool error");
  }
  if (res.structuredContent !== undefined) return res.structuredContent;
  const text = res.content?.find((c) => c.type === "text")?.text ?? "{}";
  return JSON.parse(text) as T;
}

function parseCsvRows(csv: string): Record<string, string>[] {
  const clean = csv.replace(/^\uFEFF/, "");
  const lines: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      lines.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    lines.push(row);
  }
  const headerIdx = lines.findIndex((cols) => cols[0] === "Kind" || cols[0] === "类型");
  if (headerIdx === -1) return [];
  const headers = lines[headerIdx] ?? [];
  return lines.slice(headerIdx + 1).map((cols) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] ?? "";
    });
    return obj;
  });
}

function extractHandles(text: string): string[] {
  return [...text.matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)].map((m) => m[0]);
}

describe("Supported marks with confirmed replaced quotes (#4376)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=dated-amendment report with confirmed replaced quote fills What it says and lists the replaced Document in EN and ZH CSV/PDF records, while supported without replaced, invalid/same-doc replaced, older stored marks, and walled/out-of-reach replaced Documents show no explanation or replaced leak (#4376); fails_when=confirmed replaced is dropped, unconfirmed/same-doc replaced is kept, restating supported leaks a line, or walled/out-of-reach replaced leaks
  test("confirms replaced quotes, gates walls and reach, and exports EN and ZH check records cleanly", async () => {
    const out = await createSourceFolder();
    const printed: { title: string; body: string }[] = [];
    const { core } = await startAgentsCore(replyingModel("OK"), {
      printer: {
        async print(doc) {
          printed.push({ title: doc.title, body: doc.body });
          return new Uint8Array([37, 80, 68, 70]);
        },
      },
    });
    await core.setOutputLocation(out);
    const sources = await createSourceFolder();
    const oldEstimatePath = await writeSourceFile(
      sources,
      "2025-Estimate.md",
      "# 2025 Budget Estimate\n\nThe 2025 estimate put Berth 4 upgrade costs at £2.4 million.\n",
    );
    const amendmentPath = await writeSourceFile(
      sources,
      "June-2026-Amendment.md",
      "# June 2026 Amendment\n\nThe June 2026 amendment sets the Berth 4 upgrade budget at £2.8 million. Berth 4 opens in October 2026.\n",
    );
    const [oldDoc, amendDoc] = await addAndProcess(core, [oldEstimatePath, amendmentPath]);
    if (!oldDoc || !amendDoc) throw new Error("Documents missing");

    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(oldDoc.id, folder.id);
    await core.assignDocumentGroup(amendDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    const sReplaced = "The Berth 4 upgrade budget is £2.8 million.";
    const sNoReplaced = "Berth 4 opens in October 2026.";
    const sSameDocReplaced = "The June 2026 amendment governs Berth 4 spending.";
    const sBadReplaced = "Berth 4 upgrade costs are capped at £2.8 million.";
    const sOlderMark = "Older stored supported sentence with restating explanation.";
    const reason = "The June 2026 amendment replaces the 2025 estimate of £2.4 million.";

    try {
      const created = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Berth 4 Review",
            folderId: folder.id,
            markdown: [sReplaced, sNoReplaced, sSameDocReplaced, sBadReplaced].join("\n\n"),
          },
        }),
      );
      const mind = { id: created.mindId };
      const client = await connectToMind(core, mind.id);
      try {
        client.doc.transact(() => {
          const frag = client.doc.getXmlFragment(MIND_CONTENT_FIELD);
          // Pre-existing v69-style stored Supported mark with says and no replaced.
          const oldP = new Y.XmlElement("paragraph");
          oldP.setAttribute("id", randomUUID());
          const oldT = new Y.XmlText();
          const legacyMark: ClaimCheckAttributes = {
            id: "legacy-supported",
            request: "legacy-req",
            action: "check-against-documents",
            state: "supported",
            reason: null,
            detail: null,
            providerId: "anthropic",
            modelId: "claude-sonnet-5-5",
            text: sOlderMark,
            evidence: {
              passageId: "p-legacy",
              documentId: amendDoc.id,
              documentName: amendDoc.name,
              contentHash: amendDoc.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: null,
              quote: "Berth 4 opens in October 2026.",
              check: "found",
              checkReason: null,
            },
            says: "Older restating explanation that must stay hidden.",
            unsupported: null,
            calculation: null,
            citedCaseUnchecked: false,
            citedCaseFound: false,
            scope: { folderId: folder.id, widened: false },
            versions: [{ documentId: amendDoc.id, contentHash: amendDoc.contentHash }],
            excluded: [],
            checkedAt: "2026-10-01T10:00:00.000Z",
          };
          oldT.insert(0, sOlderMark, { [CLAIM_CHECK_MARK]: legacyMark });
          oldP.insert(0, [oldT]);
          frag.insert(frag.length, [oldP]);
        });
        await client.settled();

        const readOld = structured<{ passages: { text: string }[] }>(
          await agent.callTool({
            name: "read_passages",
            arguments: { documentId: oldDoc.id, cited: true },
          }),
        );
        const readAmend = structured<{ passages: { text: string }[] }>(
          await agent.callTool({
            name: "read_passages",
            arguments: { documentId: amendDoc.id, cited: true },
          }),
        );
        const oldHandles = extractHandles(readOld.passages.map((p) => p.text).join("\n"));
        const amendHandles = extractHandles(readAmend.passages.map((p) => p.text).join("\n"));
        const oldHandle = oldHandles.find((_, i) => i === oldHandles.length - 1) ?? oldHandles[0];
        const amendHandle1 = amendHandles[amendHandles.length - 2] ?? amendHandles[0];
        const amendHandle2 = amendHandles[amendHandles.length - 1] ?? amendHandles[0];
        if (!oldHandle || !amendHandle1 || !amendHandle2) throw new Error("Missing handles");

        const taskRes = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: mind.id },
          }),
        );
        const nOf = (text: string) => {
          const hit = taskRes.sentences.find((s) => s.text === text);
          if (!hit) throw new Error(`Missing sentence in task: ${text}`);
          return hit.n;
        };

        const reportRes = structured<{ marked: number; unconfirmed: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: taskRes.task,
              results: [
                {
                  n: nOf(sReplaced),
                  verdict: "supported",
                  cites: [amendHandle1],
                  replaced: [oldHandle],
                  explanation: reason,
                },
                {
                  n: nOf(sNoReplaced),
                  verdict: "supported",
                  cites: [amendHandle2],
                  explanation: "Restates that Berth 4 opens in October 2026.",
                },
                {
                  n: nOf(sSameDocReplaced),
                  verdict: "supported",
                  cites: [amendHandle1],
                  replaced: [amendHandle2],
                  explanation: "Same-document replaced must be dropped.",
                },
                {
                  n: nOf(sBadReplaced),
                  verdict: "supported",
                  cites: [amendHandle1],
                  replaced: ["[:999.99zz]"],
                  explanation: "Unknown replaced handle must be dropped without failing report.",
                },
              ],
            },
          }),
        );
        expect(reportRes.marked).toBe(4);
        expect(reportRes.unconfirmed).toEqual([]);

        const opened = await core.openMind(mind.id);
        const inspectDoc = new Y.Doc();
        Y.applyUpdate(inspectDoc, opened.state);
        const marks = markedSentences(inspectDoc.getXmlFragment(MIND_CONTENT_FIELD));
        inspectDoc.destroy();
        const markFor = (text: string) => marks.find((m) => m.check.text === text)?.check;

        // 1. Confirmed replaced stored on sReplaced; dropped on all others.
        expect(markFor(sReplaced)?.replaced).toHaveLength(1);
        expect(markFor(sReplaced)?.replaced?.[0]?.documentId).toBe(oldDoc.id);
        expect(markFor(sNoReplaced)?.replaced).toBeUndefined();
        expect(markFor(sSameDocReplaced)?.replaced).toBeUndefined();
        expect(markFor(sBadReplaced)?.replaced).toBeUndefined();

        // 2. EN check record (CSV + PDF HTML).
        const enSaved = await core.saveCheckRecord(mind.id);
        expect(enSaved.status).toBe("saved");
        const enRows = parseCsvRows(
          readFileSync(join(out, "Check record – Berth 4 Review.csv"), "utf8"),
        );
        const enSentenceRow = (text: string) =>
          enRows.find((r) => r.Kind === "Sentence" && r.Sentence === text);
        expect(enSentenceRow(sReplaced)?.["What it says"]).toBe(reason);
        expect(enSentenceRow(sNoReplaced)?.["What it says"]).toBe("");
        expect(enSentenceRow(sSameDocReplaced)?.["What it says"]).toBe("");
        expect(enSentenceRow(sBadReplaced)?.["What it says"]).toBe("");
        expect(enSentenceRow(sOlderMark)?.["What it says"]).toBe("");

        const enReplacedRow = enRows.find(
          (r) => r.Kind === "Passage" && r.Sentence === sReplaced && r.Result === "Replaced",
        );
        expect(enReplacedRow?.Document).toContain("2025-Estimate");
        expect(enReplacedRow?.Quote).toContain("£2.4 million");
        expect(enRows.filter((r) => r.Result === "Replaced")).toHaveLength(1);

        const enHtml = printed.at(-1)?.body ?? "";
        const enBlock = (text: string) => {
          const at = enHtml.indexOf(text);
          expect(at).toBeGreaterThan(-1);
          return enHtml.slice(at, enHtml.indexOf("</div>", at));
        };
        expect(enBlock(sReplaced)).toContain(reason);
        expect(enBlock(sReplaced)).toContain("Replaced");
        expect(enBlock(sReplaced)).toContain("2025-Estimate");
        expect(enBlock(sNoReplaced)).not.toContain("What it says");
        expect(enBlock(sSameDocReplaced)).not.toContain("What it says");
        expect(enBlock(sBadReplaced)).not.toContain("What it says");
        expect(enBlock(sOlderMark)).not.toContain("What it says");

        // 3. ZH check record (CSV + PDF HTML).
        await core.updateSettings({ user: { language: "zh-CN" } });
        const zhSaved = await core.saveCheckRecord(mind.id);
        expect(zhSaved.status).toBe("saved");
        const zhRows = parseCsvRows(
          readFileSync(join(out, "核对记录 – Berth 4 Review.csv"), "utf8"),
        );
        const zhSentenceRow = (text: string) =>
          zhRows.find((r) => r.类型 === "句子" && r.句子 === text);
        expect(zhSentenceRow(sReplaced)?.文档所述).toBe(reason);
        expect(zhSentenceRow(sNoReplaced)?.文档所述).toBe("");
        expect(zhSentenceRow(sSameDocReplaced)?.文档所述).toBe("");
        expect(zhSentenceRow(sBadReplaced)?.文档所述).toBe("");
        expect(zhSentenceRow(sOlderMark)?.文档所述).toBe("");
        const zhReplacedRow = zhRows.find(
          (r) => r.类型 === "段落" && r.句子 === sReplaced && r.核对结果 === "已被替代",
        );
        expect(zhReplacedRow?.文档).toContain("2025-Estimate");

        const zhHtml = printed.at(-1)?.body ?? "";
        const zhBlock = (text: string) => {
          const at = zhHtml.indexOf(text);
          expect(at).toBeGreaterThan(-1);
          return zhHtml.slice(at, zhHtml.indexOf("</div>", at));
        };
        expect(zhBlock(sReplaced)).toContain(reason);
        expect(zhBlock(sReplaced)).toContain("已被替代");
        expect(zhBlock(sReplaced)).toContain("2025-Estimate");
        expect(zhBlock(sNoReplaced)).not.toContain("文档所述");
        await core.updateSettings({ user: { language: "en" } });

        // 4. Walled replaced Document: move oldDoc behind a walled Folder while amendDoc stays open.
        const walledOut = await createSourceFolder();
        await core.setOutputLocation(walledOut);
        const walledFolder = await core.createLibraryGroup({
          name: "Secret",
          description: "",
          keepInside: true,
        });
        await core.assignDocumentGroup(oldDoc.id, walledFolder.id);
        const walledSaved = await core.saveCheckRecord(mind.id);
        expect(walledSaved.status).toBe("saved");
        const walledCsv = readFileSync(
          join(walledOut, "Check record – Berth 4 Review.csv"),
          "utf8",
        );
        const walledRows = parseCsvRows(walledCsv);
        const walledSentence = walledRows.find(
          (r) => r.Kind === "Sentence" && r.Sentence === sReplaced,
        );
        expect(walledSentence?.Result).toBe("Supported");
        expect(walledSentence?.["What it says"]).toBe("");
        expect(walledCsv).not.toContain("2025-Estimate");
        expect(walledCsv).not.toContain("£2.4 million");
        expect(walledCsv).not.toContain(reason);
        expect(walledRows.filter((r) => r.Result === "Replaced")).toHaveLength(0);

        const walledHtml = printed.at(-1)?.body ?? "";
        expect(walledHtml).not.toContain("2025-Estimate");
        expect(walledHtml).not.toContain("£2.4 million");
        expect(walledHtml).not.toContain(reason);

        // 5. Out-of-reach replaced Document via check_mind (agent only given amendDoc's folder).
        const mindCheck = structured<{
          claims: {
            sentence: string;
            says: string | null;
            document: string | null;
            quote: string | null;
          }[];
        }>(await agent.callTool({ name: "check_mind", arguments: { mindId: mind.id } }));
        const serialized = JSON.stringify(mindCheck);
        expect(serialized).not.toContain("2025-Estimate");
        expect(serialized).not.toContain("£2.4 million");
        expect(serialized).not.toContain(reason);
      } finally {
        client.doc.destroy();
      }
    } finally {
      await agent.close();
      core.close();
    }
  }, 60_000);

  // protects=ProseMirror mark schema keeps `replaced` through serialization and edits so typing does not strip it (#4376); fails_when=claimCheckAttrs omits replaced and ProseMirror drops it
  test("ProseMirror claimCheck mark preserves replaced across round-trips", () => {
    const replacedCitation = {
      passageId: "p-old",
      documentId: "doc-old",
      documentName: "2025-Estimate.md",
      contentHash: "h-old",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "The 2025 estimate was £2.4 million.",
      check: "found" as const,
      checkReason: null,
    };
    const markAttrs: ClaimCheckAttributes = {
      id: "chk-1",
      request: "req-1",
      action: "check-against-documents",
      state: "supported",
      reason: null,
      detail: null,
      providerId: null,
      modelId: "claude-sonnet-5-5",
      agent: "Claude Code",
      text: "The budget is £2.8 million.",
      evidence: { ...replacedCitation, documentId: "doc-new", documentName: "2026-Amendment.md" },
      replaced: [replacedCitation],
      says: "The June 2026 amendment replaces the 2025 estimate of £2.4 million.",
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: false },
      versions: [{ documentId: "doc-new", contentHash: "h-new" }],
      excluded: [],
      checkedAt: "2026-12-01T10:00:00.000Z",
    };
    const editor = new Editor({
      extensions: noteExtensions(),
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "The budget is £2.8 million.",
                marks: [{ type: CLAIM_CHECK_MARK, attrs: markAttrs }],
              },
            ],
          },
        ],
      },
    });
    try {
      const json = editor.getJSON();
      const firstMark = json.content?.[0]?.content?.[0]?.marks?.[0]?.attrs;
      const parsed = readClaimCheck(firstMark);
      expect(parsed?.replaced).toEqual([replacedCitation]);
    } finally {
      editor.destroy();
    }
  });

  // protects=a quote listed in both cites and replaced moves to replaced when support remains, stays as support when only in cites, and keeps support while dropping replaced when it is the sole cite (#4376); fails_when=dual-listed older quote stays in supporting cites, sole-cite replaced leaves no support, or cites-only older quote gains a replaced row
  test("moves a dual-listed older quote out of cites into replaced, while keeping cites-only and sole-cite reports intact", async () => {
    const out = await createSourceFolder();
    const { core } = await startAgentsCore(replyingModel("OK"), {
      printer: {
        async print() {
          return new Uint8Array([37, 80, 68, 70]);
        },
      },
    });
    await core.setOutputLocation(out);
    const sources = await createSourceFolder();
    const oldFile = await writeSourceFile(
      sources,
      "2025-Estimate.md",
      "# 2025 Estimate\n\nThe 2025 estimate put Berth 4 upgrade costs at £2.4 million.\n",
    );
    const amendFile = await writeSourceFile(
      sources,
      "June-2026-Amendment.md",
      "# June 2026 Amendment\n\nBerth 4 upgrade budget is revised to £2.8 million, superseding the 2025 estimate.\n",
    );
    const [oldDoc, amendDoc] = await addAndProcess(core, [oldFile, amendFile]);
    if (!oldDoc || !amendDoc) throw new Error("Missing seeded Documents");

    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(oldDoc.id, folder.id);
    await core.assignDocumentGroup(amendDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const sBoth = "The Berth 4 upgrade budget is £2.8 million.";
      const sCitesOnly = "The revised Berth 4 budget is £2.8 million.";
      const sSoleCite = "The earlier Berth 4 estimate was £2.4 million.";
      const reason = "The June 2026 amendment replaces the 2025 estimate of £2.4 million.";

      const created = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Berth 4 Dual List",
            folderId: folder.id,
            markdown: [sBoth, sCitesOnly, sSoleCite].join("\n\n"),
          },
        }),
      );
      const readOld = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: oldDoc.id, cited: true },
        }),
      );
      const readAmend = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: amendDoc.id, cited: true },
        }),
      );
      const oldHandle = extractHandles(readOld.passages.map((p) => p.text).join("\n")).at(-1);
      const amendHandle = extractHandles(readAmend.passages.map((p) => p.text).join("\n")).at(-1);
      if (!oldHandle || !amendHandle) throw new Error("Missing handles");

      const taskRes = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: created.mindId },
        }),
      );
      const nOf = (text: string) => {
        const hit = taskRes.sentences.find((s) => s.text === text);
        if (!hit) throw new Error(`Missing sentence in task: ${text}`);
        return hit.n;
      };

      const reportRes = structured<{ marked: number; unconfirmed: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: created.mindId,
            task: taskRes.task,
            results: [
              {
                n: nOf(sBoth),
                verdict: "supported",
                cites: [amendHandle, oldHandle],
                replaced: [oldHandle],
                explanation: reason,
              },
              {
                n: nOf(sCitesOnly),
                verdict: "supported",
                cites: [amendHandle, oldHandle],
                explanation: "Older quote only in cites stays supporting.",
              },
              {
                n: nOf(sSoleCite),
                verdict: "supported",
                cites: [oldHandle],
                replaced: [oldHandle],
                explanation: "Sole cite also in replaced must stay supporting.",
              },
            ],
          },
        }),
      );
      expect(reportRes.marked).toBe(3);
      expect(reportRes.unconfirmed).toEqual([]);

      const opened = await core.openMind(created.mindId);
      const inspectDoc = new Y.Doc();
      Y.applyUpdate(inspectDoc, opened.state);
      const marks = markedSentences(inspectDoc.getXmlFragment(MIND_CONTENT_FIELD));
      inspectDoc.destroy();
      const markFor = (text: string) => marks.find((m) => m.check.text === text)?.check;

      // 1. Dual-listed older quote moved out of supporting cites into replaced only.
      const bothMark = markFor(sBoth);
      expect(bothMark?.state).toBe("supported");
      expect(bothMark?.evidence?.documentId).toBe(amendDoc.id);
      expect(bothMark?.parts?.[0]?.evidence.map((c) => c.documentId)).toEqual([amendDoc.id]);
      expect(bothMark?.replaced).toHaveLength(1);
      expect(bothMark?.replaced?.[0]?.documentId).toBe(oldDoc.id);

      // 2. Older quote only in cites stays unchanged (both as supporting evidence, no replaced).
      const citesOnlyMark = markFor(sCitesOnly);
      expect(citesOnlyMark?.state).toBe("supported");
      expect(citesOnlyMark?.parts?.[0]?.evidence.map((c) => c.documentId)).toEqual([
        amendDoc.id,
        oldDoc.id,
      ]);
      expect(citesOnlyMark?.replaced).toBeUndefined();

      // 3. Sole cite also listed in replaced keeps the cite as support and drops replaced.
      const soleMark = markFor(sSoleCite);
      expect(soleMark?.state).toBe("supported");
      expect(soleMark?.evidence?.documentId).toBe(oldDoc.id);
      expect(soleMark?.replaced).toBeUndefined();

      // 4. Check record shows oldDoc under Replaced ONLY for sBoth, and no line for sCitesOnly/sSoleCite.
      const saved = await core.saveCheckRecord(created.mindId);
      expect(saved.status).toBe("saved");
      const rows = parseCsvRows(
        readFileSync(join(out, "Check record – Berth 4 Dual List.csv"), "utf8"),
      );
      const sentenceRow = (text: string) =>
        rows.find((r) => r.Kind === "Sentence" && r.Sentence === text);
      expect(sentenceRow(sBoth)?.Document).toContain("June-2026-Amendment");
      expect(sentenceRow(sBoth)?.["What it says"]).toBe(reason);
      expect(
        rows
          .filter((r) => r.Sentence === sBoth && r.Kind === "Passage")
          .map((r) => ({
            result: r.Result,
            doc: r.Document,
          })),
      ).toEqual([{ result: "Replaced", doc: expect.stringContaining("2025-Estimate") }]);

      expect(sentenceRow(sCitesOnly)?.["What it says"]).toBe("");
      expect(sentenceRow(sSoleCite)?.["What it says"]).toBe("");
      expect(rows.filter((r) => r.Result === "Replaced")).toHaveLength(1);
    } finally {
      await agent.close();
      core.close();
    }
  }, 60_000);
});
