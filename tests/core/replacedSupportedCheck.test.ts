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
import { resolveReportResultCites } from "../../src/core/agents/reportCheckInputs";
import { classifyReportEvidence } from "../../src/core/agents/reportCiteOutcome";
import { separateReplacedFromEvidence } from "../../src/core/answers/checks/outsideReplaced";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { recordCheckRead } from "../../src/shared/checkRead";
import { readClaimCheck } from "../../src/shared/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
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

async function checkTaskWithoutTitle(
  agent: Awaited<ReturnType<typeof connectLegacyAgent>>,
  mindId: string,
  title: string,
) {
  const read = async () =>
    structured<{ task: string; sentences: { n: number; text: string }[] }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
  const first = await read();
  const heading = first.sentences.find((sentence) => sentence.text === title);
  if (!heading) return first;
  await agent.callTool({
    name: "report_check",
    arguments: {
      mindId,
      task: first.task,
      results: [{ n: heading.n, verdict: "nothing to check" }],
    },
  });
  return read();
}

describe("Supported marks with confirmed replaced quotes (#4376)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=dated-amendment report with confirmed replaced quote fills What it says and lists the replaced Document in EN and ZH CSV/PDF records, while supported without replaced, invalid/same-doc replaced, older stored marks, and walled/out-of-reach replaced Documents show no explanation or replaced leak (#4376); fails_when=confirmed replaced is dropped, unconfirmed/same-doc replaced is kept, restating supported leaks a line, or walled/out-of-reach replaced leaks
  test("confirms replaced quotes, gates walls and reach, and exports EN and ZH check records cleanly", async () => {
    const out = await createSourceFolder();
    const printed: { title: string; body: string }[] = [];
    const { core } = await startAgentsCore(checkingModel({}), {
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

        const reportRes = structured<{
          marked: number;
          unconfirmed: number[];
          unreported: number[];
          task?: string;
          sentences?: { n: number; text: string }[];
          how?: string;
          next: string | null;
        }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: taskRes.task,
              results: [
                ...taskRes.sentences
                  .filter((sentence) => sentence.text === "Berth 4 Review")
                  .map(({ n }) => ({ n, verdict: "nothing to check" })),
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
                  explanation: "Unknown replaced handle stays unmarked via unknownCites.",
                },
              ],
            },
          }),
        );
        // Made-up replaced handle stays unmarked (#4040 / #4376 item 2) and is handed back on the
        // next page; same-doc replaced is confirmed and dropped silently with no word to the AI.
        expect(reportRes.marked).toBe(3);
        expect(reportRes.unconfirmed).toEqual([]);
        expect(reportRes.unreported).toEqual([nOf(sBadReplaced)]);
        expect(reportRes.sentences?.map((s) => s.text)).toEqual([sBadReplaced]);
        expect(reportRes.how).toContain("wasn’t marked because its Citations aren’t known");
        expect(reportRes.next).not.toContain(`Sentence ${nOf(sSameDocReplaced)}`);
        expect(reportRes.next).not.toContain(`Sentence ${nOf(sReplaced)}`);

        const openedBeforeRetry = await core.openMind(mind.id);
        const inspectBeforeRetry = new Y.Doc();
        Y.applyUpdate(inspectBeforeRetry, openedBeforeRetry.state);
        const marksBeforeRetry = markedSentences(
          inspectBeforeRetry.getXmlFragment(MIND_CONTENT_FIELD),
        );
        inspectBeforeRetry.destroy();
        expect(marksBeforeRetry.find((m) => m.check.text === sBadReplaced)).toBeUndefined();

        // Retry the handed-back sentence cleanly without the invalid replaced handle.
        const retryRes = structured<{ marked: number; unconfirmed: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: mind.id,
              task: reportRes.task ?? "",
              results: [
                {
                  n: reportRes.sentences?.[0]?.n ?? 1,
                  verdict: "supported",
                  cites: [amendHandle1],
                  explanation: "Confirmed without invalid replaced handle.",
                },
              ],
            },
          }),
        );
        expect(retryRes.marked).toBe(1);
        expect(retryRes.unconfirmed).toEqual([]);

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
        // ADR-0012 / #4376 item 4: keeps the "Passage | | Kept inside its Folder" row matching Contradicted.
        expect(
          walledRows.some(
            (r) =>
              r.Kind === "Passage" &&
              r.Sentence === sReplaced &&
              r.Result === "" &&
              r.Document === "Kept inside its Folder",
          ),
        ).toBe(true);

        const walledHtml = printed.at(-1)?.body ?? "";
        expect(walledHtml).not.toContain("2025-Estimate");
        expect(walledHtml).not.toContain("£2.4 million");
        expect(walledHtml).not.toContain(reason);
        expect(walledHtml).toContain("Kept inside its Folder");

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
        expect(serialized).not.toContain("Kept inside");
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

  // protects=a standing connection's unknown read set withholds Supported and Contradicted explanations once Annex W goes behind a wall (including on a duplicated Note), while a known-read check keeps its Supported explanation under empty/unrelated walls, a walled supporting Document shows "Kept inside {Folder}" with blank quote/file/says, and a deleted replaced Document keeps Supported and its explanation (#4376 items 1, 5, 6); fails_when=Annex W words leak into CSV/PDF/duplicate, a known-read check is hidden by an unrelated wall, a deleted replaced Document turns stale or drops explanation, or a walled supporting Document leaks
  test("withholds standing-connection Annex W probe on Supported and Contradicted, keeps known-read explanation under unrelated walls, and handles deleted replaced and walled supporting Documents (#4376)", async () => {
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
    const annexWFile = await writeSourceFile(
      sources,
      "Annex-W.md",
      "# Annex W\n\nANNEX-W-SECRET-847 reserves £400k for Berth 4 contingencies.\n",
    );
    const unrelatedFile = await writeSourceFile(
      sources,
      "Private-HR.md",
      "# Private HR\n\nAnnual staff review schedule.\n",
    );
    const [oldDoc, amendDoc, annexW, unrelatedDoc] = await addAndProcess(core, [
      oldFile,
      amendFile,
      annexWFile,
      unrelatedFile,
    ]);
    if (!oldDoc || !amendDoc || !annexW || !unrelatedDoc) throw new Error("Missing Documents");

    const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(oldDoc.id, harbour.id);
    await core.assignDocumentGroup(amendDoc.id, harbour.id);
    await core.assignDocumentGroup(annexW.id, harbour.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [harbour.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const sSup = "The Berth 4 upgrade budget is £2.8 million.";
    const sContra = "The Berth 4 upgrade budget is £1.9 million.";
    const supReason = "June 2026 replaces 2025, matching ANNEX-W-SECRET-847.";
    const contraReason = "June 2026 states £2.8m, matching ANNEX-W-SECRET-847.";
    try {
      // Standing AI reads Annex W in Harbour and repeats its words in both Supported and Contradicted explanations.
      const readAnnex = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: annexW.id, cited: true },
        }),
      );
      expect(readAnnex.passages.map((p) => p.text).join("\n")).toContain("ANNEX-W-SECRET-847");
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

      const created = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Annex W Probe",
            folderId: harbour.id,
            markdown: `${sSup}\n\n${sContra}`,
          },
        }),
      );
      const taskRes = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: created.mindId },
        }),
      );
      const reported = structured<{ marked: number; unconfirmed: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: created.mindId,
            task: taskRes.task,
            results: [
              {
                n: taskRes.sentences.find((s) => s.text === sSup)?.n ?? 1,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [oldHandle],
                explanation: supReason,
              },
              {
                n: taskRes.sentences.find((s) => s.text === sContra)?.n ?? 2,
                verdict: "contradicted",
                cites: [amendHandle],
                explanation: contraReason,
              },
            ],
          },
        }),
      );
      expect(reported.marked).toBe(2);
      expect(reported.unconfirmed).toEqual([]);

      // Before wall: Annex W words appear in CSV & PDF.
      const openOut = await createSourceFolder();
      await core.setOutputLocation(openOut);
      expect((await core.saveCheckRecord(created.mindId)).status).toBe("saved");
      expect(readFileSync(join(openOut, "Check record – Annex W Probe.csv"), "utf8")).toContain(
        "ANNEX-W-SECRET-847",
      );

      // User keeps Annex W inside a walled Folder -> CSV, PDF, and duplicated Note's record all hide Annex W words.
      const secret = await core.createLibraryGroup({
        name: "Secret",
        description: "",
        keepInside: true,
      });
      await core.assignDocumentGroup(annexW.id, secret.id);

      const probeOut = await createSourceFolder();
      await core.setOutputLocation(probeOut);
      expect((await core.saveCheckRecord(created.mindId)).status).toBe("saved");
      const probeCsv = readFileSync(join(probeOut, "Check record – Annex W Probe.csv"), "utf8");
      const probeHtml = printed.at(-1)?.body ?? "";
      expect(probeCsv).not.toContain("ANNEX-W-SECRET-847");
      expect(probeHtml).not.toContain("ANNEX-W-SECRET-847");
      const probeRows = parseCsvRows(probeCsv);
      expect(
        probeRows.find((r) => r.Kind === "Sentence" && r.Sentence === sSup)?.["What it says"],
      ).toBe("");
      expect(
        probeRows.find((r) => r.Kind === "Sentence" && r.Sentence === sContra)?.["What it says"],
      ).not.toContain("ANNEX-W-SECRET-847");

      // Duplicated Note's check record also withholds Annex W words.
      const dup = await core.duplicateMind(created.mindId);
      const dupOut = await createSourceFolder();
      await core.setOutputLocation(dupOut);
      const dupSaved = await core.saveCheckRecord(dup.id);
      if (dupSaved.status !== "saved") throw new Error("Expected duplicated check record saved");
      const dupCsv = readFileSync(
        join(dupOut, `${dupSaved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
        "utf8",
      );
      expect(dupCsv).not.toContain("ANNEX-W-SECRET-847");
      expect(printed.at(-1)?.body ?? "").not.toContain("ANNEX-W-SECRET-847");

      // Known-read check (Check button / Note conversation): empty or unrelated kept-inside Folders hide nothing.
      await core.createLibraryGroup({ name: "Empty Vault", description: "", keepInside: true });
      const hrVault = await core.createLibraryGroup({
        name: "HR Vault",
        description: "",
        keepInside: true,
      });
      await core.assignDocumentGroup(unrelatedDoc.id, hrVault.id);
      const client = await connectToMind(core, created.mindId);
      try {
        const reqs = markedSentences(client.blocks).map((m) => m.check.request);
        const req = reqs[0] ?? "";
        recordCheckRead(client.doc, req, [amendDoc.id, oldDoc.id], new Set(reqs));
        await client.settled();
      } finally {
        client.doc.destroy();
      }
      await core.setOutputLocation(out);
      expect((await core.saveCheckRecord(created.mindId)).status).toBe("saved");
      const knownRows = parseCsvRows(
        readFileSync(join(out, "Check record – Annex W Probe.csv"), "utf8"),
      );
      expect(
        knownRows.find((r) => r.Kind === "Sentence" && r.Sentence === sSup)?.["What it says"],
      ).toBe(supReason);
      expect(
        knownRows.some(
          (r) =>
            r.Kind === "Passage" &&
            r.Sentence === sSup &&
            r.Result === "Replaced" &&
            r.Document?.includes("2025-Estimate"),
        ),
      ).toBe(true);
      expect(printed.at(-1)?.body ?? "").toContain(supReason);

      // Item 6: Supporting Document kept inside Secret, replaced Document open.
      await core.assignDocumentGroup(amendDoc.id, secret.id);
      const walledSupOut = await createSourceFolder();
      await core.setOutputLocation(walledSupOut);
      expect((await core.saveCheckRecord(created.mindId)).status).toBe("saved");
      const walledSupCsv = readFileSync(
        join(walledSupOut, "Check record – Annex W Probe.csv"),
        "utf8",
      );
      const walledSupRows = parseCsvRows(walledSupCsv);
      const walledSupSentence = walledSupRows.find(
        (r) => r.Kind === "Sentence" && r.Sentence === sSup,
      );
      expect(walledSupSentence?.Result).toBe("Supported");
      expect(walledSupSentence?.Document).toBe("Kept inside its Folder");
      expect(walledSupSentence?.Quote).toBe("");
      expect(walledSupSentence?.["What it says"]).toBe("");
      expect(walledSupCsv).not.toContain("June-2026-Amendment");
      expect(walledSupCsv).not.toContain(supReason);

      // Item 5: Restore supporting Document open, remove walls, delete replaced Document -> Supported & explanation stay.
      await core.assignDocumentGroup(amendDoc.id, harbour.id);
      for (const group of (await core.getLibrary()).groups) {
        if (group.keepInside) {
          await core.updateLibraryGroup(group.id, {
            name: group.name,
            description: group.description,
            keepInside: false,
          });
        }
      }
      await core.deleteDocument(oldDoc.id);
      const deletedOut = await createSourceFolder();
      await core.setOutputLocation(deletedOut);
      expect((await core.saveCheckRecord(created.mindId)).status).toBe("saved");
      const deletedRows = parseCsvRows(
        readFileSync(join(deletedOut, "Check record – Annex W Probe.csv"), "utf8"),
      );
      const deletedSentence = deletedRows.find((r) => r.Kind === "Sentence" && r.Sentence === sSup);
      expect(deletedSentence?.Result).toBe("Supported");
      expect(deletedSentence?.["What it says"]).toBe(supReason);
      const deletedReplaced = deletedRows.find(
        (r) => r.Kind === "Passage" && r.Sentence === sSup && r.Result === "Replaced",
      );
      expect(deletedReplaced?.Document).toContain("2025-Estimate");
      expect(deletedReplaced?.Quote).toContain("£2.4 million");
    } finally {
      await agent.close();
      core.close();
    }
  }, 60_000);

  // protects=unconfirmed replaced entries route through the existing #4040 unconfirmed/unknownCites/changedCites path with sayAgain gating and no new instruction text, while same-Document and out-of-scope replaced land as Supported without asking to report again (#4376 item 2); fails_when=bad replaced marks Supported anyway, changed/unknown replaced skips citeLines, or same-doc/out-of-scope asks to retry
  test("routes unconfirmed replaced quotes through existing unknownCites/changedCites/unconfirmed paths in EN and ZH without asking to retry same-doc or out-of-scope", async () => {
    const { core } = await startAgentsCore(replyingModel("OK"));
    const sources = await createSourceFolder();
    const amendFile = await writeSourceFile(
      sources,
      "June-2026-Amendment.md",
      "# June 2026 Amendment\n\nBerth 4 upgrade budget is revised to £2.8 million.\n",
    );
    const oldFile = await writeSourceFile(
      sources,
      "2025-Estimate.md",
      "# 2025 Estimate\n\nThe 2025 estimate put Berth 4 upgrade costs at £2.4 million.\n",
    );
    const otherFile = await writeSourceFile(
      sources,
      "Outside-Scope.md",
      "# Outside Scope\n\nEarlier note put Berth 4 costs at £2.1 million.\n",
    );
    const deletedFile = await writeSourceFile(
      sources,
      "2024-Archive.md",
      "# 2024 Archive\n\nThe 2024 archive put Berth 4 costs at £2.0 million.\n",
    );
    const notCitedFile = await writeSourceFile(
      sources,
      "2023-Draft.md",
      "# 2023 Draft\n\nThe 2023 draft put Berth 4 costs at £1.8 million.\n",
    );
    const [amendDoc, oldDoc, otherDoc, deletedDoc, notCitedDoc] = await addAndProcess(core, [
      amendFile,
      oldFile,
      otherFile,
      deletedFile,
      notCitedFile,
    ]);
    if (!amendDoc || !oldDoc || !otherDoc || !deletedDoc || !notCitedDoc) {
      throw new Error("Missing Documents");
    }

    const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    await core.assignDocumentGroup(amendDoc.id, harbour.id);
    await core.assignDocumentGroup(oldDoc.id, harbour.id);
    await core.assignDocumentGroup(deletedDoc.id, harbour.id);
    await core.assignDocumentGroup(notCitedDoc.id, harbour.id);
    await core.assignDocumentGroup(otherDoc.id, otherFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [harbour.id, otherFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const sOutOfScope = "The Berth 4 upgrade budget is £2.8 million.";
      const sSameDoc = "Berth 4 upgrade funding stands at £2.8 million.";
      const sBadHandle = "Berth 4 upgrade spending is capped at £2.8 million.";
      const sChangedHandle = "Berth 4 total capital spend is £2.8 million.";
      const sDeletedReplaced = "Berth 4 phase one spend is £2.8 million.";
      const sNotFoundReplaced = "Berth 4 approved allocation is £2.8 million.";
      const created = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Replaced Feedback",
            folderId: harbour.id,
            markdown: [
              sOutOfScope,
              sSameDoc,
              sBadHandle,
              sChangedHandle,
              sDeletedReplaced,
              sNotFoundReplaced,
            ].join("\n\n"),
          },
        }),
      );
      const readAmend = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: amendDoc.id, cited: true },
        }),
      );
      const readOld = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: oldDoc.id, cited: true },
        }),
      );
      const readOther = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: otherDoc.id, cited: true },
        }),
      );
      const readDeleted = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: deletedDoc.id, cited: true },
        }),
      );
      const readNotCited = structured<{ passages: { passageId: string; text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: notCitedDoc.id, cited: true },
        }),
      );
      const amendHandle = extractHandles(readAmend.passages.map((p) => p.text).join("\n")).at(-1);
      const staleOldHandle = extractHandles(readOld.passages.map((p) => p.text).join("\n")).at(-1);
      const otherHandle = extractHandles(readOther.passages.map((p) => p.text).join("\n")).at(-1);
      const deletedHandle = extractHandles(readDeleted.passages.map((p) => p.text).join("\n")).at(
        -1,
      );
      const notCitedPassageId = readNotCited.passages[0]?.passageId ?? "";
      const citedNotCited = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: {
            citations: [
              {
                passageId: notCitedPassageId,
                quote: "The 2023 draft put Berth 4 costs at £1.8 million.",
              },
            ],
          },
        }),
      );
      const notFoundToken = citedNotCited.citations[0]?.cite ?? "";
      if (!amendHandle || !staleOldHandle || !otherHandle || !deletedHandle || !notFoundToken) {
        throw new Error("Missing handles");
      }

      // Edit oldDoc on disk (changed-cite), delete deletedDoc (document-removed), and mark
      // notCitedDoc notCited (not-found via outcomeFromKeptToken).
      await writeSourceFile(
        sources,
        "2025-Estimate.md",
        "# 2025 Estimate (Revised)\n\nThe revised 2025 estimate put Berth 4 costs at £2.5 million.\n",
      );
      await addAndProcess(core, [oldFile]);
      await core.deleteDocument(deletedDoc.id);
      await core.setNotCited(notCitedDoc.id, true);

      const taskEn = await checkTaskWithoutTitle(agent, created.mindId, "Replaced Feedback");
      const enReport = structured<{
        marked: number;
        unconfirmed: number[];
        unreported: number[];
        sentences?: { n: number; text: string }[];
        how?: string;
        next: string | null;
      }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: created.mindId,
            task: taskEn.task,
            results: [
              {
                n: 1,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [otherHandle],
                explanation: "Out-of-scope replaced Document.",
              },
              {
                n: 2,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [amendHandle],
                explanation: "Same-document replaced.",
              },
              {
                n: 3,
                verdict: "supported",
                cites: [amendHandle],
                replaced: ["[:999.99zz]"],
                explanation: "Made-up replaced handle.",
              },
              {
                n: 4,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [staleOldHandle],
                explanation: "Changed replaced handle.",
              },
              {
                n: 5,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [deletedHandle],
                explanation: "Deleted replaced Document handle.",
              },
              {
                n: 6,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [notFoundToken],
                explanation: "Not-found replaced cite.",
              },
            ],
          },
        }),
      );
      // 1 (out-of-scope) and 2 (same-doc) land Supported with no ask to retry; 1 gets an
      // informational reply line saying its replaced quote was outside the Note's Search scope
      // (while 2 stays silent); 3 (unknownCites), 4 (changedCites), 5 (deleted Document ->
      // unconfirmed), and 6 (not-found -> unconfirmed) all stay unmarked and are handed back on
      // the next page under sayAgain gating.
      expect(enReport.marked).toBe(2);
      expect(enReport.unconfirmed).toEqual([5, 6]);
      expect(enReport.unreported).toEqual([3, 4]);
      expect(enReport.sentences?.map((s) => s.text)).toEqual([
        sBadHandle,
        sChangedHandle,
        sDeletedReplaced,
        sNotFoundReplaced,
      ]);
      expect(enReport.how).toContain("Sentence 1 wasn’t marked because its Citations aren’t known");
      expect(enReport.how).toContain("Sentence 2 wasn’t marked because that passage in");
      expect(enReport.how).toContain("Sentences 1, 2, 3, 4 come first");
      expect(enReport.next).toContain(
        "A replaced quote for sentence 1 wasn’t kept because its Document is outside this note’s Search scope. Nothing more is needed for it.",
      );
      expect(enReport.next).not.toContain("sentence 2");
      expect(enReport.next).not.toContain("Sentence 2");
      expect(enReport.next).not.toContain("Sentence 3");
      expect(enReport.next).not.toContain("Sentence 4");
      expect(enReport.next).not.toContain("Sentence 5");
      expect(enReport.next).not.toContain("Sentence 6");

      const openedEn = await core.openMind(created.mindId);
      const inspectEn = new Y.Doc();
      Y.applyUpdate(inspectEn, openedEn.state);
      const enMarks = markedSentences(inspectEn.getXmlFragment(MIND_CONTENT_FIELD));
      inspectEn.destroy();
      expect(enMarks.map((m) => m.check.text)).toEqual([sOutOfScope, sSameDoc]);

      // English plural: two sentences with out-of-scope replaced quotes get the plural line.
      const createdEnPlural = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Replaced Feedback EN Plural",
            folderId: harbour.id,
            markdown: [
              sOutOfScope,
              "Berth 4 upgrade funding stands at £2.8 million under the amendment.",
            ].join("\n\n"),
          },
        }),
      );
      const taskEnPlural = await checkTaskWithoutTitle(
        agent,
        createdEnPlural.mindId,
        "Replaced Feedback EN Plural",
      );
      const enPlural = structured<{
        marked: number;
        unconfirmed: number[];
        unreported: number[];
        next: string | null;
      }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: createdEnPlural.mindId,
            task: taskEnPlural.task,
            results: [
              {
                n: 1,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [otherHandle],
                explanation: "Out-of-scope replaced Document.",
              },
              {
                n: 2,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [otherHandle],
                explanation: "Second out-of-scope replaced Document.",
              },
            ],
          },
        }),
      );
      expect(enPlural.marked).toBe(2);
      expect(enPlural.unconfirmed).toEqual([]);
      expect(enPlural.unreported).toEqual([]);
      expect(enPlural.next).toContain(
        "Replaced quotes for sentences 1, 2 weren’t kept because their Documents are outside this note’s Search scope. Nothing more is needed for them.",
      );

      // Simplified Chinese: made-up replaced handle uses existing unknownCites.one Chinese wording,
      // and out-of-scope replaced quotes report both singular and plural Chinese scope-drop lines.
      await core.updateSettings({ user: { language: "zh-CN" } });
      const createdZh = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Replaced Feedback ZH",
            folderId: harbour.id,
            markdown: [sOutOfScope, sBadHandle].join("\n\n"),
          },
        }),
      );
      const taskZh = await checkTaskWithoutTitle(agent, createdZh.mindId, "Replaced Feedback ZH");
      const zhReport = structured<{
        marked: number;
        unconfirmed: number[];
        unreported: number[];
        how?: string;
        next: string | null;
      }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: createdZh.mindId,
            task: taskZh.task,
            results: [
              {
                n: 1,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [otherHandle],
                explanation: "Out-of-scope replaced Document.",
              },
              {
                n: 2,
                verdict: "supported",
                cites: [amendHandle],
                replaced: ["[:999.99zz]"],
                explanation: "Made-up replaced handle.",
              },
            ],
          },
        }),
      );
      expect(zhReport.marked).toBe(1);
      expect(zhReport.unreported).toEqual([2]);
      expect(zhReport.unconfirmed).toEqual([]);
      expect(zhReport.how).toContain("第 1 句未标记，因为所给引用不在记录中");
      expect(zhReport.next).toContain(
        "第 1 句的旧版引文未保留，因为该文档在这篇笔记的搜索范围之外。这句无需再做什么。",
      );

      // Simplified Chinese plural: two sentences with out-of-scope replaced quotes get the plural line.
      const createdZhPlural = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Replaced Feedback ZH Plural",
            folderId: harbour.id,
            markdown: [
              sOutOfScope,
              "Berth 4 upgrade funding stands at £2.8 million under the amendment.",
            ].join("\n\n"),
          },
        }),
      );
      const taskZhPlural = await checkTaskWithoutTitle(
        agent,
        createdZhPlural.mindId,
        "Replaced Feedback ZH Plural",
      );
      const zhPlural = structured<{
        marked: number;
        unconfirmed: number[];
        unreported: number[];
        next: string | null;
      }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: createdZhPlural.mindId,
            task: taskZhPlural.task,
            results: [
              {
                n: 1,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [otherHandle],
                explanation: "Out-of-scope replaced Document.",
              },
              {
                n: 2,
                verdict: "supported",
                cites: [amendHandle],
                replaced: [otherHandle],
                explanation: "Second out-of-scope replaced Document.",
              },
            ],
          },
        }),
      );
      expect(zhPlural.marked).toBe(2);
      expect(zhPlural.unconfirmed).toEqual([]);
      expect(zhPlural.unreported).toEqual([]);
      expect(zhPlural.next).toContain(
        "第 1、2 句的旧版引文未保留，因为这些文档在这篇笔记的搜索范围之外。这些句子无需再做什么。",
      );
    } finally {
      await agent.close();
      core.close();
    }
  }, 60_000);

  // protects=resolveReportResultCites flags unparsable replaced entries, classifyReportEvidence routes altered { file, quote } replaced to replacedUnconfirmed, and separateReplacedFromEvidence drops sole-cite overlap while moving dual-listed overlap (#4376 item 4); fails_when=malformed replaced is silent or same-quote separation fails
  test("replaced input helpers catch malformed and overlapping entries (#4376)", () => {
    // 1. Unparsable replaced count + altered { file, quote } classification.
    const parsed = resolveReportResultCites(
      {
        cites: ["[:1.1aa]"],
        replaced: ["", "   ", { file: "", quote: "x" }, 42],
      },
      () => ({ kind: "not-found" }),
    );
    expect(parsed.replaced).toEqual([]);
    expect(parsed.replacedMalformed).toBe(true);

    const citeA = {
      passageId: "p-a",
      documentId: "doc-a",
      documentName: "A.md",
      contentHash: "ha",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Quote A.",
      check: "found" as const,
      checkReason: null,
    };
    const citeB = { ...citeA, passageId: "p-b", documentId: "doc-b", quote: "Quote B." };
    const classifiedAltered = classifyReportEvidence({
      verdict: "supported",
      cited: [citeA],
      outcomes: [{ kind: "found", citation: citeA }],
      replacedOutcomes: [{ kind: "not-found" }],
      replacedMalformed: false,
      workingOutcomes: [],
      workingFailed: false,
      run: undefined,
    });
    expect(classifiedAltered.replacedUnconfirmed).toBe(true);
    expect(classifiedAltered.evidenceProblem).toBeUndefined();

    // 2. separateReplacedFromEvidence same-quote drop (sole cite vs dual-listed with other support).
    const sole = separateReplacedFromEvidence("supported", [citeA], [citeA]);
    expect(sole.evidence).toEqual([citeA]);
    expect(sole.replaced).toBeUndefined();

    const dual = separateReplacedFromEvidence("supported", [citeA, citeB], [citeB]);
    expect(dual.evidence).toEqual([citeA]);
    expect(dual.replaced).toEqual([citeB]);
  });
});
