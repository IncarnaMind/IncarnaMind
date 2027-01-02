/**
 * Whatever an outside agent writes, its change cites only with the tokens IncarnaMind gave it
 * and keeps only the User's own by their handles (#352): seeded random texts of brackets,
 * digits, emphasis, links, word joiners, tables and footnote lines, tokens among them and in
 * formulas, code and links, on both paths (a rewrite and new paragraphs), over a Note with a
 * Citation, a footnote that cites and a figure; each accepted, and its Citations, footnotes
 * and figures counted.
 */
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  ChangeRefused,
  HeldParagraph,
  namedNote,
  proposeNamed,
} from "../../src/core/agents/proposals";
import {
  CALCULATED_FIGURE_NODE,
  FOOTNOTE_NODE,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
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
import {
  CITABLE,
  type Citable,
  citingIn,
  harbours,
  optionsWith,
  propose,
  QUOTES,
  SPRING,
} from "../helpers/agentChanges";
import { boundEditorTo } from "../helpers/editor";
import { random } from "../helpers/random";
import {
  cellsIn,
  cellsLeftWrong,
  changesShown,
  decidedCopy,
  fresh,
  orderOf,
  outOfOrder,
  overlaps,
  partsOf,
  RUN_WORDS,
  randomCall,
  randomTable,
  readingGrid,
  rowIdOf,
  tableDiffers,
  tableLine,
  textsSideBySide,
  type UserEdit,
  userEdit,
  userTableOf,
  valuesIn,
  valuesTwice,
  widthsIn,
  wordsOfGrid,
  wrongIn,
} from "../helpers/tableRuns";

const WORDS = [
  "Tides",
  "rise",
  "the",
  "moon",
  "is",
  "cheese",
  "harbour",
  "walls",
  "大潮",
  "每月",
  "2023",
];

/** What reads as a marker, a source or a format somewhere, and none of it is a token. */
const NOISE = [
  "[1]",
  "[2]",
  "[^1]",
  "[^2]",
  "[=1]",
  "[**1**]",
  "[*1*]",
  "[_1_]",
  "[__1__]",
  "[~~1~~]",
  "[_^1_]",
  "[**^1**]",
  "[=**1**]",
  "**[1]**",
  "*[^1]*",
  "\\[1]",
  "\\[^1]",
  "[\\^1]",
  "[\\*1\\*]",
  "[sic]",
  "[Tides]",
  "[Tides.md]",
  "[Tides, p. 1]",
  "[Moon]",
  "[\u20601]",
  "[\u2060^1]",
  "\u2060",
  "[ 1 ]",
  "**bold**",
  "*it*",
  "_under_",
  "~~gone~~",
  "`[1]`",
  "$x$",
  "[link](https://example.com)",
  "[[1]](https://example.com)",
  "[see](https://example.com/[1])",
  "\\[kept:1]",
  "\\[note:1]",
  "[cite:zzzz9999]",
  "[cite:BAD]",
  "[cite:ownwork1]",
  "【1】",
  "［1］",
  "<removed>",
  "42",
  "3.5%",
  "(1)",
  "^1",
  "=1",
];

/**
 * Where a token can stand that isn't after words: what each path makes of it. A rewrite reads
 * no Markdown but formulas, so there it cites where it stands; new paragraphs are Markdown, so
 * there one in code is words, and one in a formula or a link's address is refused. A rewrite
 * that writes a heading or a list becomes those Blocks, so it reads as new paragraphs do (#3747).
 */
const WRAPS = {
  formula: { wrap: (token: string) => `$x ${token} y$`, rewrite: "refused", add: "refused" },
  address: {
    wrap: (token: string) => `[see](https://example.com/${token})`,
    rewrite: "cites",
    add: "refused",
  },
  autolink: {
    wrap: (token: string) => `<https://example.com/${token}>`,
    rewrite: "cites",
    add: "refused",
  },
  code: { wrap: (token: string) => `\`${token}\``, rewrite: "cites", add: "words" },
  linkText: {
    wrap: (token: string) => `[${token}](https://example.com)`,
    rewrite: "cites",
    add: "cites",
  },
} as const;
type Wrap = keyof typeof WRAPS;
const WRAPPED = Object.keys(WRAPS) as Wrap[];

/**
 * One random agent text and what it cites: how often each token it may cite stands in it after
 * words, the tokens it wraps, and whether it keeps the User's Citation ("[kept:1]") and footnote
 * ("[note:1]") by their handles.
 */
function agentText(rng: ReturnType<typeof random>, allowHandles = true) {
  const units: { tokens: Citable[]; wrapped: { wrap: Wrap; token: Citable }[] }[] = [];
  let current: { tokens: Citable[]; wrapped: { wrap: Wrap; token: Citable }[] } | null = null;
  let keepsCitation = false;
  let keepsNote = false;
  let writesBlocks = false;
  const piece = (): string => {
    const roll = rng.next();
    if (roll < 0.02) {
      const token = rng.pick(CITABLE);
      const wrap = rng.pick(WRAPPED);
      current?.wrapped.push({ wrap, token });
      return WRAPS[wrap].wrap(`[cite:${token}]`);
    }
    if (roll < 0.12) {
      const token = rng.pick(CITABLE);
      current?.tokens.push(token);
      return `[cite:${token}]`;
    }
    if (allowHandles && !keepsCitation && roll < 0.16) {
      keepsCitation = true;
      return "[kept:1]";
    }
    if (allowHandles && !keepsNote && roll < 0.2) {
      keepsNote = true;
      return "[note:1]";
    }
    if (roll < 0.6) return rng.pick(NOISE);
    return rng.pick(WORDS);
  };
  const words = (min: number, spread: number) => {
    const unit = { tokens: [] as Citable[], wrapped: [] as { wrap: Wrap; token: Citable }[] };
    units.push(unit);
    current = unit;
    const built = Array.from({ length: min + Math.floor(rng.next() * spread) }, piece).join(" ");
    current = null;
    return built;
  };
  const plainWords = () =>
    Array.from({ length: 2 + Math.floor(rng.next() * 3) }, () => rng.pick(WORDS)).join(" ");
  const block = (): string => {
    const roll = rng.next();
    if (roll < 0.15) {
      const rows = Array.from(
        { length: 1 + Math.floor(rng.next() * 3) },
        () => `| ${words(1, 3)} | ${words(1, 2)} |`,
      );
      return ["| Claim | Source |", "| --- | --- |", ...rows].join("\n");
    }
    if (roll < 0.3) writesBlocks = true;
    if (roll < 0.22) return `## ${words(1, 4)}`;
    if (roll < 0.3) return `- ${words(2, 5)}`;
    // A footnote's definition, as Markdown writes one: never where a token goes.
    if (roll < 0.35) return `[^1]: ${plainWords()}`;
    return `${words(3, 8)}.`;
  };
  const text = Array.from({ length: 1 + Math.floor(rng.next() * 3) }, block).join("\n\n");
  return { text, units, keepsCitation, keepsNote, writesBlocks };
}

const CASES = 2000;

describe("an outside agent's change, whatever it writes (#352)", () => {
  for (const path of ["rewrite", "add"] as const) {
    it(`cites only with its tokens, and keeps only by its handles: ${CASES} seeded texts, ${path}`, () => {
      const rng = random(path === "rewrite" ? 352 : 2387);
      const outcomes: Record<string, number> = {};
      for (let index = 0; index < CASES; index++) {
        const written = agentText(rng, path === "rewrite");
        const { blocks, outcome } = propose(path, written.text);
        outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
        const expected: Record<string, number> = {};
        const add = (key: string, n = 1) => {
          if (n > 0) expected[key] = (expected[key] ?? 0) + n;
        };
        const accepted = outcome === "accepted";
        const reads = path === "rewrite" && written.writesBlocks ? "add" : path;
        const wraps = written.units.flatMap((unit) =>
          unit.wrapped.map((each) => ({ ...each, made: WRAPS[each.wrap][reads] })),
        );
        if (wraps.some((each) => each.made === "refused")) expect(accepted).toBe(false);
        // A rewrite replaces the User's paragraph: what it keeps of it, it keeps by handle, and
        // never a figure.
        const keepsAll = path === "add" || !accepted;
        add(`tides: ${SPRING}`, keepsAll || written.keepsCitation ? 1 : 0);
        const keepsNote = keepsAll || written.keepsNote ? 1 : 0;
        add(FOOTNOTE_NODE, keepsNote);
        add(`harbours: ${harbours.quote}`, keepsNote);
        add(CALCULATED_FIGURE_NODE, keepsAll ? 2 : 1);
        if (accepted) {
          // Strictly identical repeats within the same sentence/cell deduplicate to one Citation.
          for (const unit of written.units) {
            const cited = new Set<Citable>(unit.tokens);
            for (const each of unit.wrapped) {
              if (WRAPS[each.wrap][reads] === "cites") cited.add(each.token);
            }
            for (const token of cited) add(`moon: ${QUOTES[token]}`, 1);
          }
        }
        expect(citingIn(blocks), `${path} #${index}: ${JSON.stringify(written.text)}`).toEqual(
          expected,
        );
        expect(pendingProposals(blocks)).toEqual([]);
      }
      // Most texts are proposed: a refusal is only for a change IncarnaMind can't write as it is.
      expect(outcomes.accepted ?? 0).toBeGreaterThan(CASES * 0.7);
      expect(outcomes["agents.propose.unplaced"] ?? 0).toBe(0);
      // Unplaceable handles are always refused and never land as literal text.
      for (const stray of ["Stray [kept:2] text.", "Stray [note:2] text."]) {
        expect(propose(path, stray).outcome).toBe("agents.propose.handle");
      }
    });
  }
});

/** How many runs, and the first one's seed: TABLE_RUNS=5000 TABLE_SEED=1 runs 5,000 fresh ones. */
const TABLE_RUNS = Number(process.env.TABLE_RUNS ?? 500);
const TABLE_SEED = Number(process.env.TABLE_SEED ?? 3958);

/**
 * The table asked for with the User's edits made since in its cells, and the rows they put in,
 * whose place the table asked for doesn't say; null when an edit's cell isn't in it.
 */
function withEdits(
  asked: readonly (readonly string[])[],
  edits: readonly UserEdit[],
): { grid: string[][][]; rows: Set<string> } | null {
  const grid = wordsOfGrid(asked);
  const heading = (grid[0] ?? []).map((cell) => cell.join(" "));
  const rows = new Set<string>();
  for (const edit of edits) {
    if (edit.row) rows.add(edit.row);
    if (!edit.at) continue;
    const { row, column, added, removed } = edit.at;
    const cells = grid.find((each, at) => at > 0 && rowIdOf(each.flat()) === row);
    const cell = cells?.[heading.indexOf(column)];
    if (!cell) return null;
    if (added) cell.push(...added.split(" "));
    if (removed) {
      if (!cell.includes(removed)) return null;
      cell.splice(cell.indexOf(removed), 1);
    }
  }
  return { grid, rows };
}

/** Where two tables differ, each cell's words in any order: a figure is put at a cell's end. */
function sameCells(seen: string[][][], wanted: string[][][]): string | null {
  const line = (grid: string[][][]) =>
    grid.map((cells) => `[${cells.map((cell) => [...cell].sort().join(" ")).join("|")}]`).join(" ");
  return line(seen) === line(wanted) ? null : `${line(seen)}, not ${line(wanted)}`;
}

/**
 * One run, by its seed: a random table, one to three calls of an outside agent to it (most as the
 * calls of one conversation's run, the rest as requests of their own), now and then an edit of the
 * User's between two, then each change decided at random on the change bar, one at a time, then
 * Undo, then Accept all and Reject all. Returns what went wrong, each problem with its class:
 * L a value lost or moved, R a row of another width, W a change out of date as it arrives or put
 * out of date by a later call, T one put out of date by an edit of the User's that didn't touch
 * it, E an internal error, F a change the editor shows other than the core, U an Undo that
 * doesn't give back what was there, A the run's reading or Accept all other than the table it
 * last asked for, J Reject all other than the User's table, D a value twice, O rows or columns in
 * an order neither the User nor the agent had them in, P a cell of other than one paragraph, Z a
 * cell left empty.
 */
function tableRun(seed: number): { said: string; problems: string[] } {
  const rng = random(seed);
  const made = fresh();
  const doc = randomTable(rng, made);
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const expected = valuesIn(doc);
  const users = userTableOf(doc);
  const run = rng.next() < 0.75;
  const own = new Set<string>();
  const steps: string[] = [];
  const problems: string[] = [];
  /** The tables asked for, in turn, the User's edits since the last, and the parts they edited. */
  const asks: string[][][] = [];
  let since: UserEdit[] = [];
  const edited: Y.XmlElement[] = [];
  /** The tables the User saw a row of theirs put in, with what waited accepted or rejected. */
  const seenByUser: string[][][][] = [];
  const wordsIn = (each: Y.Doc) => cellsIn(each).map((cells) => cells.map((cell) => cell.words));
  const idsWaiting = () => new Set(pendingProposals(blocks).map((ref) => ref.id));
  const calls = 1 + Math.floor(rng.next() * 3);
  for (let call = 1; call <= calls; call++) {
    if (call > 1 && rng.next() < 0.3) {
      const staleBefore = outOfDateProposals(blocks);
      const edit = userEdit(rng, doc, made, users);
      if (edit) {
        since.push(edit);
        edited.push(edit.part);
        if (edit.row)
          seenByUser.push(
            ...(["accept", "reject"] as const).map((each) => wordsIn(decidedCopy(doc, each))),
          );
        steps.push(`User ${edit.kind}`);
        for (const { value, row, column } of edit.values) expected.set(value, { row, column });
        for (const value of edit.removed) expected.delete(value);
        for (const id of outOfDateProposals(blocks)) {
          if (!staleBefore.has(id) && !edit.touched.has(id))
            problems.push(`T ${id} out of date by a User ${edit.kind} that didn't touch it`);
        }
      }
    }
    const read = namedNote(blocks, RUN_WORDS, run ? { ownPending: own } : {});
    const asked = randomCall(rng, read, made);
    if (!asked) continue;
    const request = `r${call}`;
    const waitingBefore = idsWaiting();
    const staleBefore = outOfDateProposals(blocks);
    try {
      doc.transact(() =>
        proposeNamed(blocks, read, asked.changes, {
          ...optionsWith(() => made.next(`${request}-`)),
          request,
          ...(run && { own: new Set(own) }),
        }),
      );
      steps.push(asked.kind);
      if (run) own.add(request);
      asks.push(asked.wanted);
      since = [];
      const stale = outOfDateProposals(blocks);
      // Out of date only as it shows what the User edited while it waited (#3958).
      const theirs = (id: string) =>
        partsOf(doc, id).some((part) => edited.some((each) => overlaps(part, each)));
      for (const id of idsWaiting()) {
        if (!stale.has(id) || theirs(id)) continue;
        if (!waitingBefore.has(id)) problems.push(`W ${id} out of date as it arrives`);
        else if (!staleBefore.has(id)) problems.push(`W ${id} put out of date by ${asked.kind}`);
      }
      // The run reads its table as it asked for it, while none of its changes is out of date.
      if (run && stale.size === 0) {
        const now = readingGrid(namedNote(blocks, RUN_WORDS, { ownPending: own }));
        if (JSON.stringify(now) !== JSON.stringify(asked.wanted))
          problems.push(`A reading after ${asked.kind}: ${JSON.stringify(now)}`);
      }
      const joined = textsSideBySide(blocks);
      if (joined.length > 0)
        problems.push(`U texts side by side after ${asked.kind} in ${joined.join(", ")}`);
    } catch (error) {
      steps.push(`${asked.kind} refused`);
      if (!(error instanceof ChangeRefused || error instanceof HeldParagraph)) {
        problems.push(`E ${asked.kind}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  const said = `${run ? "a run" : "requests"}: ${steps.join(" > ")}; waiting ${tableLine(doc)}`;
  const wide = (when: string) => {
    const widths = widthsIn(doc);
    if (new Set(widths).size > 1) problems.push(`R ${when}: ${widths.join(",")}`);
  };
  // Every order the table had: the User's, as they saw it when they put a row in, and each the
  // agent asked for.
  const orders = [
    users.map((cells) => cells.map((cell) => cell.words)),
    ...seenByUser,
    ...asks.map(wordsOfGrid),
  ].map(orderOf);
  // A cell no table gave a value: a User's row's in a column the agent put in, or one in a row or
  // column the agent took out and the User kept, beside what the agent put in; or one asked empty.
  const mayBeEmpty = (row: string | null, heading: string) => {
    if (row?.startsWith("r") === true && /^N\d+$/.test(heading)) return true;
    return asks.map(wordsOfGrid).some((grid) => {
      const at = (grid[0] ?? []).findIndex((cell) => cell.join(" ") === heading);
      if (at < 0) return true;
      if (row === null) return false;
      const cells = grid.find((each, place) => place > 0 && rowIdOf(each.flat()) === row);
      return !cells || cells[at]?.length === 0;
    });
  };
  // Each table the User can end with from here: what waits accepted, or rejected.
  const inOrder = (when: string) => {
    for (const outcome of ["accept", "reject"] as const) {
      const decided = decidedCopy(doc, outcome);
      const rows = cellsIn(decided);
      const twice = valuesTwice(rows);
      if (twice.length > 0) problems.push(`D ${when}, ${outcome}ed: ${twice.join(", ")} twice`);
      const left = cellsLeftWrong(decided, mayBeEmpty);
      if (left.length > 0) problems.push(...left.map((each) => `${each} ${when}, ${outcome}ed`));
      const seen = orderOf(rows.map((cells) => cells.map((cell) => cell.words)));
      const wrong = [
        ...outOfOrder(
          seen.rows,
          orders.map((order) => order.rows),
        ),
        ...outOfOrder(
          seen.columns,
          orders.map((order) => order.columns),
        ),
      ];
      if (wrong.length > 0) problems.push(`O ${when}, ${outcome}ed: ${wrong.join(", ")}`);
    }
  };
  wide("waiting");
  inOrder("waiting");
  const stale = outOfDateProposals(blocks);
  const pending = [...idsWaiting()];
  const editor = boundEditorTo(doc, [ProposalReview]);
  for (const proposal of proposalsIn(editor.state.doc)) {
    if (proposal.outOfDate && !stale.has(proposal.id)) {
      problems.push(`F ${proposal.id} out of date in the editor, current in the Note`);
    }
  }
  // A figure's change, by the change's id: the editor gives a moved copy's figure an id of its own.
  const figureChanges = (each: (visit: (proposal: unknown) => void) => void) => {
    const found: string[] = [];
    each((value) => {
      const proposal = readProposalAttribute(value);
      if (proposal) found.push(`${proposal.kind} ${proposal.id}`);
    });
    return found.sort().join(", ");
  };
  const inNote = figureChanges((visit) => {
    const walk = (parent: Y.XmlFragment | Y.XmlElement) => {
      for (const child of parent.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        if (child.nodeName === CALCULATED_FIGURE_NODE)
          visit(child.getAttribute(PROPOSAL_ATTRIBUTE));
        walk(child);
      }
    };
    walk(blocks);
  });
  const inEditor = figureChanges((visit) =>
    editor.state.doc.descendants((node) => {
      if (node.type.name === CALCULATED_FIGURE_NODE) visit(node.attrs[PROPOSAL_ATTRIBUTE]);
      return true;
    }),
  );
  if (inNote !== inEditor)
    problems.push(`F figures' changes ${inEditor || "none"} in the editor, ${inNote} in the Note`);

  const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
  const waiting = JSON.stringify(blocks.toJSON());
  const shown = changesShown(doc);
  const accepted = new Set<string>();
  let decisions = 0;
  for (const id of [...pending].sort(() => rng.next() - 0.5)) {
    if (!pendingProposals(blocks).some((ref) => ref.id === id)) continue;
    const outcome = rng.next() < 0.5 ? "accept" : "reject";
    const resolved = resolveInEditor(editor, new Set([id]), outcome);
    if (resolved.length === 0) continue;
    decisions++;
    if (outcome === "accept") for (const each of resolved) accepted.add(each.id);
    wide(`after ${outcome} ${id}`);
    inOrder(`after ${outcome} ${id}`);
    const joined = textsSideBySide(blocks);
    if (joined.length > 0)
      problems.push(`U texts side by side after ${outcome} ${id} in ${joined.join(", ")}`);
  }
  // What is left is out of date: Reject alone takes it.
  if (resolveInEditor(editor, "all", "reject").length > 0) decisions++;
  problems.push(...wrongIn(doc, expected, shown, accepted), ...cellsLeftWrong(doc, mayBeEmpty));
  inOrder("decided");
  for (let step = 0; step < decisions; step++) undo?.undo();
  if (JSON.stringify(blocks.toJSON()) !== waiting) problems.push("U Undo of each decision");
  // The last table asked for, with the User's edits since, when nothing waits out of date and
  // it is one request's or the run's.
  const last = asks.at(-1);
  const wanted = last && stale.size === 0 && (run || asks.length === 1) && withEdits(last, since);
  for (const outcome of ["accept", "reject"] as const) {
    const decided = resolveInEditor(editor, "all", outcome).length > 0;
    if (outcome === "accept" && wanted) {
      const now = readingGrid(namedNote(blocks, RUN_WORDS, {})) ?? [];
      const seen = wordsOfGrid(now).filter(
        (cells, at) => at === 0 || !wanted.rows.has(rowIdOf(cells.flat()) ?? ""),
      );
      const differs = sameCells(seen, wanted.grid);
      if (differs) problems.push(`A accept all: ${differs}`);
    }
    if (outcome === "reject") {
      const differs = tableDiffers(cellsIn(doc), users);
      if (differs) problems.push(`J reject all: ${differs}`);
    }
    if (pendingProposals(blocks).length === 0) {
      problems.push(
        ...cellsLeftWrong(doc, mayBeEmpty).map((each) => `${each} after ${outcome} all`),
      );
    }
    if (!decided) continue;
    undo?.undo();
    if (JSON.stringify(blocks.toJSON()) !== waiting) problems.push(`U one Undo of ${outcome} all`);
  }
  editor.destroy();
  return { said, problems };
}

describe("an outside agent's changes to a table, decided in any order (#3958)", () => {
  // protects=whatever one to three calls do to a table, as one run's or as requests of their own, with the User's edits between them, every row stays as wide while they wait and after each decision, each of the User's values stays in its row and under its heading or goes with a removal the User accepted, nothing a change the User rejected put in stays, the editor shows each change and figure as the Note holds it, no call or decision leaves a paragraph's text in pieces side by side, and Undo gives back exactly what waited; fails_when=a decision loses or moves a value, leaves a row of another width, a change arrives out of date, a call fails inside, the editor shows a change otherwise, a paragraph holds two texts side by side, or an Undo differs
  // In runs of 500, as a test keeps each run's editor till it ends, and the editor's binding keeps
  // it till the event loop turns.
  const firsts = Array.from(
    { length: Math.ceil(TABLE_RUNS / 500) },
    (_, at) => TABLE_SEED + at * 500,
  );
  it.each(firsts)(
    "keeps each value in its row and column, every row as wide, and Undo exact: 500 seeded runs from %i",
    async (first) => {
      const failures: string[] = [];
      for (let seed = first; seed < Math.min(first + 500, TABLE_SEED + TABLE_RUNS); seed++) {
        const { said, problems } = tableRun(seed);
        if (problems.length > 0) failures.push(`seed ${seed} (${said}): ${problems.join("; ")}`);
        if (seed % 50 === 0) await new Promise((resolve) => setTimeout(resolve));
      }
      expect(failures).toEqual([]);
    },
  );
});
