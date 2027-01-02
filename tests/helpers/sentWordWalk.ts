/** A User correcting a Word file in random order, and what the file they send must hold each time. */
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import {
  ChangeRefused,
  HeldParagraph,
  type NamedChange,
  type NamedNote,
  namedNote,
  proposeNamed,
} from "../../src/core/agents/proposals";
import {
  COMMENT_MARK,
  type ExportMindOptions,
  GENERATED_MARK,
  MIND_COMMENTS_FIELD,
  type MindExport,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../../src/core/api";
import { wordAuthor } from "../../src/core/documents/formats/wordRowChanges";
import {
  child,
  descendants,
  elements,
  parseXml,
  walk,
  type XmlElement,
} from "../../src/core/documents/formats/xml";
import { isPendingAiInsertedRow, isUserFilledJsonCell } from "../../src/shared/cellContent";
import { markValueOf } from "../../src/shared/markKeys";
import {
  gridOf,
  outOfDateProposals,
  pendingProposals,
  proposalRequestOf,
  readProposalAttribute,
  readProposalRef,
  resolveProposals,
} from "../../src/shared/proposals";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import {
  cellsInColumnsOf,
  isWordTableOwnRow,
  layoutGrid,
  spanOf,
  type TableGrid,
} from "../../src/shared/tableRows";
import { optionsWith } from "./agentChanges";
import { createTempDataFolder, startCore } from "./core";
import { acceptedParagraphs, rejectedParagraphs, unzip } from "./docx";
import { connectToMind, type MindClient } from "./mindClient";
import { editMind, readMind, resolveChanges } from "./minds";
import { random } from "./random";
import { allParts, type Parts, packageFaults, tellsAdded } from "./sentPackage";
import { type SentFile, sentWordFile } from "./sentWordFile";
import { amountOf, FIGURE, figuresIn, inManner, MANNERS, mannerOf } from "./sentWords";
import { importLegacyWordBytes, importWordBytes } from "./wordMinds";

const USER = "Robin Vale";
const REMARK = "Ask Dana before this goes out, says";

const markOf = (node: JSONContent, type: string) => node.marks?.find((mark) => mark.type === type);
const isGone = (node: JSONContent) =>
  markOf(node, "proposalDelete") !== undefined || node.attrs?.proposal?.kind === "delete";

interface TextAt {
  node: JSONContent;
  block: JSONContent;
  parents: JSONContent[];
}

/** Every text node, with the paragraph, heading or footnote it is in. */
function textsIn(blocks: readonly JSONContent[]): TextAt[] {
  const found: TextAt[] = [];
  const visit = (node: JSONContent, parents: JSONContent[], gone: boolean) => {
    for (const child of node.content ?? []) {
      const out = gone || isGone(child);
      if (child.type === "text") {
        if (!out) found.push({ node: child, block: node, parents });
      } else visit(child, [...parents, node], out);
    }
  };
  visit({ type: "doc", content: [...blocks] }, [], false);
  return found;
}

/** How an AI program reads what isn't words. */
const NAMED = { citation: () => null, waiting: "", busy: "" };

/** The words the User can write in: the editor keeps what is typed out of a change waiting. */
const ownTextsIn = (blocks: readonly JSONContent[]) =>
  textsIn(blocks).filter(
    ({ node }) => !markOf(node, "proposalInsert") && !markOf(node, "proposalDelete"),
  );

/** Words typed over a stretch of text, which in an AI's words or a Word-tracked table are the User's. */
function typeOver(
  block: JSONContent,
  node: JSONContent,
  from: number,
  to: number,
  typed: string,
  parents?: readonly JSONContent[],
) {
  const text = node.text ?? "";
  let enclosing: { table: JSONContent; row: JSONContent; cell: JSONContent } | null = null;
  if (parents) {
    let cell: JSONContent | null = null;
    let row: JSONContent | null = null;
    let table: JSONContent | null = null;
    for (let i = parents.length - 1; i >= 0; i--) {
      const p = parents[i] as JSONContent;
      if ((p.type === "tableCell" || p.type === "tableHeader") && !cell) cell = p;
      else if (p.type === "tableRow" && !row) row = p;
      else if (p.type === "table") {
        table = p;
        break;
      }
    }
    const isWord = (n: JSONContent | null) =>
      Boolean(readProposalAttribute(n?.attrs?.[PROPOSAL_ATTRIBUTE])?.id.startsWith(WORD_CHANGE_ID));
    if (table && row && cell && (isWord(table) || isWord(row) || isWord(cell))) {
      enclosing = { table, row, cell };
    }
  }
  if (!markOf(node, GENERATED_MARK) && !enclosing) {
    node.text = text.slice(0, from) + typed + text.slice(to);
    return;
  }
  const marks = node.marks?.filter(({ type }) => type !== GENERATED_MARK);
  const typedNode: JSONContent = { ...node, text: typed, marks };
  const pieces = [
    { ...node, text: text.slice(0, from) },
    typedNode,
    { ...node, text: text.slice(to) },
  ];
  block.content = block.content?.flatMap((each) =>
    each === node ? pieces.filter((piece) => piece.text) : [each],
  );
  if (enclosing) demoteWordTableJson(enclosing.table, enclosing.row, enclosing.cell, typedNode);
}

/** Mirrors `demoteWordTableProposals` on walk JSON edits when typing into a Word-tracked table/row/cell. */
function demoteWordTableJson(
  table: JSONContent,
  row: JSONContent,
  cell: JSONContent,
  editedParagraph: JSONContent,
): void {
  const wordProp = (node: JSONContent) => {
    const p = readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE]);
    return p?.id.startsWith(WORD_CHANGE_ID) ? p : null;
  };
  const clearProp = (node: JSONContent) => {
    if (node.attrs && PROPOSAL_ATTRIBUTE in node.attrs) delete node.attrs[PROPOSAL_ATTRIBUTE];
  };
  const markUntouched = (
    container: JSONContent,
    attr: { id: string; request: string; target?: string; kind: "insert" | "delete" },
  ) => {
    const markType = attr.kind === "insert" ? PROPOSAL_INSERT_MARK : PROPOSAL_DELETE_MARK;
    const mark = {
      type: markType,
      attrs: { id: attr.id, request: attr.request, target: attr.target ?? null },
    };
    const walk = (node: JSONContent) => {
      if (node === editedParagraph || node.type === "table") return;
      if (node.type === "text") {
        if (
          !markOf(node, PROPOSAL_INSERT_MARK) &&
          !markOf(node, PROPOSAL_DELETE_MARK) &&
          !markOf(node, GENERATED_MARK)
        ) {
          node.marks = [...(node.marks ?? []), mark];
        }
        return;
      }
      if (
        node.type &&
        !node.content &&
        node.attrs?.[PROPOSAL_ATTRIBUTE] == null &&
        !(
          node.type === "wordAtom" &&
          (node.attrs?.kind === "deletion" || node.attrs?.kind === "insertion")
        ) &&
        ["hardBreak", "wordAtom", "citation", "footnote", "inlineMath"].includes(node.type)
      ) {
        node.attrs = { ...node.attrs, [PROPOSAL_ATTRIBUTE]: { ...attr } };
        return;
      }
      for (const child of node.content ?? []) walk(child);
    };
    for (const child of container.content ?? []) walk(child);
  };
  const tableAttr = wordProp(table);
  if (tableAttr) {
    clearProp(table);
    for (const eachRow of table.content ?? []) {
      const rowOwn = readProposalAttribute(eachRow.attrs?.[PROPOSAL_ATTRIBUTE]);
      if (!isWordTableOwnRow(rowOwn, tableAttr.id)) continue;
      if (eachRow === row) markUntouched(eachRow, tableAttr);
      else if (rowOwn === null)
        eachRow.attrs = { ...eachRow.attrs, [PROPOSAL_ATTRIBUTE]: { ...tableAttr } };
      else if (rowOwn.id !== tableAttr.id) markUntouched(eachRow, tableAttr);
    }
  }
  const rowAttr = wordProp(row);
  if (rowAttr) {
    clearProp(row);
    markUntouched(row, rowAttr);
  }
  const cellAttr = wordProp(cell);
  if (cellAttr) {
    for (const eachRow of table.content ?? []) {
      for (const eachCell of eachRow.content ?? []) {
        const own = wordProp(eachCell);
        if (!own || own.id !== cellAttr.id) continue;
        clearProp(eachCell);
        markUntouched(eachCell, own);
      }
    }
  }
}

const blocksOf = (client: MindClient): JSONContent[] => readMind(client).toJSON().content ?? [];

/** Each figure's paragraphs as the Note holds them, its own ids left out: whether anyone touched them. */
function paragraphsByFigure(blocks: readonly JSONContent[]): Map<string, string> {
  const held = new Map<string, string>();
  const words = (node: JSONContent): string =>
    (node.type === "text"
      ? (node.text ?? "")
      : ` ${node.attrs?.label ?? ""} ${node.attrs?.text ?? ""} `) +
    (node.content ?? []).map(words).join("");
  const visit = (node: JSONContent, around = "") => {
    if (!(node.content ?? []).some((each) => each.type === "text") && node.content) {
      const span = Number(node.attrs?.colspan) > 1 ? `x${node.attrs?.colspan}` : "";
      const proposed = `${around}${node.type}${span}${node.attrs?.proposal ? JSON.stringify(node.attrs.proposal) : ""}`;
      for (const each of node.content) visit(each, proposed);
      return;
    }
    const json = around + JSON.stringify(node, (key, value) => (key === "id" ? undefined : value));
    for (const figure of new Set(figuresIn(words(node)))) {
      held.set(figure, `${held.get(figure) ?? ""}${json}`);
    }
  };
  for (const each of blocks) visit(each);
  return held;
}

/** A line's words, and the same with what its fields say: a field moved is words when read again. */
interface Line {
  text: string;
  withFields: string;
  /** Ordered typed figures when a stale Word-deleted row mixes original struck words with User-typed words in one run. */
  mixedTyped?: readonly string[];
}

const orderedSubsequence = (needle: string, haystack: string): boolean => {
  let cursor = 0;
  for (const word of needle.split(/\s+/).filter(Boolean)) {
    const found = haystack.indexOf(word, cursor);
    if (found < 0) return false;
    cursor = found + word.length;
  }
  return true;
};

