/**
 * Random runs of an outside agent's changes to a Note's table (#3958): a table of distinct values,
 * some cells holding a calculated figure, the calls an agent makes to it as it reads it, and the
 * edits the User makes between them. A value names its place: "c3" is column C's in row 3, "r7c"
 * column C's in the row the User added seventh, so wherever a decision leaves a value, whether it
 * is still in its row and under its heading can be read off it. What the agent writes is new
 * ("n4"), and so is a heading it adds ("N5"), and what the User types ("t6").
 */
import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { NamedChange, NamedNote } from "../../src/core/agents/proposals";
import { CALCULATED_FIGURE_NODE, MIND_CONTENT_FIELD, PROPOSAL_ATTRIBUTE } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  cellsInColumnsOf,
  gridOf,
  pendingProposals,
  readProposalAttribute,
  readProposalRef,
  resolveProposals,
} from "../../src/shared/proposals";
import type { random } from "./random";

type Rng = ReturnType<typeof random>;

const schema = getSchema(noteExtensions());
const LETTERS = ["a", "b", "c", "d", "e"];

/** What a reading names "(yours)": a run's own change, read as it will be. */
export const RUN_WORDS = {
  citation: () => null,
  waiting: "(waiting)",
  busy: "(busy)",
  yours: "(yours)",
  yoursRemoved: "(removed)",
};

/** A run's counters: each new value, figure and paragraph has a number no other has. */
export interface Fresh {
  next(prefix: string): string;
}

export function fresh(): Fresh {
  let count = 0;
  return { next: (prefix) => `${prefix}${++count}` };
}

const figureNode = (n: string): JSONContent => ({
  type: CALCULATED_FIGURE_NODE,
  attrs: { id: `f${n}`, figure: { id: `fig-${n}`, value: Number(n), shown: `${n}%` } },
});

const cellJSON = (
  header: boolean,
  id: string,
  words: string,
  figure: JSONContent | null,
): JSONContent => ({
  type: header ? "tableHeader" : "tableCell",
  attrs: { colspan: 1, rowspan: 1 },
  content: [
    {
      type: "paragraph",
      attrs: { id },
      content: [
        ...(words === "" ? [] : [{ type: "text", text: figure ? `${words} ` : words }]),
        ...(figure ? [figure] : []),
      ],
    },
  ],
});

/** A Note of a paragraph and a table of 2 to 5 columns and 2 to 5 rows, a quarter of its cells with a figure. */
export function randomTable(rng: Rng, made: Fresh): Y.Doc {
  const columns = 2 + Math.floor(rng.next() * 4);
  const rows = 2 + Math.floor(rng.next() * 4);
  const table: JSONContent = {
    type: "table",
    attrs: { id: "t1" },
    content: Array.from({ length: rows + 1 }, (_, row) => ({
      type: "tableRow",
      content: LETTERS.slice(0, columns).map((letter) =>
        cellJSON(
          row === 0,
          made.next("p"),
          row === 0 ? letter.toUpperCase() : `${letter}${row}`,
          row > 0 && rng.next() < 0.25 ? figureNode(made.next("")) : null,
        ),
      ),
    })),
  };
  const doc = new Y.Doc();
  prosemirrorToYXmlFragment(
    schema.nodeFromJSON({
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "intro" }, content: [{ type: "text", text: "Routes." }] },
        table,
      ],
    }),
    doc.getXmlFragment(MIND_CONTENT_FIELD),
  );
  return doc;
}

export const tableIn = (doc: Y.Doc): Y.XmlElement | null =>
  doc
    .getXmlFragment(MIND_CONTENT_FIELD)
    .toArray()
    .find(
      (each): each is Y.XmlElement => each instanceof Y.XmlElement && each.nodeName === "table",
    ) ?? null;

const elementsOf = (parent: Y.XmlElement) =>
  parent.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);

/** How many cells each row of the Note's table holds, waiting ones too. */
export const widthsIn = (doc: Y.Doc): number[] => {
  const table = tableIn(doc);
  return table ? elementsOf(table).map((row) => elementsOf(row).length) : [];
};

type Table = { at: number; rows: { shown: string; at: readonly number[] }[][] };

/** The table as the agent read it: each cell's words and the paragraphs it names. */
function readTable(read: NamedNote): Table | null {
  const [table] = read.tables.values();
  if (!table) return null;
  return {
    at: table.at,
    rows: table.rows.map((row) => row.cells.map((cell) => ({ shown: cell.shown, at: cell.at }))),
  };
}

