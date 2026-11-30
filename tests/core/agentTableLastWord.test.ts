/**
 * A run's later call that reshapes a table the run reshaped before is the run's last word on that
 * table (#3958): it takes over the run's earlier changes to the table's rows and columns, which
 * become one change of its own, planned from the table as the User has it to the table the run
 * now wants. What the User typed or added between the calls stays theirs, every cell keeps what
 * it holds, and the editor decides and undoes it as the Note holds it.
 */
import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorToYXmlFragment, yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  HeldParagraph,
  type NamedChange,
  type NamedNote,
  namedNote,
  proposeNamed,
} from "../../src/core/agents/proposals";
import {
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  ProposalReview,
  proposalsIn,
  resolveInEditor,
} from "../../src/renderer/src/editor/proposalReview";
import {
  outOfDateProposals,
  pendingProposals,
  readProposalAttribute,
} from "../../src/shared/proposals";
import { optionsWith, QUOTES } from "../helpers/agentChanges";
import { boundEditorTo } from "../helpers/editor";
import { RUN_WORDS, textsSideBySide } from "../helpers/tableRuns";

const schema = getSchema(noteExtensions());
let made = 0;

type Cell = string | JSONContent[];

const figure = (id: string, value: number): JSONContent => ({
  type: CALCULATED_FIGURE_NODE,
  attrs: { id, figure: { id: `fig-${id}`, value, shown: `${value}%` } },
});

const citation = (id: string, quote: string): JSONContent => ({
  type: CITATION_NODE,
  attrs: {
    id,
    passageId: `passage-${id}`,
    documentId: "moon",
    documentName: "Moon",
    contentHash: "hash-moon",
    quote,
    check: "found",
  },
});

const paragraphOf = (cell: Cell): JSONContent => ({
  type: "paragraph",
  attrs: { id: `p${++made}` },
  content: typeof cell === "string" ? (cell === "" ? [] : [{ type: "text", text: cell }]) : cell,
});

/** A Note of a paragraph and a table of `rows`, the first its heading row. */
function noteOf(rows: Cell[][], before: JSONContent[] = []): Y.Doc {
  const table: JSONContent = {
    type: "table",
    attrs: { id: "t1" },
    content: rows.map((cells, at) => ({
      type: "tableRow",
      content: cells.map((cell) => ({
        type: at === 0 ? "tableHeader" : "tableCell",
        attrs: { colspan: 1, rowspan: 1 },
        content: [paragraphOf(cell)],
      })),
    })),
  };
  const doc = new Y.Doc();
  prosemirrorToYXmlFragment(
    schema.nodeFromJSON({ type: "doc", content: [...before, paragraphOf("Routes."), table] }),
    doc.getXmlFragment(MIND_CONTENT_FIELD),
  );
  return doc;
}

const ROUTES: Cell[][] = [
  ["Route", "Drops", "Vans"],
  ["Eastbrook", "23", "2"],
  ["Mill Cross", "17", "1"],
  ["Saltgate", "9", "1"],
];

const pipe = (rows: readonly (readonly string[])[]) =>
  rows
    .flatMap((cells, at) => [
      `| ${cells.join(" | ")} |`,
      ...(at === 0 ? [`| ${cells.map(() => "---").join(" | ")} |`] : []),
    ])
    .join("\n");

/** The table as the agent reads it: each cell as shown, and its paragraphs' places. */
function tableRead(read: NamedNote) {
  const [table] = read.tables.values();
  if (!table) throw new Error("The reading has no table.");
  return table;
}

/** The table sent whole to its name. */
const sent =
  (rows: string[][]) =>
  (read: NamedNote): NamedChange[] => [
    { kind: "rewrite", at: tableRead(read).at, text: pipe(rows) },
  ];

/** Each cell of the column headed `heading` taken out by its name. */
const columnOut =
  (heading: string) =>
  (read: NamedNote): NamedChange[] => {
    const { rows } = tableRead(read);
    const column = rows[0]?.cells.findIndex((cell) => cell.shown === heading) ?? -1;
    if (column < 0) throw new Error(`No column ${heading}.`);
    return rows.flatMap((row) =>
      (row.cells[column]?.at ?? []).map((at): NamedChange => ({ kind: "remove", at })),
    );
  };

/** The shown text of the cell that reads `words` first, its handles with it. */
const shownOf = (read: NamedNote, words: string) => {
  for (const row of tableRead(read).rows) {
    for (const cell of row.cells) if (cell.shown.startsWith(words)) return cell.shown;
  }
  throw new Error(`No cell reads ${words}.`);
};

let ids = 0;

/** One run of an outside agent in the Note: each call reads the Note with the run's changes in. */
function aRun(doc: Y.Doc, name = "run") {
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const own = new Set<string>();
  let calls = 0;
  return (changes: (read: NamedNote) => NamedChange[]) => {
    const read = namedNote(blocks, RUN_WORDS, { ownPending: own });
    const request = `${name}${++calls}`;
    doc.transact(() =>
      proposeNamed(blocks, read, changes(read), {
        ...optionsWith(() => `${request}-${++ids}`),
        request,
        own: new Set(own),
      }),
    );
    own.add(request);
  };
}