/** The first line the two don't share; one that is only a field may be missing from either. */
function firstDifference(mine: readonly Line[], theirs: readonly Line[]) {
  const matches = (own: Line, read: Line) =>
    own.text === read.text ||
    own.withFields === read.withFields ||
    (own.mixedTyped !== undefined &&
      orderedSubsequence(read.text, own.text) &&
      figuresIn(read.text).join(",") === own.mixedTyped.join(","));
  let [at, other] = [0, 0];
  while (at < mine.length || other < theirs.length) {
    const [own, read] = [mine[at], theirs[other]];
    if (own && read && matches(own, read)) {
      at += 1;
      other += 1;
    } else if (own?.text === "") at += 1;
    else if (read?.text === "") other += 1;
    else return { at, own: own?.text, read: read?.text };
  }
  return null;
}

const TABLE_NODE_TYPES = new Set(["table", "tableRow", "tableCell", "tableHeader"]);
const ADDED_CELL_WORDS = new Set(["East", "Notes"]);

function tableColDeleted(table: JSONContent, stale: ReadonlySet<string>): Set<string> {
  const grid: TableGrid = (table.content ?? []).map((row) => {
    const rowRef = readProposalAttribute(row.attrs?.[PROPOSAL_ATTRIBUTE]);
    const pendingAiRow = isPendingAiInsertedRow(rowRef);
    return {
      ref: rowRef,
      cells: (row.content ?? []).map((cell) => ({
        ref: readProposalAttribute(cell.attrs?.[PROPOSAL_ATTRIBUTE]),
        filled: isUserFilledJsonCell(cell, pendingAiRow),
        span: spanOf(cell.attrs?.colspan),
        rowspan: spanOf(cell.attrs?.rowspan),
      })),
    };
  });
  const deleted = new Set<string>();
  for (const place of cellsInColumnsOf(grid).places) {
    if (place.on === "accept" && place.within === null && !stale.has(place.ref.id)) {
      deleted.add(`${place.row}:${place.cell}`);
    }
  }
  return deleted;
}

/** The Note's lines with every change accepted, and the figures the changes waiting strike and add. */
function shown(client: MindClient, typed?: ReadonlySet<string>) {
  const stale = outOfDateProposals(client.blocks);
  const lines: Line[] = [];
  let struck = "";
  let added = "";
  const kindOf = (node: JSONContent, around: string | null): string | null => {
    const mark = markOf(node, "proposalDelete") ?? markOf(node, "proposalInsert");
    const ref = mark?.attrs ?? node.attrs?.proposal;
    if (!ref) return around;
    const kind = mark ? (mark.type === "proposalDelete" ? "delete" : "insert") : ref.kind;
    if (around === "delete" && kind === "insert" && node.type !== "tableRow") return "delete";
    if (!stale.has(ref.id) || String(ref.id).startsWith("word:")) return kind;
    return kind === "insert" ? "gone" : null;
  };
  const visit = (node: JSONContent, around: string | null, staleWordDel: boolean) => {
    const kind = kindOf(node, around);
    const ref = node.attrs?.proposal as { id?: string; kind?: string } | undefined;
    const nextStaleWordDel =
      staleWordDel ||
      Boolean(
        ref &&
          ref.kind === "delete" &&
          String(ref.id ?? "").startsWith("word:") &&
          stale.has(String(ref.id)) &&
          TABLE_NODE_TYPES.has(node.type ?? ""),
      );
    if (node.type === "table") {
      const colDeleted = tableColDeleted(node, stale);
      (node.content ?? []).forEach((row, r) => {
        const rowKind = kindOf(row, kind);
        const rowRef = row.attrs?.proposal as { id?: string; kind?: string } | undefined;
        const rowStale =
          nextStaleWordDel ||
          Boolean(
            rowRef &&
              rowRef.kind === "delete" &&
              String(rowRef.id ?? "").startsWith("word:") &&
              stale.has(String(rowRef.id)),
          );
        (row.content ?? []).forEach((cell, c) => {
          visit(cell, colDeleted.has(`${r}:${c}`) ? "delete" : rowKind, rowStale);
        });
      });
      return;
    }
    if (node.type !== "paragraph" && node.type !== "heading") {
      for (const each of node.content ?? []) visit(each, kind, nextStaleWordDel);
      return;
    }
    let line = "";
    let withFields = "";
    let mixedDel = false;
    let last: string | null = null;
    for (const each of node.content ?? []) {
      const atom = each.type === "wordAtom" ? each.attrs?.kind : null;
      let own =
        atom === "deletion" ? "delete" : atom === "insertion" ? "insert" : kindOf(each, kind);
      const held = /^(?:deletion|insertion|control)$/.test(atom ?? "") ? each.attrs?.label : "";
      const label = atom !== "control" || /[^\d\s]/.test(held) ? held : "";
      const text = each.type === "hardBreak" ? "\n" : (each.text ?? label);
      if (
        own === "delete" &&
        nextStaleWordDel &&
        each.type === "text" &&
        !markOf(each, "proposalDelete") &&
        (ADDED_CELL_WORDS.has(text.trim()) ||
          (typed && figuresIn(text).some((fig) => typed.has(fig))))
      ) {
        if (typed && figuresIn(text).some((fig) => !typed.has(fig))) mixedDel = true;
        own = null;
      }
      const gap = own === last ? "" : " ";
      if (own === "delete") struck += gap + text;
      else if (own === "insert") added += gap + text;
      if (own !== "delete" && own !== "gone") {
        line += text;
        withFields += atom === "field" ? each.attrs?.label : text;
      }
      last = own;
    }
    struck += " ";
    added += " ";
    // The number of a contents list's line or a caption shows as text once its field stands alone.
    if (withFields.trim() && !/(?:^|\t)1$/.test(line)) {
      const mixedTyped =
        mixedDel && typed ? figuresIn(line).filter((fig) => typed.has(fig)) : undefined;
      lines.push({
        text: line.trim(),
        withFields: withFields.trim(),
        ...(mixedTyped !== undefined && { mixedTyped }),
      });
    }
  };
  for (const block of blocksOf(client)) visit(block, null, false);
  return {
    lines,
    struck: new Set(figuresIn(struck)),
    added: new Set(figuresIn(added)),
  };
}

/** Who made the changes still waiting, and when. */
const changesOf = (client: MindClient) => {
  const stale = outOfDateProposals(client.blocks);
  const waiting = pendingProposals(client.blocks).filter(
    ({ id }) => !stale.has(id) || id.startsWith("word:"),
  );
  const people = waiting.map(({ request }) => {
    const made = proposalRequestOf(client.doc, request);
    return made?.source === "word-change"
      ? `${made.author} ${made.date}`
      : made?.source === "outside-agent"
        ? `${made.agent} ${made.createdAt.replace(/\.\d+Z$/, "Z")}`
        : "nobody";
  });
  return [...new Set(people)].sort();
};

/** Whether a change is kept as it came, its words not a change the Note can decide. */
const holdsWhole = (client: MindClient) =>
  /"kind":"(?:insertion|deletion)"/.test(JSON.stringify(blocksOf(client)));

export interface WordCase {
  seed: number;
  steps: string[];
  faults: string[];
}

const EXTRA_TABLE_ACTS = new Set(["a row added", "a column added", "a column suggested"]);
const TRACKED_TABLE_ACTS = new Set([
  "words typed in a tracked row's change",
  "part of struck words taken out",
  "nested row change decided and cut",
]);

export class WordWalk {
  readonly steps: string[] = [];
  readonly faults: string[] = [];
  private readonly rng: ReturnType<typeof random>;
  private readonly legacyActs: boolean;
  private readonly legacyParts: boolean;
  private readonly file: SentFile;
  private original: Parts;
  private core: Core;
  private dataDir = "";
  private mindId = "";
  private path = "";
  private client: MindClient;
  private undo: Y.UndoManager;
  private first: Map<string, string> = new Map();
  /** Undo can't reach the file as it came: the app was closed since the first change. */
  private restarted = false;
  sent: MindExport | null = null;
  /** The figures the User wrote. */
  private typed = new Set<string>();
  private remarks = 0;
  /** Another person's change was decided, which leaves no trace to go back by. */
  private decidedTheirs = false;
  private theirs: string[] = [];
  private agentRequests = new Set<string>();
  /** Who made the changes and comments of the file this Note was made from. */
  private readonly people: Set<string>;

  private write(kind: "sentence" | "figure"): string {
    const text = this.file[kind]();
    for (const each of figuresIn(text)) this.typed.add(each);
    return text;
  }

  constructor(seed: number, legacyActs = false, legacyParts = false) {
    this.rng = random(seed);
    this.legacyActs = legacyActs;
    this.legacyParts = legacyParts;
    this.file = sentWordFile(this.rng, { legacyParts });
    this.original = unzip(this.file.bytes);
    this.people = new Set(this.file.people);
    this.core = undefined as never;
    this.client = undefined as never;
    this.undo = undefined as never;
  }

  private listen() {
    this.undo = withProposalUndo(
      new Y.UndoManager(this.client.blocks, {
        trackedOrigins: new Set([null, "editor"]),
        captureTimeout: 0,
      }),
    );
  }

  async open() {
    this.dataDir = await createTempDataFolder();
    this.core = startCore(this.dataDir);
    await this.core.updateSettings({
      user: { authorName: USER, language: this.file.language },
    });
    await this.begin(this.file.bytes);
  }