const pipe = (rows: readonly (readonly string[])[]) =>
  rows
    .flatMap((cells, at) => [
      `| ${cells.join(" | ")} |`,
      ...(at === 0 ? [`| ${cells.map(() => "---").join(" | ")} |`] : []),
    ])
    .join("\n");

const FIGURE = /\[figure:\d+[^\]]*\]/;

/** A cell as a reading shows it, each figure's handle as its value alone: each reading numbers them anew. */
const unnumbered = (shown: string) =>
  shown
    .replace(/\[figure:\d+ ([^\]]*)\]/g, " [figure $1] ")
    .replace(/\s+/g, " ")
    .trim();

/** The table as a reading shows it: each cell's words, a figure by its value. */
export function readingGrid(read: NamedNote): string[][] | null {
  const table = readTable(read);
  return table ? table.rows.map((row) => row.map((cell) => unnumbered(cell.shown))) : null;
}

/**
 * One call an agent makes to the table as it read it, with its kind and the table it asks for, as
 * `readingGrid` reads it; null when the table can't take it.
 */
export function randomCall(
  rng: Rng,
  read: NamedNote,
  made: Fresh,
): { kind: string; changes: NamedChange[]; wanted: string[][] } | null {
  const table = readTable(read);
  if (!table) return null;
  const grid = table.rows.map((row) => row.map((cell) => cell.shown));
  const width = grid[0]?.length ?? 0;
  const body = () => 1 + Math.floor(rng.next() * (grid.length - 1));
  const column = () => Math.floor(rng.next() * width);
  const copy = () => grid.map((row) => [...row]);
  const asked = (kind: string, changes: NamedChange[], rows: string[][]) => ({
    kind,
    changes,
    wanted: rows.map((row) => row.map(unnumbered)),
  });
  const whole = (kind: string, rows: string[][]) =>
    asked(kind, [{ kind: "rewrite" as const, at: table.at, text: pipe(rows) }], rows);
  const newColumn = (rows: string[][], place: number) => {
    const heading = made.next("N");
    return rows.map((row, at) => [
      ...row.slice(0, place),
      at === 0 ? heading : made.next("n"),
      ...row.slice(place),
    ]);
  };
  const moveRow = (rows: string[][]) => {
    if (rows.length < 3) return rows;
    const from = 1 + Math.floor(rng.next() * (rows.length - 1));
    const [row] = rows.splice(from, 1);
    const to = 1 + Math.floor(rng.next() * (rows.length - 1 + 1));
    rows.splice(Math.min(to, rows.length), 0, row ?? []);
    return rows;
  };
  const figured = () =>
    grid
      .flatMap((row, r) => row.map((shown, c) => ({ r, c, shown })))
      .filter(({ r, shown }) => r > 0 && FIGURE.test(shown));
  if (width === 0 || grid.length < 2 || grid.some((row) => row.length !== width)) return null;
  switch (Math.floor(rng.next() * 12)) {
    case 0: {
      const r = body();
      const c = column();
      const cell = table.rows[r]?.[c];
      if (cell?.at.length !== 1) return null;
      const figure = FIGURE.exec(cell.shown)?.[0];
      const text = figure && rng.next() < 0.5 ? `${made.next("n")} ${figure}` : made.next("n");
      const rows = copy();
      const row = rows[r];
      if (row) row[c] = text;
      return asked(
        figure && !text.includes("figure") ? "figure out" : "cell",
        [{ kind: "rewrite", at: cell.at[0] ?? -1, text }],
        rows,
      );
    }
    case 1: {
      if (grid.length < 3) return null;
      const r = body();
      const row = table.rows[r] ?? [];
      return asked(
        "row out",
        row.flatMap((cell) => cell.at.map((at) => ({ kind: "remove" as const, at }))),
        copy().filter((_, at) => at !== r),
      );
    }
    case 2: {
      const r = body();
      const row = table.rows[r] ?? [];
      const after = Math.max(-1, ...row.flatMap((cell) => cell.at));
      if (after < 0) return null;
      const cells = Array.from({ length: width }, () => made.next("n"));
      const rows = copy();
      rows.splice(r + 1, 0, cells);
      return asked("row in", [{ kind: "add", after, text: `| ${cells.join(" | ")} |` }], rows);
    }
    case 3:
      return grid.length < 3 ? null : whole("row moved", moveRow(copy()));
    case 4: {
      if (width < 3) return null;
      const at = column();
      return asked(
        "column out",
        table.rows.flatMap((row) =>
          (row[at]?.at ?? []).map((each) => ({ kind: "remove" as const, at: each })),
        ),
        copy().map((row) => row.filter((_, place) => place !== at)),
      );
    }
    case 5:
      return whole("column in", newColumn(copy(), Math.floor(rng.next() * (width + 1))));
    case 6: {
      const from = column();
      const to = column();
      if (from === to) return null;
      return whole(
        "column moved",
        grid.map((row) => {
          const cells = [...row];
          const [cell] = cells.splice(from, 1);
          cells.splice(to, 0, cell ?? "");
          return cells;
        }),
      );
    }
    case 7: {
      let rows = moveRow(copy());
      if (rng.next() < 0.6) rows = newColumn(rows, Math.floor(rng.next() * (width + 1)));
      if (rows.length > 3 && rng.next() < 0.3)
        rows.splice(1 + Math.floor(rng.next() * (rows.length - 1)), 1);
      return whole("table sent", rows);
    }
    case 8: {
      const cells = grid
        .flatMap((row, r) => row.map((shown, c) => ({ r, c, shown })))
        .filter(({ r }) => r > 0);
      const from = cells.find((cell) => FIGURE.test(cell.shown));
      const plain = cells.filter((cell) => !FIGURE.test(cell.shown));
      const to = plain[Math.floor(rng.next() * plain.length)];
      if (!from || !to) return null;
      const figure = FIGURE.exec(from.shown)?.[0] ?? "";
      const rows = copy();
      const source = rows[from.r];
      const target = rows[to.r];
      if (!source || !target) return null;
      source[from.c] = from.shown.replace(figure, "").trim();
      target[to.c] = `${to.shown} ${figure}`;
      return whole("figure in", rows);
    }
    case 9: {
      if (width < 3) return null;
      const at = column();
      return whole(
        "column dropped",
        copy().map((row) => row.filter((_, place) => place !== at)),
      );
    }
    case 10: {
      const r = body();
      const c = column();
      const rows = copy();
      const row = rows[r];
      if (!row) return null;
      const figure = FIGURE.exec(row[c] ?? "")?.[0];
      row[c] = figure ? `${made.next("n")} ${figure}` : made.next("n");
      return whole("value changed", rows);
    }
    default: {
      const cells = figured();
      const picked = cells[Math.floor(rng.next() * cells.length)];
      if (!picked) return null;
      const rows = copy();
      const row = rows[picked.r];
      if (!row) return null;
      row[picked.c] = picked.shown.replace(FIGURE, "").replace(/\s+/g, " ").trim();
      return whole("figure dropped", rows);
    }
  }
}

