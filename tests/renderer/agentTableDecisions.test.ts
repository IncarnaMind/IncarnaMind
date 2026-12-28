/**
 * An outside agent's rows and columns in a Note's table, decided one at a time on the change bar
 * (#3958): a column added, taken out or moved is one change, all its cells, and so is a row; rows
 * and columns changed in one call are one change. Whatever the User accepts or rejects, and
 * whatever an Undo takes back, every row has as many cells as the others and each value stays
 * under its heading.
 */
import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, mergeCells } from "@tiptap/pm/tables";
import { prosemirrorToYXmlFragment, yUndoPluginKey } from "@tiptap/y-tiptap";
import { DOMParser } from "linkedom";
import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import {
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  ProposalReview,
  pendingIn,
  resolveInEditor,
} from "../../src/renderer/src/editor/proposalReview";
import type { NodeJSON } from "../../src/shared/blockJson";
import { BRIDGE_KEY, FILES_BRIDGE_KEY } from "../../src/shared/bridge";
import { chartFromTable, gridOfTable } from "../../src/shared/charts";
import {
  addOnlyTargets,
  decideProposals,
  outOfDateProposals,
  readProposalAttribute,
  targetHash,
  targetText,
} from "../../src/shared/proposals";
import { optionsWith, QUOTES } from "../helpers/agentChanges";
import { typeText } from "../helpers/editor";

const page = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.defineProperty(page, "styleSheets", { value: [] });
// The note's commands reach the store, which reads the bridge the preload exposes.
const bridge = new Proxy({}, { get: () => () => () => undefined });
Object.assign(page.defaultView, { [BRIDGE_KEY]: bridge, [FILES_BRIDGE_KEY]: bridge });
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  getComputedStyle: () => ({ fontStyle: "", fontWeight: "", fontSize: "", fontFamily: "" }),
});

const schema = getSchema(noteExtensions());
let made = 0;
const cell = (type: "tableHeader" | "tableCell", ...content: JSONContent[]): JSONContent => ({
  type,
  attrs: { colspan: 1, rowspan: 1 },
  content: [{ type: "paragraph", attrs: { id: `p-${++made}` }, content }],
});
const text = (words: string): JSONContent => ({ type: "text", text: words });
const cite = (token: keyof typeof QUOTES, id: string): JSONContent => ({
  type: CITATION_NODE,
  attrs: {
    id,
    passageId: `passage-${token}`,
    documentId: "moon",
    documentName: "Moon",
    contentHash: "hash-moon",
    quote: QUOTES[token],
    check: "found",
  },
});

/** Item, Figure and Source: the figures cite. */
const NOTE = (): JSONContent[] => [
  {
    type: "table",
    attrs: { id: "t1" },
    content: [
      {
        type: "tableRow",
        content: ["Item", "Figure", "Source"].map((each) => cell("tableHeader", text(each))),
      },
      {
        type: "tableRow",
        content: [
          cell("tableCell", text("Licence")),
          cell("tableCell", text("1,150 "), cite("moona001", "c1")),
          cell("tableCell", text("Finance")),
        ],
      },
      {
        type: "tableRow",
        content: [
          cell("tableCell", text("Payback")),
          cell("tableCell", text("14 months "), cite("moonb002", "c2")),
          cell("tableCell", text("Board")),
        ],
      },
    ],
  },
];

const WORDS = {
  citation: (attributes: Record<string, unknown>) => {
    const token = Object.entries(QUOTES).find(([, quote]) => quote === attributes.quote)?.[0];
    return token ? `[cite:${token}]` : null;
  },
  waiting: "(waiting)",
  busy: "(busy)",
};

const pipe = (...rows: string[][]) =>
  rows
    .flatMap((cells, at) => [
      `| ${cells.join(" | ")} |`,
      ...(at === 0 ? [`| ${cells.map(() => "---").join(" | ")} |`] : []),
    ])
    .join("\n");
const LICENCE = ["Licence", "1,150 [cite:moona001]", "Finance"];
const PAYBACK = ["Payback", "14 months [cite:moonb002]", "Board"];

let ids = 0;

/** The Note with the agent's table sent to the table's name, its changes waiting. */
function noteWith(sent: string): Y.Doc {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  prosemirrorToYXmlFragment(schema.nodeFromJSON({ type: "doc", content: NOTE() }), blocks);
  const read = namedNote(blocks, WORDS);
  const at = read.paragraphs.findIndex((each) => each.name === "¶1");
  doc.transact(() =>
    proposeNamed(blocks, read, [{ kind: "rewrite", at, text: sent }], {
      ...optionsWith(() => `id-${++ids}`),
    }),
  );
  return doc;
}

function editorOf(doc: Y.Doc): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions(),
      Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ProposalReview,
    ],
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  onTestFinished(() => editor.destroy());
  return editor;
}