const tableIn = (doc: Y.Doc) => {
  const found = doc
    .getXmlFragment(MIND_CONTENT_FIELD)
    .toArray()
    .find(
      (block): block is Y.XmlElement => block instanceof Y.XmlElement && block.nodeName === "table",
    );
  if (!found) throw new Error("The Note has no table.");
  return found;
};

const elementsOf = (parent: Y.XmlElement) =>
  parent.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);

/** The table as the User sees it once nothing waits: each cell's words, a figure as =its value, a Citation as ‹its id›. */
function rowsOf(doc: Y.Doc): string[] {
  const words = (node: Y.XmlElement | Y.XmlText): string => {
    if (node instanceof Y.XmlText) return node.toString().replace(/<[^>]*>/g, "");
    if (node.nodeName === CALCULATED_FIGURE_NODE) {
      const shown = (node.getAttribute("figure") as unknown as { shown?: string } | undefined)
        ?.shown;
      return `=${shown ?? ""}`;
    }
    if (node.nodeName === CITATION_NODE) return `‹${String(node.getAttribute("id"))}›`;
    return node
      .toArray()
      .map((child) =>
        child instanceof Y.XmlElement || child instanceof Y.XmlText ? words(child) : "",
      )
      .join("");
  };
  return elementsOf(tableIn(doc)).map(
    (row) =>
      `${elementsOf(row)
        .map((cell) => words(cell).trim())
        .join(" | ")}`,
  );
}

/** The Note's cells by their words, to tell a cell kept from one written anew. */
function cellsByWords(doc: Y.Doc): Map<string, Y.XmlElement> {
  const cells = new Map<string, Y.XmlElement>();
  for (const row of elementsOf(tableIn(doc))) {
    for (const cell of elementsOf(row)) cells.set(cell.toString().replace(/<[^>]*>/g, ""), cell);
  }
  return cells;
}

/** The Note's inline nodes of `name`, by their ids. */
function nodesOf(doc: Y.Doc, name: string): Map<string, Y.XmlElement> {
  const found = new Map<string, Y.XmlElement>();
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === name) found.set(String(child.getAttribute("id")), child);
      visit(child);
    }
  };
  visit(doc.getXmlFragment(MIND_CONTENT_FIELD));
  return found;
}

/** The editor open on the Note, deciding as its change bar does, and its Undo. */
function opened(doc: Y.Doc) {
  const editor = boundEditorTo(doc, [ProposalReview]);
  const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
  if (!undo) throw new Error("The editor has no Undo.");
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  return {
    editor,
    decideAll: (outcome: "accept" | "reject") =>
      resolveInEditor(editor, "all", outcome).map((each) => each.id),
    decide: (id: string, outcome: "accept" | "reject") =>
      resolveInEditor(editor, new Set([id]), outcome).map((each) => each.id),
    undo: () => undo.undo(),
    held: () => JSON.stringify(blocks.toJSON()),
  };
}

/** The words of the table that carry a check mark. */
function checkedIn(doc: Y.Doc): string[] {
  const found: string[] = [];
  const visit = (parent: Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlElement) visit(child);
      if (!(child instanceof Y.XmlText)) continue;
      for (const run of child.toDelta() as { insert: unknown; attributes?: object }[]) {
        const marked = Object.keys(run.attributes ?? {}).some((key) =>
          key.startsWith(CLAIM_CHECK_MARK),
        );
        if (marked && typeof run.insert === "string") found.push(run.insert);
      }
    }
  };
  visit(tableIn(doc));
  return found;
}

const checked = (text: string): JSONContent => ({
  type: "text",
  text,
  marks: [{ type: CLAIM_CHECK_MARK, attrs: { id: `k-${text}`, state: "found", text } }],
});

const waitingIds = (doc: Y.Doc) => [
  ...new Set(pendingProposals(doc.getXmlFragment(MIND_CONTENT_FIELD)).map((ref) => ref.id)),
];

