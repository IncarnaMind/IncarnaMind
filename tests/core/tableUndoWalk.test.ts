/**
 * Seeded random walk of table suggestions (rows, columns, deleted columns, and combined row+column
 * edits), accepts, refusals, User typing, Undo and Redo: every row keeps the same visual width
 * after every step, Redo restores the exact table state, and User-typed words stay put.
 *
 * Default CI runs 40 seeds plus key regressions; Nightly runs 2,000 fresh seeds via
 * `TABLE_UNDO_WALK="<first>:<count>"`.
 */
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  ChangeRefused,
  HeldParagraph,
  namedNote,
  proposeNamed,
} from "../../src/core/agents/proposals";
import { COMMENT_MARK, GENERATED_MARK, MIND_PROPOSAL_REQUESTS_FIELD } from "../../src/core/api";
import { child, descendants, elements, parseXml } from "../../src/core/documents/formats/xml";
import { markKeyOf } from "../../src/shared/markKeys";
import {
  gridOf,
  layoutGrid,
  outOfDateProposals,
  pendingProposals,
  resolveProposals,
} from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { unzip } from "../helpers/docx";
import type { MindClient } from "../helpers/mindClient";
import { paragraph, wordFile, table as wordTable } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const NAMED = { citation: () => null, waiting: "", busy: "", yours: "" };

const [FIRST = 1, COUNT = 40] = (process.env.TABLE_UNDO_WALK ?? "1:40").split(":").map(Number);
if (!(Number.isInteger(FIRST) && Number.isInteger(COUNT) && FIRST > 0 && COUNT > 0)) {
  throw new Error('TABLE_UNDO_WALK must be "<first>:<count>" with positive integers');
}

const xmlChildren = (el: Y.XmlElement): Y.XmlElement[] =>
  el.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);

const xmlText = (el: Y.XmlElement): string =>
  el
    .toArray()
    .map((each) =>
      each instanceof Y.XmlText
        ? (each.toDelta() as { insert?: unknown }[])
            .map((run) => (typeof run.insert === "string" ? run.insert : ""))
            .join("")
        : each instanceof Y.XmlElement
          ? xmlText(each)
          : "",
    )
    .join("");