/** The table's rows as the editor holds them: each cell's words, a Citation as ‹cite›. */
function rowsIn(doc: ProseMirrorNode): string[][] {
  const rows: string[][] = [];
  doc.descendants((node) => {
    if (node.type.name !== "table") return true;
    node.forEach((row) => {
      const cells: string[] = [];
      row.forEach((each) => {
        let words = "";
        each.descendants((inner) => {
          if (inner.isText) words += inner.text ?? "";
          else if (inner.type.name === CITATION_NODE) words += "‹cite›";
          return true;
        });
        cells.push(words.trim());
      });
      rows.push(cells);
    });
    return false;
  });
  return rows;
}

/** The table once every change is decided `outcome`, read in the core. */
function decided(sent: string, outcome: "accept" | "reject"): string[][] {
  const doc = noteWith(sent);
  doc.transact(() => decideProposals(doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, outcome));
  return rowsIn(yDocToProseMirror(doc));
}

function yDocToProseMirror(doc: Y.Doc): ProseMirrorNode {
  const editor = editorOf(doc);
  return editor.state.doc;
}

/** Each body cell under its heading, as "heading=value", a heading renamed read as its old name. */
const underHeadings = (rows: readonly string[][], renamed: Record<string, string> = {}) =>
  rows.slice(1).flatMap((row) =>
    row.map((value, at) => {
      const heading = rows[0]?.[at] ?? "?";
      return `${renamed[heading] ?? heading}=${value}`;
    }),
  );

/** Each kind of table change: what the agent sends, how many changes wait, and a heading it renames. */
const CASES: [string, string, number, Record<string, string>?][] = [
  [
    "a column put in",
    pipe(
      ["Item", "Year", "Figure", "Source"],
      ["Licence", "2024", LICENCE[1] ?? "", "Finance"],
      ["Payback", "2025", PAYBACK[1] ?? "", "Board"],
    ),
    1,
  ],
  ["a column taken out", pipe(["Item", "Source"], ["Licence", "Finance"], ["Payback", "Board"]), 1],
  [
    "a column moved",
    pipe(
      ["Item", "Source", "Figure"],
      ["Licence", "Finance", LICENCE[1] ?? ""],
      ["Payback", "Board", PAYBACK[1] ?? ""],
    ),
    1,
  ],
  [
    "two columns put in",
    pipe(
      ["Item", "Year", "Figure", "Source", "Owner"],
      ["Licence", "2024", LICENCE[1] ?? "", "Finance", "Ana"],
      ["Payback", "2025", PAYBACK[1] ?? "", "Board", "Ben"],
    ),
    2,
  ],
  [
    "a row and a column put in",
    pipe(
      ["Item", "Year", "Figure", "Source"],
      ["Licence", "2024", LICENCE[1] ?? "", "Finance"],
      ["Payback", "2025", PAYBACK[1] ?? "", "Board"],
      ["Staff", "2026", "11 people", "HR"],
    ),
    1,
  ],
  ["a row and a column taken out", pipe(["Item", "Figure"], ["Licence", LICENCE[1] ?? ""]), 1],
  [
    "a row taken out and a column put in",
    pipe(["Item", "Figure", "Source", "Year"], [...LICENCE, "2024"]),
    1,
  ],
  ["a row moved", pipe(["Item", "Figure", "Source"], PAYBACK, LICENCE), 1],
  [
    "a row put in and a cell changed",
    pipe(
      ["Item", "Figure", "Source"],
      LICENCE,
      ["Payback", "15 months [cite:moonb002]", "Board"],
      ["Staff", "11 people", "HR"],
    ),
    2,
  ],
  [
    "a heading renamed and a row put in",
    pipe(["Item", "Figure", "From"], LICENCE, PAYBACK, ["Staff", "11 people", "HR"]),
    2,
    { From: "Source" },
  ],
];

/** Headings no decision may leave empty: a decision that left a row short makes the editor pad it. */
const emptyHeadings = (rows: readonly string[][]) =>
  (rows[0] ?? []).filter((each) => each === "").length;