  private async begin(bytes: Buffer) {
    const folder = await createTempDataFolder();
    this.path = join(folder, "Report.docx");
    const { mindId, client } = await importWordBytes(this.core, folder, bytes, {
      name: "Report.docx",
      origin: "own",
    });
    this.original = unzip(bytes);
    this.typed = new Set();
    this.restarted = false;
    this.decidedTheirs = [USER, "Codex", "IncarnaMind"].some((each) =>
      bytesNamed(this.original, each),
    );
    this.mindId = mindId;
    this.agentRequests.clear();
    this.client = client;
    this.listen();
    this.first = paragraphsByFigure(blocksOf(client));
    this.theirs = [...new Set(JSON.stringify(blocksOf(client)).match(/"id":"word:[^"]*"/g) ?? [])];
  }

  private edit(change: (blocks: JSONContent[]) => void) {
    editMind(this.client, (blocks) => {
      change(blocks);
      return blocks;
    });
  }

  private readonly acts: Record<string, () => Promise<void> | void> = {
    "a figure corrected": () =>
      this.edit((blocks) => {
        const texts = ownTextsIn(blocks).filter(
          ({ node }) => figuresIn(node.text ?? "").length > 0,
        );
        if (texts.length === 0) return;
        const { node, block, parents } = this.rng.pick(texts);
        const text = node.text ?? "";
        const [figure = ""] = text.match(FIGURE) ?? [];
        const at = text.indexOf(figure);
        typeOver(block, node, at, at + figure.length, this.write("figure"), parents);
      }),
    "words typed": () =>
      this.edit((blocks) => {
        const texts = ownTextsIn(blocks);
        if (texts.length === 0) return;
        const { node, block, parents } = this.rng.pick(texts);
        const at = this.rng.next() < 0.5 ? (node.text?.length ?? 0) : 0;
        typeOver(block, node, at, at, ` ${this.write("sentence")} `, parents);
      }),
    "words taken out": () =>
      this.edit((blocks) => {
        const texts = ownTextsIn(blocks).filter(({ block }) => (block.content?.length ?? 0) > 1);
        if (texts.length === 0) return;
        const { node, block } = this.rng.pick(texts);
        block.content = block.content?.filter((each) => each !== node);
      }),
    "a paragraph taken out": () =>
      this.edit((blocks) => {
        if (blocks.length < 3) return;
        blocks.splice(Math.floor(this.rng.next() * blocks.length), 1);
      }),
    "a paragraph written": () =>
      this.edit((blocks) => {
        blocks.splice(Math.floor(this.rng.next() * (blocks.length + 1)), 0, {
          type: "paragraph",
          attrs: { id: crypto.randomUUID() },
          content: [{ type: "text", text: this.write("sentence") }],
        });
      }),
    "a paragraph split": () =>
      this.edit((blocks) => {
        const at = blocks.findIndex(
          ({ type, content }) =>
            type === "paragraph" && (content?.length ?? 0) > 1 && this.rng.next() < 0.5,
        );
        const block = blocks[at];
        if (!block?.content) return;
        const half = Math.ceil(block.content.length / 2);
        const attrs = { ...block.attrs, id: crypto.randomUUID() };
        blocks.splice(at + 1, 0, { ...block, attrs, content: block.content.slice(half) });
        block.content = block.content.slice(0, half);
      }),
    "words made bold": () =>
      this.edit((blocks) => {
        const texts = ownTextsIn(blocks);
        if (texts.length === 0) return;
        const { node } = this.rng.pick(texts);
        if (!markOf(node, "bold")) node.marks = [...(node.marks ?? []), { type: "bold" }];
      }),
    "a cell filled": () =>
      this.edit((blocks) => {
        const cells: {
          table: JSONContent;
          row: JSONContent;
          cell: JSONContent;
          inWordDel: boolean;
        }[] = [];
        const visit = (
          node: JSONContent,
          table: JSONContent | null,
          row: JSONContent | null,
          inWordDel: boolean,
        ) => {
          const prop = node.attrs?.proposal as { id?: string; kind?: string } | undefined;
          const nextDel =
            inWordDel || (prop?.kind === "delete" && String(prop.id ?? "").startsWith("word:"));
          if ((node.type === "tableCell" || node.type === "tableHeader") && table && row) {
            cells.push({ table, row, cell: node, inWordDel: nextDel });
            return;
          }
          const nextTable = node.type === "table" ? node : table;
          const nextRow = node.type === "tableRow" ? node : row;
          for (const child of node.content ?? []) visit(child, nextTable, nextRow, nextDel);
        };
        for (const b of blocks) visit(b, null, null, false);
        if (cells.length === 0) return;
        const picked = this.rng.pick(cells);
        const paragraph = picked.cell.content?.find((each) => each.type === "paragraph");
        if (!paragraph) return;
        if (picked.inWordDel) this.decidedTheirs = true;
        demoteWordTableJson(picked.table, picked.row, picked.cell, paragraph);
        const old = (paragraph.content ?? []).map((each) => each.text ?? "").join("");
        const manner = this.rng.next() < 0.7 ? MANNERS.find((each) => each === mannerOf(old)) : "#";
        paragraph.content = [{ type: "text", text: inManner(manner ?? "#", this.write("figure")) }];
      }),
    "a row taken out": () =>
      this.edit((blocks) => {
        const table = blocks.find((each) => each.type === "table");
        const rows = table?.content;
        if (!rows || rows.length <= 2) return;
        const removed = rows.length - 1;
        rows.pop();
        for (const [r, row] of rows.entries()) {
          for (const cell of row.content ?? []) {
            const down = Number(cell.attrs?.rowspan) || 1;
            if (r + down > removed) {
              cell.attrs = { ...cell.attrs, rowspan: Math.max(1, removed - r) };
            }
          }
        }
      }),
    "a row added": () =>
      this.edit((blocks) => {
        const table = blocks.find((each) => each.type === "table");
        const first = table?.content?.[0]?.content;
        if (!table?.content || !first) return;
        const width = first.reduce((sum, cell) => sum + (Number(cell.attrs?.colspan) || 1), 0);
        if (width < 1) return;
        const tableAttr = readProposalAttribute(table.attrs?.[PROPOSAL_ATTRIBUTE]);
        if (tableAttr?.id.startsWith(WORD_CHANGE_ID)) {
          if (table.attrs) delete table.attrs[PROPOSAL_ATTRIBUTE];
          for (const existing of table.content) {
            const rowOwn = readProposalAttribute(existing.attrs?.[PROPOSAL_ATTRIBUTE]);
            if (!isWordTableOwnRow(rowOwn, tableAttr.id)) continue;
            if (rowOwn === null) {
              existing.attrs = { ...existing.attrs, [PROPOSAL_ATTRIBUTE]: { ...tableAttr } };
            }
          }
        }
        table.content.push({
          type: "tableRow",
          content: Array.from({ length: width }, (_, c) => ({
            type: "tableCell",
            attrs: { colspan: 1, rowspan: 1 },
            content: [
              {
                type: "paragraph",
                content:
                  c === 0
                    ? [{ type: "text", text: "East" }]
                    : c === 1
                      ? [{ type: "text", text: this.write("figure") }]
                      : [],
              },
            ],
          })),
        });
      }),
    "a column added": () =>
      this.edit((blocks) => {
        const table = blocks.find((each) => each.type === "table");
        if (!table?.content || table.content.length === 0) return;
        for (const [r, row] of table.content.entries()) {
          const header = r === 0 && row.content?.[0]?.type === "tableHeader";
          const paragraph: JSONContent = {
            type: "paragraph",
            content: [{ type: "text", text: r === 0 ? "Notes" : this.write("figure") }],
          };
          const addedCell: JSONContent = {
            type: header ? "tableHeader" : "tableCell",
            attrs: { colspan: 1, rowspan: 1 },
            content: [paragraph],
          };
          row.content = [...(row.content ?? []), addedCell];
          demoteWordTableJson(table, row, addedCell, paragraph);
        }
      }),
    "a suggestion": () => this.suggest(this.rng.pick(["rewrite", "add", "remove"])),
    "a row suggested": () => this.suggestRow(),
    "a column suggested": () => this.suggestColumn(),
    "a suggestion corrected": async () => {
      this.suggest("add");
      await this.client.settled();
      this.edit((blocks) => {
        const texts = textsIn(blocks).filter(
          ({ node, block }) => block.attrs?.proposal && markOf(node, GENERATED_MARK),
        );
        const text = this.rng.pick(texts);
        if (!text) return;
        const at = this.rng.pick([0, text.node.text?.length ?? 0]);
        typeOver(text.block, text.node, at, at, ` ${this.write("sentence")} `, text.parents);
      });
    },
    "a change accepted": () => this.decide("accept"),
    "a change refused": () => this.decide("reject"),
    "words typed in a tracked row's change": async () => {
      const found = findNestedWordDeleteInTrackedRow(this.client.blocks);
      if (!found) return;
      const fig = this.write("figure");
      const mid = Math.max(1, Math.floor(found.length / 2));
      this.client.doc.transact(() => found.text.insert(found.offset + mid, ` ${fig} `), "editor");
      await this.client.settled();
      if (!outOfDateProposals(this.client.blocks).has(found.id)) {
        this.faults.push(
          `nested change ${found.id} inside a tracked row wasn't out of date after typing ${fig}`,
        );
      }
      await resolveChanges(this.client, "accept");
      this.decidedTheirs = true;
      const afterNote = JSON.stringify(blocksOf(this.client));
      if (!afterNote.includes(fig)) {
        this.faults.push(
          `Accept All deleted ${fig} typed inside another author's change in a tracked row`,
        );
      }
      const { data } = await this.core.exportMind(this.mindId, { format: "docx" });
      const exported = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
      if (!exported.includes(fig)) {
        this.faults.push(
          `exported Word file lost ${fig} typed inside another author's change in a tracked row`,
        );
      }
    },
    "part of struck words taken out": async () => {
      const candidates = findStruckWordsToTrim(this.client.blocks, this.typed);
      if (candidates.length === 0) return;
      const picked = this.rng.pick(candidates);
      this.client.doc.transact(
        () => picked.text.delete(picked.keepEnd, picked.text.length - picked.keepEnd),
        "editor",
      );
      await this.client.settled();
      for (const trackChanges of [false, true]) {
        const { data } = await this.core.exportMind(this.mindId, {
          format: "docx",
          ...(trackChanges && { trackChanges: true }),
        });
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        if (acceptedParagraphs(unfielded(xml)).some((p) => standsIn(p, picked.keptFigure))) {
          this.faults.push(
            `partial delete in struck ${picked.container} made ${picked.keptFigure} live (trackChanges=${trackChanges})`,
          );
        }
        if (!rejectedParagraphs(unfielded(xml)).some((p) => standsIn(p, picked.keptFigure))) {
          this.faults.push(
            `partial delete in struck ${picked.container} dropped ${picked.keptFigure} on Reject (trackChanges=${trackChanges})`,
          );
        }
        const insByUser = descendants(parseXml(xml), "w:ins").some(
          (el) =>
            el.attrs["w:author"] === USER &&
            standsIn(plainText(xml.slice(el.start ?? 0, el.end ?? 0)), picked.keptFigure),
        );
        if (insByUser) {
          this.faults.push(
            `partial delete in struck ${picked.container} re-inserted ${picked.keptFigure} as ${USER} (trackChanges=${trackChanges})`,
          );
        }
      }
    },
    "nested row change decided and cut": async () => {
      const found = findNestedWordChangeInTrackedRow(this.client.blocks, this.typed);
      if (!found) return;
      const how = this.rng.pick(["accept", "reject"] as const);
      this.decidedTheirs = true;
      await resolveChanges(this.client, how, (id) => id === found.innerId);
      const after = found.text.toString();
      const figs = figuresIn(after);
      if (figs.length >= 2 && after.length === found.text.length) {
        const drop = figs[0] as string;
        const at = after.indexOf(drop);
        if (at >= 0) {
          this.client.doc.transact(() => found.text.delete(at, drop.length), "editor");
          await this.client.settled();
        }
      }
      const surviving = figuresIn(found.text.toString()).filter((fig) => !this.typed.has(fig));
      const keepFig = surviving[0];
      if (!keepFig) return;
      for (const trackChanges of [false, true]) {
        const { data } = await this.core.exportMind(this.mindId, {
          format: "docx",
          ...(trackChanges && { trackChanges: true }),
        });
        const xml = unzip(data).get("word/document.xml")?.toString("utf8") ?? "";
        const wantTag = found.rowKind === "delete" ? "w:del" : "w:ins";
        const tr = descendants(parseXml(xml), "w:tr").find((each) =>
          standsIn(plainText(xml.slice(each.start ?? 0, each.end ?? 0)), keepFig),
        );
        const trPr = tr && child(tr, "w:trPr");
        if (!trPr || !child(trPr, wantTag)) {
          this.faults.push(
            `nested ${how} + cut in waiting ${found.rowKind} row lost its <w:trPr><${wantTag}/> (trackChanges=${trackChanges})`,
          );
        }
        const acc = acceptedParagraphs(unfielded(xml)).some((p) => standsIn(p, keepFig));
        const rej = rejectedParagraphs(unfielded(xml)).some((p) => standsIn(p, keepFig));
        if (found.rowKind === "delete" && (acc || !rej)) {
          this.faults.push(
            `nested ${how} + cut in waiting deleted row failed acc=${acc} rej=${rej} for ${keepFig} (trackChanges=${trackChanges})`,
          );
        }
        if (found.rowKind === "insert" && (!acc || rej)) {
          this.faults.push(
            `nested ${how} + cut in waiting inserted row failed acc=${acc} rej=${rej} for ${keepFig} (trackChanges=${trackChanges})`,
          );
        }
      }
    },
    undo: () => void this.undo.undo(),
    redo: () => void this.undo.redo(),
    "the original saved again elsewhere": () => writeFile(this.path, "something else now"),
    "the original taken away": () => rm(this.path, { force: true }),
    "a remark of the User's own": () => {
      const id = `remark-${++this.remarks}`;
      this.edit((blocks) => {
        const texts = ownTextsIn(blocks).filter(
          ({ node, block }) => block.type !== "footnote" && !markOf(node, COMMENT_MARK),
        );
        if (texts.length === 0) return;
        const { node } = this.rng.pick(texts);
        node.marks = [...(node.marks ?? []), { type: COMMENT_MARK, attrs: { id } }];
      });
      this.client.doc.getMap(MIND_COMMENTS_FIELD).set(id, {
        id,
        author: null,
        createdAt: "2026-12-01T09:00:00.000Z",
        text: `${REMARK} ${id}.`,
        resolvedAt: null,
        replies: [],
      });
    },
    "the file sent corrected in its turn": async () => {
      const options = this.pickOptions();
      const { data } = await this.core.exportMind(this.mindId, options);
      if (options.trackChanges || options.includeMyComments) this.people.add(USER);
      if (!options.cleanCopy) this.people.add("IncarnaMind").add("Codex");
      await this.begin(Buffer.from(data));
    },
    "the app opened again": async () => {
      await this.client.settled();
      this.core.close();
      this.core = startCore(this.dataDir);
      this.client = await connectToMind(this.core, this.mindId);
      this.listen();
      this.restarted = true;
    },
  };

  private async decide(outcome: "accept" | "reject") {
    const waiting = pendingProposals(this.client.blocks);
    if (waiting.length === 0) return;
    const at = Math.floor(this.rng.next() * waiting.length);
    this.decidedTheirs ||= waiting[at]?.id.startsWith("word:") ?? false;
    await resolveChanges(this.client, outcome, (_, index) => index === at);
  }

  private suggest(kind: "rewrite" | "add" | "remove") {
    const text = this.file.sentence();
    this.propose((note) => {
      const at = Math.floor(this.rng.next() * note.paragraphs.length);
      if (kind === "add") return { kind, after: at, text };
      return kind === "remove" ? { kind, at } : { kind, at, text };
    });
  }

  /** A row added to a table, or its last taken out, as an AI program sends the table it read again. */
  private suggestRow() {
    const { tables } = namedNote(this.client.blocks, NAMED);
    const [blockId, table] = this.rng.pick([...tables]) ?? [];
    const rows = (table?.rows ?? []).map(({ cells }) => cells.map(({ shown }) => shown));
    const [head = []] = rows;
    const added = head.map((_, at) => (at === 0 ? "East" : this.file.figure()));
    const now = this.rng.next() < 0.7 ? [...rows, added] : rows.slice(0, -1);
    const [first = [], ...rest] = now;
    const text = [first, first.map(() => "---"), ...rest]
      .map((row) => `| ${row.join(" | ")} |`)
      .join("\n");
    this.propose((note) => {
      const at = note.paragraphs.findIndex((each) => each.blockId === blockId);
      return at < 0 ? null : { kind: "rewrite", at, text };
    });
  }

  /** A column added to a table, or its last taken out, as an AI program sends the table again. */
  private suggestColumn() {
    const { tables } = namedNote(this.client.blocks, NAMED);
    const [blockId, table] = this.rng.pick([...tables]) ?? [];
    const rows = (table?.rows ?? []).map(({ cells }) => cells.map(({ shown }) => shown));
    if (rows.length < 2) return;
    const width = rows[0]?.length ?? 0;
    if (width < 2 || rows.some((row) => row.length !== width)) return;
    const add = this.rng.next() < 0.7 || width <= 2;
    const now = add
      ? rows.map((row, r) => [...row, r === 0 ? "Depth" : this.file.figure()])
      : rows.map((row) => row.slice(0, -1));
    const [first = [], ...rest] = now;
    const text = [first, first.map(() => "---"), ...rest]
      .map((row) => `| ${row.join(" | ")} |`)
      .join("\n");
    this.propose((note) => {
      const at = note.paragraphs.findIndex((each) => each.blockId === blockId);
      return at < 0 ? null : { kind: "rewrite", at, text };
    });
  }

  private propose(changeOf: (note: NamedNote) => NamedChange | null) {
    const { doc, blocks } = this.client;
    const note = namedNote(blocks, NAMED);
    if (note.paragraphs.length === 0) return;
    const change = changeOf(note);
    if (!change) return;
    const request = crypto.randomUUID();
    doc.transact(() => {
      try {
        proposeNamed(blocks, note, [change], {
          ...optionsWith(() => crypto.randomUUID()),
          request,
        });
        this.agentRequests.add(request);
      } catch (error) {
        if (!(error instanceof ChangeRefused || error instanceof HeldParagraph)) throw error;
      }
    }, "agent");
  }

  async step() {
    const names = Object.keys(this.acts).filter(
      (name) =>
        (!this.legacyActs || !EXTRA_TABLE_ACTS.has(name)) &&
        (!this.legacyParts || !TRACKED_TABLE_ACTS.has(name)),
    );
    const act = this.rng.pick(names);
    this.steps.push(act);
    await this.acts[act]?.();
    await this.client.settled();
  }

  private fault(options: ExportMindOptions, line: string) {
    const kind = Object.entries(options)
      .filter(([key]) => key !== "format")
      .map(([key]) => key)
      .join("+");
    this.faults.push(`${line} [${kind || "as it is"}]`);
  }

  async check(options: ExportMindOptions) {
    let sent: MindExport;
    try {
      sent = await this.core.exportMind(this.mindId, options);
    } catch (error) {
      this.fault(options, `not exported: ${(error as Error).message}`);
      return;
    }
    const parts = unzip(sent.data);
    this.sent = sent;
    const say = (line: string) => this.fault(options, line);
    for (const each of packageFaults(parts)) say(each);
    for (const each of tellsAdded(this.original, parts, [this.dataDir, this.mindId]))
      if (!options.markAiText || !each.startsWith("word/comments.xml")) say(each);
    this.checkText(parts, sent, options, say);
    this.checkTables(parts, say);
    if (!options.cleanCopy) this.checkWaitingRowMarks(parts, say);
    this.checkUntouched(parts, say);
    this.checkPeople(parts, sent, options, say);
    this.checkSums(parts, sent, say);
    if (options.trackChanges && !this.decidedTheirs && this.keepsTheirs())
      this.checkRejected(parts, say);
    await this.checkReadAgain(sent, options, say);
  }

  private checkText(
    parts: Parts,
    sent: MindExport,
    options: ExportMindOptions,
    say: (line: string) => void,
  ) {
    const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
    const blocks = blocksOf(this.client);
    const note = shown(this.client, this.typed).lines.flatMap(({ text, mixedTyped }) =>
      mixedTyped !== undefined ? [...mixedTyped] : figuresIn(text),
    );
    const inNote = new Set(note);
    const waiting = pendingProposals(this.client.blocks).length;
    if (!options.cleanCopy || waiting === 0) {
      const footnoted = new Set(
        [...parts]
          .filter(([name]) => /^word\/(foot|end)notes\.xml$/.test(name))
          .flatMap(([, data]) => figuresIn(plainText(data.toString("utf8")))),
      );
      const body = acceptedParagraphs(unfielded(xml))
        .filter((each) => !/\t1$/.test(each))
        .flatMap(figuresIn);
      const mine = note.filter((each) => !footnoted.has(each));
      const theirs = body.filter((each) => inNote.has(each));
      const missing = mine.filter((each) => !theirs.includes(each));
      if (missing.length > 0) say(`the file lacks ${missing.join(" ")}`);
      const once = (list: string[]) => [...new Set(list)].filter((each) => mine.includes(each));
      if (missing.length === 0 && once(theirs).join() !== once(mine).join()) {
        say(`the file's order: ${once(theirs).join(" ")}; the Note's: ${once(mine).join(" ")}`);
      }
    }
    if (options.trackChanges || waiting > 0) return;
    const told = JSON.stringify(sent.word ?? {});
    const before = [...this.first.keys()].filter(
      (each) => !inNote.has(each) && !paragraphsByFigure(blocks).has(each),
    );
    for (const [name, data] of allParts(parts)) {
      const text = plainText(data.toString("utf8"));
      const left = before.filter((each) => standsIn(text, each) && !told.includes(each));
      if (left.length > 0 && !sent.word?.furnitureParts.includes(name))
        say(`${name} still says ${left.join(" ")}, and nothing tells`);
    }
  }

  /** A paragraph nobody touched is in the file as it was written, letter for letter. */
  private checkUntouched(parts: Parts, say: (line: string) => void) {
    const now = paragraphsByFigure(blocksOf(this.client));
    for (const [name, data] of this.original) {
      if (!/^word\/(document|footnotes|endnotes|header1|footer1|comments)\.xml$/.test(name))
        continue;
      const before = data.toString("utf8");
      const after = parts.get(name)?.toString("utf8") ?? "";
      for (const xml of innermostParagraphs(before)) {
        const figures = figuresIn(plainText(xml));
        const held = figures.filter((each) => this.first.has(each));
        if (held.length === 0 || xml.includes("instrText") || xml.includes('"TOC1"')) continue;
        if (held.some((each) => this.first.get(each) !== now.get(each))) continue;
        const beforeClean = uncommented(xml);
        if (!uncommented(after).includes(beforeClean)) {
          const pushed = innermostParagraphs(after).find((each) => {
            if (!held.some((figure) => plainText(each).includes(figure))) return false;
            const { stripped, added } = stripAddedWrappers(uncommented(each), beforeClean);
            return added > 0 && stripped === beforeClean;
          });
          if (pushed) continue;
          say(
            `${name}: an untouched paragraph changed: ${difference(
              xml,
              innermostParagraphs(after).find((each) =>
                held.some((figure) => plainText(each).includes(figure)),
              ),
            )}`,
          );
        }
      }
    }
    const written =
      /^(?:word\/(?:document|comments|commentsExtended|footnotes|endnotes|numbering|styles|header1|footer1)\.xml|word\/_rels\/document\.xml\.rels|\[Content_Types\]\.xml|_rels\/\.rels|docProps\/.*)$/;
    for (const [name, data] of this.original) {
      if (written.test(name)) continue;
      if (!parts.get(name)?.equals(data)) say(`${name} isn't as it was`);
    }
  }

  private checkPeople(
    parts: Parts,
    sent: MindExport,
    options: ExportMindOptions,
    say: (line: string) => void,
  ) {
    const all = [...parts]
      .filter(([name]) => /^word\/[^/]*\.xml$/.test(name))
      .map(([, data]) => data.toString("utf8"))
      .join("");
    if (!options.includeMyComments && all.includes(REMARK) && !this.people.has(USER))
      say("the User's own remark is in the file unasked");
    const marked = new Set(
      ownTextsIn(blocksOf(this.client)).flatMap(
        ({ node }) => markOf(node, COMMENT_MARK)?.attrs?.id ?? [],
      ),
    );
    const mine = [...marked].filter((each) => String(each).startsWith("remark-"));
    const toldLost = JSON.stringify(sent.word?.notKept ?? []);
    if (
      options.includeMyComments &&
      mine.some((each) => ![all, toldLost].some((held) => held.includes(`${REMARK} ${each}.`)))
    )
      say(`the User's remarks ${mine.join(" ")} aren't all in the file`);
    const authors = new Set([...all.matchAll(/w:author="([^"]*)"/g)].map((each) => each[1] ?? ""));
    const known = new Set(this.people);
    if (options.trackChanges || options.includeMyComments) known.add(USER);
    if (!options.cleanCopy) known.add("IncarnaMind").add("Codex");
    for (const [, author, words = ""] of all.matchAll(
      /<w:ins\b[^>]*w:author="([^"]*)"[^/>]*>(.*?)<\/w:ins>/gs,
    )) {
      const own = figuresIn(plainText(words)).filter((each) => this.typed.has(each));
      if (author !== USER && own.length > 0) say(`the User's ${own.join(" ")} signed ${author}`);
    }
    const main = parts.get("word/document.xml")?.toString("utf8") ?? "";
    if (!options.cleanCopy && !this.people.has(USER)) {
      const root = parseXml(main || "<a/>");
      const theirs = [
        ...[...main.matchAll(/<w:ins\b[^>]*w:author="([^"]*)"[^/>]*>(.*?)<\/w:ins>/gs)].flatMap(
          ([, author, words = ""]) => (author === USER ? [] : figuresIn(plainText(words))),
        ),
        ...descendants(root, "w:tr").flatMap((tr) => {
          const ins = child(child(tr, "w:trPr") ?? tr, "w:ins");
          return ins && ins.attrs["w:author"] !== USER
            ? figuresIn(plainText(main.slice(tr.start ?? 0, tr.end ?? 0)))
            : [];
        }),
        ...descendants(root, "w:tc").flatMap((tc) => {
          const ins = child(child(tc, "w:tcPr") ?? tc, "w:cellIns");
          return ins && ins.attrs["w:author"] !== USER
            ? figuresIn(plainText(main.slice(tc.start ?? 0, tc.end ?? 0)))
            : [];
        }),
      ];
      const standing = figuresIn(plainText(main));
      const unmarked = [...shown(this.client).added].filter(
        (each) => !this.typed.has(each) && standing.includes(each) && !theirs.includes(each),
      );
      if (unmarked.length > 0) say(`suggested ${unmarked.join(" ")} without its change`);
    }
    for (const each of authors)
      if (!known.has(each)) say(`a change or comment by ${each || "nobody"}`);
    const before = commentsIn(this.original);
    const after = commentsIn(parts);
    if (options.cleanCopy) {
      if (after.length > 0) say(`${after.length} comments in a clean copy`);
      return;
    }
    const lost = before.filter((each) => !after.includes(each)).length;
    const told = sent.word?.notKept.filter((each) => each.kind === "comment").length ?? 0;
    if (lost > 0 && told === 0) say(`${lost} comments lost, ${told} told`);
    const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
    const ids = [
      ...(parts.get("word/comments.xml")?.toString("utf8") ?? "").matchAll(
        /<w:comment\b[^>]*w:id="(\d+)"/g,
      ),
    ];
    for (const [, id] of ids) {
      const count = xml.split(`<w:commentReference w:id="${id}"/>`).length - 1;
      if (count !== 1) say(`comment ${id} stands in ${count} places`);
    }
  }