const proposalOf = (element: Y.XmlElement) =>
  readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));

/** Whether a change adds this element or one it is in, below the table. */
const added = (element: Y.XmlElement) => {
  for (
    let at: unknown = element;
    at instanceof Y.XmlElement && at.nodeName !== "table";
    at = at.parent
  ) {
    if (proposalOf(at)?.kind === "insert") return true;
  }
  return false;
};

/** Whether a cell is the User's own to type into: nothing a change wrote in its words. */
const plainWords = (cell: Y.XmlElement) =>
  elementsOf(cell).every(
    (paragraph) =>
      !proposalOf(paragraph) &&
      paragraph
        .toArray()
        .every((child) =>
          child instanceof Y.XmlText
            ? (child.toDelta() as { attributes?: Record<string, unknown> }[]).every((run) =>
                Object.keys(run.attributes ?? {}).every((key) => !key.startsWith("proposal")),
              )
            : !(child instanceof Y.XmlElement) || !proposalOf(child),
        ),
  );

/** The table as the User has it, no change waiting: each row's cells' words and figures. */
export type UserTable = { words: string[]; figures: string[] }[][];

export const userTableOf = (doc: Y.Doc): UserTable => cellsIn(doc);

/** One edit of the User's, and what it did to their table. */
export interface UserEdit {
  kind: string;
  /** The values it put in, by the row and column each belongs to. */
  values: { value: string; row: string; column: string }[];
  /** The values it took out. */
  removed: string[];
  /** The changes with a part in its cell, its row or its column: the only ones it may put out of date. */
  touched: Set<string>;
  /** The cell or row it changed, for a change that arrives later to show. */
  part: Y.XmlElement;
  /** Where in the table the run reads it did: its cell's row and column, and the word or figure. */
  at: { row: string; column: string; added?: string; removed?: string } | null;
  /** The row it put in, by its own. */
  row?: string;
}

/** A cell's place in the User's table: its row among those no change puts in, it among its row's cells. */
function userPlaceOf(
  table: Y.XmlElement,
  row: Y.XmlElement,
  cell: Y.XmlElement,
  drawn: ReadonlySet<Y.XmlElement>,
): { row: number; column: number } | null {
  const rows = elementsOf(table).filter((each) => proposalOf(each)?.kind !== "insert");
  const cells = elementsOf(row).filter(
    (each) => proposalOf(each)?.kind !== "insert" && !drawn.has(each),
  );
  const at = { row: rows.indexOf(row), column: cells.indexOf(cell) };
  return at.row < 0 || at.column < 0 ? null : at;
}