describe("an outside agent's rows and columns, decided one at a time (#3958)", () => {
  // protects=a column added, taken out or moved is one change, all its cells; rows and columns changed in one call are one change; a row and a cell are their own; each change accepted or rejected alone on the change bar, then the rest decided either way, leaves every row as wide as the heading row and each value under the heading it was read or sent under, and Undo puts back exactly what was waiting; fails_when=one cell of a column is decided apart from the others, a row is left wider or narrower, or a value ends up under another heading
  it.each(CASES)(
    "decides %s one change at a time",
    (_, sent, count, renamed?: Record<string, string>) => {
      const allowed = new Set([
        ...underHeadings(decided(sent, "reject"), renamed),
        ...underHeadings(decided(sent, "accept"), renamed),
      ]);
      const editor = editorOf(noteWith(sent));
      const waiting = editor.state.doc.toJSON();
      const pending = pendingIn(editor.state);
      expect(pending).toHaveLength(count);
      expect(pending.filter((each) => each.outOfDate)).toEqual([]);
      const undo = () => yUndoPluginKey.getState(editor.state)?.undoManager.undo();
      const wide = () => {
        const rows = rowsIn(editor.state.doc);
        for (const row of rows)
          expect(row, JSON.stringify(rows)).toHaveLength(rows[0]?.length ?? 0);
        return rows;
      };
      for (const { id } of pending) {
        for (const outcome of ["accept", "reject"] as const) {
          expect(resolveInEditor(editor, new Set([id]), outcome)).toHaveLength(1);
          wide();
          for (const rest of ["accept", "reject"] as const) {
            resolveInEditor(editor, "all", rest);
            const rows = wide();
            expect(emptyHeadings(rows), JSON.stringify(rows)).toBe(0);
            for (const pair of underHeadings(rows, renamed))
              expect(allowed, `${outcome} ${rest}`).toContain(pair);
            undo();
          }
          undo();
          expect(editor.state.doc.toJSON()).toEqual(waiting);
          expect(pendingIn(editor.state).map((each) => [each.id, each.outOfDate])).toEqual(
            pending.map((each) => [each.id, false]),
          );
        }
      }
    },
  );
});

/** Puts the cursor in the first paragraph whose words are `words`. */
function cursorIn(editor: Editor, words: string): void {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && node.type.name === "paragraph" && node.textContent === words) at = pos + 1;
    return at < 0;
  });
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
}

/** Where the table's row that starts with `words` ends. */
function afterRowOf(editor: Editor, words: string): number {
  let end = -1;
  editor.state.doc.descendants((node, pos) => {
    if (end < 0 && node.type.name === "tableRow" && node.firstChild?.textContent === words) {
      end = pos + node.nodeSize;
    }
    return end < 0;
  });
  return end;
}

/** Types `prefix0`, `prefix1`… into the empty row's cells, from the last. */
function typeIntoEmptyRow(editor: Editor, prefix: string): void {
  const places: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (places.length > 0 || node.type.name !== "tableRow" || node.textContent !== "") return true;
    node.forEach((_, offset) => {
      places.push(pos + 1 + offset + 2);
    });
    return false;
  });
  let tr = editor.state.tr;
  for (const [column, at] of [...places.entries()].reverse())
    tr = tr.insertText(`${prefix}${column}`, at);
  editor.view.dispatch(tr);
}

const USER_EDITS: [string, (editor: Editor) => void, number][] = [
  [
    "types a row",
    (editor) => {
      cursorIn(editor, "Licence");
      editor.commands.addRowAfter();
      typeIntoEmptyRow(editor, "u");
    },
    0,
  ],
  [
    "deletes a row",
    (editor) => {
      cursorIn(editor, "Licence");
      editor.commands.deleteRow();
    },
    0,
  ],
  [
    "adds a column",
    (editor) => {
      cursorIn(editor, "Licence");
      editor.commands.addColumnAfter();
    },
    1,
  ],
  [
    "deletes a column",
    (editor) => {
      cursorIn(editor, "Licence");
      editor.commands.deleteColumn();
    },
    0,
  ],
  [
    "pastes a wider row",
    (editor) => {
      const width = (rowsIn(editor.state.doc)[0]?.length ?? 0) + 1;
      const { tableRow, tableCell, paragraph } = editor.schema.nodes;
      if (!tableRow || !tableCell || !paragraph) throw new Error("The note has no tables.");
      const row = tableRow.create(
        null,
        Array.from({ length: width }, (_, column) =>
          tableCell.create(null, paragraph.create(null, editor.schema.text(`p${column}`))),
        ),
      );
      editor.view.dispatch(editor.state.tr.insert(afterRowOf(editor, "Licence"), row));
    },
    1,
  ],
];

/** The User's own values in the table, as "u0" or "p3", with the heading each is under. */
const usersIn = (rows: readonly string[][]) =>
  rows
    .slice(1)
    .flatMap((row) =>
      row.flatMap((value, at) =>
        /^[up]\d+$/.test(value) ? [{ value, heading: rows[0]?.[at] ?? "" }] : [],
      ),
    );