  /** Whether every change that came waiting still waits: what the User took out of it is decided. */
  private keepsTheirs() {
    const now = JSON.stringify(blocksOf(this.client));
    return this.theirs.every((each) => now.includes(each));
  }

  /** Word's Reject All gives the text the file came with, its own changes rejected too. */
  private checkRejected(parts: Parts, say: (line: string) => void) {
    const [was, now] = [this.original, parts].map((each) =>
      rejected(each.get("word/document.xml")?.toString("utf8") ?? "", this.file.people),
    );
    if (was !== now) say(`rejected in Word: ${difference(was ?? "", now)}`);
  }

  /** The file as it came already asks Word to work its totals out again, as the export before it said. */
  private get askedToUpdate() {
    return this.original.get("word/document.xml")?.includes("w:dirty=") ?? false;
  }

  /** While a Word row Proposal waits and nothing was typed in it, its `<w:trPr>` mark stays in the file. */
  private checkWaitingRowMarks(parts: Parts, say: (line: string) => void) {
    const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
    if (!xml.includes("<w:tbl")) return;
    const root = parseXml(xml);
    const trs = descendants(root, "w:tr").map((tr) => ({
      tr,
      text: plainText(xml.slice(tr.start ?? 0, tr.end ?? 0)),
    }));
    const nodeText = (node: JSONContent): string =>
      (node.type === "text" ? (node.text ?? "") : "") +
      (node.content ?? []).map(nodeText).join(" ");
    const hasAiProposal = (node: JSONContent): boolean => {
      const prop = node.attrs?.proposal as { id?: string } | undefined;
      if (prop?.id && !String(prop.id).startsWith(WORD_CHANGE_ID)) return true;
      if (
        (node.marks ?? []).some((m) => {
          if (m.type !== "proposalInsert" && m.type !== "proposalDelete") return false;
          const id = String(m.attrs?.id ?? "");
          return id !== "" && !id.startsWith(WORD_CHANGE_ID);
        })
      )
        return true;
      return (node.content ?? []).some(hasAiProposal);
    };
    for (const block of blocksOf(this.client)) {
      if (block.type !== "table") continue;
      for (const row of block.content ?? []) {
        const prop = row.attrs?.proposal as { id?: string; kind?: string } | undefined;
        if (!prop || !String(prop.id ?? "").startsWith(WORD_CHANGE_ID)) continue;
        if (prop.kind !== "delete" && prop.kind !== "insert") continue;
        if (hasAiProposal(row)) continue;
        const text = nodeText(row);
        const figs = figuresIn(text);
        if (figs.length === 0) continue;
        if (figs.some((fig) => this.typed.has(fig))) continue;
        if ([...ADDED_CELL_WORDS].some((word) => text.includes(word))) continue;
        const wantTag = prop.kind === "delete" ? "w:del" : "w:ins";
        const matched = trs.find(({ text: trText }) => figs.some((fig) => standsIn(trText, fig)));
        if (!matched) continue;
        const trPr = child(matched.tr, "w:trPr");
        if (!trPr || !child(trPr, wantTag)) {
          say(
            `waiting Word ${prop.kind} row lost <w:trPr><${wantTag}/> (figures ${figs.join(" ")})`,
          );
        }
      }
    }
  }