/** The changes with a part in a cell, in its row or in its column. */
function touchedBy(table: Y.XmlElement, row: Y.XmlElement, cell: Y.XmlElement): Set<string> {
  const ids = new Set(pendingProposals(cell).map((ref) => ref.id));
  const place = elementsOf(row).indexOf(cell);
  for (const each of [row, ...elementsOf(table).map((other) => elementsOf(other)[place])]) {
    const proposal = each && proposalOf(each);
    if (proposal) ids.add(proposal.id);
  }
  return ids;
}

/**
 * One edit of the User's between two calls, as the editor makes it: words typed at the end of a
 * cell of theirs (one a change takes out too, or one a change rewrote), a word of theirs deleted,
 * a figure of theirs put at a cell's end, or a row of their own values put in, as wide as the
 * heading row. `users` becomes the table as the User then has it.
 */
export function userEdit(rng: Rng, doc: Y.Doc, made: Fresh, users: UserTable): UserEdit | null {
  const table = tableIn(doc);
  if (!table) return null;
  const rows = elementsOf(table);
  const heading = rows[0];
  if (!heading) return null;
  const columnOf = (cell: Y.XmlElement, row: Y.XmlElement) => {
    const words = tokensOf(elementsOf(heading)[elementsOf(row).indexOf(cell)] ?? cell).words;
    return words.find((word) => /^([A-E]|N\d+)$/.test(word)) ?? "?";
  };
  // A cell of the User's in the place of a column a change puts in is drawn as that change's.
  const drawn = new Set(
    cellsInColumnsOf(gridOf(table))
      .places.filter((place) => place.on === "reject")
      .flatMap((place) => {
        const row = rows[place.row];
        const cell = row && elementsOf(row)[place.cell];
        return cell ? [cell] : [];
      }),
  );
  const theirs = rows.slice(1).flatMap((row) =>
    elementsOf(row)
      .filter((cell) => !added(cell) && !drawn.has(cell))
      .map((cell) => ({ row, cell })),
  );
  const kind = Math.floor(rng.next() * 5);
  if (kind < 4) {
    const candidates = theirs.filter(({ cell }) =>
      kind === 1 ? !plainWords(cell) : kind === 2 ? plainWords(cell) : true,
    );
    const picked = candidates[Math.floor(rng.next() * candidates.length)];
    if (!picked) return null;
    const place = userPlaceOf(table, picked.row, picked.cell, drawn);
    const model = place && users[place.row]?.[place.column];
    if (!model) return null;
    const own = tokensOf(picked.cell).words.find((word) => /^([a-e]\d|r\d+[a-e])$/.test(word));
    const at = { row: rowOf(own ?? ""), column: columnOf(picked.cell, picked.row) };
    const touched = touchedBy(table, picked.row, picked.cell);
    // The cell's last paragraph of the User's: one a change puts in goes with it.
    const paragraph = elementsOf(picked.cell)
      .filter((each) => proposalOf(each)?.kind !== "insert")
      .at(-1);
    const text = paragraph
      ?.toArray()
      .filter((child) => child instanceof Y.XmlText)
      .at(-1);
    if (kind === 2) {
      // A word of theirs out of a cell that keeps another, as Backspace takes it.
      const found = (paragraph?.toArray() ?? []).flatMap((child) => {
        if (!(child instanceof Y.XmlText)) return [];
        let offset = 0;
        return (child.toDelta() as { insert: unknown; attributes?: object }[]).flatMap((run) => {
          const start = offset;
          offset += typeof run.insert === "string" ? run.insert.length : 1;
          if (typeof run.insert !== "string" || Object.keys(run.attributes ?? {}).length > 0)
            return [];
          return [...run.insert.matchAll(/\S+/g)].map((match) => ({
            child,
            word: match[0],
            at: start + (match.index ?? 0),
          }));
        });
      });
      const word = found[Math.floor(rng.next() * found.length)];
      if (!word || model.words.length + model.figures.length < 2) return null;
      if (!model.words.includes(word.word)) return null;
      doc.transact(() => word.child.delete(word.at, word.word.length));
      model.words.splice(model.words.indexOf(word.word), 1);
      return {
        kind: "word deleted",
        values: [],
        removed: [word.word],
        touched,
        part: picked.cell,
        at: { ...at, removed: word.word },
      };
    }
    if (kind === 3) {
      if (!paragraph) return null;
      const n = made.next("");
      const figure = new Y.XmlElement(CALCULATED_FIGURE_NODE) as unknown as Y.XmlElement<
        Record<string, string | object>
      >;
      figure.setAttribute("id", `f${n}`);
      figure.setAttribute("figure", { id: `fig-${n}`, value: Number(n), shown: `${n}%` });
      doc.transact(() => paragraph.insert(paragraph.length, [figure as unknown as Y.XmlElement]));
      model.figures.push(`#f${n}`);
      return {
        kind: "figure put in",
        values: [{ value: `#f${n}`, ...at }],
        removed: [],
        touched,
        part: picked.cell,
        at: { ...at, added: `[figure ${n}%]` },
      };
    }
    if (!(text instanceof Y.XmlText)) return null;
    const typed = made.next("t");
    doc.transact(() => text.insert(text.length, ` ${typed}`, {}));
    model.words.push(typed);
    return {
      kind: kind === 1 ? "typed into a change" : "typed",
      values: [{ value: typed, ...at }],
      removed: [],
      touched,
      part: picked.cell,
      at: { ...at, added: typed },
    };
  }
  const row = made.next("r");
  const values: { value: string; row: string; column: string }[] = [];
  const modelRow: UserTable[number] = [];
  const element = new Y.XmlElement("tableRow");
  const touched = new Set<string>();
  for (const [place, cell] of elementsOf(heading).entries()) {
    const column = columnOf(cell, heading);
    // A cell under a heading a change puts in is drawn as that change's: the User leaves it be.
    const value =
      /^[A-E]$/.test(column) && proposalOf(cell)?.kind !== "insert"
        ? `${row}${column.toLowerCase()}`
        : "";
    if (value !== "") values.push({ value, row, column });
    for (const each of rows) {
      const other = elementsOf(each)[place];
      const proposal = other && proposalOf(other);
      if (proposal) touched.add(proposal.id);
    }
    if (proposalOf(cell)?.kind !== "insert") {
      modelRow.push({ words: value === "" ? [] : [value], figures: [] });
    }
    const cellElement = new Y.XmlElement("tableCell") as unknown as Y.XmlElement<
      Record<string, number>
    >;
    cellElement.setAttribute("colspan", 1);
    cellElement.setAttribute("rowspan", 1);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.setAttribute("id", made.next("p"));
    // Inserted at a place it names, as one not yet in a document can't be read for its length.
    if (value !== "") paragraph.insert(0, [new Y.XmlText(value)]);
    cellElement.insert(0, [paragraph]);
    element.insert(place, [cellElement as unknown as Y.XmlElement]);
  }
  const at = 1 + Math.floor(rng.next() * rows.length);
  const before = rows
    .slice(0, Math.min(at, rows.length))
    .filter((each) => proposalOf(each)?.kind !== "insert").length;
  doc.transact(() => table.insert(Math.min(at, table.length), [element]));
  users.splice(before, 0, modelRow);
  return { kind: "row", values, removed: [], touched, part: element, at: null, row };
}