describe("the User's own edits to a table while an outside agent's change to it waits (#3958)", () => {
  // protects=a row typed, a row deleted, a column added, a column deleted or a wider row pasted while each kind of table change waits: each change, and all of them, accepted or rejected through the change bar leaves no row short or long and every value under the heading it was read, sent or typed under, and Undo puts back the table as the User left it; fails_when=accepting a column taken out or rejecting one put in leaves the User's row a cell wider, the editor pads the others, and the User's values move under other headings
  it.each(
    CASES.flatMap(([kind, sent, , renamed]) =>
      USER_EDITS.map(
        ([edit, apply, empties]) =>
          [`${edit} while ${kind} waits`, sent, apply, empties, renamed] as const,
      ),
    ),
  )("decides it when the User %s", (_, sent, apply, empties, renamed) => {
    const allowed = new Set([
      ...underHeadings(decided(sent, "reject"), renamed),
      ...underHeadings(decided(sent, "accept"), renamed),
    ]);
    const editor = editorOf(noteWith(sent));
    apply(editor);
    const edited = editor.state.doc.toJSON();
    const typed = usersIn(rowsIn(editor.state.doc));
    const addOnly = addOnlyTargets();
    const keptAddOnlyCols = new Set<number>();
    editor.state.doc.descendants((node) => {
      if (node.type.name !== "table") return true;
      node.firstChild?.forEach((cell, _, at) => {
        const ref = readProposalAttribute(cell.attrs.proposal);
        if (ref?.kind === "insert" && ref.target !== undefined && addOnly.has(ref.target))
          keptAddOnlyCols.add(at);
      });
      return false;
    });
    const keptOnReject = typed.length > 0 ? keptAddOnlyCols.size : 0;
    const refusedHeadings = new Set(
      [...keptAddOnlyCols].map((col) => rowsIn(editor.state.doc)[0]?.[col] ?? ""),
    );
    const undo = () => yUndoPluginKey.getState(editor.state)?.undoManager.undo();
    const ids = pendingIn(editor.state).map((each) => each.id);
    for (const picked of [...ids.map((id) => new Set([id])), "all" as const]) {
      for (const outcome of ["accept", "reject"] as const) {
        // One out of date isn't accepted, and then there is nothing to undo.
        let done = 0;
        const decide = (which: ReadonlySet<string> | "all") => {
          if (resolveInEditor(editor, which, outcome).length > 0) done++;
          const rows = rowsIn(editor.state.doc);
          const what = `${outcome} ${JSON.stringify(rows)}`;
          for (const row of rows) expect(row, what).toHaveLength(rows[0]?.length ?? 0);
          expect(emptyHeadings(rows), what).toBeLessThanOrEqual(
            empties + (outcome === "reject" ? keptOnReject : 0),
          );
          return { rows, what };
        };
        decide(picked);
        const { rows, what } = decide("all");
        for (const pair of underHeadings(rows, renamed)) {
          const [heading = "", value = ""] = pair.split("=");
          if (value === "" || /^[up]\d+$/.test(value)) continue;
          expect(allowed, what).toContain(`${heading}=${value}`);
        }
        for (const { value, heading } of usersIn(rows)) {
          const was = typed.find((each) => each.value === value)?.heading ?? "";
          expect(
            was === heading ||
              (heading !== "" && was.includes(heading)) ||
              (outcome === "reject" && heading === "" && refusedHeadings.has(was)),
            `${value}: ${what}`,
          ).toBe(true);
        }
        for (; done > 0; done--) undo();
        expect(editor.state.doc.toJSON()).toEqual(edited);
      }
    }
  });
});

/** The cells in the place of a column a change takes out or puts in: those whose heading cell is the change's. */
function columnPlaces(editor: Editor): Set<number> {
  const places = new Set<number>();
  editor.state.doc.descendants((node) => {
    if (node.type.name !== "table") return true;
    node.firstChild?.forEach((cell, _, at) => {
      if (cell.attrs.proposal) places.add(at);
    });
    return false;
  });
  return places;
}

/** A row of the User's own after the "Licence" row, typed or pasted, with its cells in a column's place left empty or not. */
const PLACED_ROWS: [string, (editor: Editor, empty: ReadonlySet<number>) => void][] = [
  [
    "a typed row",
    (editor, empty) => {
      cursorIn(editor, "Licence");
      editor.commands.addRowAfter();
      const places: number[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (places.length > 0 || node.type.name !== "tableRow" || node.textContent !== "")
          return true;
        node.forEach((_, offset) => {
          places.push(pos + 1 + offset + 2);
        });
        return false;
      });
      let tr = editor.state.tr;
      for (const [column, at] of [...places.entries()].reverse()) {
        if (!empty.has(column)) tr = tr.insertText(`u${column}`, at);
      }
      editor.view.dispatch(tr);
    },
  ],
  [
    "a pasted wider row",
    (editor, empty) => {
      const width = (rowsIn(editor.state.doc)[0]?.length ?? 0) + 1;
      const { tableRow, tableCell, paragraph } = editor.schema.nodes;
      if (!tableRow || !tableCell || !paragraph) throw new Error("The note has no tables.");
      const row = tableRow.create(
        null,
        Array.from({ length: width }, (_, column) =>
          tableCell.create(
            null,
            empty.has(column)
              ? paragraph.create()
              : paragraph.create(null, editor.schema.text(`p${column}`)),
          ),
        ),
      );
      editor.view.dispatch(editor.state.tr.insert(afterRowOf(editor, "Licence"), row));
    },
  ],
];