  /** Every table has the same row width whether tracked changes are accepted or rejected. */
  private checkTables(parts: Parts, say: (line: string) => void) {
    const xml = parts.get("word/document.xml")?.toString("utf8") ?? "";
    if (!xml.includes("<w:tbl")) return;
    const root = parseXml(xml);
    const widthsOf = (tbl: XmlElement, decision: (author: string) => "accept" | "reject") => {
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
    };
    const uniform = (widths: number[]) => widths.every((w) => w === widths[0]);
    for (const tbl of descendants(root, "w:tbl")) {
      const checks: [string, (author: string) => "accept" | "reject"][] = [
        ["accepted", () => "accept"],
        ["rejected", () => "reject"],
        ["user kept, AI rejected", (a) => (a === USER ? "accept" : "reject")],
      ];
      for (const [label, decision] of checks) {
        const w = widthsOf(tbl, decision);
        if (w.length > 0 && !uniform(w)) say(`table row widths (${label}): [${w.join(", ")}]`);
      }
    }
  }

  /** Word shows a sum it saved until its fields are updated: an old one beside new cells is wrong. */
  private checkSums(parts: Parts, sent: MindExport, say: (line: string) => void) {
    const told = JSON.stringify(sent.word ?? {});
    for (const table of descendants(
      parseXml(parts.get("word/document.xml")?.toString("utf8") ?? "<a/>"),
      "w:tbl",
    )) {
      const trs = descendants(table, "w:tr");
      const rowMaps = trs.map((row) => {
        const byCol = new Map<number, { tc: XmlElement; text: string }>();
        let col = 0;
        for (const tc of elements(row).filter((el) => el.name === "w:tc")) {
          const tcPr = child(tc, "w:tcPr");
          const span = Math.max(1, Number(tcPr && child(tcPr, "w:gridSpan")?.attrs["w:val"]) || 1);
          byCol.set(col, { tc, text: shownText(tc) });
          col += span;
        }
        return byCol;
      });
      const lastMap = rowMaps.at(-1);
      const sumEntry = lastMap
        ? [...lastMap.entries()].find(([, { tc }]) =>
            descendants(tc, "w:instrText").some((each) => each.children.join("").includes("SUM")),
          )
        : undefined;
      if (!sumEntry || this.askedToUpdate) continue;
      const [sumCol, { text: result }] = sumEntry;
      const above = rowMaps.slice(1, -1).map((byCol) => byCol.get(sumCol)?.text ?? "");
      const hasAiChange = (el: XmlElement, names: readonly string[]) =>
        names.some((name) => descendants(el, name).some((each) => each.attrs["w:author"] !== USER));
      const sumCells = [
        sumEntry[1].tc,
        ...rowMaps.slice(1, -1).flatMap((byCol) => {
          const entry = byCol.get(sumCol);
          return entry ? [entry.tc] : [];
        }),
      ];
      const waits =
        hasAiChange(table, ["w:cellIns", "w:cellDel", "w:tcPrChange"]) ||
        trs.slice(1).some((tr) => {
          const trPr = child(tr, "w:trPr");
          return trPr !== undefined && hasAiChange(trPr, ["w:ins", "w:del"]);
        }) ||
        sumCells.some((tc) => hasAiChange(tc, ["w:ins", "w:del"]));
      if (waits || above.some((each) => Number.isNaN(amountOf(each))) || told.includes(result))
        continue;
      const sum = above.reduce((total, each) => total + amountOf(each), 0);
      const alike = above.every((each) => mannerOf(each) === mannerOf(result));
      if (amountOf(result) !== sum || !alike) {
        say(`a sum of ${above.join(" + ")} says ${result}`);
      }
    }
  }