/** A value's row: "3" for "c3", "r7" for "r7c". */
export const rowOf = (value: string) =>
  /^[a-e](\d)$/.exec(value)?.[1] ?? /^(r\d+)[a-e]$/.exec(value)?.[1] ?? "";

/** A cell's words and the figures in it, by id, waiting ones too. */
function tokensOf(element: Y.XmlElement): { words: string[]; figures: string[] } {
  const words: string[] = [];
  const figures: string[] = [];
  const visit = (parent: Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText)
        words.push(
          ...child
            .toString()
            .replace(/<[^>]*>/g, " ")
            .split(/\s+/),
        );
      else if (child instanceof Y.XmlElement) {
        if (child.nodeName === CALCULATED_FIGURE_NODE)
          figures.push(`#${String(child.getAttribute("id"))}`);
        else visit(child);
      }
    }
  };
  visit(element);
  return { words: words.filter((word) => word !== ""), figures };
}

/** What each change takes out and puts in, by id: the values and figures (as "#f3") of what it marks. */
export function changesShown(doc: Y.Doc): {
  removes: Map<string, Set<string>>;
  adds: Map<string, Set<string>>;
} {
  const removes = new Map<string, Set<string>>();
  const adds = new Map<string, Set<string>>();
  const put = (map: Map<string, Set<string>>, id: string, values: readonly string[]) => {
    const set = map.get(id) ?? new Set<string>();
    for (const value of values) set.add(value);
    map.set(id, set);
  };
  const table = tableIn(doc);
  if (!table) return { removes, adds };
  const visit = (parent: Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const run of child.toDelta() as {
          insert: unknown;
          attributes?: Record<string, unknown>;
        }[]) {
          const words =
            typeof run.insert === "string" ? run.insert.split(/\s+/).filter(Boolean) : [];
          for (const [key, value] of Object.entries(run.attributes ?? {})) {
            const ref = readProposalRef(value);
            if (!ref) continue;
            if (key.startsWith("proposalDelete")) put(removes, ref.id, words);
            if (key.startsWith("proposalInsert")) put(adds, ref.id, words);
          }
        }
        continue;
      }
      if (!(child instanceof Y.XmlElement)) continue;
      const proposal = proposalOf(child);
      if (proposal) {
        const { words, figures } =
          child.nodeName === CALCULATED_FIGURE_NODE
            ? { words: [], figures: [`#${String(child.getAttribute("id"))}`] }
            : tokensOf(child);
        put(proposal.kind === "delete" ? removes : adds, proposal.id, [...words, ...figures]);
      }
      if (child.nodeName !== CALCULATED_FIGURE_NODE) visit(child);
    }
  };
  visit(table);
  return { removes, adds };
}