/** Where each of the User's values is, and the heading it is under. */
function typedIn(editor: Editor): Map<string, { pos: number; heading: string }> {
  const found = new Map<string, { pos: number; heading: string }>();
  const rows = rowsIn(editor.state.doc);
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== "tableCell" || !/^[up]\d+$/.test(node.textContent)) return true;
    const $cell = editor.state.doc.resolve(pos);
    found.set(node.textContent, { pos, heading: rows[0]?.[$cell.index()] ?? "" });
    return false;
  });
  return found;
}

const COLUMN_KINDS = new Map<string, "out" | "in" | "moved">([
  ["a column taken out", "out"],
  ["a row and a column taken out", "out"],
  ["a column moved", "moved"],
  ["a column put in", "in"],
  ["a row and a column put in", "in"],
]);

describe("the User's values in a column's place while its change waits (#3958)", () => {
  // protects=a row the User types or pastes while a column is taken out, put in or moved, with its cell in the column's place filled or left empty: an Accept that would take out a value the User typed is refused as out of date and a Reject keeps it; a value a Reject takes out with a column put in is drawn with that column before the press; every other typed value is in the Note after every decision, under the heading it was typed under, every row as wide, and Undo gives back the table as the User left it; fails_when=a decision deletes a value the User typed that wasn't drawn as going, or an Accept that would delete one goes through
  it.each(
    CASES.flatMap(([kind, sent, , renamed]) => {
      const column = COLUMN_KINDS.get(kind);
      if (!column) return [];
      return PLACED_ROWS.flatMap(([edit, apply]) =>
        [true, false].map(
          (filled) =>
            [
              `${edit} while ${kind} waits, ${filled ? "filled" : "empty"} in its place`,
              sent,
              apply,
              filled,
              column,
              renamed,
            ] as const,
        ),
      );
    }),
  )("keeps or shows the User's values for %s", (_, sent, apply, filled, column, renamed) => {
    const editor = editorOf(noteWith(sent));
    apply(editor, filled ? new Set() : columnPlaces(editor));
    const edited = editor.state.doc.toJSON();
    const typed = typedIn(editor);
    const pending = pendingIn(editor.state);
    const drawn = (pos: number, node: "insert" | "delete") =>
      pending.some((each) =>
        each.ranges.some((range) => range.node === node && range.from <= pos && pos < range.to),
      );
    const goes = {
      accept: [...typed].filter(([, { pos }]) => drawn(pos, "delete")).map(([value]) => value),
      reject: [...typed].filter(([, { pos }]) => drawn(pos, "insert")).map(([value]) => value),
    };
    const stale = pending.filter((each) => each.outOfDate).map((each) => each.id);
    expect(goes.accept, "a typed value drawn as going on Accept").toEqual([]);
    expect(stale.length > 0, "out of date").toBe(filled && column !== "in");
    expect(goes.reject.length > 0, "drawn as going on Reject").toBe(filled && column !== "out");
    const undo = () => yUndoPluginKey.getState(editor.state)?.undoManager.undo();
    for (const outcome of ["accept", "reject"] as const) {
      const decided = resolveInEditor(editor, "all", outcome);
      if (outcome === "accept") {
        for (const id of stale) expect(decided.map((each) => each.id)).not.toContain(id);
      }
      const rows = rowsIn(editor.state.doc);
      const what = `${outcome} ${JSON.stringify(rows)}`;
      for (const row of rows) expect(row, what).toHaveLength(rows[0]?.length ?? 0);
      const now = typedIn(editor);
      for (const [value, { heading }] of typed) {
        if (goes[outcome].includes(value)) continue;
        expect(now.has(value), `${value}: ${what}`).toBe(true);
        const under = now.get(value)?.heading ?? "";
        expect(
          under === heading || renamed?.[heading] === under || renamed?.[under] === heading,
          `${value}: ${what}`,
        ).toBe(true);
      }
      if (decided.length > 0) undo();
      expect(editor.state.doc.toJSON()).toEqual(edited);
    }
  });
});