  private async checkReadAgain(
    sent: MindExport,
    options: ExportMindOptions,
    say: (line: string) => void,
  ) {
    const { client, mindId } = await importWordBytes(
      this.core,
      await createTempDataFolder(),
      Buffer.from(sent.data),
      { name: "Sent.docx", origin: "own" },
    );
    if (!options.cleanCopy || pendingProposals(this.client.blocks).length === 0) {
      const [mine, theirs] = [shown(this.client, this.typed), shown(client)];
      const other = firstDifference(mine.lines, theirs.lines);
      if (other)
        say(
          `read again, line ${other.at}: ${JSON.stringify(other.read)} for ${JSON.stringify(other.own)}`,
        );
      if (options.trackChanges) return void (await this.core.deleteMind(mindId));
      const document = unzip(sent.data).get("word/document.xml")?.toString("utf8") ?? "";
      const delTextInXml = holdsWhole(client)
        ? descendants(parseXml(document || "<a/>"), "w:del")
            .map((el) => plainText(document.slice(el.start ?? 0, el.end ?? 0)))
            .join("\n")
        : "";
      for (const kind of ["struck", "added"] as const) {
        const not = [...mine[kind]].filter(
          (each) =>
            !theirs[kind].has(each) &&
            !this.typed.has(each) &&
            !(kind === "struck" && delTextInXml && standsIn(delTextInXml, each)),
        );
        if (not.length > 0) say(`read again, no longer ${kind}: ${not.join(" ")}`);
      }
      // A suggested paragraph the User emptied and wrote in is their words with its mark alone.
      const suggests = /<w:(?:ins|del) [^>]*w:author="Codex"[^>]*[^/]>/.test(document);
      const waiting = changesOf(this.client).filter((each) => suggests || !/^Codex /.test(each));
      const read = changesOf(client).join();
      if (read !== waiting.join() && !holdsWhole(client)) {
        say(`read again, changes by ${read} for ${waiting.join()}`);
      }
    }
    await this.core.deleteMind(mindId);
  }

  async undoneWhole() {
    if (this.restarted) return;
    while (this.undo.undoStack.length > 0) this.undo.undo();
    await this.client.settled();
    const swappedAgentCol = hasSwappedRestoredAgentColumn(this.client.blocks, this.agentRequests);
    // Another program's suggestions are not in this window's Undo history.
    this.client.doc.transact(
      () =>
        resolveProposals(
          this.client.blocks,
          (ref) => this.agentRequests.has(ref.request),
          "reject",
        ),
      "agent",
    );
    await this.client.settled();
    const { data } = await this.core.exportMind(this.mindId, { format: "docx" });
    const now = unzip(data);
    const differ = [...this.original].filter(([name, each]) => !now.get(name)?.equals(each));
    if (differ.length > 0 || now.size !== this.original.size) {
      if (swappedAgentCol && this.isKnownSwappedColumnDiff(now)) return;
      this.faults.push(
        `everything undone, and other than it was: ${differ.map(([name, each]) => `${name} ${difference(each.toString("utf8"), now.get(name)?.toString("utf8"))}`).join(", ")}`,
      );
    }
  }

  /** Known #5192 shape: restored deleted column swapped with a padded agent column on Undo. */
  private isKnownSwappedColumnDiff(now: Parts): boolean {
    const tableFaults: string[] = [];
    this.checkTables(now, (line) => tableFaults.push(line));
    if (tableFaults.length > 0) return false;
    // Only word/document.xml (and package thumbnail/rels when rebuilt) may differ.
    const allowedPart = /^(?:word\/document\.xml|_rels\/\.rels|docProps\/.*)$/;
    for (const [name, each] of this.original) {
      if (!allowedPart.test(name) && !now.get(name)?.equals(each)) return false;
    }
    const origXml = this.original.get("word/document.xml")?.toString("utf8") ?? "";
    const nowXml = now.get("word/document.xml")?.toString("utf8") ?? "";
    const nonEmpty = (list: readonly string[]) => list.filter((p) => p !== "");
    return (
      JSON.stringify(nonEmpty(acceptedParagraphs(unfielded(nowXml)))) ===
        JSON.stringify(nonEmpty(acceptedParagraphs(unfielded(origXml)))) &&
      JSON.stringify(nonEmpty(rejectedParagraphs(unfielded(nowXml)))) ===
        JSON.stringify(nonEmpty(rejectedParagraphs(unfielded(origXml))))
    );
  }