/** The table's rows as the User sees them: each cell's words and figures. */
export const cellsIn = (doc: Y.Doc) => {
  const table = tableIn(doc);
  return table ? elementsOf(table).map((row) => elementsOf(row).map(tokensOf)) : [];
};

/** The figures a cell's place holds, by the id `cellsIn` reads them as. */
export const figuresOf = (doc: Y.Doc) => {
  const figures = new Map<string, { row: string; column: string }>();
  const rows = cellsIn(doc);
  const heading = rows[0] ?? [];
  for (const cells of rows.slice(1)) {
    for (const [at, cell] of cells.entries()) {
      const value = cell.words.find((word) => /^([a-e]\d|r\d+[a-e])$/.test(word));
      for (const figure of cell.figures) {
        figures.set(figure, { row: rowOf(value ?? ""), column: heading[at]?.words[0] ?? "?" });
      }
    }
  }
  return figures;
};

/**
 * What is wrong with the table once every change is decided, for the User's values `expected`:
 * each one still in its row and under its heading, or in a removal the User accepted; nothing a
 * change the User didn't accept put in; and no row emptied of a value its row and column kept.
 */
export function wrongIn(
  doc: Y.Doc,
  expected: ReadonlyMap<string, { row: string; column: string }>,
  shown: ReturnType<typeof changesShown>,
  accepted: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];
  const rows = cellsIn(doc);
  const widths = new Set(rows.map((row) => row.length));
  if (widths.size > 1) problems.push(`R ragged ${rows.map((row) => row.length).join(",")}`);
  const heading = (rows[0] ?? []).map((cell) => cell.words.join(" "));
  const inAccepted = (map: Map<string, Set<string>>, value: string) =>
    [...accepted].some((id) => map.get(id)?.has(value));
  const found = new Map<string, { row: number; column: string }[]>();
  for (const [at, cells] of rows.entries()) {
    for (const [place, cell] of cells.entries()) {
      for (const value of [...cell.words, ...cell.figures]) {
        found.set(value, [...(found.get(value) ?? []), { row: at, column: heading[place] ?? "?" }]);
      }
    }
  }
  // A row taken out and one put in with other words are two changes: the User may keep both.
  for (const [value] of found) {
    if (!expected.has(value) && !/^[A-E]$/.test(value) && !inAccepted(shown.adds, value)) {
      problems.push(`L ${value} stays, put in by no change accepted`);
    }
  }
  // Each row the User's values are in is that row: what its values say they are.
  const rowIds = rows.map((cells) => {
    const ids = new Set(
      cells
        .flatMap((cell) => [...cell.words, ...cell.figures])
        .flatMap((value) => {
          const place = expected.get(value);
          return place ? [place.row] : [];
        }),
    );
    if (ids.size > 1) problems.push(`L a row holds values of rows ${[...ids].join(" and ")}`);
    return [...ids][0] ?? null;
  });
  for (const [value, place] of expected) {
    const places = found.get(value) ?? [];
    if (places.length === 0 && !inAccepted(shown.removes, value)) problems.push(`L ${value} lost`);
    // A figure the agent moved to another cell is there once its change is accepted.
    const moved = value.startsWith("#") && inAccepted(shown.adds, value);
    for (const at of places) {
      if (at.column !== place.column && !moved)
        problems.push(`L ${value} under ${at.column}, not ${place.column}`);
    }
  }
  // A row and a column both kept keep the value where they meet, or what an accepted change wrote there.
  for (const [value, place] of expected) {
    if (found.has(value)) continue;
    const row = rowIds.indexOf(place.row);
    const column = heading.indexOf(place.column);
    if (row < 1 || column < 0) continue;
    const cell = rows[row]?.[column];
    const rewritten = cell?.words.some(
      (word) => /^n\d+$/.test(word) && inAccepted(shown.adds, word),
    );
    if (!rewritten && !value.startsWith("#"))
      problems.push(`L ${value} emptied from its row and column`);
  }
  return problems;
}