describe("a calculated figure the User puts in a column's place while its removal waits (#3958)", () => {
  // protects=a row the User types while a column's removal waits, its cell in the column's place holding only a calculated figure, is drawn as staying and puts the removal out of date, so Accept keeps the figure; fails_when=the figure's cell is drawn as going and Accept takes it out with the column
  it("keeps the figure and leaves the removal waiting", () => {
    const sent = pipe(["Item", "Source"], ["Licence", "Finance"], ["Payback", "Board"]);
    const editor = editorOf(noteWith(sent));
    const [place] = [...columnPlaces(editor)];
    cursorIn(editor, "Licence");
    editor.commands.addRowAfter();
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      if (at >= 0) return false;
      if (node.type.name !== "tableRow" || node.textContent !== "") return true;
      node.forEach((_, offset, index) => {
        if (index === place) at = pos + 1 + offset + 2;
      });
      return false;
    });
    const figure = editor.schema.nodes[CALCULATED_FIGURE_NODE]?.create({
      id: "f1",
      figure: { id: "fig-1", value: 12, shown: "12%" },
      analysisId: "a-1",
    });
    if (!figure || at < 0) throw new Error("No cell in the column's place.");
    editor.view.dispatch(editor.state.tr.insert(at, figure));
    const figures = () => {
      let count = 0;
      editor.state.doc.descendants((node) => {
        if (node.type.name === CALCULATED_FIGURE_NODE) count++;
        return true;
      });
      return count;
    };
    const pending = pendingIn(editor.state);
    expect(pending.map((each) => each.outOfDate)).toEqual([true]);
    const drawnGoing = pending.some((each) =>
      each.ranges.some((range) => range.node === "delete" && range.from <= at && at < range.to),
    );
    expect(drawnGoing).toBe(false);
    expect(resolveInEditor(editor, "all", "accept")).toEqual([]);
    expect(figures()).toBe(1);
    for (const row of rowsIn(editor.state.doc)) expect(row).toHaveLength(3);
  });
});

/** Where the first paragraph of the cell reading `words` ends, inside it. */
function endOfCell(editor: Editor, words: string): number {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at < 0 && node.type.name === "paragraph" && node.textContent === words) {
      at = pos + node.nodeSize - 1;
    }
    return at < 0;
  });
  if (at < 0) throw new Error(`No cell reads ${words}.`);
  return at;
}

const figureIn = (editor: Editor) => {
  const figure = editor.schema.nodes[CALCULATED_FIGURE_NODE]?.create({
    id: "f1",
    figure: { id: "fig-1", value: 12, shown: "12%" },
    analysisId: "a-1",
  });
  if (!figure) throw new Error("The note has no calculated figures.");
  return figure;
};

const figuresIn = (editor: Editor) => {
  let count = 0;
  editor.state.doc.descendants((node) => {
    if (node.type.name === CALCULATED_FIGURE_NODE) count++;
    return true;
  });
  return count;
};

describe("a calculated figure the User puts in a cell a change takes out (#3958)", () => {
  const sent = pipe(["Item", "Source"], ["Licence", "Finance"], ["Payback", "Board"]);

  // protects=a calculated figure the User puts into a cell of a column whose removal waits puts the removal out of date, as words typed there do, so Accept keeps the figure; fails_when=Accept takes the figure out with the column
  it("puts the removal out of date, and Accept keeps the figure", () => {
    const doc = noteWith(sent);
    const editor = editorOf(doc);
    expect(pendingIn(editor.state).map((each) => each.outOfDate)).toEqual([false]);
    editor.view.dispatch(editor.state.tr.insert(endOfCell(editor, "14 months "), figureIn(editor)));
    expect(pendingIn(editor.state).map((each) => each.outOfDate)).toEqual([true]);
    expect(outOfDateProposals(doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual(
      new Set(pendingIn(editor.state).map((each) => each.id)),
    );
    expect(resolveInEditor(editor, "all", "accept")).toEqual([]);
    expect(figuresIn(editor)).toBe(1);
  });

  // protects=a removal recorded before calculated figures counted in what it takes out, over a cell holding one, is still up to date, in the editor and in the core, and Accept takes the column out; fails_when=the update alone puts every such waiting removal out of date
  it("keeps a removal recorded before figures counted up to date", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const withFigure = NOTE();
    const figure: JSONContent = {
      type: CALCULATED_FIGURE_NODE,
      attrs: { id: "f1", figure: { id: "fig-1", value: 12, shown: "12%" }, analysisId: "a-1" },
    };
    const payback = withFigure[0]?.content?.[2]?.content?.[1]?.content?.[0];
    if (!payback) throw new Error("No Payback figure cell.");
    payback.content = [...(payback.content ?? []), figure];
    prosemirrorToYXmlFragment(schema.nodeFromJSON({ type: "doc", content: withFigure }), blocks);
    const read = namedNote(blocks, WORDS);
    const at = read.paragraphs.findIndex((each) => each.name === "¶1");
    doc.transact(() =>
      proposeNamed(blocks, read, [{ kind: "rewrite", at, text: sent }], {
        ...optionsWith(() => `id-${++ids}`),
      }),
    );
    // As a removal made before figures counted recorded it: its cells' text, the figure as nothing.
    const parts: Y.XmlElement[] = [];
    const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
      for (const child of parent.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        if (child.getAttribute(PROPOSAL_ATTRIBUTE)) parts.push(child);
        visit(child);
      }
    };
    visit(blocks);
    expect(parts.map((part) => targetText(part)).join("")).not.toEqual(
      parts.map((part) => targetText(part, false)).join(""),
    );
    const target = targetHash(parts.map((part) => targetText(part, false)).join(""));
    doc.transact(() => {
      for (const part of parts) {
        const value: unknown = part.getAttribute(PROPOSAL_ATTRIBUTE);
        if (typeof value !== "object" || value === null) continue;
        (part as unknown as Y.XmlElement<Record<string, object>>).setAttribute(PROPOSAL_ATTRIBUTE, {
          ...value,
          target,
        });
      }
    });
    expect(outOfDateProposals(blocks)).toEqual(new Set());
    const editor = editorOf(doc);
    expect(pendingIn(editor.state).map((each) => each.outOfDate)).toEqual([false]);
    expect(resolveInEditor(editor, "all", "accept")).toHaveLength(1);
    expect(rowsIn(editor.state.doc)[0]).toEqual(["Item", "Source"]);
  });
});