function xorshift(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

function tableOf(blocks: Y.XmlFragment): Y.XmlElement | undefined {
  return blocks
    .toArray()
    .find(
      (each): each is Y.XmlElement => each instanceof Y.XmlElement && each.nodeName === "table",
    );
}

function tableRows(table: Y.XmlElement): string[][] {
  return xmlChildren(table).map((row) => xmlChildren(row).map(xmlText));
}

function tableState(blocks: Y.XmlFragment): string {
  const tbl = tableOf(blocks);
  return tbl
    ? tableRows(tbl)
        .map((row) => row.join("|"))
        .join(" / ")
    : "-";
}

function suggestTable(client: MindClient, rows: readonly (readonly string[])[]): boolean {
  const note = namedNote(client.blocks, NAMED);
  const entry = [...note.tables.entries()][0];
  if (!entry) return false;
  const at = note.paragraphs.findIndex((p) => p.blockId === entry[0]);
  if (at < 0) return false;
  const request = crypto.randomUUID();
  const [head = [], ...rest] = rows;
  const md = [head, head.map(() => "---"), ...rest].map((r) => `| ${r.join(" | ")} |`).join("\n");
  client.doc.transact(() => {
    proposeNamed(client.blocks, note, [{ kind: "rewrite", at, text: md }], {
      ...optionsWith(() => crypto.randomUUID()),
      request,
    });
    client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(request, {
      id: request,
      source: "outside-agent",
      agent: "Codex",
      pairingId: "table-undo-walk",
      createdAt: "2026-12-01T10:00:00.000Z",
    });
  }, "agent");
  return true;
}

function wordTableWidths(
  bytes: Uint8Array,
  decision: (author: string) => "accept" | "reject",
): number[] {
  const xml = unzip(bytes).get("word/document.xml")?.toString("utf8") ?? "";
  const tbl = descendants(parseXml(xml), "w:tbl")[0];
  if (!tbl) throw new Error("Expected <w:tbl>");
  const widths: number[] = [];
  for (const tr of elements(tbl).filter((el) => el.name === "w:tr")) {
    const trPr = child(tr, "w:trPr");
    const trIns = trPr && child(trPr, "w:ins");
    const trDel = trPr && child(trPr, "w:del");
    if (trIns && decision(trIns.attrs["w:author"] ?? "") === "reject") continue;
    if (trDel && decision(trDel.attrs["w:author"] ?? "") === "accept") continue;
    let width = 0;
    for (const tc of elements(tr).filter((el) => el.name === "w:tc")) {
      const tcPr = child(tc, "w:tcPr");
      const cellIns = tcPr && child(tcPr, "w:cellIns");
      const cellDel = tcPr && child(tcPr, "w:cellDel");
      if (cellIns && decision(cellIns.attrs["w:author"] ?? "") === "reject") continue;
      if (cellDel && decision(cellDel.attrs["w:author"] ?? "") === "accept") continue;
      const tcPrChange = tcPr && child(tcPr, "w:tcPrChange");
      const eff =
        tcPrChange && decision(tcPrChange.attrs["w:author"] ?? "") === "reject"
          ? child(tcPrChange, "w:tcPr")
          : tcPr;
      width += Math.max(1, Number(eff && child(eff, "w:gridSpan")?.attrs["w:val"]) || 1);
    }
    widths.push(width);
  }
  return widths;
}

async function runSeed(
  core: ReturnType<typeof startCore>,
  seed: number,
  steps = 14,
): Promise<string | null> {
  const next = xorshift(seed);
  const pick = (n: number) => Math.floor(next() * n);
  const { client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    wordFile({
      body:
        wordTable([
          ["Item", "2024", "2025"],
          ["Apples", "10", "12"],
          ["Pears", "20", "24"],
        ]) + paragraph("After."),
    }),
    { name: `T${seed}.docx`, origin: "own" },
  );
  await client.settled();
  const undo = withProposalUndo(
    new Y.UndoManager(client.blocks, {
      trackedOrigins: new Set([null, "editor"]),
      captureTimeout: 0,
    }),
  );
  const log: string[] = [];
  let n = 0;

  for (let i = 0; i < steps; i++) {
    const tbl = tableOf(client.blocks);
    if (!tbl) break;
    const k = pick(10);
    try {
      if (k < 3) {
        const rows = tableRows(tbl);
        const w = Math.max(...rows.map((r) => r.length));
        const col = pick(w);
        const rowAt = 1 + pick(rows.length);
        const mode = pick(4);
        const tag = ++n;
        let nextRows = rows.map((r) => [...r]);
        if (mode === 0 || mode === 3) {
          nextRows.splice(
            rowAt,
            0,
            Array.from({ length: w }, (_, j) => `ai${tag}${j}`),
          );
        }
        if (mode === 1 || mode === 3) {
          nextRows = nextRows.map((r, j) => {
            const copy = [...r];
            copy.splice(col + 1, 0, `col${tag}${j}`);
            return copy;
          });
        }
        if (mode === 2 && w > 1) {
          nextRows = nextRows.map((r) => r.filter((_, j) => j !== col));
        }
        log.push(`suggest${["Row", "Col", "DelCol", "RowCol"][mode]}`);
        try {
          suggestTable(client, nextRows);
        } catch (error) {
          if (error instanceof ChangeRefused || error instanceof HeldParagraph) {
            log.push("(refused)");
          } else {
            throw error;
          }
        }
      } else if (k < 6) {
        const waiting = pendingProposals(client.blocks);
        const chosen = waiting[pick(waiting.length)];
        if (!chosen) continue;
        const decision = pick(2) ? "accept" : "reject";
        if (decision === "accept" && outOfDateProposals(client.blocks).has(chosen.id)) continue;
        log.push(decision);
        client.doc.transact(
          () => resolveProposals(client.blocks, (ref) => ref.id === chosen.id, decision),
          "editor",
        );
      } else if (k < 7) {
        const rows = xmlChildren(tbl);
        const row = rows[pick(rows.length)];
        const cells = row ? xmlChildren(row) : [];
        const cell = cells[pick(cells.length)];
        const para = cell ? xmlChildren(cell)[0] : undefined;
        if (!para) continue;
        log.push("type");
        client.doc.transact(() => {
          let text = para.toArray().find((each): each is Y.XmlText => each instanceof Y.XmlText);
          if (!text) {
            text = new Y.XmlText();
            para.insert(0, [text]);
          }
          text.insert(text.length, `u${++n}`, {});
        }, "editor");
      } else {
        const count = 1 + pick(3);
        const before = tableState(client.blocks);
        let undone = 0;
        for (let j = 0; j < count; j++) {
          if (undo.undoStack.length === 0) break;
          undo.undo();
          undone++;
          const afterUndo = tableOf(client.blocks);
          if (afterUndo) {
            const widths = layoutGrid(gridOf(afterUndo)).widths;
            if (new Set(widths).size > 1) {
              return `seed ${seed}: ${[...log, `undo${undone}!${widths}`].join(", ")}`;
            }
          }
        }
        if (k < 9) {
          for (let j = 0; j < undone; j++) undo.redo();
          const afterRedo = tableState(client.blocks);
          log.push(`undo${undone}redo`);
          if (before !== afterRedo) {
            return `seed ${seed}: ${log.join(", ")}\n  was ${before}\n  now ${afterRedo}`;
          }
        } else {
          log.push(`undo${undone}`);
        }
      }
    } catch (error) {
      return `seed ${seed}: ${log.join(", ")} THREW ${(error as Error).message}`;
    }
    const afterStep = tableOf(client.blocks);
    if (afterStep) {
      const widths = layoutGrid(gridOf(afterStep)).widths;
      if (new Set(widths).size > 1) {
        return `seed ${seed}: ${[...log, `!${widths}`].join(", ")}`;
      }
    }
  }
  return null;
}

describe("table Undo/Redo uniform rows walk", () => {
  test("combined row+column suggestion refused, followed by new column or row, keeps every row aligned across Undo, Redo, and Word export", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      await core.updateSettings({ user: { authorName: "Robin Vale", language: "en" } });

      // Shape 1 (seed 12): suggestRowCol -> reject -> suggestCol -> Undo & Redo
      {
        const { mindId, client } = await importWordBytes(
          core,
          await createTempDataFolder(),
          wordFile({
            body:
              wordTable([
                ["Item", "2024", "2025"],
                ["Apples", "10", "12"],
                ["Pears", "20", "24"],
              ]) + paragraph("After."),
          }),
          { name: "Shape1.docx", origin: "own" },
        );
        await client.settled();
        const undo = withProposalUndo(
          new Y.UndoManager(client.blocks, {
            trackedOrigins: new Set([null, "editor"]),
            captureTimeout: 0,
          }),
        );
        suggestTable(client, [
          ["Item", "2024", "2025", "2026"],
          ["Apples", "10", "12", "15"],
          ["Pears", "20", "24", "28"],
          ["Total", "30", "36", "43"],
        ]);
        const rowCol = pendingProposals(client.blocks)[0];
        expect(rowCol).toBeDefined();
        client.doc.transact(
          () => resolveProposals(client.blocks, (ref) => ref.id === rowCol?.id, "reject"),
          "editor",
        );
        suggestTable(client, [
          ["Item", "2024", "Budget", "2025"],
          ["Apples", "10", "11", "12"],
          ["Pears", "20", "22", "24"],
        ]);

        undo.undo();
        const tbl = tableOf(client.blocks);
        expect(tbl).toBeDefined();
        if (!tbl) throw new Error("Expected table");
        expect(layoutGrid(gridOf(tbl)).widths).toEqual([5, 5, 5, 5]);
        expect(tableRows(tbl)).toEqual([
          ["Item", "2024", "Budget", "2025", "2026"],
          ["Apples", "10", "11", "12", "15"],
          ["Pears", "20", "22", "24", "28"],
          ["Total", "30", "", "36", "43"],
        ]);

        await client.settled();
        const clean = await core.exportMind(mindId, { format: "docx", cleanCopy: true });
        expect(wordTableWidths(clean.data, () => "accept")).toEqual([3, 3, 3]);
        const tracked = await core.exportMind(mindId, { format: "docx", trackChanges: true });
        expect(wordTableWidths(tracked.data, () => "accept")).toEqual([5, 5, 5, 5]);
        expect(wordTableWidths(tracked.data, () => "reject")).toEqual([3, 3, 3]);

        undo.redo();
        expect(layoutGrid(gridOf(tbl)).widths).toEqual([4, 4, 4]);
        expect(tableRows(tbl)).toEqual([
          ["Item", "2024", "Budget", "2025"],
          ["Apples", "10", "11", "12"],
          ["Pears", "20", "22", "24"],
        ]);
      }

      // Shape 2 (seed 48 / 183): suggestRowCol -> reject -> suggestRowCol -> Undo & Redo
      {
        const { client } = await importWordBytes(
          core,
          await createTempDataFolder(),
          wordFile({
            body:
              wordTable([
                ["Item", "2024", "2025"],
                ["Apples", "10", "12"],
                ["Pears", "20", "24"],
              ]) + paragraph("After."),
          }),
          { name: "Shape2.docx", origin: "own" },
        );
        await client.settled();
        const undo = withProposalUndo(
          new Y.UndoManager(client.blocks, {
            trackedOrigins: new Set([null, "editor"]),
            captureTimeout: 0,
          }),
        );
        suggestTable(client, [
          ["Item", "2024", "2025", "2026"],
          ["Apples", "10", "12", "15"],
          ["Pears", "20", "24", "28"],
          ["Total", "30", "36", "43"],
        ]);
        const first = pendingProposals(client.blocks)[0];
        client.doc.transact(
          () => resolveProposals(client.blocks, (ref) => ref.id === first?.id, "reject"),
          "editor",
        );
        suggestTable(client, [
          ["Item", "2024", "Budget", "2025"],
          ["Apples", "10", "11", "12"],
          ["Pears", "20", "22", "24"],
          ["Plums", "5", "6", "7"],
        ]);

        undo.undo();
        const tbl = tableOf(client.blocks);
        if (!tbl) throw new Error("Expected table");
        expect(layoutGrid(gridOf(tbl)).widths).toEqual([5, 5, 5, 5, 5]);
        expect(tableRows(tbl)).toEqual([
          ["Item", "2024", "Budget", "2025", "2026"],
          ["Apples", "10", "11", "12", "15"],
          ["Pears", "20", "22", "24", "28"],
          ["Plums", "5", "6", "7", ""],
          ["Total", "30", "", "36", "43"],
        ]);

        undo.redo();
        expect(layoutGrid(gridOf(tbl)).widths).toEqual([4, 4, 4, 4]);
        expect(tableRows(tbl)).toEqual([
          ["Item", "2024", "Budget", "2025"],
          ["Apples", "10", "11", "12"],
          ["Pears", "20", "22", "24"],
          ["Plums", "5", "6", "7"],
        ]);
      }

      // Shape 3: protected User text and comments are never removed when a column Undo trims AI rows
      {
        const { client } = await importWordBytes(
          core,
          await createTempDataFolder(),
          wordFile({
            body:
              wordTable([
                ["Item", "2024", "2025"],
                ["Apples", "10", "12"],
                ["Pears", "20", "24"],
              ]) + paragraph("After."),
          }),
          { name: "Shape3.docx", origin: "own" },
        );
        await client.settled();
        const undo = withProposalUndo(
          new Y.UndoManager(client.blocks, {
            trackedOrigins: new Set([null, "editor"]),
            captureTimeout: 0,
          }),
        );
        suggestTable(client, [
          ["Item", "2024", "2025", "2026"],
          ["Apples", "10", "12", "15"],
          ["Pears", "20", "24", "28"],
          ["Total", "30", "36", "43"],
        ]);
        const first = pendingProposals(client.blocks)[0];
        client.doc.transact(
          () => resolveProposals(client.blocks, (ref) => ref.id === first?.id, "reject"),
          "editor",
        );
        suggestTable(client, [
          ["Item", "2024", "2025"],
          ["Apples", "10", "12"],
          ["Pears", "20", "24"],
          ["Plums", "5", "7"],
        ]);

        undo.undo();
        const tbl = tableOf(client.blocks);
        if (!tbl) throw new Error("Expected table");
        expect(layoutGrid(gridOf(tbl)).widths).toEqual([4, 4, 4, 4, 4]);
        // Add a User note and a comment in the padded 2026 cell of Plums, then Redo the refusal.
        client.doc.transact(() => {
          const plumsRow = xmlChildren(tbl).find((row) => {
            const firstCell = xmlChildren(row)[0];
            return firstCell !== undefined && xmlText(firstCell) === "Plums";
          });
          const padCell = plumsRow ? xmlChildren(plumsRow)[3] : undefined;
          const para = padCell ? xmlChildren(padCell)[0] : undefined;
          if (!para) throw new Error("Expected Plums 2026 cell");
          const text = new Y.XmlText();
          para.insert(0, [text]);
          text.insert(0, "kept-note", {
            [GENERATED_MARK]: null,
            [markKeyOf(COMMENT_MARK, "c-1")]: { commentId: "c-1" },
          });
        }, "agent");

        undo.redo();
        expect(layoutGrid(gridOf(tbl)).widths).toEqual([4, 4, 4, 4]);
        expect(tableRows(tbl)[3]?.[3]).toBe("kept-note");
      }

      // Shape 4: restored rows containing a colspan+rowspan cell do not over-insert into continuation rows
      for (const addSecondCol of [false, true]) {
        const { client } = await importWordBytes(
          core,
          await createTempDataFolder(),
          wordFile({
            body:
              wordTable([
                ["Item", "2024"],
                ["Apples", "10"],
                ["Pears", "20"],
                ["Plums", "30"],
              ]) + paragraph("After."),
          }),
          { name: `SpanRestore-${addSecondCol ? "two" : "one"}.docx`, origin: "own" },
        );
        await client.settled();
        const tbl = tableOf(client.blocks);
        if (!tbl) throw new Error("Expected table");
        // Merge the last two rows into one colspan=2, rowspan=2 cell and an empty continuation row.
        client.doc.transact(() => {
          const r2 = xmlChildren(tbl)[2];
          const r3 = xmlChildren(tbl)[3];
          if (!r2 || !r3) throw new Error("Expected merged rows");
          const c0 = xmlChildren(r2)[0] as unknown as Y.XmlElement<Record<string, number>>;
          c0.setAttribute("colspan", 2);
          c0.setAttribute("rowspan", 2);
          r2.delete(1, 1);
          r3.delete(0, r3.length);
        }, "agent");
        expect(layoutGrid(gridOf(tbl)).widths).toEqual([2, 2, 2, 2]);

        const undo = withProposalUndo(
          new Y.UndoManager(client.blocks, {
            trackedOrigins: new Set([null, "editor"]),
            captureTimeout: 0,
          }),
        );
        // Delete the merged pair in one editor transaction.
        client.doc.transact(() => {
          tbl.delete(2, 2);
        }, "editor");
        expect(layoutGrid(gridOf(tbl)).widths).toEqual([2, 2]);

        // Suggest one (or two) open columns across the remaining rows.
        suggestTable(
          client,
          addSecondCol
            ? [
                ["Item", "Mid", "2024", "End"],
                ["Apples", "5", "10", "15"],
              ]
            : [
                ["Item", "Mid", "2024"],
                ["Apples", "5", "10"],
              ],
        );

        undo.undo();
        const expectedWidth = addSecondCol ? 4 : 3;
        expect(layoutGrid(gridOf(tbl)).widths).toEqual([
          expectedWidth,
          expectedWidth,
          expectedWidth,
          expectedWidth,
        ]);
        const mergedCell = xmlChildren(xmlChildren(tbl)[2] as Y.XmlElement)[0];
        expect(mergedCell?.getAttribute("colspan")).toBe(3);
        expect(mergedCell?.getAttribute("rowspan")).toBe(2);
        expect(xmlChildren(xmlChildren(tbl)[3] as Y.XmlElement).length).toBe(addSecondCol ? 1 : 0);
      }
    } finally {
      core.close();
    }
  }, 30_000);

  test("known regression seeds (12, 39, 48, 63, 74, 82, 93, 183, 1237) keep uniform rows", async () => {
    const core = startCore(await createTempDataFolder());
    try {
      const failures: string[] = [];
      for (const seed of [12, 39, 48, 63, 74, 82, 93, 183, 1237]) {
        const fault = await runSeed(core, seed);
        if (fault) failures.push(fault);
      }
      expect(failures).toEqual([]);
    } finally {
      core.close();
    }
  }, 30_000);

  test(
    `seeded table Undo/Redo walk (${FIRST}:${COUNT})`,
    async () => {
      const core = startCore(await createTempDataFolder());
      try {
        const failures: string[] = [];
        for (let seed = FIRST; seed < FIRST + COUNT; seed++) {
          const fault = await runSeed(core, seed);
          if (fault) failures.push(fault);
        }
        expect(failures).toEqual([]);
      } finally {
        core.close();
      }
    },
    Math.max(60_000, COUNT * 150),
  );
});