/** The User's values in the table as it is: each value and figure with its row and column. */
export function valuesIn(doc: Y.Doc): Map<string, { row: string; column: string }> {
  const values = new Map<string, { row: string; column: string }>();
  const rows = cellsIn(doc);
  const heading = (rows[0] ?? []).map((cell) => cell.words.join(" "));
  for (const cells of rows.slice(1)) {
    const row =
      cells
        .flatMap((cell) => cell.words)
        .map(rowOf)
        .find((each) => each !== "") ?? "";
    for (const [at, cell] of cells.entries()) {
      const column = heading[at] ?? "?";
      for (const value of [...cell.words, ...cell.figures]) values.set(value, { row, column });
    }
  }
  return values;
}

/** The table in one line, to read a failing run by: "+" before a part a change puts in, "-" one it takes out. */
export function tableLine(doc: Y.Doc): string {
  const table = tableIn(doc);
  if (!table) return "(no table)";
  const mark = (element: Y.XmlElement) => {
    const proposal = proposalOf(element);
    return proposal ? `${proposal.kind === "insert" ? "+" : "-"}${proposal.id}:` : "";
  };
  return elementsOf(table)
    .map((row) => {
      const cells = elementsOf(row).map((cell) => {
        const inside: string[] = [];
        const visit = (parent: Y.XmlElement) => {
          for (const child of parent.toArray()) {
            if (child instanceof Y.XmlText) {
              for (const run of child.toDelta() as {
                insert: unknown;
                attributes?: Record<string, unknown>;
              }[]) {
                const words = typeof run.insert === "string" ? run.insert.trim() : "";
                if (words === "") continue;
                const keys = Object.keys(run.attributes ?? {});
                const sign = keys.some((key) => key.startsWith("proposalDelete"))
                  ? "-"
                  : keys.some((key) => key.startsWith("proposalInsert"))
                    ? "+"
                    : "";
                inside.push(`${sign}${words}`);
              }
            } else if (child instanceof Y.XmlElement) {
              if (child.nodeName === CALCULATED_FIGURE_NODE)
                inside.push(`${mark(child)}#${String(child.getAttribute("id"))}`);
              else {
                const own = mark(child);
                if (own !== "") inside.push(`(${own}`);
                visit(child);
                if (own !== "") inside.push(")");
              }
            }
          }
        };
        visit(cell);
        return `${mark(cell)}${inside.join(" ")}`;
      });
      return `${mark(row)}[${cells.join("|")}]`;
    })
    .join(" ");
}

/**
 * The paragraphs holding two texts side by side. The editor's binding joins two as it draws them
 * but loses a third, so a paragraph an Undo brings back with three comes back without its words.
 */
export function textsSideBySide(blocks: Y.XmlFragment): string[] {
  const found: string[] = [];
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    const children = parent.toArray();
    if (
      children.some(
        (child, at) => child instanceof Y.XmlText && children[at + 1] instanceof Y.XmlText,
      )
    ) {
      found.push(parent instanceof Y.XmlElement ? String(parent.getAttribute("id")) : "(Note)");
    }
    for (const child of children) if (child instanceof Y.XmlElement) visit(child);
  };
  visit(blocks);
  return found;
}

/**
 * A copy of the Note with every waiting change decided, as the User can end: each accepted, then
 * each left out of date rejected, or each rejected.
 */
export function decidedCopy(doc: Y.Doc, outcome: "accept" | "reject"): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  const blocks = copy.getXmlFragment(MIND_CONTENT_FIELD);
  copy.transact(() => resolveProposals(blocks, () => true, outcome));
  copy.transact(() => resolveProposals(blocks, () => true, "reject"));
  return copy;
}

/** The elements of the table that show a change: those it marks, and paragraphs with its words. */
export function partsOf(doc: Y.Doc, id: string): Y.XmlElement[] {
  const table = tableIn(doc);
  const found: Y.XmlElement[] = [];
  const visit = (parent: Y.XmlElement) => {
    for (const child of elementsOf(parent)) {
      const marked = proposalOf(child)?.id === id;
      const worded =
        child.nodeName === "paragraph" && pendingProposals(child).some((ref) => ref.id === id);
      if (marked || worded) found.push(child);
      visit(child);
    }
  };
  if (table) visit(table);
  return found;
}