  /**
   * Checks that decisions made in alpha.14 (before #5192) on a tracked table survive both
   * exporting before opening and opening/upgrading then exporting, without reviving cards or marks.
   */
  async checkPreUpgradeDecisions() {
    const docXml = this.original.get("word/document.xml")?.toString("utf8") ?? "";
    if (!/<w:trPr>[\s\S]*?<w:(?:del|ins)\b|<w:cell(?:Del|Ins)\b/.test(docXml)) return;
    const dir = await createTempDataFolder();
    let core: Core | null = startCore(dir);
    try {
      const { mindId, client } = await importLegacyWordBytes(core, dir, this.file.bytes, {
        name: "Legacy.docx",
        origin: "own",
      });
      const yTables = client.blocks
        .toArray()
        .filter((el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table");
      const xmlTables = descendants(parseXml(docXml), "w:tbl");
      const sameAuthorInnerIds = (
        tbl: Y.XmlElement,
        xmlTbl: XmlElement | undefined,
      ): Set<string> => {
        const outerAuthors = new Set<string | null>();
        if (xmlTbl) {
          for (const el of descendants(xmlTbl, "w:trPr")) {
            for (const ch of elements(el)) {
              if (ch.name === "w:del" || ch.name === "w:ins")
                outerAuthors.add(wordAuthor(ch.attrs["w:author"]));
            }
          }
          for (const el of descendants(xmlTbl, "w:tcPr")) {
            for (const ch of elements(el)) {
              if (ch.name === "w:cellDel" || ch.name === "w:cellIns")
                outerAuthors.add(wordAuthor(ch.attrs["w:author"]));
            }
          }
        }
        return new Set(
          pendingProposals(tbl)
            .filter((ref) => {
              const req = proposalRequestOf(client.doc, ref.request);
              return req?.source === "word-change" && outerAuthors.has(wordAuthor(req.author));
            })
            .map((ref) => ref.id),
        );
      };
      const targetTableIndex = yTables.findIndex(
        (tbl, idx) => sameAuthorInnerIds(tbl, xmlTables[idx]).size > 0,
      );
      const targetTable = targetTableIndex >= 0 ? yTables[targetTableIndex] : undefined;
      if (!targetTable) return;
      const before = pendingProposals(targetTable).filter((ref) =>
        sameAuthorInnerIds(targetTable, xmlTables[targetTableIndex]).has(ref.id),
      );
      const how = this.rng.pick(["accept", "reject"] as const);
      const partial = before.length > 1 && this.rng.next() < 0.4;
      const picked = new Set((partial ? before.slice(0, 1) : before).map((ref) => ref.id));
      const yRowsBefore = targetTable
        .toArray()
        .filter(
          (el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "tableRow",
        );
      const decidedRows = new Map<number, boolean>();
      const decidedCells = new Set<string>();
      yRowsBefore.forEach((row, r) => {
        const rowIds = pendingProposals(row).map((ref) => ref.id);
        if (rowIds.some((id) => picked.has(id))) {
          decidedRows.set(
            r,
            rowIds.every((id) => picked.has(id)),
          );
        }
        const cells = row.toArray().filter((el): el is Y.XmlElement => el instanceof Y.XmlElement);
        cells.forEach((cell, c) => {
          if (pendingProposals(cell).some((ref) => picked.has(ref.id)))
            decidedCells.add(`${r}:${c}`);
        });
      });
      await resolveChanges(client, how, (id) => picked.has(id));
      const readDoc = async (c: Core) =>
        unzip((await c.exportMind(mindId, { format: "docx" })).data)
          .get("word/document.xml")
          ?.toString("utf8") ?? "";
      const oldXml = await readDoc(core);
      const oldAccepted = acceptedParagraphs(oldXml);
      const oldRejected = rejectedParagraphs(oldXml);
      const oldMarks = countTableTrackMarks(oldXml);
      core.close();
      core = null;

      core = startCore(dir);
      const beforeOpenXml = await readDoc(core);
      if (
        JSON.stringify(acceptedParagraphs(beforeOpenXml)) !== JSON.stringify(oldAccepted) ||
        JSON.stringify(rejectedParagraphs(beforeOpenXml)) !== JSON.stringify(oldRejected) ||
        countTableTrackMarks(beforeOpenXml) > oldMarks
      ) {
        this.faults.push(
          `pre-upgrade ${how} (${partial ? "partial" : "all"}) changed when exported before open (marks ${countTableTrackMarks(beforeOpenXml)} vs ${oldMarks})`,
        );
      }

      const upgraded = await connectToMind(core, mindId);
      const upgradedTables = upgraded.blocks
        .toArray()
        .filter((el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "table");
      const upgradedTarget = upgradedTables[targetTableIndex];
      const stillOpen = new Set(pendingProposals(upgraded.blocks).map((ref) => ref.id));
      for (const id of picked) {
        if (stillOpen.has(id)) {
          this.faults.push(`pre-upgrade ${how} revived decided change ${id}`);
        }
      }
      if (upgradedTarget) {
        if (upgradedTarget.getAttribute(PROPOSAL_ATTRIBUTE) !== undefined) {
          this.faults.push(`pre-upgrade ${how} revived an outer table proposal after decision`);
        }
        const upgradedRows = upgradedTarget
          .toArray()
          .filter(
            (el): el is Y.XmlElement => el instanceof Y.XmlElement && el.nodeName === "tableRow",
          );
        for (const [r, allDecided] of decidedRows) {
          const row = upgradedRows[r];
          if (!row) continue;
          if (row.getAttribute(PROPOSAL_ATTRIBUTE) !== undefined) {
            this.faults.push(`pre-upgrade ${how} revived a row proposal on row ${r}`);
          }
          const cells = row
            .toArray()
            .filter((el): el is Y.XmlElement => el instanceof Y.XmlElement);
          cells.forEach((cell, c) => {
            if (
              decidedCells.has(`${r}:${c}`) &&
              cell.getAttribute(PROPOSAL_ATTRIBUTE) !== undefined
            ) {
              this.faults.push(`pre-upgrade ${how} revived a cell proposal at ${r}:${c}`);
            }
          });
          if (allDecided && pendingProposals(row).length > 0) {
            this.faults.push(`pre-upgrade ${how} left cards on fully decided row ${r}`);
          }
        }
      }

      const afterOpenXml = await readDoc(core);
      const cmp = (list: readonly string[]) => JSON.stringify(list.filter(Boolean));
      if (
        cmp(acceptedParagraphs(afterOpenXml)) !== cmp(oldAccepted) ||
        cmp(rejectedParagraphs(afterOpenXml)) !== cmp(oldRejected) ||
        countTableTrackMarks(afterOpenXml) > oldMarks
      ) {
        this.faults.push(
          `pre-upgrade ${how} (${partial ? "partial" : "all"}) changed when exported after open (marks ${countTableTrackMarks(afterOpenXml)} vs ${oldMarks})`,
        );
      }
    } finally {
      core?.close();
    }
  }

  close() {
    this.core?.close();
  }

  pickOptions(): ExportMindOptions {
    return this.rng.pick<ExportMindOptions>([
      { format: "docx" },
      { format: "docx" },
      { format: "docx", trackChanges: true },
      { format: "docx", cleanCopy: true },
      { format: "docx", includeMyComments: true, markAiText: true },
    ]);
  }

  get note() {
    return this.client;
  }

  get more() {
    return this.rng.next() < 0.88;
  }
}

/** Whether a figure stands in the text, and not as a part of two others side by side. */
const standsIn = (text: string, figure: string) =>
  new RegExp(`(?<![\\d,])${figure}(?![\\d,])`).test(text);

/** A paragraph that holds no other, as it is written in the part. */
function innermostParagraphs(xml: string): string[] {
  const root = parseXml(xml);
  return descendants(root, "w:p")
    .filter((each) => descendants(each, "w:p").filter((inner) => inner !== each).length === 0)
    .map((each) => xml.slice(each.start ?? 0, each.end ?? 0));
}

function difference(was: string, now = "gone"): string {
  let at = 0;
  while (at < was.length && was[at] === now[at]) at++;
  return `${was.slice(Math.max(0, at - 60), at + 160)} ==> ${now.slice(Math.max(0, at - 60), at + 160)}`;
}

const bytesNamed = (parts: Parts, author: string) =>
  parts.get("word/document.xml")?.includes(`w:author="${author}"`) ?? false;

/**
 * The text of a part with every change rejected, but what others struck, which moves with the
 * words around it.
 */
function rejected(xml: string, people: readonly string[]): string {
  let text = "";
  const visit = (element: XmlElement) => {
    if (/^w:(?:ins|moveTo)$/.test(element.name)) return;
    if (element.name === "w:tr") {
      const trPr = child(element, "w:trPr");
      if (trPr && child(trPr, "w:ins")) return;
      const trDel = trPr && child(trPr, "w:del");
      if (trDel && people.includes(trDel.attrs["w:author"] ?? "")) return;
    }
    if (element.name === "w:tc") {
      const tcPr = child(element, "w:tcPr");
      if (tcPr && child(tcPr, "w:cellIns")) return;
      const cellDel = tcPr && child(tcPr, "w:cellDel");
      if (cellDel && people.includes(cellDel.attrs["w:author"] ?? "")) return;
    }
    if (element.name === "w:del" && people.includes(element.attrs["w:author"] ?? "")) return;
    if (/^w:(?:t|delText|instrText|delInstrText)$/.test(element.name))
      text += element.children.join("");
    for (const each of element.children) if (typeof each !== "string") visit(each);
  };
  visit(parseXml(xml));
  return text;
}

const unfielded = (xml: string) =>
  xml.replace(
    /<w:fldChar w:fldCharType="separate"\/>(?:(?!<\/w:p>).)*?<w:fldChar w:fldCharType="end"\/>/gs,
    "",
  );

const uncommented = (xml: string) =>
  xml
    .replace(/<w:commentRange(?:Start|End)[^>]*>/g, "")
    .replace(/<w:r>(?:<w:rPr>(?:(?!<\/w:rPr>).)*<\/w:rPr>)?<w:commentReference[^>]*><\/w:r>/g, "");

/** Strips ONLY newly added `<w:del>`/`<w:ins>` wrappers, keeping pre-existing revision tags and metadata verbatim. */
function stripAddedWrappers(
  afterXml: string,
  beforeXml: string,
): { stripped: string; added: number } {
  const wrapperKey = (open: string) => open.replace(/\bw:id="\d+"/, 'w:id=""');
  const openTagsIn = (xml: string): string[] => {
    const tags: string[] = [];
    for (const el of walk(parseXml(xml))) {
      if (
        (el.name !== "w:del" && el.name !== "w:ins") ||
        el.start === undefined ||
        el.openEnd === undefined ||
        el.end === undefined ||
        el.openEnd === el.end
      )
        continue;
      tags.push(xml.slice(el.start, el.openEnd));
    }
    return tags;
  };
  const afterCounts = new Map<string, number>();
  for (const open of openTagsIn(afterXml)) afterCounts.set(open, (afterCounts.get(open) ?? 0) + 1);
  // Reserve exact original tags still present in `afterXml` so a newly added wrapper with the
  // same author/date cannot steal a later original tag's slot.
  const exactKeep = new Map<string, number>();
  const renumbered = new Map<string, string[]>();
  for (const open of openTagsIn(beforeXml)) {
    const left = afterCounts.get(open) ?? 0;
    if (left > 0) {
      afterCounts.set(open, left - 1);
      exactKeep.set(open, (exactKeep.get(open) ?? 0) + 1);
    } else {
      const key = wrapperKey(open);
      const list = renumbered.get(key) ?? [];
      list.push(open);
      renumbered.set(key, list);
    }
  }
  let added = 0;
  const renderChildren = (
    el: XmlElement,
    from: number,
    to: number,
    restoreDelText: boolean,
  ): string => {
    let out = "";
    let cursor = from;
    for (const ch of el.children) {
      if (typeof ch === "string" || ch.start === undefined || ch.end === undefined) continue;
      if (ch.start > cursor) out += afterXml.slice(cursor, ch.start);
      out += render(ch, restoreDelText);
      cursor = ch.end;
    }
    if (cursor < to) out += afterXml.slice(cursor, to);
    return out;
  };
  const render = (el: XmlElement, restoreDelText: boolean): string => {
    if (el.start === undefined || el.openEnd === undefined || el.end === undefined) return "";
    const raw = afterXml.slice(el.start, el.end);
    if (el.openEnd === el.end) return raw;
    const openEnd = el.openEnd;
    const closeStart = afterXml.lastIndexOf("</", el.end - 1);
    if (closeStart < openEnd) return raw;
    const open = afterXml.slice(el.start, openEnd);
    const close = afterXml.slice(closeStart, el.end);
    if (el.name === "w:del" || el.name === "w:ins") {
      const exact = exactKeep.get(open) ?? 0;
      if (exact > 0) {
        exactKeep.set(open, exact - 1);
        return open + renderChildren(el, openEnd, closeStart, false) + close;
      }
      const matchedOpen = renumbered.get(wrapperKey(open))?.shift();
      if (matchedOpen !== undefined) {
        return matchedOpen + renderChildren(el, openEnd, closeStart, false) + close;
      }
      added++;
      return renderChildren(el, openEnd, closeStart, el.name === "w:del");
    }
    if (restoreDelText && el.name === "w:delText") {
      return `${open.replace(/^<w:delText\b/, "<w:t")}${afterXml.slice(openEnd, closeStart)}</w:t>`;
    }
    return open + renderChildren(el, openEnd, closeStart, restoreDelText) + close;
  };
  return { stripped: render(parseXml(afterXml), false), added };
}

function findStruckWordsToTrim(
  blocks: Y.XmlFragment,
  typed: ReadonlySet<string>,
): { text: Y.XmlText; keepEnd: number; keptFigure: string; container: string }[] {
  const candidates: { text: Y.XmlText; keepEnd: number; keptFigure: string; container: string }[] =
    [];
  const visit = (parent: Y.XmlFragment | Y.XmlElement, container: string | null) => {
    for (const ch of parent.toArray()) {
      if (ch instanceof Y.XmlText && container) {
        const delta = ch.toDelta() as {
          insert: unknown;
          attributes?: Record<string, unknown>;
        }[];
        const hasInlineChange = delta.some(
          (run) =>
            readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes)) !== null ||
            readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes)) !== null,
        );
        if (hasInlineChange) continue;
        const full = ch.toString();
        if (full.length !== ch.length) continue;
        const figs = figuresIn(full);
        if (figs.length >= 2 && figs.every((fig) => !typed.has(fig))) {
          const first = figs[0] as string;
          const keepEnd = full.indexOf(first) + first.length;
          if (keepEnd > 0 && keepEnd < full.length) {
            candidates.push({ text: ch, keepEnd, keptFigure: first, container });
          }
        }
      } else if (ch instanceof Y.XmlElement) {
        const attr = readProposalAttribute(ch.getAttribute(PROPOSAL_ATTRIBUTE));
        const nextContainer =
          attr?.kind === "delete" && attr.id.startsWith(WORD_CHANGE_ID) ? ch.nodeName : container;
        visit(ch, nextContainer);
      }
    }
  };
  visit(blocks, null);
  return candidates;
}