describe("a run's later call that reshapes a table it reshaped before is its last word (#3958)", () => {
  // protects=a column the run took out in one call stays out when a later call sends the table reshaped without it, and the later call's rows and column and the earlier removal wait as one change, which Accept gives as sent and Reject gives back as the User had it, each undone exactly; fails_when=the earlier removal waits apart, so a mixed decision leaves the column's values under other headings, or the column comes back
  it("keeps out a column the earlier call took out, as one change with the later rows and column", () => {
    const doc = noteOf(ROUTES);
    const call = aRun(doc);
    call(columnOut("Vans"));
    call(
      sent([
        ["Route", "Drops", "Hours"],
        ["Saltgate", "9", "3"],
        ["Eastbrook", "23", "6"],
        ["Mill Cross", "17", "4"],
      ]),
    );
    expect(waitingIds(doc)).toHaveLength(1);
    const note = opened(doc);
    const waiting = note.held();
    expect(note.decideAll("accept")).toHaveLength(1);
    expect(rowsOf(doc)).toEqual([
      "Route | Drops | Hours",
      "Saltgate | 9 | 3",
      "Eastbrook | 23 | 6",
      "Mill Cross | 17 | 4",
    ]);
    note.undo();
    expect(note.held()).toBe(waiting);
    note.decideAll("reject");
    expect(rowsOf(doc)).toEqual([
      "Route | Drops | Vans",
      "Eastbrook | 23 | 2",
      "Mill Cross | 17 | 1",
      "Saltgate | 9 | 1",
    ]);
    note.undo();
    expect(note.held()).toBe(waiting);
  });

  // protects=a column the run took out in one call and sent again by a later call comes back as the User's own cells, with their values, not as new empty cells or a column written anew; fails_when=the column is taken out and put in again, or its cells lose their values or their identity
  it("brings back a column the earlier call took out that the later table has again, with the User's cells", () => {
    const doc = noteOf(ROUTES);
    const vans = elementsOf(tableIn(doc)).map((row) => elementsOf(row)[2]);
    const call = aRun(doc);
    call(columnOut("Vans"));
    call(
      sent([
        ["Route", "Drops", "Vans", "Hours"],
        ["Eastbrook", "23", "2", "6"],
        ["Mill Cross", "17", "1", "4"],
        ["Saltgate", "9", "1", "3"],
      ]),
    );
    const note = opened(doc);
    note.decideAll("accept");
    expect(rowsOf(doc)).toEqual([
      "Route | Drops | Vans | Hours",
      "Eastbrook | 23 | 2 | 6",
      "Mill Cross | 17 | 1 | 4",
      "Saltgate | 9 | 1 | 3",
    ]);
    expect(elementsOf(tableIn(doc)).map((row) => elementsOf(row)[2])).toEqual(vans);
  });

  // protects=a value the User types into a cell of a column the run took out, between two calls, wins over the run: the later call's change that takes the column out is out of date, so Accept leaves it waiting and Reject keeps every value with the typed one, in the core and in the editor; fails_when=Accept takes the typed value out with the column
  it("puts the change out of date when the User typed into a cell the earlier call took out", () => {
    const doc = noteOf(ROUTES);
    const call = aRun(doc);
    call(columnOut("Vans"));
    const [, eastbrook] = elementsOf(tableIn(doc));
    const [, , vans] = eastbrook ? elementsOf(eastbrook) : [];
    const [paragraph] = vans ? elementsOf(vans) : [];
    const text = paragraph?.toArray()[0];
    if (!(text instanceof Y.XmlText)) throw new Error("Eastbrook's vans cell has no text.");
    doc.transact(() => text.insert(text.length, " vans, 3 on Fridays", {}));
    call(
      sent([
        ["Route", "Drops", "Hours"],
        ["Saltgate", "9", "3"],
        ["Eastbrook", "23", "6"],
        ["Mill Cross", "17", "4"],
      ]),
    );
    const [change = ""] = waitingIds(doc);
    expect(outOfDateProposals(doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual(new Set([change]));
    const note = opened(doc);
    expect(proposalsIn(note.editor.state.doc).find((each) => each.id === change)?.outOfDate).toBe(
      true,
    );
    expect(note.decideAll("accept")).toEqual([]);
    note.decideAll("reject");
    expect(rowsOf(doc)).toEqual([
      "Route | Drops | Vans",
      "Eastbrook | 23 | 2 vans, 3 on Fridays",
      "Mill Cross | 17 | 1",
      "Saltgate | 9 | 1",
    ]);
  });

  // protects=a row the User adds between two calls stays theirs through the later call that reshapes the table: Accept keeps its cells, by identity, under their headings, and its cell in the column the run took out goes with it; Reject keeps it as the User added it; every row as wide all along; fails_when=the row is written anew, loses a value, or is left a cell wider or shorter
  it("keeps a row the User added between the calls, by its cells", () => {
    const doc = noteOf(ROUTES);
    const call = aRun(doc);
    call(columnOut("Vans"));
    const row = new Y.XmlElement("tableRow");
    const cells = ["Westmoor", "4", ""].map((words) => {
      const cell = new Y.XmlElement("tableCell");
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.setAttribute("id", `p${++made}`);
      if (words !== "") paragraph.insert(0, [new Y.XmlText(words)]);
      cell.insert(0, [paragraph]);
      return cell;
    });
    row.insert(0, cells);
    doc.transact(() => tableIn(doc).insert(tableIn(doc).length, [row]));
    call(
      sent([
        ["Route", "Drops", "Hours"],
        ["Saltgate", "9", "3"],
        ["Eastbrook", "23", "6"],
        ["Mill Cross", "17", "4"],
        ["Westmoor", "4", "5"],
      ]),
    );
    expect(new Set(elementsOf(tableIn(doc)).map((each) => elementsOf(each).length)).size).toBe(1);
    const note = opened(doc);
    const waiting = note.held();
    note.decideAll("accept");
    expect(rowsOf(doc)).toEqual([
      "Route | Drops | Hours",
      "Saltgate | 9 | 3",
      "Eastbrook | 23 | 6",
      "Mill Cross | 17 | 4",
      "Westmoor | 4 | 5",
    ]);
    expect(cellsByWords(doc).get("Westmoor")).toBe(cells[0]);
    expect(cellsByWords(doc).get("4")).toBe(cells[1]);
    note.undo();
    expect(note.held()).toBe(waiting);
    note.decideAll("reject");
    expect(rowsOf(doc)).toEqual([
      "Route | Drops | Vans",
      "Eastbrook | 23 | 2",
      "Mill Cross | 17 | 1",
      "Saltgate | 9 | 1",
      "Westmoor | 4 | ",
    ]);
  });

  // protects=a cell both tables hold keeps what it holds through the later call: its Citation and its calculated figure are the same nodes after Accept and after Reject, with their check; fails_when=a cell is written anew from its words, so its Citation or figure is a new node, or is lost
  it("keeps a cell's Citation and calculated figure as the same nodes, accepted or rejected", () => {
    const doc = noteOf([
      ["Item", "Figure", "Source"],
      ["Licence", [{ type: "text", text: "1,150 " }, citation("c1", QUOTES.moona001)], "Finance"],
      ["Payback", [{ type: "text", text: "Payback in " }, figure("f1", 14)], "Board"],
      ["Budget", [{ type: "text", text: "48,000 " }, citation("c2", QUOTES.moonb002)], "Finance"],
    ]);
    const citations = nodesOf(doc, CITATION_NODE);
    const figures = nodesOf(doc, CALCULATED_FIGURE_NODE);
    const call = aRun(doc);
    call(columnOut("Source"));
    call((read) =>
      sent([
        ["Item", "Figure", "Year"],
        ["Licence", shownOf(read, "1,150"), "2024"],
        ["Payback", shownOf(read, "Payback in"), "2025"],
        ["Budget", shownOf(read, "48,000"), "2026"],
      ])(read),
    );
    const note = opened(doc);
    const waiting = note.held();
    const decided = {
      accept: [
        "Item | Figure | Year",
        "Licence | 1,150 ‹c1› | 2024",
        "Payback | Payback in =14% | 2025",
        "Budget | 48,000 ‹c2› | 2026",
      ],
      reject: [
        "Item | Figure | Source",
        "Licence | 1,150 ‹c1› | Finance",
        "Payback | Payback in =14% | Board",
        "Budget | 48,000 ‹c2› | Finance",
      ],
    };
    for (const outcome of ["accept", "reject"] as const) {
      note.decideAll(outcome);
      expect(rowsOf(doc)).toEqual(decided[outcome]);
      expect(nodesOf(doc, CITATION_NODE)).toEqual(citations);
      expect(nodesOf(doc, CALCULATED_FIGURE_NODE)).toEqual(figures);
      for (const [id, node] of citations) expect(nodesOf(doc, CITATION_NODE).get(id)).toBe(node);
      for (const [id, node] of figures)
        expect(nodesOf(doc, CALCULATED_FIGURE_NODE).get(id)).toBe(node);
      expect(citations.get("c1")?.getAttribute("check")).toBe("found");
      note.undo();
      expect(note.held()).toBe(waiting);
    }
  });

  // protects=a change of the run the User already decided is the User's table: a later call plans from it, so a column the User let go stays out and the later call's change alone waits; fails_when=the later call takes the decided change over and brings the column back on Reject
  it("plans from the User's table once the User decided the earlier change", () => {
    const doc = noteOf(ROUTES);
    const call = aRun(doc);
    call(columnOut("Vans"));
    const note = opened(doc);
    note.decideAll("accept");
    call(
      sent([
        ["Route", "Drops", "Hours"],
        ["Saltgate", "9", "3"],
        ["Eastbrook", "23", "6"],
        ["Mill Cross", "17", "4"],
      ]),
    );
    note.decideAll("reject");
    expect(rowsOf(doc)).toEqual([
      "Route | Drops",
      "Eastbrook | 23",
      "Mill Cross | 17",
      "Saltgate | 9",
    ]);
  });

  // protects=a change another request made to the table and the User hasn't decided isn't the run's to take over: the run's table sent to it is held for the User, and the table stays as it was; fails_when=the run takes the other request's change over or writes beside it
  it("holds a table another request's change to it waits on", () => {
    const doc = noteOf(ROUTES);
    aRun(doc)(columnOut("Vans"));
    const waiting = JSON.stringify(doc.getXmlFragment(MIND_CONTENT_FIELD).toJSON());
    const call = aRun(doc, "later");
    expect(() =>
      call(
        sent([
          ["Route", "Drops", "Vans", "Hours"],
          ["Saltgate", "9", "1", "3"],
          ["Eastbrook", "23", "2", "6"],
          ["Mill Cross", "17", "1", "4"],
        ]),
      ),
    ).toThrow(HeldParagraph);
    expect(JSON.stringify(doc.getXmlFragment(MIND_CONTENT_FIELD).toJSON())).toBe(waiting);
  });

  // protects=another request's rewrite of one cell by its name is held while a change of the first request to that cell's column, words or row waits, a cell the first request adds isn't in another request's reading to be named, so two requests are never decided apart on one cell, and a cell no change waits on is written; fails_when=the later request writes into a cell another request's waiting change takes out, rewrites or adds
  it("holds a cell another request's change waits on, and writes one none waits on", () => {
    const at = (read: NamedNote, text: string) =>
      read.paragraphs.findIndex((paragraph) => paragraph.text === text);
    const rewrite =
      (text: string, to: string) =>
      (read: NamedNote): NamedChange[] => [{ kind: "rewrite", at: at(read, text), text: to }];
    const rowOut = (read: NamedNote): NamedChange[] =>
      ["Eastbrook", "23", "2"].map((text) => ({ kind: "remove", at: at(read, text) }));
    const withHours = ROUTES.map((row, place) => [...row, place === 0 ? "Hours" : `${place + 6}h`]);
    const firsts = [
      { change: columnOut("Vans"), cell: "2", added: false },
      { change: rewrite("23", "24"), cell: "23", added: false },
      { change: rowOut, cell: "23", added: false },
      { change: sent([...ROUTES, ["Northgate", "5", "3"]] as string[][]), cell: "5", added: true },
      { change: sent(withHours as string[][]), cell: "8h", added: true },
    ];
    for (const { change, cell, added } of firsts) {
      const doc = noteOf(ROUTES);
      aRun(doc, "first")(change);
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const waiting = JSON.stringify(blocks.toJSON());
      const later = aRun(doc, "later");
      if (added) {
        expect(at(namedNote(blocks, RUN_WORDS, {}), cell)).toBe(-1);
      } else {
        expect(() => later(rewrite(cell, "99"))).toThrow(HeldParagraph);
        expect(JSON.stringify(blocks.toJSON())).toBe(waiting);
      }
      later(rewrite("17", "18"));
      expect(waitingIds(doc)).toHaveLength(2);
    }
  });

  // protects=on a Note mixing a row moved, a cell of it rewritten and a figure moved out of that cell, every decision leaves each paragraph's text in one piece, so one Undo after Accept all or Reject all gives back exactly what waited, in the editor; fails_when=a paragraph keeps three texts side by side, whose words the editor drops when an Undo brings the paragraph back
  it("gives back exactly what waited with one Undo after Accept all or Reject all", () => {
    const doc = noteOf([
      ["Route", "Drops", "Vans"],
      ["Eastbrook", "23", "2"],
      ["Mill Cross", "17", "1"],
      [[{ type: "text", text: "Saltgate " }, figure("f1", 9)], "9", "1"],
    ]);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const call = aRun(doc);
    call((read) =>
      sent([
        ["Route", "Drops", "Vans"],
        [shownOf(read, "Saltgate"), "9", "1"],
        ["Eastbrook", "23", "2"],
        ["Mill Cross", "17", "1"],
      ])(read),
    );
    call((read) => {
      const [moved] = tableRead(read).rows[1]?.cells[0]?.at ?? [];
      return [
        {
          kind: "rewrite",
          at: moved ?? -1,
          text: shownOf(read, "Saltgate").replace("Saltgate", "Saltmarsh"),
        },
      ];
    });
    call((read) => {
      const handle = /\[figure:\d+[^\]]*\]/.exec(shownOf(read, "Saltmarsh"))?.[0] ?? "";
      return sent([
        ["Route", "Drops", "Vans"],
        ["Saltmarsh", "9", "1"],
        ["Eastbrook", `23 ${handle}`, "2"],
        ["Mill Cross", "17", "1"],
      ])(read);
    });
    const written = textsSideBySide(blocks);
    const note = opened(doc);
    const waiting = note.held();
    const after = (["accept", "reject"] as const).map((outcome) => {
      expect(note.decideAll(outcome).length).toBeGreaterThan(0);
      const sideBySide = textsSideBySide(blocks);
      note.undo();
      return { outcome, exact: note.held() === waiting, sideBySide };
    });
    expect(after).toEqual([
      { outcome: "accept", exact: true, sideBySide: [] },
      { outcome: "reject", exact: true, sideBySide: [] },
    ]);
    expect(written).toEqual([]);
  });
  // protects=a row the run took out holding a cell of a column it put in earlier stays current when a later call takes that column out again: the cell goes, as it was never in the Note, and the row's removal records the row without it, so the change can be accepted as it arrives, in the core and the editor (seed 702465); fails_when=the change is out of date as it arrives and Accept does nothing
  it("takes a column out again from rows it took out, current as it arrives", () => {
    const doc = noteOf([
      ["A", "B"],
      ["a1", "b1"],
      ["a2", "b2"],
      ["a3", "b3"],
      ["a4", "b4"],
    ]);
    const call = aRun(doc);
    call(
      sent([
        ["N1", "A", "B"],
        ["n1", "a1", "b1"],
        ["n2", "a2", "b2"],
        ["n4", "a4", "b4"],
      ]),
    );
    call(
      sent([
        ["N1", "N2", "A", "B"],
        ["n1", "m1", "a1", "b1"],
        ["n2", "m2", "a2", "b2"],
      ]),
    );
    call(columnOut("N1"));
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    expect(waitingIds(doc)).toHaveLength(1);
    expect(outOfDateProposals(blocks)).toEqual(new Set());
    const note = opened(doc);
    expect(proposalsIn(note.editor.state.doc).filter((each) => each.outOfDate)).toEqual([]);
    const waiting = note.held();
    expect(note.decideAll("accept")).toHaveLength(1);
    expect(rowsOf(doc)).toEqual(["N2 | A | B", "m1 | a1 | b1", "m2 | a2 | b2"]);
    note.undo();
    expect(note.held()).toBe(waiting);
    note.decideAll("reject");
    expect(rowsOf(doc)).toEqual(["A | B", "a1 | b1", "a2 | b2", "a3 | b3", "a4 | b4"]);
    note.undo();
    expect(note.held()).toBe(waiting);
  });

  // protects=a row whose cell a figure moved into by an earlier call moves whole when a later call moves it: after Accept the cell holds what the run's table says for it, its words once, in one paragraph, and Reject gives the table back (seeds 802129, 801463); fails_when=the moved row's cell keeps the run's rewrite beside the words it replaced, so Accept leaves them twice
  it("moves a row whose cell a figure moved into, its words once", () => {
    const doc = noteOf([
      ["A", "B", "C"],
      ["a1", "b1", [{ type: "text", text: "c1 " }, figure("f1", 7)]],
      ["a2", "b2", "c2"],
      ["a3", "b3", "c3"],
    ]);
    const handleIn = (read: NamedNote, words: string) =>
      /\[figure:\d+[^\]]*\]/.exec(shownOf(read, words))?.[0] ?? "";
    const call = aRun(doc);
    call((read) =>
      sent([
        ["A", "B", "C"],
        ["a1", "b1", "c1"],
        ["a2", "b2", `c2 ${handleIn(read, "c1")}`],
        ["a3", "b3", "c3"],
      ])(read),
    );
    call((read) =>
      sent([
        ["A", "B", "C"],
        ["a1", "b1", "c1"],
        ["a3", "b3", "c3"],
        ["a2", "b2", `c2 ${handleIn(read, "c2")}`],
      ])(read),
    );
    const note = opened(doc);
    const waiting = note.held();
    const decided = {
      accept: ["A | B | C", "a1 | b1 | c1", "a3 | b3 | c3", "a2 | b2 | c2 =7%"],
      reject: ["A | B | C", "a1 | b1 | c1 =7%", "a2 | b2 | c2", "a3 | b3 | c3"],
    };
    for (const outcome of ["accept", "reject"] as const) {
      note.decideAll(outcome);
      expect(rowsOf(doc)).toEqual(decided[outcome]);
      const paragraphs = elementsOf(tableIn(doc)).flatMap((row) =>
        elementsOf(row).map((cell) => elementsOf(cell).length),
      );
      expect(new Set(paragraphs)).toEqual(new Set([1]));
      note.undo();
      expect(note.held()).toBe(waiting);
    }
  });

  // protects=a row the run took out and moved, whose figure a later call drops, pairs with the run's row, not with the row the User has: Accept gives the run's table, its words once, and Reject the User's (seed 801463); fails_when=the row the run took out is read as the later table's row, so a value is left twice or the figure comes back
  it("pairs a row the run took out only with what no row the run shows pairs with", () => {
    const doc = noteOf([
      ["A", "B"],
      ["a1", "b1"],
      ["a2", "b2"],
      ["a3", [{ type: "text", text: "b3 " }, figure("f1", 9)]],
    ]);
    const call = aRun(doc);
    call((read) =>
      sent([
        ["A", "B"],
        ["a3", shownOf(read, "b3")],
        ["a1", "b1"],
        ["a2", "b2"],
      ])(read),
    );
    call(
      sent([
        ["A", "B"],
        ["a1", "b1"],
        ["a2", "b2"],
        ["a3", "b3"],
      ]),
    );
    expect(outOfDateProposals(doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual(new Set());
    const note = opened(doc);
    const waiting = note.held();
    const decided = {
      accept: ["A | B", "a1 | b1", "a2 | b2", "a3 | b3"],
      reject: ["A | B", "a1 | b1", "a2 | b2", "a3 | b3 =9%"],
    };
    for (const outcome of ["accept", "reject"] as const) {
      note.decideAll(outcome);
      expect(rowsOf(doc)).toEqual(decided[outcome]);
      note.undo();
      expect(note.held()).toBe(waiting);
    }
  });

  // protects=a column the run put in goes when its later table leaves it out again: nothing waits, and the run reads the table as it sent it; fails_when=the later call writes nothing and the column still waits
  it("takes out a column it put in when its later table leaves it out", () => {
    const doc = noteOf(ROUTES);
    const call = aRun(doc);
    call(
      sent([
        ["Route", "Drops", "Hours", "Vans"],
        ["Eastbrook", "23", "6", "2"],
        ["Mill Cross", "17", "4", "1"],
        ["Saltgate", "9", "3", "1"],
      ]),
    );
    call(sent(ROUTES as string[][]));
    expect(waitingIds(doc)).toEqual([]);
    expect(rowsOf(doc)).toEqual([
      "Route | Drops | Vans",
      "Eastbrook | 23 | 2",
      "Mill Cross | 17 | 1",
      "Saltgate | 9 | 1",
    ]);
  });

  // protects=a row a call keeps where it moved it is decided apart from the call's checked row: each sorted row and a row added keep their check marks, after Accept and after Reject, in one call and in a later call that takes over; fails_when=a row moved in a call that also adds a column is written anew from its words, its check mark lost
  it("keeps the check marks of rows moved by a table that also adds a column", () => {
    const checkedRoutes: Cell[][] = [
      ["Route", "Drops", "Vans"],
      [[checked("Eastbrook")], "23", "2"],
      ["Mill Cross", "17", "1"],
      [[checked("Saltgate")], "9", "1"],
    ];
    const sorted = [
      ["Route", "Drops", "Vans", "Hours"],
      ["Saltgate", "9", "1", "3"],
      ["Mill Cross", "17", "1", "4"],
      ["Eastbrook", "23", "2", "6"],
    ];
    const withHours = [
      ["Route", "Drops", "Vans", "Hours"],
      ["Eastbrook", "23", "2", "6"],
      ["Mill Cross", "17", "1", "4"],
      ["Saltgate", "9", "1", "3"],
    ];
    for (const calls of [[sorted], [withHours, sorted]]) {
      const doc = noteOf(checkedRoutes);
      const call = aRun(doc);
      for (const rows of calls) call(sent(rows));
      const note = opened(doc);
      const waiting = note.held();
      for (const outcome of ["accept", "reject"] as const) {
        note.decideAll(outcome);
        expect(checkedIn(doc).sort()).toEqual(["Eastbrook", "Saltgate"]);
        note.undo();
        expect(note.held()).toBe(waiting);
      }
      note.decideAll("accept");
      expect(rowsOf(doc)).toEqual([
        "Route | Drops | Vans | Hours",
        "Saltgate | 9 | 1 | 3",
        "Mill Cross | 17 | 1 | 4",
        "Eastbrook | 23 | 2 | 6",
      ]);
    }
  });
});

describe("a table sent whole, its changes decided one by one (#3958)", () => {
  // protects=a figure moved from one of a row's cells to another keeps the row: its cells' words change in place, so however the changes are decided each value is in the table once (seeds 3958, 3983 of the property test); fails_when=the row is taken out and put in again as two changes, and keeping one and accepting the other leaves the row's values twice
  it("keeps a row whose figure moves to another of its cells", () => {
    for (const first of ["accept", "reject"] as const) {
      const doc = noteOf([
        ["A", "B"],
        [[{ type: "text", text: "a1 " }, figure("f1", 6)], "b1"],
        ["a2", "b2"],
      ]);
      const row = elementsOf(tableIn(doc))[1];
      aRun(doc)((read) =>
        sent([
          ["A", "B"],
          ["a1", `b1 ${/\[figure:\d+[^\]]*\]/.exec(shownOf(read, "a1"))?.[0] ?? ""}`],
          ["a2", "b2"],
        ])(read),
      );
      expect(elementsOf(tableIn(doc))).toHaveLength(3);
      expect(elementsOf(tableIn(doc))[1]).toBe(row);
      const note = opened(doc);
      const [one, ...rest] = waitingIds(doc);
      note.decide(one ?? "", first);
      for (const id of rest) note.decide(id, first === "accept" ? "reject" : "accept");
      const words = rowsOf(doc)
        .join(" ")
        .replace(/=\S+/g, "")
        .split(/[\s|]+/)
        .filter(Boolean);
      expect(words.sort()).toEqual(["A", "B", "a1", "a2", "b1", "b2"]);
    }
  });

  // protects=a row moved and another taken out in one table: accepting the move and keeping the other row leaves the moved row before it, as the User had them, after the row the agent put it after (seed 4174 of the property test); fails_when=the moved row goes after the row taken out, in an order neither the User's table nor the agent's had
  it("puts a row moved among the rows taken out where the User had them", () => {
    const doc = noteOf([
      ["A", "B"],
      ["a1", "b1"],
      ["a2", "b2"],
      ["a3", "b3"],
      ["a4", "b4"],
      ["a5", "b5"],
    ]);
    aRun(doc)(
      sent([
        ["A", "B"],
        ["a1", "b1"],
        ["a2", "b2"],
        ["a4", "b4"],
        ["a3", "b3"],
      ]),
    );
    const note = opened(doc);
    const ids = waitingIds(doc);
    expect(ids).toHaveLength(2);
    // By its words: a moved cell's paragraph has a random id, which can hold "a5".
    const a5 = elementsOf(tableIn(doc)).find((row) =>
      row
        .toString()
        .replace(/<[^>]*>/g, "")
        .startsWith("a5"),
    );
    const gone = readProposalAttribute(a5?.getAttribute(PROPOSAL_ATTRIBUTE))?.id;
    note.decide(ids.find((id) => id !== gone) ?? "", "accept");
    note.decide(gone ?? "", "reject");
    expect(waitingIds(doc)).toEqual([]);
    expect(rowsOf(doc)).toEqual(["A | B", "a1 | b1", "a2 | b2", "a4 | b4", "a3 | b3", "a5 | b5"]);
  });
});

describe("a calculated figure in what an outside agent rewrites, as the editor shows the change (#3958)", () => {
  const COSTS: JSONContent = {
    type: "paragraph",
    attrs: { id: "costs" },
    content: [
      { type: "text", text: "Costs fell " },
      figure("f7", 7),
      { type: "text", text: " last year." },
    ],
  };

  /** The Note after one call of `changes`, opened in the editor. */
  function changed(doc: Y.Doc, changes: (read: NamedNote) => NamedChange[]) {
    aRun(doc)(changes);
    return opened(doc);
  }

  const paragraphNamed = (read: NamedNote, words: string) => {
    const at = read.paragraphs.findIndex((each) => each.text.includes(words));
    if (at < 0) throw new Error(`No paragraph reads ${words}.`);
    return at;
  };

  // protects=a paragraph's rewrite that takes its calculated figure out arrives current in the editor as in the core: the figure shows as taken out, and Accept takes it; fails_when=the editor reads the change's text without the figure and shows it out of date as it arrives, so Accept does nothing
  it("arrives current when a paragraph's rewrite takes its figure out", () => {
    const doc = noteOf(ROUTES, [COSTS]);
    const note = changed(doc, (read) => [
      { kind: "rewrite", at: paragraphNamed(read, "Costs fell"), text: "Costs fell last year." },
    ]);
    expect(outOfDateProposals(doc.getXmlFragment(MIND_CONTENT_FIELD))).toEqual(new Set());
    expect(proposalsIn(note.editor.state.doc).map((each) => each.outOfDate)).toEqual([false]);
    expect(note.decideAll("accept")).toHaveLength(1);
    expect(nodesOf(doc, CALCULATED_FIGURE_NODE).has("f7")).toBe(false);
  });

  // protects=a paragraph's rewrite that keeps its calculated figure arrives current in the editor, the figure the same node once accepted; fails_when=the editor shows the change out of date as it arrives
  it("arrives current when a paragraph's rewrite keeps its figure", () => {
    const doc = noteOf(ROUTES, [COSTS]);
    const figure = nodesOf(doc, CALCULATED_FIGURE_NODE).get("f7");
    const note = changed(doc, (read) => {
      const at = paragraphNamed(read, "Costs fell");
      const handle = /\[figure:\d+[^\]]*\]/.exec(read.paragraphs[at]?.text ?? "")?.[0] ?? "";
      return [{ kind: "rewrite", at, text: `Costs fell ${handle} this year.` }];
    });
    expect(proposalsIn(note.editor.state.doc).map((each) => each.outOfDate)).toEqual([false]);
    note.decideAll("accept");
    expect(nodesOf(doc, CALCULATED_FIGURE_NODE).get("f7")).toBe(figure);
  });

  // protects=a cell holding only a calculated figure, rewritten to words, arrives current in the editor, and Accept leaves the words; fails_when=the editor shows the change out of date as it arrives
  it("arrives current when a cell holding only a figure is rewritten to words", () => {
    const doc = noteOf([
      ["Route", "Drops"],
      ["Eastbrook", [figure("f23", 23)]],
    ]);
    const note = changed(doc, (read) => {
      const [at = -1] = tableRead(read).rows[1]?.cells[1]?.at ?? [];
      return [{ kind: "rewrite", at, text: "24" }];
    });
    expect(proposalsIn(note.editor.state.doc).map((each) => each.outOfDate)).toEqual([false]);
    note.decideAll("accept");
    expect(rowsOf(doc)).toEqual(["Route | Drops", "Eastbrook | 24"]);
  });
});
