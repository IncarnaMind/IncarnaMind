import { readFile } from "node:fs/promises";
import { Editor } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { DOMParser } from "linkedom";
import { describe, expect, onTestFinished, test } from "vitest";
import { markSentence } from "../../src/core/answers/checks/sentences";
import {
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  MIND_CONTENT_FIELD,
} from "../../src/core/api";
import { ClaimChecks } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { translate } from "../../src/shared/i18n";
import { createTempDataFolder, startCore } from "../helpers/core";
import { unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(globalThis, {
  window: dom.defaultView,
  document: dom,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

function sheetInlineStrings(xlsxBytes: Buffer): string[] {
  const files = unzip(xlsxBytes);
  const xml = [files.get("xl/worksheets/sheet1.xml"), files.get("xl/sharedStrings.xml")]
    .filter((entry): entry is Buffer => entry !== undefined)
    .map((entry) => entry.toString("utf8"))
    .join("");
  return [...xml.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1] ?? "");
}

describe("editing a checked paragraph keeps the own-AI agent on claim checks (#4303 B1)", () => {
  for (const language of ["en", "zh-CN"] as const) {
    // protects=typing in a checked paragraph in the real TipTap editor preserves `agent` on the paragraph's check marks and keeps statement, check record (CSV + PDF) and figure schedule accurate without raw model ids or double-counting; fails_when=ClaimChecks omits `agent` from ATTRIBUTES and drops it on write-back
    test(`typing in a checked paragraph preserves agent across every export (${language})`, async () => {
      const exportsDir = await createTempDataFolder();
      let lastPdfHtml = "";
      const core = startCore(await createTempDataFolder(), {
        paths: { documents: exportsDir },
        printer: {
          print: async (doc) => {
            lastPdfHtml = doc.body;
            return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
          },
        },
      });
      onTestFinished(() => core.close());
      await core.updateSettings({ user: { language } });

      const mind = await core.createMind({ title: "Edited Checked Note" });
      const client = await connectToMind(core, mind.id);
      const s1 = "The ferry carried 212,000 passengers in 2025.";
      const s2 = "Peak crossings happened in July.";
      writeMind(client, [note(`${s1} ${s2}`)]);
      await client.settled();

      const baseMark = (id: string, text: string): ClaimCheckAttributes => ({
        id,
        request: "req-own-1",
        action: "check-against-documents",
        state: "supported",
        reason: null,
        detail: null,
        providerId: null,
        modelId: "claude-sonnet-5-5[1m]",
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
        checkedAt: "2026-11-04T14:25:00.000Z",
        outside: true,
      });

      client.doc.transact(() => {
        const block = client.blocks.get(0);
        if (block && "get" in block) {
          const el = block as Parameters<typeof markSentence>[0];
          markSentence(el, 0, s1.length, baseMark("chk-1", s1));
          markSentence(el, s1.length + 1, s1.length + 1 + s2.length, baseMark("chk-2", s2));
        }
      });
      await client.settled();
      await core.recordAiUse([
        {
          mindId: mind.id,
          kind: "sentence-checked",
          providerId: null,
          modelId: "claude-sonnet-5-5[1m]",
          agent: "Claude Code",
          checkRequest: "req-own-1",
          characters: 0,
          blockIds: [],
        },
        {
          mindId: mind.id,
          kind: "sentence-checked",
          providerId: null,
          modelId: "claude-sonnet-5-5[1m]",
          agent: "Claude Code",
          checkRequest: "req-own-1",
          characters: 0,
          blockIds: [],
        },
      ]);

      // Mount the real TipTap editor on the same Y.Doc and type inside the checked paragraph.
      const editor = new Editor({
        element: document.createElement("div"),
        extensions: [
          ...noteExtensions(),
          ClaimChecks,
          Collaboration.configure({ document: client.doc, field: MIND_CONTENT_FIELD }),
        ],
      });
      onTestFinished(() => editor.destroy());

      // Insert a word at the end of the checked paragraph, forcing TipTap/Yjs write-back of all marks.
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, " Extra note.");
      await client.settled();

      // Reopen from storage to verify `agent` survived TipTap write-back AND persistence.
      const reopened = await connectToMind(core, mind.id);
      const agents: unknown[] = [];
      readMind(reopened).descendants((node) => {
        for (const mark of node.marks) {
          if (mark.type.name === CLAIM_CHECK_MARK) agents.push(mark.attrs.agent);
        }
      });
      expect(agents.length).toBeGreaterThanOrEqual(2);
      expect(agents.every((a) => a === "Claude Code")).toBe(true);

      const expectedLabel = translate(language, "checkRecord.modelAt", {
        name: "Claude Sonnet 5.5",
        place: "Claude Code",
      });
      const notRecorded = translate(language, "checkRecord.notRecorded");

      // 1. AI-use statement: exact whole Uses table (no second raw-id row, no double-count).
      const stmt = await core.createAiUseStatement(mind.id);
      const stmtClient = await connectToMind(core, stmt.id);
      const tables: string[][][] = [];
      readMind(stmtClient).forEach((node) => {
        if (node.type.name !== "table") return;
        const rows: string[][] = [];
        node.forEach((row) => {
          const cells: string[] = [];
          row.forEach((cell) => void cells.push(cell.textContent));
          rows.push(cells);
        });
        tables.push(rows);
      });
      expect(tables[0]).toEqual([
        [
          translate(language, "aiStatement.uses.column.use"),
          translate(language, "aiStatement.uses.column.model"),
          translate(language, "aiStatement.uses.column.times"),
        ],
        [translate(language, "aiStatement.use.sentence-checked"), expectedLabel, "2"],
      ]);
      const sentenceTable = tables.at(-1) ?? [];
      expect(sentenceTable.slice(1).map((r) => r[2])).toEqual([expectedLabel, expectedLabel]);

      // 2. Check record (CSV + PDF HTML): names Claude Sonnet 5.5 + Claude Code, never Not recorded.
      const savedRecord = await core.saveCheckRecord(mind.id);
      expect(savedRecord.status).toBe("saved");
      if (savedRecord.status === "saved") {
        const csv = await readFile(savedRecord.file.path.replace(/\.pdf$/i, ".csv"), "utf8");
        expect(csv).toContain(",Claude Sonnet 5.5,Claude Code,");
        expect(csv).not.toContain(notRecorded);
        expect(csv).not.toContain("[1m]");
        expect(lastPdfHtml).toContain(expectedLabel);
        expect(lastPdfHtml).not.toContain(notRecorded);
      }

      // 3. Figure schedule: keeps agent + model, never Not recorded.
      const savedFig = await core.saveFigureScheduleExport(mind.id);
      expect(savedFig.status).toBe("saved");
      if (savedFig.status === "saved") {
        const strings = sheetInlineStrings(await readFile(savedFig.file.path));
        expect(strings).toContain(expectedLabel);
        expect(strings).not.toContain(notRecorded);
      }
    });
  }
});