/** Each row's width in columns, a merged cell counting as the columns it spans. */
function columnsIn(doc: ProseMirrorNode): number[] {
  const widths: number[] = [];
  doc.descendants((node) => {
    if (node.type.name !== "table") return true;
    node.forEach((row) => {
      let width = 0;
      row.forEach((each) => {
        width += Number(each.attrs.colspan);
      });
      widths.push(width);
    });
    return false;
  });
  return widths;
}

describe("a row the User pastes with merged cells while a column's change waits (#3958)", () => {
  // protects=a row pasted with two of its cells merged, as wide in columns as the table, while a column is taken out, put in or moved: Accept and Reject leave every row as many columns wide, the merged cell narrowed as the editor's own column delete narrows it, its words kept, and Undo gives back the table as the User left it; fails_when=the pasted row is left a column wider or keeps a cell the others lost
  it.each(CASES.filter(([kind]) => COLUMN_KINDS.has(kind)).map(([kind, sent]) => [kind, sent]))(
    "keeps every row as wide when %s waits",
    (_, sent) => {
      const width = columnsIn(editorOf(noteWith(sent)).state.doc)[0] ?? 0;
      for (let merged = 0; merged < width - 1; merged++) {
        const editor = editorOf(noteWith(sent));
        const { tableRow, tableCell, paragraph } = editor.schema.nodes;
        if (!tableRow || !tableCell || !paragraph) throw new Error("The note has no tables.");
        const row = tableRow.create(
          null,
          Array.from({ length: width - 1 }, (_, at) =>
            at === merged
              ? tableCell.create(
                  { colspan: 2, rowspan: 1 },
                  paragraph.create(null, editor.schema.text("m")),
                )
              : tableCell.create(null, paragraph.create()),
          ),
        );
        editor.view.dispatch(editor.state.tr.insert(afterRowOf(editor, "Licence"), row));
        const edited = editor.state.doc.toJSON();
        const undo = () => yUndoPluginKey.getState(editor.state)?.undoManager.undo();
        for (const outcome of ["accept", "reject"] as const) {
          const decided = resolveInEditor(editor, "all", outcome);
          const widths = columnsIn(editor.state.doc);
          const what = `${outcome}, merged at ${merged}: ${JSON.stringify(widths)}`;
          expect(decided.length, what).toBeGreaterThan(0);
          expect(new Set(widths).size, what).toBe(1);
          expect(emptyHeadings(rowsIn(editor.state.doc)), what).toBe(0);
          expect(rowsIn(editor.state.doc).flat(), what).toContain("m");
          undo();
          expect(editor.state.doc.toJSON(), what).toEqual(edited);
        }
      }
    },
  );
});