const countTableTrackMarks = (xml: string): number =>
  (xml.match(/<w:trPr>(?:(?!<\/w:trPr>).)*?<w:(?:del|ins)\b|<w:cell(?:Del|Ins)\b/gs) ?? []).length;

function findNestedWordChangeInTrackedRow(
  blocks: Y.XmlFragment,
  typed: ReadonlySet<string>,
): { text: Y.XmlText; innerId: string; rowKind: "delete" | "insert" } | null {
  let found: { text: Y.XmlText; innerId: string; rowKind: "delete" | "insert" } | null = null;
  const visit = (parent: Y.XmlFragment | Y.XmlElement, rowKind: "delete" | "insert" | null) => {
    for (const ch of parent.toArray()) {
      if (found) return;
      if (ch instanceof Y.XmlText && rowKind) {
        if (figuresIn(ch.toString()).some((fig) => typed.has(fig))) continue;
        for (const run of ch.toDelta() as {
          insert: unknown;
          attributes?: Record<string, unknown>;
        }[]) {
          const ref =
            readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes)) ??
            readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes));
          if (ref?.id.startsWith(WORD_CHANGE_ID)) {
            found = { text: ch, innerId: ref.id, rowKind };
            return;
          }
        }
      } else if (ch instanceof Y.XmlElement) {
        const attr = readProposalAttribute(ch.getAttribute(PROPOSAL_ATTRIBUTE));
        const isTrackedRow =
          ch.nodeName === "tableRow" &&
          attr?.id.startsWith(WORD_CHANGE_ID) &&
          (attr.kind === "delete" || attr.kind === "insert");
        if (isTrackedRow) {
          const rowText = ch.toString();
          if (
            figuresIn(rowText).some((fig) => typed.has(fig)) ||
            [...ADDED_CELL_WORDS].some((word) => rowText.includes(word))
          )
            continue;
        }
        const nextKind = isTrackedRow && attr ? (attr.kind as "delete" | "insert") : rowKind;
        visit(ch, nextKind);
      }
    }
  };
  visit(blocks, null);
  return found;
}

function findNestedWordDeleteInTrackedRow(
  blocks: Y.XmlFragment,
): { text: Y.XmlText; offset: number; length: number; id: string } | null {
  let found: { text: Y.XmlText; offset: number; length: number; id: string } | null = null;
  const visit = (parent: Y.XmlFragment | Y.XmlElement, inTrackedRow: boolean) => {
    for (const ch of parent.toArray()) {
      if (found) return;
      if (ch instanceof Y.XmlText && inTrackedRow) {
        let offset = 0;
        for (const run of ch.toDelta() as {
          insert: unknown;
          attributes?: Record<string, unknown>;
        }[]) {
          const len = typeof run.insert === "string" ? run.insert.length : 1;
          const ref = readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes));
          if (ref?.id.startsWith(WORD_CHANGE_ID) && typeof run.insert === "string" && len >= 2) {
            found = { text: ch, offset, length: len, id: ref.id };
            return;
          }
          offset += len;
        }
      } else if (ch instanceof Y.XmlElement) {
        const attr = readProposalAttribute(ch.getAttribute(PROPOSAL_ATTRIBUTE));
        const trackedRow =
          inTrackedRow ||
          (ch.nodeName === "tableRow" && Boolean(attr?.id.startsWith(WORD_CHANGE_ID)));
        visit(ch, trackedRow);
      }
    }
  };
  visit(blocks, false);
  return found;
}

const plainText = (xml: string) =>
  xml.replace(/<\/(?:w:p|a:p|c:v|vt:lpstr|row|c|m:oMath)>/g, "\n").replace(/<[^>]*>/g, "");

const shownText = (element: XmlElement) => {
  let text = "";
  for (const each of walk(element)) if (each.name === "w:t") text += each.children.join("");
  return text;
};

const commentsIn = (parts: Parts) =>
  descendants(
    parseXml(parts.get("word/comments.xml")?.toString("utf8") ?? "<none/>"),
    "w:comment",
  ).map((each) => `${each.attrs["w:author"]} ${each.attrs["w:date"]} ${shownText(each)}`);

/**
 * Known #5192 Yjs CRDT ordering shape: a deleted column restored by Undo lands left of an
 * `alignRestoredRows` pad cell in a restored row while standing right of the agent's cells in
 * untouched rows, so the same agent column proposal spans two columns with an empty pad cell.
 */
function hasSwappedRestoredAgentColumn(
  blocks: Y.XmlFragment,
  agentRequests: ReadonlySet<string>,
): boolean {
  for (const childEl of blocks.toArray()) {
    if (!(childEl instanceof Y.XmlElement) || childEl.nodeName !== "table") continue;
    const grid = gridOf(childEl);
    const { starts, widths } = layoutGrid(grid);
    if (widths.length < 2 || !widths.every((w) => w === widths[0])) continue;
    const byId = new Map<
      string,
      { cols: Set<number>; emptyCols: Set<number>; filledCols: Set<number> }
    >();
    for (let r = 0; r < grid.length; r++) {
      const row = grid[r];
      const rowStarts = starts[r] ?? [];
      if (!row) continue;
      row.cells.forEach((cell, c) => {
        const ref = cell.ref;
        if (ref?.kind !== "insert" || !agentRequests.has(ref.request)) return;
        if (row.ref?.id === ref.id || cell.span !== 1) return;
        const col = rowStarts[c] ?? -1;
        if (col < 0) return;
        const entry = byId.get(ref.id) ?? {
          cols: new Set<number>(),
          emptyCols: new Set<number>(),
          filledCols: new Set<number>(),
        };
        entry.cols.add(col);
        (cell.filled ? entry.filledCols : entry.emptyCols).add(col);
        byId.set(ref.id, entry);
      });
    }
    for (const entry of byId.values()) {
      if (
        entry.cols.size >= 2 &&
        entry.emptyCols.size > 0 &&
        entry.filledCols.size > 0 &&
        [...entry.emptyCols].some((col) => !entry.filledCols.has(col))
      ) {
        return true;
      }
    }
  }
  return false;
}

/** One file, corrected and sent: the steps taken, and what broke after which. */
export async function walkWordFile(
  seed: number,
  look?: (walk: WordWalk) => void,
  options?: { legacyActs?: boolean; legacyParts?: boolean; maxSteps?: number },
): Promise<WordCase> {
  const each = new WordWalk(seed, options?.legacyActs === true, options?.legacyParts === true);
  const limit = options?.maxSteps ?? 14;
  try {
    await each.open();
    if (!options?.legacyParts) await each.checkPreUpgradeDecisions();
    await each.check({ format: "docx" });
    for (let at = 0; each.faults.length === 0 && at < limit && (limit > 14 || each.more); at++) {
      await each.step();
      await each.check(each.pickOptions());
    }
    if (each.faults.length === 0) await each.undoneWhole();
  } catch (error) {
    each.faults.push(`threw: ${(error as Error).stack?.split("\n").slice(0, 6).join(" | ")}`);
  } finally {
    look?.(each);
    each.close();
  }
  return { seed, steps: each.steps, faults: each.faults };
}