/** Whether one element is in the other, or is it. */
export const overlaps = (a: Y.XmlElement, b: Y.XmlElement): boolean => {
  const within = (part: Y.XmlElement, whole: Y.XmlElement) => {
    for (let at: unknown = part; at instanceof Y.AbstractType; at = at.parent) {
      if (at === whole) return true;
    }
    return false;
  };
  return within(a, b) || within(b, a);
};

const VALUE = /^([a-e]\d|r\d+[a-e]|n\d+|t\d+|[A-E]|N\d+)$/;

/** The values a table holds more than once. */
export function valuesTwice(rows: UserTable): string[] {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const cells of rows) {
    for (const cell of cells) {
      for (const value of [...cell.words.filter((word) => VALUE.test(word)), ...cell.figures]) {
        if (seen.has(value)) twice.add(value);
        seen.add(value);
      }
    }
  }
  return [...twice];
}

/** A row's own: "3" for a row of c3, "r7" for the User's seventh. */
export const rowIdOf = (words: readonly string[]) =>
  words.map(rowOf).find((each) => each !== "") ?? null;

/** Each row's and each column's own, in order, of a table read as words. */
export function orderOf(rows: readonly (readonly (readonly string[])[])[]): {
  rows: string[];
  columns: string[];
} {
  return {
    rows: rows.slice(1).flatMap((cells) => {
      const id = rowIdOf(cells.flat());
      return id === null ? [] : [id];
    }),
    columns: (rows[0] ?? []).map((cell) => cell.join(" ")),
  };
}

/** The words of a grid as a reading shows it, cell by cell. */
export const wordsOfGrid = (grid: readonly (readonly string[])[]) =>
  grid.map((row) => row.map((cell) => cell.split(/\s+/).filter(Boolean)));

/**
 * The pairs of `seen` in an order no table of `allowed` gives them: none that has both has them
 * so, and no chain of those between them in `seen` does, each next pair in a table's order. A
 * row the User keeps where the agent took it out stays where they had it, and one the agent
 * moved past it is after it.
 */
export function outOfOrder(
  seen: readonly string[],
  allowed: readonly (readonly string[])[],
): string[] {
  const before = (first: string, second: string) =>
    allowed.some((order) => {
      const a = order.indexOf(first);
      const b = order.indexOf(second);
      return a >= 0 && b >= 0 && a < b;
    });
  const either = (first: string, second: string) =>
    allowed.some((order) => order.includes(first) && order.includes(second));
  const wrong: string[] = [];
  for (const [at, first] of seen.entries()) {
    const reached = new Set([at]);
    for (let next = at + 1; next < seen.length; next++) {
      const second = seen[next] ?? "";
      const chained = [...reached].some((from) => before(seen[from] ?? "", second));
      if (chained) reached.add(next);
      else if (either(first, second)) wrong.push(`${first} before ${second}`);
    }
  }
  return wrong;
}

/**
 * Cells holding other than one paragraph, and cells left empty that `mayBeEmpty` doesn't allow,
 * by their row's own and their heading.
 */
export function cellsLeftWrong(
  doc: Y.Doc,
  mayBeEmpty: (row: string | null, heading: string) => boolean = () => false,
): string[] {
  const table = tableIn(doc);
  if (!table) return [];
  const wrong: string[] = [];
  const rows = elementsOf(table);
  const heading = (rows[0] ? elementsOf(rows[0]) : []).map((cell) =>
    tokensOf(cell).words.join(" "),
  );
  for (const [r, row] of rows.entries()) {
    const id = rowIdOf(elementsOf(row).flatMap((cell) => tokensOf(cell).words));
    for (const [c, cell] of elementsOf(row).entries()) {
      const paragraphs = elementsOf(cell).length;
      if (paragraphs !== 1) wrong.push(`P row ${r} column ${c} holds ${paragraphs} paragraphs`);
      const { words, figures } = tokensOf(cell);
      if (words.length + figures.length === 0 && !mayBeEmpty(id, heading[c] ?? ""))
        wrong.push(`Z row ${r} column ${c} left empty`);
    }
  }
  return wrong;
}

/** Where a table differs from another, cell by cell, both as words and figures. */
export function tableDiffers(seen: UserTable, wanted: UserTable): string | null {
  const line = (rows: UserTable) =>
    rows
      .map(
        (cells) => `[${cells.map((cell) => [...cell.words, ...cell.figures].join(" ")).join("|")}]`,
      )
      .join(" ");
  const a = line(seen);
  const b = line(wanted);
  return a === b ? null : `${a}, not ${b}`;
}