describe("a chart drawn from a table's change a row the User typed into puts out of date (#3958)", () => {
  // protects=a row the User types into while the change taking it out waits shows its out-of-date line inside that row, and the chart drawn again from the change reads as out of date too, so it offers no Accept that would do nothing; fails_when=the chart reads as up to date, or the row's line sits between rows where the table can't show it
  it("shows the row's line in the row, and the chart out of date", () => {
    const harvest: JSONContent = {
      type: "table",
      attrs: { id: "t9" },
      content: [
        ["Year", "Tonnes"],
        ["2023", "900"],
        ["2024", "1840"],
      ].map((cells, at) => ({
        type: "tableRow",
        content: cells.map((each) => cell(at === 0 ? "tableHeader" : "tableCell", text(each))),
      })),
    };
    const chart = chartFromTable(gridOfTable(harvest as NodeJSON), {
      blockId: "t9",
      title: "Tonnes",
      language: "en",
    });
    if (!chart) throw new Error("The table made no chart.");
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    prosemirrorToYXmlFragment(
      schema.nodeFromJSON({
        type: "doc",
        content: [harvest, { type: CHART_NODE, attrs: { id: "chart-1", ...chart } }],
      }),
      blocks,
    );
    const read = namedNote(blocks, WORDS);
    const at = read.paragraphs.findIndex((each) => each.table);
    doc.transact(() =>
      proposeNamed(
        blocks,
        read,
        [{ kind: "rewrite", at, text: pipe(["Year", "Tonnes"], ["2023", "900"], ["2025", "610"]) }],
        {
          ...optionsWith(() => `id-${++ids}`),
          visuals: {
            pictures: new Map(),
            language: "en",
            notFound: "[quote not found]",
            line: () => "",
            newId: () => `v-${++ids}`,
          },
        },
      ),
    );
    const editor = editorOf(doc);
    const redraw = () =>
      pendingIn(editor.state).find((each) =>
        each.ranges.some((range) => editor.state.doc.nodeAt(range.from)?.type.name === CHART_NODE),
      );
    expect(redraw()?.outOfDate).toBe(false);
    editor.view.dispatch(editor.state.tr.insertText("0", endOfCell(editor, "1840")));
    expect(redraw()?.outOfDate).toBe(true);
    const line = editor.view.dom.querySelector('[data-testid="change-out-of-date"]');
    expect(line?.closest("td")?.textContent).toContain("18400");
  });
});

describe("a column put in and another moved by one change, the User typing in the new column (#4392)", () => {
  // protects=a Reject keeps the column put in where the User typed, every cell of it and empty but for their words, though the same change moved another column, which goes back; every other value stays under its heading; fails_when=the moved column makes the new one go cell by cell, so the typed cell alone stays and the values after it slide a column
  it.each(["all", "each"] as const)("Reject %s keeps the values under their headings", (which) => {
    const sent = pipe(
      ["Item", "Year", "Source", "Figure"],
      ["Licence", "2024", "Finance", LICENCE[1] ?? ""],
      ["Payback", "2025", "Board", PAYBACK[1] ?? ""],
    );
    const editor = editorOf(noteWith(sent));
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isText && node.text === "2024") at = pos + node.nodeSize;
      return at < 0;
    });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
    typeText(editor, " My year");
    const ids = new Set(pendingIn(editor.state).map((each) => each.id));
    resolveInEditor(editor, which === "all" ? "all" : ids, "reject");
    const rows = rowsIn(editor.state.doc);
    for (const row of rows) expect(row, JSON.stringify(rows)).toHaveLength(rows[0]?.length ?? 0);
    expect(underHeadings(rows)).toEqual([
      "Item=Licence",
      "Figure=1,150 ‹cite›",
      "=My year",
      "Source=Finance",
      "Item=Payback",
      "Figure=14 months ‹cite›",
      "=",
      "Source=Board",
    ]);
  });
});

describe("a column put in and a column moved by one change, their headings merged by the User (#4392)", () => {
  // protects=when the User merges the heading of a column a change put in with the heading of a column it moved, a Reject takes both back whole, as on main, and every value the User's table held stays under its heading; fails_when=the typed cell of the new column stays alone and the values after it slide a column
  it("Reject all puts the table back as it was", () => {
    const sent = pipe(
      ["Item", "Source", "Year", "Figure"],
      ["Licence", "Finance", "2024", LICENCE[1] ?? ""],
      ["Payback", "Board", "2025", PAYBACK[1] ?? ""],
    );
    const editor = editorOf(noteWith(sent));
    const cellAt = (words: string) => {
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (at < 0 && node.type.name.startsWith("table") && node.textContent === words) {
          if (node.type.name === "tableHeader" || node.type.name === "tableCell") at = pos;
        }
        return at < 0;
      });
      return at;
    };
    const headings = rowsIn(editor.state.doc)[0] ?? [];
    const figure = headings.lastIndexOf("Figure");
    expect(figure).toBe(headings.length - 1);
    let moved = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "tableHeader" && node.textContent === "Figure") moved = pos;
      return true;
    });
    const { state } = editor;
    const merging = state.tr.setSelection(CellSelection.create(state.doc, cellAt("Year"), moved));
    mergeCells(state.apply(merging), (tr) => editor.view.dispatch(tr));
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isText && node.text === "2024") at = pos + node.nodeSize;
      return at < 0;
    });
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)));
    typeText(editor, " My year");
    resolveInEditor(editor, "all", "reject");
    const rows = rowsIn(editor.state.doc);
    for (const row of rows) expect(row, JSON.stringify(rows)).toHaveLength(rows[0]?.length ?? 0);
    expect(underHeadings(rows)).toEqual([
      "Item=Licence",
      "Figure=1,150 ‹cite›",
      "Source=Finance",
      "Item=Payback",
      "Figure=14 months ‹cite›",
      "Source=Board",
    ]);
  });
});
