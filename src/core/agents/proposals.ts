/**
 * An outside agent's changes to a Note, as Proposals that wait for the User (#352, ADR-0026
 * decision 4a). The agent reads the Note with a name before each paragraph, ¶1 first
 * (`namedNote`), as Edit with AI shows a passage (#2356), and names the paragraph each change
 * is for: one it rewrites or takes out (¶3), or one it adds new paragraphs after (¶3+). Each
 * rewrite is written as Edit with AI writes one, word by word over that paragraph alone, so no
 * paragraph is ever paired with the agent's text by guess. The names hold only for the Note as
 * it was read: `version` changes with any paragraph, and changes named for an older read are
 * refused before anything is written.
 *
 * Only IncarnaMind marks a Citation in the agent's text: a token IncarnaMind minted for this
 * agent becomes one (`cited`), and nothing else does, whatever the agent wrote around a "["
 * (ADR-0026, decision 4). New paragraphs are parsed first, with each token held by characters
 * no parsing makes or takes; only then do those become Citations, and every "[" left in their
 * words outside code gets a word joiner after it, so no later reading joins one to a number
 * split from it by emphasis. A rewrite is read by Edit with AI's own reading, so it is read
 * here first the same way (`markersRead`): a "[" that reads as a marker as written gets a word
 * joiner, and when the reading still finds a marker no token placed (one emphasis joined to a
 * number, "[**1**]"), every "[" gets one. The User's Citations the agent has no token for, and
 * their footnotes, it reads as handles ("[kept:1]", "[note:1]") that keep them where they are,
 * once each. The changes are written as every model's change is (../proposals/apply): tried on
 * a copy of the Note, checked, and refused whole, with the reason, when a part can't be written.
 * Who made them is recorded with them; their text is marked third-party once the User accepts it
 * (`decideProposals`), and read as such while it waits. In a Note the agent wrote, its caller
 * accepts them at once (#3371).
 */
import * as Y from "yjs";
import { asGenerated, INLINE_CODE_MARK } from "../../shared/aiText";
import { type NodeJSON, replaceMarkers } from "../../shared/blockJson";
import { REFUSAL_WORDS } from "../../shared/changeRefusals";
import { gridOfTable, readChart, redrawnData } from "../../shared/charts";
import { type CitedPlace, overlapsCitation } from "../../shared/citationOverlap";
import { citationsBeforeTheStop } from "../../shared/citationStop";
import { citationAttributesOf } from "../../shared/citations";
import { INERT_BRACKET, inertBrackets } from "../../shared/inertBrackets";
import { hasTablePipe, type TableAlign } from "../../shared/markdownTables";
import { hasMarkIn, markValueOf } from "../../shared/markKeys";
import {
  cellsInColumnsOf,
  gridOf,
  isEmptyLine,
  keepingTablesDecidable,
  outOfDateProposals,
  pendingProposals,
  proposalParts,
  proposalRequestOf,
  readProposalAttribute,
  readProposalRef,
  removedFromNote,
  resolveProposals,
  TABLE_PARTS,
  TEXT_BLOCKS,
  targetHash,
  targetText,
  waitingChanges,
} from "../../shared/proposals";
import { INLINE_NODE } from "../../shared/sentences";
import { citationElementId } from "../../shared/signOffs";
import { type ChangedParagraph, sentenceWords, uncitedSpans } from "../../shared/uncitedSentences";
import { createElement, nodeOf } from "../answers/blocks";
import {
  closingDollar,
  emphasisOf,
  markdownToBlocks,
  withoutEmphasisEscapes,
} from "../answers/markdown";
import {
  ANALYSIS_TABLE_NODE,
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMPARISON_TABLE_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  IMAGE_NODE,
  MIND_CONTENT_FIELD,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  type OutsideAgentRequest,
  PAGE_BREAK_NODE,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
  QUESTION_BLOCK,
  TABLE_OF_CONTENTS_NODE,
  WORD_BLOCK_NODE,
} from "../api";
import {
  escapeNames,
  escapeOpening,
  paragraphName,
  readName,
  readRemovals,
  unescapeNames,
  unescapeOpening,
} from "../edits/prompt";
import { codeFence, PICTURE_IN_NOTE } from "../exports/markdown";
import type { MindContent } from "../mindContent";
import { createChanges, refusalOf, type WriteReport, type Wrote } from "../proposals/apply";
import {
  CITING,
  type CitingNodes,
  citationKey,
  citingKey,
  holdsOnlyPlaced,
  tally,
  tallyCiting,
} from "../proposals/placed";
import {
  blockProposal,
  layout,
  proposeRewrite,
  readSelection,
  type Selection,
  setProposal,
  textBlocks,
  textBlocksOf,
} from "../proposals/write";
import { CITATION_TOKEN } from "./citations";
import { HOLDING_PICTURES, holdPictures } from "./pictures";
import {
  cellPieces,
  cellText,
  cellWords,
  type KeptParts,
  type Pair,
  planTable,
  type ReadCell,
  type ReadRow,
  type ReadTable,
  readWords,
  rowsOfWidth,
  sentTableOf,
  type TableAsk,
  type TablePlan,
  TableRefused,
  tableOutcome,
  tableTextOf,
  unmadeRows,
} from "./tableChanges";
import { emptyTab, holdsTab, openTabs, placeTabs, tabFence } from "./tabs";
import { type NoteVisuals, placeVisuals, type VisualRefused } from "./visuals";

type Attributes = Record<string, unknown>;

/** A paragraph of a Note as an agent reads it by name. */
export interface NamedParagraph {
  /** "¶3"; the Note's title line, when it has one, is "¶0" (#3371). */
  name: string;
  blockId: string;
  /** Its text as the agent reads it: a kind's marker ("## ", "- "), each Citation as its token. */
  text: string;
  /** Why it can't be changed now: changes wait in it, or an Answer is being written there. */
  held: "waiting" | "busy" | null;
  /** Words the User wrote in it: all of them, some, or none that can be told (`NamedOptions.users`). */
  users: "wrote" | "changed" | null;
  /** A picture or a chart (#3429): its rewrite replaces it whole. */
  visual?: true;
  /** A code block, display formula, or horizontal rule (#4033): its rewrite replaces it whole. */
  whole?: true;
  /** A heading Block (including the Note's title ¶0). */
  heading?: true;
  /**
   * A table, named on the line before its rows (#3958): a table sent to it replaces it cell by
   * cell, and taking it out takes the table out.
   */
  table?: true;
  /**
   * What a picture or chart holds, hashed (`visualContent`): `text` leaves a picture's data out,
   * and the version changes whenever it does.
   */
  content?: string;
  /**
   * This run's own change, in the Note once its request ends (`NamedOptions.ownPending`): a
   * paragraph it added, or one of the Note's it changed or took out. `text` is the paragraph as
   * it will be, and a later change of the same run replaces the earlier one there.
   */
  yours?: "added" | "changed" | "removed";
  /**
   * The Block id of one this run replaced whole (`replacementOf`): this paragraph, the first of
   * what took its place, reads under its name.
   */
  takes?: string;
  /**
   * A cell's paragraph in a table, row or column this run takes out: the reading shows none of it,
   * so no change can name it (#3958).
   */
  gone?: true;
}

export interface NamedOutlineItem {
  readonly blockId: string;
  readonly kind: "heading" | "table";
  readonly line: string;
}

export interface NamedNote {
  paragraphs: NamedParagraph[];
  /** The Note as the agent reads it: a paragraph to a line, each after its name. */
  text: string;
  /** Changes whenever a paragraph does: changes are refused against another. */
  version: string;
  /** Each named table by its Block id: its rows and cells as the agent read them (#3958). */
  tables: ReadonlyMap<string, ReadTable>;
  /** Headings and tables in Note order, each in the named read's own form (#4033). */
  outline: readonly NamedOutlineItem[];
}

/** How the agent reads what isn't words. */
export interface NamedWords {
  /** A Citation of the Note: its token; null when there is none to give, for a handle. */
  citation(attributes: Attributes): string | null;
  /** Before the words of a paragraph with changes waiting, and of one being written. */
  waiting: string;
  busy: string;
  /** Before the words of a paragraph this run changed or added, in once its request ends. */
  yours?: string;
  /** In place of the words of a paragraph this run takes out, gone once its request ends. */
  yoursRemoved?: string;
  /**
   * After a table's name, on the line before its rows: that it is a table, of `rows` rows, so its
   * name reads as no empty paragraph to write in (#4033).
   */
  table?(rows: number): string;
  /**
   * The title a tab of the Note (#3414) shows when it has none of its own, by its number from 1.
   * Absent: tabs aren't read.
   */
  untitledTab?(number: number): string;
}

export interface NamedOptions {
  /**
   * A heading that opens the Note is its title, "¶0", as a page has no title field: the
   * paragraphs are counted from the first under it (#3371).
   */
  title?: boolean;
  /**
   * Before the words of a paragraph the User wrote, and of one they changed: told apart by the AI
   * text mark, which the User's typing never carries. A title line is never marked: the one a Note
   * is made with from its name carries no mark, whoever named it.
   */
  users?: { wrote: string; changed: string };
  /**
   * The requests of this run whose changes apply in the Note once the request ends, as the window
   * that asked applies them (ADR-0034): read with their words in and what they add named in its
   * place, so the agent sees the Note as it will be, never as if its change hadn't landed, and
   * places its next change there (`ProposeOptions.own`).
   */
  ownPending?: ReadonlySet<string>;
}

/**
 * What keeps the User's own in a paragraph the agent rewrites, as it reads it there: footnote n
 * ("[note:1]"), Citation n it has no token for ("[kept:1]"), or calculated figure n with the
 * figure it shows ("[figure:1 12%]", #3958). One the User typed is shown escaped ("\\[note:1]")
 * and read back as words.
 */
export const HANDLE = /(?<!\\)\[(note|kept|figure):(\d{1,4})(?: [^\]\n]{0,60})?\]/g;
type HandleKind = "note" | "kept" | "figure";
const handle = (kind: HandleKind, n: number, shown = "") =>
  `[${kind}:${n}${shown === "" ? "" : ` ${shown}`}]`;
/** The list of a paragraph's or table's held ids a handle of `kind` numbers. */
const listOf = (kind: string): keyof HeldIds =>
  kind === "note" ? "footnotes" : kind === "figure" ? "figures" : "citations";
const escapeHandles = (text: string) => text.replace(/\[(?=(?:note|kept|figure):\d)/g, "\\[");
const unescapeHandles = (text: string) => text.replace(/\\\[(?=(?:note|kept|figure):\d)/g, "[");
/** The figure a calculated figure shows, as the User reads it. */
const figureShown = (node: Y.XmlElement): string => {
  const figure: unknown = node.getAttribute("figure");
  const shown =
    typeof figure === "object" && figure !== null && "shown" in figure ? figure.shown : null;
  return typeof shown === "string" ? shown.replace(/[\]\n]/g, " ").trim() : "";
};

/**
 * Words with a word joiner after each "[" that reads as a marker as written ("[1]", "[^1]",
 * "[=1]", "\\[^1]", "[\\^1]"). A "[" before words ("[sic]") stays as it is. One that only
 * parsing joins to a number ("[**1**]") is left to the reading after it (`rewriteText`).
 */
const inertBeforeNumbers = (text: string) => text.replace(/\[(?=\\*[\^=]?\\*\d)/g, INERT_BRACKET);

/** A typed "<removed>" kept as words, unless the agent already wrote it escaped as it was shown. */
const keepRemovedTag = (text: string) => text.replace(/(?<!\\)<(?=\/?removed[\s/>])/gi, "\\<");

/**
 * How Edit with AI's reading finds a marker in a paragraph's plain words (../proposals/write),
 * and a calculated figure's ("[=1]", ADR-0021), which a later reading could take for one.
 */
const MARKER = /\[\^(\d+)\]|\[(\d+)\]|\[=(\d+)\]|\$|\n/g;

/**
 * The markers a rewrite reads as, as Edit with AI's reading finds them in each paragraph and
 * each line's plain words: what would become a Citation or footnote, or read as a figure.
 */
function markersRead(text: string, formulas: ReadonlySet<string> = new Set()): string[] {
  const said = readRemovals(text, true).text;
  const found = (part: string) => {
    const plain = emphasisOf(part)?.plain ?? withoutEmphasisEscapes(part);
    const regex = new RegExp(MARKER.source, "g");
    const out: string[] = [];
    for (let match = regex.exec(plain); match !== null; match = regex.exec(plain)) {
      if (match[0] === "$") {
        const at = match.index + 1;
        const nl = plain.indexOf("\n", at);
        const exactClose = formulas.size > 0 ? plain.indexOf("$", at) : -1;
        if (
          exactClose > at &&
          (nl === -1 || exactClose < nl) &&
          formulas.has(plain.slice(at, exactClose))
        ) {
          regex.lastIndex = exactClose + 1;
          continue;
        }
        const next = plain[at];
        if (next !== undefined && !/\s/.test(next)) {
          const mathClose = closingDollar(plain, at);
          if (mathClose >= 0 && (nl === -1 || mathClose < nl)) {
            regex.lastIndex = mathClose + 1;
          }
        }
        continue;
      }
      if (match[1] !== undefined) out.push(`[^${match[1]}]`);
      else if (match[2] !== undefined) out.push(`[${match[2]}]`);
      else if (match[3] !== undefined) out.push(`[=${match[3]}]`);
    }
    return out;
  };
  const byParagraph = said.split(/\n[ \t]*\n+/).flatMap(found);
  const byLine = said.split("\n").flatMap(found);
  return byParagraph.length >= byLine.length ? byParagraph : byLine;
}

/** The same markers, each as often. */
const sameMarkers = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** Where a token stands in new paragraphs while they are parsed: characters no parsing makes or takes. */
const HELD_TOKEN = /\uE000(\d{1,4})\uE001/g;
const heldToken = (n: number) => `\uE000${n}\uE001`;
const HOLDING = /[\uE000\uE001]/g;
const withoutNulls = (attributes: Attributes): Attributes =>
  Object.fromEntries(Object.entries(attributes).filter(([, value]) => value !== null));
const HELD_KEPT = /\uE004(\d{1,4})\uE005/g;
const heldKept = (n: number) => `\uE004${n}\uE005`;
const HOLDING_KEPT = /[\uE004\uE005]/g;

/** The request of the Proposal that adds this element, itself or a Block it is inside. */
function addingRequest(element: Y.XmlElement): string | null {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const proposal = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
    if (proposal?.kind === "insert") return proposal.request;
  }
  return null;
}

/** Whether one of `own`'s requests takes `element` out whole. */
function takenOutBy(element: Y.XmlElement, own: ReadonlySet<string> | undefined): boolean {
  const proposal = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
  return proposal?.kind === "delete" && own?.has(proposal.request) === true;
}

/**
 * The Block one of `own`'s requests put in `element`'s place, taking it out whole as one change
 * with the Blocks it added after it: the first of them, which reads under its name (#3970).
 */
function replacementOf(
  element: Y.XmlElement,
  own: ReadonlySet<string> | undefined,
): Y.XmlElement | null {
  const proposal = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
  if (proposal?.kind !== "delete" || own?.has(proposal.request) !== true) return null;
  const next = element.nextSibling;
  if (!(next instanceof Y.XmlElement)) return null;
  const added = readProposalAttribute(next.getAttribute(PROPOSAL_ATTRIBUTE));
  return added?.kind === "insert" && added.id === proposal.id ? next : null;
}

const sizeOf = (element: Y.XmlElement) =>
  layout(element).reduce((sum, child) => sum + child.size, 0);

const wholeOf = (element: Y.XmlElement, blockId: string) =>
  ({
    from: { blockId, offset: 0 },
    to: { blockId, offset: sizeOf(element) },
  }) as const;

/**
 * The requests of the changes waiting in a paragraph: in its words and inline nodes, on it, and on
 * a Block it is in that a change takes out with it.
 */
function pendingIn(element: Y.XmlElement): Set<string> {
  const requests = new Set(pendingProposals(element).map((ref) => ref.request));
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const proposal = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
    if (proposal) requests.add(proposal.request);
  }
  return requests;
}

/** Whether every change waiting in a paragraph is one of `own`, and there is at least one. */
function onlyOwn(element: Y.XmlElement, own: ReadonlySet<string> | undefined): boolean {
  if (!own || own.size === 0) return false;
  const requests = pendingIn(element);
  return requests.size > 0 && [...requests].every((request) => own.has(request));
}

/** A Citation's or footnote's id, or, for one written without, its element's (`citationElementId`). */
const inlineIdOf = (node: Y.XmlElement): string | null => {
  const id = node.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" && id !== "" ? id : citationElementId(node);
};

interface HeldIds {
  citations: string[];
  footnotes: string[];
  figures: string[];
}

/**
 * The ids of a paragraph's Citations, footnotes and calculated figures as the Note holds them,
 * those a change waits to add left out: how a handle numbers them once this run's changes there
 * are taken back (`takeBackOwnIn`), so the agent's rewrite keeps the one it read.
 */
function heldIds(element: Y.XmlElement): HeldIds {
  const held = heldNodes(element);
  const ids = (nodes: readonly Y.XmlElement[]) =>
    nodes.flatMap((node) => {
      const id = inlineIdOf(node);
      return id === null ? [] : [id];
    });
  return {
    citations: ids(held.citations),
    footnotes: ids(held.footnotes),
    figures: ids(held.figures),
  };
}

/** A paragraph's Citations, footnotes and calculated figures with an id, as `heldIds` lists them. */
function heldNodes(element: Y.XmlElement): {
  citations: Y.XmlElement[];
  footnotes: Y.XmlElement[];
  figures: Y.XmlElement[];
} {
  const held = {
    citations: [] as Y.XmlElement[],
    footnotes: [] as Y.XmlElement[],
    figures: [] as Y.XmlElement[],
  };
  for (const { node } of layout(element)) {
    if (!(node instanceof Y.XmlElement)) continue;
    if (readProposalAttribute(node.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert") continue;
    if (inlineIdOf(node) === null) continue;
    if (node.nodeName === CITATION_NODE) held.citations.push(node);
    else if (node.nodeName === FOOTNOTE_NODE) held.footnotes.push(node);
    else if (node.nodeName === CALCULATED_FIGURE_NODE) held.figures.push(node);
  }
  return held;
}

/**
 * The ids a table's handles number, across all its cells in order (#3958): a handle a table
 * sent whole or cell by cell carries names the one footnote or Citation it read, wherever the
 * row it is in moves.
 */
function tableHeldIds(table: Y.XmlElement): HeldIds {
  const ids: HeldIds = { citations: [], footnotes: [], figures: [] };
  for (const { element } of textBlocksOf(table)) {
    const own = heldIds(element);
    ids.citations.push(...own.citations);
    ids.footnotes.push(...own.footnotes);
    ids.figures.push(...own.figures);
  }
  return ids;
}

/** The table a paragraph is a cell of, when the reading names it: one with an id (`namedNote`). */
function namedTableOf(element: Y.XmlElement): Y.XmlElement | null {
  const table = enclosingTable(element);
  const id = table?.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" && id !== "" ? table : null;
}

/** What a paragraph's handles number: its own Citations and footnotes, or its table's. */
function numberingOf(element: Y.XmlElement): HeldIds {
  const table = namedTableOf(element);
  return table ? tableHeldIds(table) : heldIds(element);
}

/**
 * How a paragraph reads once `own`'s changes are in, as an ordinary read reads it (its Citations as
 * tokens, its footnotes as handles, names escaped): read on a copy of the Note with them accepted.
 * Null for a paragraph they take out.
 */
function readerOnceIn(
  blocks: Y.XmlFragment,
  own: ReadonlySet<string>,
  words: NamedWords,
): (blockId: string) => string | null {
  let read: ((blockId: string) => string | null) | null = null;
  return (blockId) => {
    if (!read) {
      const copy = new Y.Doc();
      if (blocks.doc) Y.applyUpdate(copy, Y.encodeStateAsUpdate(blocks.doc));
      const changed = copy.getXmlFragment(MIND_CONTENT_FIELD);
      copy.transact(() =>
        resolveProposals(changed, (proposal) => own.has(proposal.request), "accept"),
      );
      const byId = (fragment: Y.XmlFragment) =>
        new Map(
          namedBlocks(fragment).map(({ element }) => [
            element.getAttribute(BLOCK_ID_ATTRIBUTE),
            element,
          ]),
        );
      const elements = byId(changed);
      const held = byId(blocks);
      read = (id) => {
        const element = elements.get(id);
        if (!element) return null;
        const { from, to } = wholeOf(element, id);
        const selection = readSelection(changed, from, to, null, undefined, true);
        const now = held.get(id);
        return selection.ok ? shownText(selection.selection, words, now && numberingOf(now)) : "";
      };
    }
    return read(blockId);
  };
}

/** A held paragraph's words as the Note holds them: what its changes would add left out. */
function heldWords(element: Y.XmlElement): string {
  let text = "";
  for (const { node } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    for (const run of node.toDelta() as { insert: unknown; attributes?: Attributes }[]) {
      if (typeof run.insert === "string" && !hasMarkIn(PROPOSAL_INSERT_MARK, run.attributes))
        text += run.insert;
    }
  }
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The selection's text as the agent reads it: its Citations as tokens or handles, footnotes as
 * handles. `held`: a handle numbers what it keeps as the Note holds them (`heldIds`); one the
 * Note doesn't hold yet has no handle to keep it by.
 */
function shownText(selection: Selection, words: NamedWords, held?: HeldIds): string {
  const numbered = (list: readonly string[] | undefined, id: unknown, n: number) =>
    list === undefined ? n : typeof id === "string" ? list.indexOf(id) + 1 : 0;
  return escapeHandles(escapeNames(selection.text)).replace(
    /\[\^(\d+)\]|\[(\d+)\]|\[=(\d+)\]/g,
    (
      whole,
      footnote: string | undefined,
      citation: string | undefined,
      figure: string | undefined,
    ) => {
      if (figure !== undefined) {
        const node = selection.figures[Number(figure) - 1];
        if (!node) return whole;
        const kept = numbered(held?.figures, inlineIdOf(node), Number(figure));
        return kept > 0 ? handle("figure", kept, figureShown(node)) : "";
      }
      if (citation !== undefined) {
        const n = Number(citation);
        const attributes = selection.citations[n - 1];
        if (!attributes) return whole;
        const token = words.citation(attributes);
        if (token !== null) return token;
        const kept = numbered(held?.citations, attributes[BLOCK_ID_ATTRIBUTE], n);
        return kept > 0 ? handle("kept", kept) : "";
      }
      const n = Number(footnote);
      const node = selection.footnotes[n - 1];
      if (!node) return whole;
      const kept = numbered(held?.footnotes, inlineIdOf(node), n);
      return kept > 0 ? handle("note", kept) : "";
    },
  );
}

/** Whose a run's words are, by the AI text mark the Note stores; null for words that tell nobody's. */
function whoseRun(attributes: Attributes): "user" | "ai" | null {
  // Waiting words aren't in the Note yet, and code never carries the AI text mark.
  if (hasMarkIn(PROPOSAL_INSERT_MARK, attributes) || INLINE_CODE_MARK in attributes) return null;
  return attributes[GENERATED_MARK] != null ? "ai" : "user";
}

/** Whether a paragraph's words are the User's: every one, some, or none (or none that can be told). */
function usersWordsIn(element: Y.XmlElement): NamedParagraph["users"] {
  let theirs = 0;
  let ai = 0;
  for (const { node } of layout(element)) {
    if (!(node instanceof Y.XmlText)) continue;
    for (const run of node.toDelta() as { insert: unknown; attributes?: Attributes }[]) {
      if (typeof run.insert !== "string") continue;
      const whose = whoseRun(run.attributes ?? {});
      const counted = run.insert.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
      if (whose === "ai") ai += counted;
      else if (whose === "user") theirs += counted;
    }
  }
  if (theirs === 0) return null;
  return ai === 0 ? "wrote" : "changed";
}

/** A stretch of the names an agent read that a change moved, each by `by`; `to` null: to the last. */
export interface MovedNames {
  from: string;
  to: string | null;
  by: number;
}

/**
 * How a change moved the names the agent read in `before` (#3970): what it added, a Block it
 * replaced with several, or one it had added and took back. A paragraph it replaced reads as
 * what took its place; one gone ends a stretch, so each says only what holds for every name in it.
 */
export function movedNames(
  before: readonly Pick<NamedParagraph, "name" | "blockId">[],
  after: readonly NamedParagraph[],
): MovedNames[] {
  const now = new Map<string, string>();
  for (const paragraph of after) {
    now.set(paragraph.blockId, paragraph.name);
    if (paragraph.takes !== undefined) now.set(paragraph.takes, paragraph.name);
  }
  const numberOf = (name: string) => Number(name.slice(1));
  const stretches: MovedNames[] = [];
  let open: MovedNames | null = null;
  for (const paragraph of before) {
    const name = now.get(paragraph.blockId);
    const by = name === undefined ? null : numberOf(name) - numberOf(paragraph.name);
    if (open && by === open.by) {
      open.to = paragraph.name;
      continue;
    }
    if (open) stretches.push(open);
    open = by === null || by === 0 ? null : { from: paragraph.name, to: paragraph.name, by };
  }
  if (open) stretches.push({ ...open, to: null });
  return stretches;
}

/** How many of a table's rows its reading shows. */
const rowsShown = (rows: readonly ReadRow[]) => rows.filter((row) => !row.hidden).length;

export interface TakenOut {
  /** Each table taken out, by its name as read, with how many rows it had. */
  tables: { name: string; rows: number }[];
  /** The other paragraphs taken out that the call didn't name, by their names as read. */
  names: string[];
}

/**
 * What a call took out that the agent can't tell from its own changes: a table, whose rows went
 * with its name, and each other paragraph it read and didn't name that is no longer in the Note
 * (#4033). A cell whose words a table sent whole still holds, in a row it moved, is no paragraph
 * taken out, though the row's cells are new. `read` is the names as the agent holds them,
 * `before` the Note the call was placed in, `named` the Blocks its changes name.
 */
export function takenOutBeyond(
  read: readonly Pick<NamedParagraph, "name" | "blockId">[],
  before: NamedNote,
  named: ReadonlySet<string>,
  after: NamedNote,
): TakenOut {
  const live = (note: NamedNote) =>
    new Set(
      note.paragraphs.flatMap((paragraph) =>
        paragraph.yours === "removed" || paragraph.gone
          ? []
          : [paragraph.blockId, ...(paragraph.takes === undefined ? [] : [paragraph.takes])],
      ),
    );
  const was = live(before);
  const now = live(after);
  const names = new Map(before.paragraphs.map((paragraph) => [paragraph.blockId, paragraph.name]));
  for (const paragraph of read) names.set(paragraph.blockId, paragraph.name);
  const out = (blockId: string) => was.has(blockId) && !now.has(blockId);
  const cellsOf = (note: NamedNote, table: ReadTable, keep: (blockId: string) => boolean) => {
    const cells: { id: string; words: string }[] = [];
    for (const row of table.rows) {
      for (const cell of row.cells) {
        cell.at.forEach((at, index) => {
          const id = note.paragraphs[at]?.blockId;
          if (id !== undefined && keep(id)) cells.push({ id, words: cell.parts[index] ?? "" });
        });
      }
    }
    return cells;
  };
  const written = new Map(
    [...after.tables].map(([blockId, table]) => [
      blockId,
      cellsOf(after, table, (id) => !was.has(id)).map((cell) => cell.words),
    ]),
  );
  const moved = new Set<string>();
  for (const [blockId, table] of before.tables) {
    const anew = written.get(blockId);
    if (!anew) continue;
    for (const { id, words } of cellsOf(before, table, out)) {
      const at = words.trim() === "" ? -1 : anew.indexOf(words);
      if (at < 0) continue;
      anew.splice(at, 1);
      moved.add(id);
    }
  }
  const inTables = new Set<string>();
  const tables: TakenOut["tables"] = [];
  for (const [blockId, table] of before.tables) {
    if (!out(blockId)) continue;
    inTables.add(blockId);
    for (const row of table.rows) {
      for (const cell of row.cells) {
        for (const at of cell.at) {
          const id = before.paragraphs[at]?.blockId;
          if (id !== undefined) inTables.add(id);
        }
      }
    }
    tables.push({ name: names.get(blockId) ?? "", rows: rowsShown(table.rows) });
  }
  return {
    tables,
    names: before.paragraphs.flatMap((paragraph) =>
      out(paragraph.blockId) &&
      !named.has(paragraph.blockId) &&
      !inTables.has(paragraph.blockId) &&
      !moved.has(paragraph.blockId)
        ? [names.get(paragraph.blockId) ?? paragraph.name]
        : [],
    ),
  };
}

/**
 * The Note's paragraphs and headings by name, at any depth, as `textBlocks` lists them: a
 * table's cells, a list's items and an Answer's paragraphs too. An empty one has no name, nor
 * one a Proposal adds, which isn't in the Note yet. Its pictures and charts read in their place,
 * with no name: they are no paragraph to change, and an agent that wrote them sees them there
 * (#3413).
 */
export function namedNote(
  blocks: Y.XmlFragment,
  words: NamedWords,
  options: NamedOptions = {},
): NamedNote {
  const paragraphs: NamedParagraph[] = [];
  const byId = new Map<string, NamedParagraph>();
  const tableFor = new Map<string, Y.XmlElement>();
  const tops = new Map(blocks.toArray().map((block, index) => [block, index]));
  const places: number[] = [];
  const own = words.yours ? options.ownPending : undefined;
  const onceIn = own && own.size > 0 ? readerOnceIn(blocks, own, words) : null;
  const seen = new Set<string>();
  const numbering = new Map<Y.XmlElement, HeldIds>();
  const numberedIn = (element: Y.XmlElement) => {
    const table = namedTableOf(element);
    if (!table) return undefined;
    const ids = numbering.get(table) ?? tableHeldIds(table);
    numbering.set(table, ids);
    return ids;
  };
  let titled = false;
  const first = blocks.get(0);
  const opening = first instanceof Y.XmlElement && first.nodeName === NOTE_TAB_NODE;
  const top = blocks.get(opening ? 1 : 0);
  const titleId =
    top instanceof Y.XmlElement && top.nodeName === "heading"
      ? top.getAttribute(BLOCK_ID_ATTRIBUTE)
      : undefined;
  /** Each table met, with the place of its own name: none for one another's change adds. */
  const tableNames = new Map<Y.XmlElement, number | null>();
  const tableElements = new Map<string, Y.XmlElement>();
  /** Blocks this run replaced whole: their names go to what took their place. */
  const replaced = new Set<Y.XmlElement>();
  /** The first Block put in each one's place, to the Block id it takes the name of. */
  const takers = new Map<Y.XmlElement, string>();
  /** Whether the loop below names anything in `replacement`, as it names an added Block. */
  const takesAName = (replacement: Y.XmlElement) =>
    namedBlocksOf(replacement, replacement.parent === blocks).some(({ element, whole }) => {
      if (whole !== null) {
        const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
        return typeof id === "string" && id !== "";
      }
      for (let at: unknown = enclosingTable(element); at instanceof Y.XmlElement; at = at.parent) {
        if (at === replacement) return true;
      }
      const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
      return typeof id === "string" && id !== "" && escapeOpening(onceIn?.(id) ?? "").trim() !== "";
    });
  // Put in the place of a Block that takes no name, the Block keeps its name, taken out, so a
  // change by that name still lands in its place (#3970).
  const replacing = (element: Y.XmlElement, blockId: string) => {
    const replacement = onceIn === null ? null : replacementOf(element, own);
    if (!replacement || !takesAName(replacement)) return false;
    replaced.add(element);
    takers.set(replacement, blockId);
    return true;
  };
  const takesOf = (element: Y.XmlElement): { takes: string } | null => {
    for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
      const takes = takers.get(at);
      if (takes === undefined) continue;
      takers.delete(at);
      return { takes };
    }
    return null;
  };
  const nameTable = (table: Y.XmlElement) => {
    tableNames.set(table, null);
    const blockId = table.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof blockId !== "string" || blockId === "" || seen.has(blockId)) return;
    if (replacing(table, blockId)) return;
    const adding = addingRequest(table);
    const added = onceIn !== null && adding !== null && own?.has(adding) === true;
    if (adding !== null && !added) return;
    seen.add(blockId);
    const taken = takenOutBy(table, own);
    const others = [...pendingIn(table)].some((request) => !own?.has(request));
    tableNames.set(table, paragraphs.length);
    tableElements.set(blockId, table);
    paragraphs.push({
      name: paragraphName(paragraphs.length - (titled ? 1 : 0)),
      blockId,
      text: "",
      held: others ? "waiting" : null,
      users: null,
      table: true,
      content: table
        .toArray()
        .map((row) => (row instanceof Y.XmlElement ? row.length : 0))
        .join(","),
      ...(added ? { yours: "added" as const } : taken && { yours: "removed" as const }),
      ...takesOf(table),
    });
    places.push(topOf(table, tops));
  };
  for (const { element, whole, busy } of namedBlocks(blocks)) {
    const inTable = whole === null ? enclosingTable(element) : null;
    if (inTable && !tableNames.has(inTable)) nameTable(inTable);
    if (inTable && replaced.has(inTable)) continue;
    const blockId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof blockId !== "string" || blockId === "" || seen.has(blockId)) continue;
    seen.add(blockId);
    if (replacing(element, blockId)) continue;
    const adding = addingRequest(element);
    const added = onceIn !== null && adding !== null && own?.has(adding) === true;
    if (adding !== null && !added) continue;
    if (whole !== null) {
      const waits = !added && pendingIn(element).size > 0;
      const taken = waits && onceIn !== null && onlyOwn(element, own);
      const isVisual = element.nodeName === PICTURE_NODE || element.nodeName === CHART_NODE;
      paragraphs.push({
        name: paragraphName(paragraphs.length - (titled ? 1 : 0)),
        blockId,
        text: whole,
        held: busy ? "busy" : waits && !taken ? "waiting" : null,
        users: null,
        ...(isVisual ? { visual: true as const } : { whole: true as const }),
        content: wholeBlockContent(element),
        ...(added && { yours: "added" as const }),
        ...(taken && { yours: "removed" as const }),
        ...takesOf(element),
      });
      places.push(topOf(element, tops));
      continue;
    }
    let held: NamedParagraph["held"] = null;
    let yours: NamedParagraph["yours"] = added ? "added" : undefined;
    let emptied = false;
    let text = added ? (onceIn?.(blockId) ?? "") : "";
    if (!added) {
      const { from, to } = wholeOf(element, blockId);
      const read = readSelection(blocks, from, to, null, undefined, true);
      held = read.ok ? null : read.reason === "busy" ? "busy" : "waiting";
      // This run's own change in a paragraph of the Note reads as it will be, or as taken out.
      const changed =
        onceIn && held === "waiting" && onlyOwn(element, own) ? onceIn(blockId) : undefined;
      if (changed !== undefined) {
        held = null;
        // A table cell this run emptied stays in its table: it reads as taken out, under its name.
        emptied = changed !== null && changed.trim() === "";
        yours = changed === null || emptied ? "removed" : "changed";
      }
      text =
        changed ??
        (read.ok
          ? shownText(read.selection, words, numberedIn(element))
          : escapeNames(heldWords(element)));
    }
    text = escapeOpening(text);
    if (text.trim() === "" && !emptied) continue;
    const takes = takesOf(element);
    // A heading put in the title's place is the title.
    const title =
      options.title === true &&
      paragraphs.length === 0 &&
      element.nodeName === "heading" &&
      (blocks.get(opening ? 1 : 0) === element || (takes !== null && takes.takes === titleId));
    titled ||= title;
    const namedParagraph: NamedParagraph = {
      name: title ? "¶0" : paragraphName(paragraphs.length - (titled ? 1 : 0)),
      blockId,
      text,
      held,
      users: options.users && !title ? usersWordsIn(element) : null,
      ...(element.nodeName === "heading" && { heading: true as const }),
      ...(yours && { yours }),
      ...takes,
    };
    paragraphs.push(namedParagraph);
    byId.set(blockId, namedParagraph);
    const table = enclosingTable(element);
    if (table) tableFor.set(blockId, table);
    places.push(topOf(element, tops));
  }
  const status = (paragraph: NamedParagraph) => {
    if (paragraph.yours || paragraph.held === null) return null;
    return paragraph.held === "busy" ? words.busy : words.waiting;
  };
  // This run's own change is marked on its name, the same in every language: as words beside the
  // paragraph's, in the Note's own language, runs read the mark as words left in the Note (#3753).
  const named = (paragraph: NamedParagraph) =>
    paragraph.yours === "removed"
      ? `${paragraph.name}${words.yoursRemoved ?? words.yours ?? ""}`
      : paragraph.yours
        ? `${paragraph.name}${words.yours ?? ""}`
        : paragraph.name;
  // A paragraph this run takes out reads as taken out, never as words this request keeps.
  const line = (paragraph: NamedParagraph) =>
    [
      named(paragraph),
      status(paragraph),
      paragraph.users === null ? null : options.users?.[paragraph.users],
      paragraph.yours === "removed" ? null : paragraph.text,
    ]
      .filter((part) => part !== null && part !== undefined)
      .join(" ");
  const tabs = words.untitledTab
    ? tabLines(blocks, words.untitledTab, onceIn !== null ? own : undefined)
    : [];
  const version = targetHash(
    [
      ...paragraphs.map(
        (paragraph) =>
          `${paragraph.blockId}\u0000${paragraph.yours ?? paragraph.held ?? ""}\u0000${paragraph.users ?? ""}\u0000${paragraph.text}\u0000${paragraph.content ?? ""}`,
      ),
      ...tabs.map((tab) => `${NOTE_TAB_NODE}\u0000${tab.at}\u0000${tab.text}`),
      ...unnamedBlockFingerprints(blocks),
    ].join("\u0001"),
  );
  const labels = [words.waiting, words.busy, options.users?.wrote, options.users?.changed].filter(
    (label): label is string => typeof label === "string" && label !== "",
  );
  const emittedTables = new Set<Y.XmlElement>();
  const shown: { at: number; text: string }[] = [];
  const outlineItems: { at: number; blockId: string; kind: "heading" | "table"; line: string }[] =
    [];
  const placeOf = new Map(paragraphs.map((paragraph, index) => [paragraph, index]));
  const tables = new Map<string, ReadTable>();
  paragraphs.forEach((paragraph, index) => {
    const table = paragraph.table
      ? tableElements.get(paragraph.blockId)
      : tableFor.get(paragraph.blockId);
    if (!table) {
      const rendered = line(paragraph);
      const place = places[index] ?? 0;
      shown.push({ at: place, text: rendered });
      if (paragraph.heading && paragraph.yours !== "removed") {
        outlineItems.push({
          at: place,
          blockId: paragraph.blockId,
          kind: "heading",
          line: rendered,
        });
      }
      return;
    }
    if (emittedTables.has(table)) return;
    emittedTables.add(table);
    const rendered = namedTable(table, byId, line, own, placeOf);
    const shownCells = new Set(
      rendered.rows.flatMap((row) => row.cells.flatMap((cell) => cell.at)),
    );
    for (const [place, each] of paragraphs.entries()) {
      if (!each.table && tableFor.get(each.blockId) === table && !shownCells.has(place)) {
        each.gone = true;
      }
    }
    const at = tableNames.get(table) ?? null;
    const head = at === null ? undefined : paragraphs[at];
    if (head && at !== null) {
      tables.set(head.blockId, { at, rows: rendered.rows, merged: rendered.merged, labels });
    }
    const what = rendered.text === "" ? undefined : words.table?.(rowsShown(rendered.rows));
    const headLine = head ? [named(head), status(head), what].filter(Boolean).join(" ") : "";
    const text = [headLine, rendered.text].filter(Boolean).join("\n");
    const place = places[index] ?? 0;
    if (text !== "") shown.push({ at: place, text });
    if (head && headLine !== "" && head.yours !== "removed") {
      outlineItems.push({ at: place, blockId: head.blockId, kind: "table", line: headLine });
    }
  });
  shown.push(...tabs);
  const text = shown
    .sort((a, b) => a.at - b.at)
    .map((each) => each.text)
    .join("\n\n");
  const outline = outlineItems
    .sort((a, b) => a.at - b.at)
    .map(({ blockId, kind, line: itemLine }) => ({ blockId, kind, line: itemLine }));
  return { paragraphs, text, version, tables, outline };
}

export interface WrittenSummary {
  /** Paragraph names this call wrote (newly added or rewritten), in Note order. */
  readonly names: readonly string[];
  /** Block ids in `now` that this call added or rewrote (#4033). */
  readonly blockIds: ReadonlySet<string>;
  /** Headings and tables this call wrote, in the named read's form, at most `maxOutline`. */
  readonly outline: readonly string[];
  /** Total headings and tables written by this call, before `maxOutline` clipping (#4033). */
  readonly outlineTotal: number;
  /** Whether the written outline contains headings, tables, or both (#4033). */
  readonly outlineKinds: "headings" | "tables" | "both";
}

/**
 * The paragraph names and headings/tables a `propose_changes` call wrote, as they stand in `now`
 * (#4033): newly added Blocks plus rewritten targets (and their cells for a rewritten table).
 */
export function writtenByChange(
  beforeIds: ReadonlySet<string>,
  rewrittenIds: ReadonlySet<string>,
  now: NamedNote,
  maxOutline = 12,
): WrittenSummary {
  const rewrittenTables = new Set<string>();
  for (const [tableId, table] of now.tables) {
    if (!rewrittenIds.has(tableId)) continue;
    rewrittenTables.add(tableId);
    for (const row of table.rows) {
      for (const cell of row.cells) {
        for (const at of cell.at) {
          const id = now.paragraphs[at]?.blockId;
          if (id !== undefined) rewrittenTables.add(id);
        }
      }
    }
  }
  const writtenIds = new Set<string>();
  const names: string[] = [];
  for (const paragraph of now.paragraphs) {
    if (paragraph.yours === "removed" || paragraph.gone) continue;
    const wrote =
      !beforeIds.has(paragraph.blockId) ||
      rewrittenIds.has(paragraph.blockId) ||
      rewrittenTables.has(paragraph.blockId);
    if (!wrote) continue;
    writtenIds.add(paragraph.blockId);
    names.push(paragraph.name);
  }
  const outline: string[] = [];
  let outlineTotal = 0;
  let hasHeadings = false;
  let hasTables = false;
  for (const entry of now.outline) {
    if (!writtenIds.has(entry.blockId)) continue;
    outlineTotal += 1;
    if (entry.kind === "heading") hasHeadings = true;
    else hasTables = true;
    if (outline.length < maxOutline) outline.push(entry.line);
  }
  const outlineKinds =
    hasHeadings && hasTables ? "both" : hasTables ? "tables" : ("headings" as const);
  return { names, blockIds: writtenIds, outline, outlineTotal, outlineKinds };
}

/** What a paragraph must still hold for a change to it built on an older reading: see `settledOf`. */
export interface KeptParagraph {
  /** The User's own words in it: those without the AI text mark, as the Note stores it. */
  users: string;
  /** Per Citation in it, in order, whether the pairing reaches its Document: "1" or "0". */
  reach: string;
}

/** The Note as `settledOf` reads it. */
export interface Settled {
  version: string;
  /** By Block id, each paragraph and heading with words: its `KeptParagraph`. */
  kept: ReadonlyMap<string, KeptParagraph>;
}

type Run = { insert: unknown; attributes?: Record<string, unknown> };

/** Of a run's formatting, what the agent's reading shows (`withEmphasis`) and the changes of others waiting on it. */
function settledLook(attributes: Record<string, unknown> | undefined): string {
  if (!attributes) return "";
  const waits = hasMarkIn(PROPOSAL_INSERT_MARK, attributes)
    ? "+"
    : hasMarkIn(PROPOSAL_DELETE_MARK, attributes)
      ? "-"
      : "";
  const look = ["bold", "italic", "strike"].filter((name) => attributes[name] != null);
  return `${waits}${look.join(",")}`;
}

const proposalOf = (element: Y.XmlElement): string => {
  const proposal = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
  return proposal ? `${proposal.kind}:${proposal.id}` : "";
};

/**
 * The Note's words once the changes a pairing made in it that still wait are in: its paragraphs,
 * their words, emphasis and what they cite, its pictures and charts, and the changes of others that
 * wait. A window applying the pairing's changes, saving the Note again, a Check's marks or whose
 * words they are leave its version as it was; a change of the words, the User's or another's, gives
 * it a new one (#3917). With it, by paragraph, the User's own words and which of its Citations
 * `reaches` still finds, which a change to that paragraph must find as they were. Read from the
 * Blocks with no copy of the Note's history, which costs more than the reading itself: the
 * pairing's waiting changes are accepted in a copy of the Blocks alone.
 */
export function settledOf(
  blocks: Y.XmlFragment,
  pairingId: string,
  reaches: (attributes: Record<string, unknown>) => boolean,
): Settled {
  const doc = blocks.doc;
  const made = (request: string) => {
    const record = doc ? proposalRequestOf(doc, request) : null;
    return record?.source === "outside-agent" && record.pairingId === pairingId;
  };
  if (!pendingProposals(blocks).some((proposal) => made(proposal.request))) {
    return settledIn(blocks, reaches);
  }
  const copy = new Y.Doc();
  try {
    const settled = copy.getXmlFragment(MIND_CONTENT_FIELD);
    copy.transact(() => {
      settled.insert(
        0,
        blocks
          .toArray()
          .flatMap((block) =>
            block instanceof Y.XmlElement || block instanceof Y.XmlText ? [block.clone()] : [],
          ),
      );
      resolveProposals(settled, (proposal) => made(proposal.request), "accept");
    });
    return settledIn(settled, reaches);
  } finally {
    copy.destroy();
  }
}

function settledIn(
  blocks: Y.XmlFragment,
  reaches: (attributes: Record<string, unknown>) => boolean,
): Settled {
  const parts: string[] = [];
  const kept = new Map<string, KeptParagraph>();
  /** A paragraph or heading as `namedNote` names it: none without words. */
  const paragraph = (element: Y.XmlElement, path: string) => {
    const words: string[] = [];
    const users: string[] = [];
    const reach: string[] = [];
    let inline = 0;
    // Words of one look read as one run, however the text is cut into runs: a mark the look leaves
    // out, or the window writing the paragraph again, cuts or joins them (#4033).
    let same: { text: string; look: string } | null = null;
    const ended = () => {
      if (same) words.push(same.text, same.look);
      same = null;
    };
    const read = (node: Y.XmlElement) => {
      for (const child of node.toArray()) {
        if (child instanceof Y.XmlText) {
          for (const run of child.toDelta() as Run[]) {
            if (typeof run.insert !== "string" || run.insert === "") continue;
            const attributes = run.attributes ?? {};
            const look = settledLook(attributes);
            if (same?.look === look) same.text += run.insert;
            else {
              ended();
              same = { text: run.insert, look };
            }
            if (whoseRun(attributes) === "user") users.push(run.insert);
          }
          continue;
        }
        if (!(child instanceof Y.XmlElement)) continue;
        ended();
        inline += 1;
        if (child.nodeName === CITATION_NODE) {
          const attributes = child.getAttributes();
          const { passageId, quote } = citationAttributesOf(attributes);
          words.push(`[${passageId ?? ""}\u0000${quote ?? ""}]`);
          reach.push(reaches(attributes) ? "1" : "0");
          continue;
        }
        const latex = child.getAttribute("latex");
        words.push(`<${child.nodeName}${typeof latex === "string" ? latex : ""}>`);
        read(child);
        ended();
        words.push(`</${child.nodeName}>`);
      }
    };
    read(element);
    ended();
    if (inline === 0 && words.join("").trim() === "") return;
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    const level = element.getAttribute("level");
    parts.push(
      `${path}/${element.nodeName}${level ?? ""}:${proposalOf(element)}#${typeof id === "string" ? id : ""}`,
      ...words,
    );
    if (typeof id === "string") kept.set(id, { users: users.join(""), reach: reach.join("") });
  };
  // Only what `namedNote` reads of a Block: a container's attributes (an Answer's state, a
  // list's), a Block's checks and the ids a window may give a container leave it as it was.
  const visit = (node: Y.XmlFragment | Y.XmlElement, path: string, table = false) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (TEXT_BLOCKS.has(child.nodeName)) {
        paragraph(child, path);
      } else if (
        child.nodeName === PICTURE_NODE ||
        child.nodeName === CHART_NODE ||
        (!table && NON_PROSE_BLOCKS.has(child.nodeName))
      ) {
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        parts.push(
          `${path}/${child.nodeName}:${proposalOf(child)}#${typeof id === "string" ? id : ""}`,
          wholeBlockContent(child),
        );
      } else if (child.nodeName === QUESTION_BLOCK) {
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        parts.push(
          `${path}/${child.nodeName}:${proposalOf(child)}#${typeof id === "string" ? id : ""}`,
          codeTextOf(child),
        );
      } else if (UNNAMED_CONTENT_BLOCKS.has(child.nodeName)) {
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        parts.push(
          `${path}/${child.nodeName}:${proposalOf(child)}#${typeof id === "string" ? id : ""}`,
          wholeBlockContent(child),
        );
      } else if (child.nodeName === NOTE_TAB_NODE) {
        const title = child.getAttribute(NOTE_TAB_TITLE_ATTRIBUTE);
        parts.push(
          `${path}/${child.nodeName}:${proposalOf(child)}#${typeof title === "string" ? title : ""}`,
        );
      } else if (child.nodeName === "table" && !table) {
        // Named as `namedNote` names it, a table holds what its cells hold (#3958).
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        const named = typeof id === "string" && id !== "" && !kept.has(id) ? id : null;
        if (named) kept.set(named, { users: "", reach: "" });
        const from = kept.size;
        visit(child, `${path}/${child.nodeName}:${proposalOf(child)}`, true);
        if (!named) continue;
        const cells = [...kept.values()].slice(from);
        kept.set(named, {
          users: cells.map((cell) => cell.users).join("\u0000"),
          reach: cells.map((cell) => cell.reach).join(""),
        });
      } else {
        const place = `${path}/${child.nodeName}:${proposalOf(child)}`;
        // A row or cell with no words in it is read as one: added, it changes the version (#4033).
        if (table) parts.push(place);
        visit(child, place, table);
      }
    }
  };
  visit(blocks, "");
  return { version: targetHash(parts.join("\u0001")), kept };
}

/**
 * Where each tab of the Note starts, as an agent reads and writes it (#3414), by its place among
 * the top-level Blocks: none in a Note without tabs, nor for a tab another's change still waits
 * to add. This run's own held tab additions read in place, and its removals stay hidden.
 * The Blocks before the first tab Block are the first tab, with no title of its own.
 */
function tabLines(
  blocks: Y.XmlFragment,
  untitled: (number: number) => string,
  own?: ReadonlySet<string>,
): { at: number; text: string }[] {
  const starts = blocks.toArray().flatMap((block, at) => {
    if (!(block instanceof Y.XmlElement) || block.nodeName !== NOTE_TAB_NODE) return [];
    const adding = addingRequest(block);
    if (adding !== null && own?.has(adding) !== true) return [];
    if (takenOutBy(block, own)) return [];
    return [{ block, at }];
  });
  const leading = (starts[0]?.at ?? 0) > 0;
  return starts.map(({ block, at }, index) => {
    const title = block.getAttribute(NOTE_TAB_TITLE_ATTRIBUTE);
    const label = typeof title === "string" ? title.trim() : "";
    return { at, text: tabFence(label || untitled(index + (leading ? 2 : 1))) };
  });
}

/** The outermost enclosing table an element is in; null when it is in none. */
function enclosingTable(element: Y.XmlElement): Y.XmlElement | null {
  let found: Y.XmlElement | null = null;
  for (let at: unknown = element.parent; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName === "table") found = at;
  }
  return found;
}

const CELL_BREAK = /<br[ \t]*\/?>/gi;

/** Escapes pipe separators and line breaks for one Markdown pipe-table cell (#3918). */
const escapeTableCell = (text: string): string =>
  text.replace(/\r?\n/g, "<br>").replace(/\|/g, "\\|");

/**
 * Unescapes table-cell `<br>` breaks and `\|` pipe escapes left-to-right before `rewriteText`
 * (#3918): keeps `\\` pairs intact so downstream `emphasisOf`/`withoutEmphasisEscapes` turns
 * `\\|` into a single literal `\|` without gaining a backslash, while turning `\|` into `|` even
 * beside code spans or links where `emphasisOf` falls back to `withoutEmphasisEscapes`.
 */
function unescapeTableCell(text: string): string {
  const withBreaks = text.replace(CELL_BREAK, "\n");
  let out = "";
  for (let i = 0; i < withBreaks.length; i++) {
    if (withBreaks[i] === "\\" && i + 1 < withBreaks.length) {
      const next = withBreaks[i + 1];
      if (next === "\\") {
        out += "\\\\";
        i++;
        continue;
      }
      if (next === "|") {
        out += "|";
        i++;
        continue;
      }
    }
    out += withBreaks[i];
  }
  return out;
}

/**
 * A table rendered as Markdown pipe rows, each non-empty cell keeping its `¶N` paragraph name(s)
 * (#3918), and its rows and cells as the agent reads them (#3958).
 */
function namedTable(
  table: Y.XmlElement,
  byId: ReadonlyMap<string, NamedParagraph>,
  line: (paragraph: NamedParagraph) => string,
  own: ReadonlySet<string> | undefined,
  placeOf: ReadonlyMap<NamedParagraph, number>,
): { text: string; rows: ReadRow[]; merged: boolean } {
  const rowLines: string[] = [];
  const rows: ReadRow[] = [];
  let merged = false;
  let columns = 0;
  // A table, row or column this run takes out reads as gone, as the User sees it: its cells'
  // emptied names read as one left behind, and runs took it out again and again (#3958).
  if (takenOutBy(table, own)) return { text: "", rows, merged };
  for (const [rowIndex, row] of table.toArray().entries()) {
    if (!(row instanceof Y.XmlElement) || row.nodeName !== "tableRow") continue;
    const adding = addingRequest(row);
    if ((adding !== null && !own?.has(adding)) || takenOutBy(row, own)) continue;
    const cells: string[] = [];
    const read: ReadCell[] = [];
    for (const [cellIndex, cell] of row.toArray().entries()) {
      if (
        !(cell instanceof Y.XmlElement) ||
        (cell.nodeName !== "tableHeader" && cell.nodeName !== "tableCell") ||
        takenOutBy(cell, own)
      ) {
        continue;
      }
      merged ||= Number(cell.getAttribute("colspan") ?? 1) > 1;
      merged ||= Number(cell.getAttribute("rowspan") ?? 1) > 1;
      const lines: string[] = [];
      const at: number[] = [];
      const names: string[] = [];
      const parts: string[] = [];
      for (const { element } of textBlocksOf(cell)) {
        const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
        const paragraph = typeof id === "string" ? byId.get(id) : undefined;
        if (!paragraph) continue;
        lines.push(line(paragraph));
        at.push(placeOf.get(paragraph) ?? -1);
        names.push(paragraph.name);
        parts.push(escapeTableCell(paragraph.yours === "removed" ? "" : paragraph.text));
      }
      cells.push(escapeTableCell(lines.join(" ")));
      read.push({ index: cellIndex, shown: readWords(parts), at, names, parts });
    }
    if (cells.length === 0) continue;
    if (rowLines.length === 0) columns = cells.length;
    rowLines.push(`| ${cells.join(" | ")} |`);
    if (rowLines.length === 1) rowLines.push(`| ${Array(columns).fill("---").join(" | ")} |`);
    rows.push({ index: rowIndex, cells: read });
  }
  return { text: rowLines.join("\n"), rows, merged };
}

/** The top-level table an element is in; null when it is in none. */
function tableOf(element: Y.XmlElement): Y.XmlElement | null {
  let top: Y.XmlElement = element;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return top.nodeName === "table" ? top : null;
}

/** The place among the Note's top-level Blocks of the one an element is in. */
function topOf(element: Y.XmlElement, tops: ReadonlyMap<unknown, number>): number {
  let top: Y.XmlElement = element;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return tops.get(top) ?? 0;
}

const NON_PROSE_BLOCKS: ReadonlySet<string> = new Set(["codeBlock", "blockMath", "horizontalRule"]);
const UNNAMED_CONTENT_BLOCKS: ReadonlySet<string> = new Set([
  ANALYSIS_TABLE_NODE,
  COMPARISON_TABLE_NODE,
  IMAGE_NODE,
  PAGE_BREAK_NODE,
  TABLE_OF_CONTENTS_NODE,
  WORD_BLOCK_NODE,
]);

/**
 * Fingerprints Blocks that `namedBlocks` does not name (such as Questions), so inserting, editing,
 * or removing one always changes `namedNote.version`.
 */
function unnamedBlockFingerprints(blocks: Y.XmlFragment): string[] {
  const out: string[] = [];
  const visit = (node: Y.XmlFragment | Y.XmlElement, path: string) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === QUESTION_BLOCK) {
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        out.push(
          `${path}/${QUESTION_BLOCK}#${typeof id === "string" ? id : ""}\u0000${codeTextOf(child)}`,
        );
        continue;
      }
      if (UNNAMED_CONTENT_BLOCKS.has(child.nodeName)) {
        const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
        out.push(
          `${path}/${child.nodeName}#${typeof id === "string" ? id : ""}\u0000${wholeBlockContent(child)}`,
        );
        continue;
      }
      if (
        !TEXT_BLOCKS.has(child.nodeName) &&
        child.nodeName !== PICTURE_NODE &&
        child.nodeName !== CHART_NODE &&
        !NON_PROSE_BLOCKS.has(child.nodeName) &&
        child.nodeName !== NOTE_TAB_NODE
      ) {
        visit(child, `${path}/${child.nodeName}`);
      }
    }
  };
  visit(blocks, "");
  return out;
}
const EMPTY_WRAPPERS: ReadonlySet<string> = new Set([
  "listItem",
  "taskItem",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
]);

function codeTextOf(block: Y.XmlElement): string {
  let text = "";
  for (const child of block.toArray()) {
    if (!(child instanceof Y.XmlText)) continue;
    for (const run of child.toDelta() as Run[]) {
      if (typeof run.insert === "string") text += run.insert;
    }
  }
  return text;
}

/**
 * The named Blocks inside `block`, in order: paragraphs and headings at any depth, pictures and
 * charts at the top level (`topLevel`), and code blocks, display formulas, and horizontal rules
 * outside Questions and tables (#3429, #4033).
 */
function namedBlocksOf(
  block: unknown,
  topLevel: boolean,
): { element: Y.XmlElement; whole: string | null; busy: boolean }[] {
  const found: { element: Y.XmlElement; whole: string | null; busy: boolean }[] = [];
  const visit = (child: unknown, isTop: boolean, inTable: boolean, busy: boolean) => {
    if (!(child instanceof Y.XmlElement) || child.nodeName === "question") return;
    if (TEXT_BLOCKS.has(child.nodeName)) {
      found.push({ element: child, whole: null, busy });
      return;
    }
    if (!inTable) {
      const whole = wholeBlockLine(child, isTop);
      if (whole !== null) {
        found.push({ element: child, whole, busy });
        return;
      }
    }
    const nextBusy =
      busy || (child.nodeName === "answer" && child.getAttribute("status") === "streaming");
    const nextTable = inTable || child.nodeName === "table";
    for (const each of child.toArray()) visit(each, false, nextTable, nextBusy);
  };
  visit(block, topLevel, false, false);
  return found;
}

/**
 * What the Note is named by, in order: paragraphs and headings at any depth, pictures and charts
 * (#3429), and code blocks, display formulas, and horizontal rules (#4033).
 */
function namedBlocks(
  blocks: Y.XmlFragment,
): { element: Y.XmlElement; whole: string | null; busy: boolean }[] {
  return blocks.toArray().flatMap((top) => namedBlocksOf(top, true));
}

/**
 * A non-prose Block's own content, hashed: everything it holds (attributes plus code text for a
 * code block) but its id, the change waiting in it and its check's mark, which the version of a
 * paragraph's words leaves out too.
 */
function wholeBlockContent(block: Y.XmlElement): string {
  const held = Object.entries(block.getAttributes())
    .filter(
      ([key]) =>
        key !== BLOCK_ID_ATTRIBUTE && key !== PROPOSAL_ATTRIBUTE && key !== CLAIM_CHECK_MARK,
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (block.nodeName === "codeBlock") {
    return targetHash(JSON.stringify([held, codeTextOf(block)]));
  }
  return targetHash(JSON.stringify(held));
}

/**
 * A picture, chart, code block, display formula, or horizontal rule as an agent reads it by name:
 * null for any other Block.
 */
function wholeBlockLine(block: Y.XmlElement, topLevel: boolean): string | null {
  if (topLevel && block.nodeName === PICTURE_NODE) {
    const src = block.getAttribute("src");
    const alt = block.getAttribute("alt");
    const at =
      typeof src === "string" && src !== "" && !src.startsWith("data:") ? src : PICTURE_IN_NOTE;
    return `![${escapeNames(typeof alt === "string" ? alt : "")}](${at})`;
  }
  if (topLevel && block.nodeName === CHART_NODE) {
    const { kind, title } = readChart(block.getAttributes());
    return ["```chart", JSON.stringify({ kind, title: escapeNames(title) }), "```"].join("\n");
  }
  if (block.nodeName === "codeBlock") {
    const rawLang = block.getAttribute("language");
    const language = typeof rawLang === "string" ? rawLang : "";
    return codeFence(language, escapeNames(codeTextOf(block)));
  }
  if (block.nodeName === "blockMath") {
    const rawLatex = block.getAttribute("latex");
    const latex = typeof rawLatex === "string" ? rawLatex : "";
    return ["$$", escapeNames(latex), "$$"].join("\n");
  }
  if (block.nodeName === "horizontalRule") {
    return "---";
  }
  return null;
}

/** One of the agent's changes, by the index of the named paragraph it is for. */
export type NamedChange =
  | { kind: "rewrite"; at: number; text: string }
  | { kind: "remove"; at: number }
  | { kind: "add"; after: number | null; text: string };

/** A token's Citation, checked again against its Document as it is now. */
export interface CitedToken {
  /** As it was minted: what tells a Citation the paragraph already has. */
  minted: { documentId: string; quote: string; pageFrom: number | null };
  /** As checked now: what a new Citation of it holds. */
  attributes: Attributes;
  /** It may be cited anew; otherwise it only keeps a Citation the paragraph has (own workings). */
  citable: boolean;
}

/**
 * What `proposeNamed` writes with. It writes twice, on a copy and then into the Note, so each
 * callback must give the same answer for the same question both times.
 */
export interface ProposeOptions {
  request: string;
  made: OutsideAgentRequest;
  /** A token's Citation; null for a token that isn't this agent's, or of its Folders. */
  cited(token: string): CitedToken | null;
  /** What a token it can't cite with reads as. */
  notFound: string;
  /** Given, the pictures and charts in the paragraphs it adds are put in place (#3413). */
  visuals?: NoteVisuals;
  newId(): string;
  /** Given, a Checkpoint of the Note just before the changes reach it: they apply at once (#3371). */
  checkpoint?(): void;
  /** True when the change will apply at once even though its Checkpoint is saved on the editor thread (#3839). */
  allowEmptyTab?: boolean;
  /**
   * The requests of this run whose changes apply once it ends (`NamedOptions.ownPending`): a
   * change to what they added or changed replaces theirs there, so the Note takes its last word.
   */
  own?: ReadonlySet<string>;
  /**
   * What `openOwn` opened of the Blocks this run's changes add, with their Proposals. In a table
   * this call takes over (`TableRows.takeover`), they and `besides`, the User's cells in the place
   * of a column the run put in, go if this call takes them out, as they were never in the Note,
   * and are this call's change if it keeps them.
   */
  opened?: ReadonlyMap<Y.XmlElement, ProposalAttribute>;
  besides?: ReadonlySet<Y.XmlElement>;
}

/** A change that can't be written as it is, in the interface language's words: nothing was written. */
export class ChangeRefused extends Error {
  constructor(
    readonly key:
      | "agents.propose.formula"
      | "agents.propose.lost"
      | "agents.propose.visualAdded"
      | "agents.propose.emptyTab"
      | "agents.propose.visualKept"
      | "agents.propose.tableTwice"
      | "agents.propose.tableAndText"
      | "agents.propose.tableWords"
      | "agents.propose.tableWordsWithTable"
      | "agents.propose.tableMerged"
      | "agents.propose.tableWidth"
      | "agents.propose.tableHandle"
      | "agents.propose.tableFigureHandle"
      | "agents.propose.tableParagraphs"
      | "agents.propose.tableLarge"
      | "agents.propose.tableHeading"
      | "agents.propose.tableRowTwice"
      | "agents.propose.tableGone"
      | "agents.propose.figureHandle"
      | "agents.propose.figureWords"
      | "agents.propose.figureShown"
      | "agents.propose.tableAlign"
      | (typeof REFUSAL_WORDS)[keyof typeof REFUSAL_WORDS]["agent"],
    readonly paragraph: string,
    /** The picture or chart a replacement couldn't put in, which kept the old one (#3429). */
    readonly left: VisualRefused | null = null,
    /** What else the words name: a handle, or how many cells a row has and should have. */
    readonly values: Readonly<Record<string, string | number>> = {},
  ) {
    super(`${paragraph}: ${key}`);
    this.name = "ChangeRefused";
  }
}

/** A paragraph that can't be changed now (`NamedParagraph.held`): nothing was written. */
export class HeldParagraph extends Error {
  constructor(
    readonly paragraph: NamedParagraph,
    readonly held: "waiting" | "busy",
  ) {
    super(`${paragraph.name} can't be changed now.`);
    this.name = "HeldParagraph";
  }
}

/** The agent's text without a name it may have written at its start, as the Note reads one (`readName`). */
function withoutName(written: string): string {
  const { name, rest } = readName(written.trimStart());
  return name && !("unclear" in name) ? rest : written;
}

/** The same Citation: the same quote of the same Document, at the same place. */
const sameCitation = (had: Attributes, minted: CitedToken["minted"]) =>
  had.documentId === minted.documentId &&
  had.quote === minted.quote &&
  (had.pageFrom ?? null) === minted.pageFrom;

/** Where a Citation's attributes put it: its Document, version, pages and words. */
const placeOfAttributes = (attributes: Attributes | undefined): CitedPlace => {
  const { documentId, contentHash, pageFrom, pageTo, quote } = citationAttributesOf(
    attributes ?? {},
  );
  return {
    documentId: documentId ?? null,
    contentHash: contentHash ?? null,
    pageFrom: pageFrom ?? null,
    pageTo: pageTo ?? null,
    quote: quote ?? null,
  };
};

/** A marker of a rewrite's words: "[2]" a Citation, "[^1]" a footnote, "[=1]" a figure. */
const REWRITE_MARKER = /(\[\^\d+\]|\[\d+\]|\[=\d+\])/;
const COUNTED_CITATION = /^\[(\d+)\]$/;

/**
 * A rewrite's words with each Citation the agent's tokens made new that it wrote after a
 * sentence's stop put before it, and taken out where it repeats one its sentence holds (and out of
 * `fresh`, which says what the rewrite adds): a Citation the paragraph already has stays where it
 * is. Lines that hold code, a formula or a table cell are left as they are: a "[2]" there may be words.
 */
function freshBeforeTheStop(
  text: string,
  fresh: Map<number, Attributes>,
  had: readonly Attributes[],
): string {
  const attributesOf = (node: NodeJSON): Attributes | undefined => {
    const n = Number(COUNTED_CITATION.exec(String(node.attrs?.raw))?.[1]);
    return fresh.get(n) ?? had[n - 1];
  };
  return text
    .split("\n")
    .map((line) => {
      if (/[$`|]/.test(line) || !REWRITE_MARKER.test(line)) return line;
      const content = line.split(REWRITE_MARKER).flatMap((part): NodeJSON[] => {
        if (part === "") return [];
        return REWRITE_MARKER.test(part)
          ? [{ type: COUNTED_CITATION.test(part) ? CITATION_NODE : "marker", attrs: { raw: part } }]
          : [{ type: "text", text: part }];
      });
      const placed = citationsBeforeTheStop(content, {
        moves: (node) => fresh.has(Number(COUNTED_CITATION.exec(String(node.attrs?.raw))?.[1])),
        repeats: (moved, held) =>
          held.type === CITATION_NODE &&
          overlapsCitation(
            placeOfAttributes(attributesOf(held)),
            placeOfAttributes(attributesOf(moved)),
          ),
      });
      for (const node of placed.dropped) {
        fresh.delete(Number(COUNTED_CITATION.exec(String(node.attrs?.raw))?.[1]));
      }
      return placed.content
        .map((node) => (node.type === "text" ? node.text : node.attrs?.raw))
        .join("");
    })
    .join("\n");
}

/**
 * The agent's new text for one paragraph, for Edit with AI's reading of a reply: a Citation or
 * footnote the paragraph has is its own marker again, once, so it stays as it is; a token it may
 * cite is a marker past the paragraph's, with its checked attributes in `fresh`; anything else
 * is words. Read here first: a marker no token placed falls back to every "[" made inert, and
 * one placed that the reading would lose (between two dollar signs, as a formula) refuses it.
 */
function rewriteText(
  written: string,
  selection: Selection,
  name: string,
  options: ProposeOptions,
): { text: string; fresh: Map<number, Attributes>; kept: string[] } {
  const attempt = (guard: (text: string) => string) => {
    const fresh = new Map<number, Attributes>();
    const placed: string[] = [];
    const used = new Set<string>();
    let next = selection.citations.length;
    const once = (marker: string): string | null => {
      if (used.has(marker)) return null;
      used.add(marker);
      placed.push(marker);
      return marker;
    };
    const marker = (token: string): string => {
      const cited = options.cited(token);
      const own = cited
        ? selection.citations.findIndex((each) => sameCitation(each, cited.minted))
        : -1;
      const kept = own >= 0 ? once(`[${own + 1}]`) : null;
      if (kept) return kept;
      if (!cited?.citable) return inertBrackets(options.notFound);
      next += 1;
      fresh.set(next, cited.attributes);
      placed.push(`[${next}]`);
      return `[${next}]`;
    };
    const words = (part: string, words: (piece: string) => string) => {
      let out = "";
      let at = 0;
      const plain = (piece: string) => words(keepRemovedTag(unescapeHandles(unescapeNames(piece))));
      for (const match of part.matchAll(HANDLE)) {
        out += plain(part.slice(at, match.index));
        const n = Number(match[2]);
        const own =
          match[1] === "note"
            ? selection.footnotes[n - 1] && once(`[^${n}]`)
            : match[1] === "figure"
              ? (selection.figures[n - 1] && once(`[=${n}]`)) || refuseFigure(name, match[0])
              : selection.citations[n - 1] && once(`[${n}]`);
        out += own || inertBrackets(match[0]);
        at = match.index + match[0].length;
      }
      return out + plain(part.slice(at));
    };
    // A table's cells name their sources in brackets ("[Tides, p. 3]"): there, every "[" is words.
    const text = withoutName(written)
      .split("\n")
      .map((line) =>
        withTokens(line, (part) => words(part, hasTablePipe(line) ? inertBrackets : guard), marker),
      )
      .join("\n");
    return { text, fresh, placed, kept: [...used] };
  };
  const sentHandles = [...written.matchAll(HANDLE)].map((match) =>
    handleKey(match[1] ?? "", Number(match[2])),
  );
  refuseFigureShown(name, selection.figures, written);
  refuseFigureAsWords(name, figuresLeft(selection.figures, sentHandles), selection.text, written);
  const formulas = new Set(
    selection.segments.flatMap((segment) =>
      segment.tokens.flatMap((token) =>
        token.node?.name === "inlineMath" && typeof token.node.attributes.latex === "string"
          ? [token.node.attributes.latex]
          : [],
      ),
    ),
  );
  let rewrite = attempt(inertBeforeNumbers);
  if (!sameMarkers(markersRead(rewrite.text, formulas), rewrite.placed)) {
    rewrite = attempt(inertBrackets);
  }
  const read = markersRead(rewrite.text, formulas);
  if (!rewrite.placed.every((marker) => read.includes(marker))) {
    throw new ChangeRefused("agents.propose.formula", name);
  }
  return {
    text: freshBeforeTheStop(rewrite.text, rewrite.fresh, selection.citations),
    fresh: rewrite.fresh,
    kept: rewrite.kept,
  };
}

/** `text` with each token as `marker` gives it and the words between as `words` gives them. */
function withTokens(
  text: string,
  words: (part: string) => string,
  marker: (token: string) => string,
): string {
  let out = "";
  let at = 0;
  for (const match of text.matchAll(CITATION_TOKEN)) {
    out += words(text.slice(at, match.index)) + marker(match[1] ?? "");
    at = match.index + match[0].length;
  }
  return out + words(text.slice(at));
}

/**
 * New paragraphs as Blocks: Markdown, parsed with each token held apart, then each token this
 * agent may cite a Citation, and their words AI text with every "[" outside code inert. The
 * parse makes no Citation, footnote or figure of its own; a token's place it left in code is
 * only words. With `visuals`, its pictures are held apart too, and they and its charts are put
 * in place once it is parsed (#3413).
 */
export function newBlocks(
  written: string,
  name: string,
  options: Pick<ProposeOptions, "cited" | "notFound" | "visuals">,
  before: NodeJSON | null = null,
  keeps?: Keeps,
): { nodes: NodeJSON[]; cited: Attributes[]; refused: VisualRefused[]; kept: Kept } {
  const handles: {
    citation?: Attributes;
    footnote?: Y.XmlElement;
    figure?: Y.XmlElement;
    back: boolean;
  }[] = [];
  const keep = (handle: string): string | null => {
    const read = /^\[(note|kept|figure):(\d+)(?: [^\]\n]*)?\]$/.exec(handle);
    if (!keeps || !read) return null;
    const key = handleKey(read[1] ?? "", Number(read[2]));
    if (keeps.named.has(key)) return null;
    const n = Number(read[2]) - 1;
    const own =
      read[1] === "note"
        ? { footnote: keeps.selection.footnotes[n] }
        : read[1] === "figure"
          ? { figure: keeps.selection.figures[n] }
          : { citation: keeps.selection.citations[n] };
    if (!(own.footnote ?? own.citation ?? own.figure)) return null;
    keeps.named.add(key);
    handles.push({ ...own, back: false });
    return heldKept(handles.length - 1);
  };
  // A figure's handle that keeps none would be its figure as words, which no one calculated.
  const unkept = (handle: string) =>
    keeps?.strict
      ? refuseHandle(name, handle)
      : handle.startsWith("[figure:")
        ? refuseFigure(name, handle)
        : handle;
  const holdHandles = (part: string): string =>
    part.replace(HANDLE, (handle) => keep(handle) ?? unkept(handle));
  const tokens: { token: string; attributes: Attributes | null; held: number; back: number }[] = [];
  const held = new Map<string, number>();
  const hold = (token: string): string => {
    // A token of a Citation the paragraph holds keeps that one, as a rewrite's does.
    const checked = keeps ? options.cited(token) : null;
    const own = checked
      ? (keeps?.selection.citations.findIndex((each) => sameCitation(each, checked.minted)) ?? -1)
      : -1;
    const kept = own >= 0 ? keep(`[kept:${own + 1}]`) : null;
    if (kept) return kept;
    const index = held.get(token) ?? tokens.length;
    if (index === tokens.length) {
      const checked = options.cited(token);
      tokens.push({
        token,
        attributes: checked?.citable ? checked.attributes : null,
        held: 0,
        back: 0,
      });
      held.set(token, index);
    }
    const each = tokens[index];
    if (each) each.held += 1;
    return heldToken(index);
  };
  const cameBack = (index: string | undefined) => {
    const each = tokens[Number(index)];
    if (each) each.back += 1;
  };
  const markdown = withTokens(
    openTabs(unescapeOpening(withoutName(written))),
    (part) =>
      holdHandles(
        unescapeNames(part)
          .replace(HOLDING, "")
          .replace(HOLDING_PICTURES, "")
          .replace(HOLDING_KEPT, ""),
      ),
    hold,
  );
  const asWritten = (text: string) =>
    text.replace(HELD_TOKEN, (_, n: string) => `[cite:${tokens[Number(n)]?.token ?? ""}]`);
  const withPictures = options.visuals ? holdPictures(markdown) : { text: markdown, pictures: [] };
  // A token in a picture's alt text or source is words there.
  const pictures = withPictures.pictures.map((picture) => {
    for (const match of picture.raw.matchAll(HELD_TOKEN)) cameBack(match[1]);
    return {
      alt: asWritten(picture.alt),
      source: asWritten(picture.source),
      raw: asWritten(picture.raw),
    };
  });
  const cited: Attributes[] = [];
  const madeFrom = new WeakMap<NodeJSON, Attributes>();
  const parsed = replaceMarkers(
    markdownToBlocks(withPictures.text),
    HELD_TOKEN,
    (match, before) => {
      cameBack(match[1]);
      const attributes = tokens[Number(match[1])]?.attributes;
      if (!attributes) return { before, put: options.notFound };
      cited.push(attributes);
      const node: NodeJSON = { type: CITATION_NODE, attrs: withoutNulls(attributes) };
      madeFrom.set(node, attributes);
      return { before, put: node };
    },
  );
  // Code is the agent's code: a "[0]" in it is code, never read as a marker.
  const own = (node: NodeJSON, code = false): NodeJSON[] => {
    if (node.type === "text") {
      const inCode = code || (node.marks?.some((mark) => mark.type === "code") ?? false);
      for (const match of (node.text ?? "").matchAll(HELD_TOKEN)) cameBack(match[1]);
      const text = asWritten(node.text ?? "");
      return [{ ...node, text: inCode ? text : inertBrackets(text) }];
    }
    const inCode = code || node.type === "codeBlock";
    return [
      node.content ? { ...node, content: node.content.flatMap((each) => own(each, inCode)) } : node,
    ];
  };
  // Every Citation here is new: one the agent put after a stop goes before it, and a repeat goes.
  const beforeTheStop = (node: NodeJSON): NodeJSON => {
    if (!node.content || node.type === "codeBlock") return node;
    const placed = citationsBeforeTheStop(node.content, {
      repeats: (moved, held) =>
        held.type === CITATION_NODE &&
        overlapsCitation(placeOfAttributes(held.attrs), placeOfAttributes(moved.attrs)),
    });
    for (const each of placed.dropped) {
      const attributes = madeFrom.get(each);
      const at = attributes ? cited.indexOf(attributes) : -1;
      if (at >= 0) cited.splice(at, 1);
    }
    return { ...node, content: placed.content.map(beforeTheStop) };
  };
  const writtenNodes = asGenerated(parsed.flatMap((each) => own(each)))
    .filter((block) => !(block.type === "paragraph" && (block.content?.length ?? 0) === 0))
    .map(beforeTheStop);
  // What the paragraph keeps by handle goes back as it was, after the new words are marked AI's.
  const parsedNodes = replaceMarkers(writtenNodes, HELD_KEPT, (match, before) => {
    const each = handles[Number(match[1])];
    if (!each) return { before, put: null };
    each.back = true;
    // A footnote its own paragraph's rewrite takes out carries that removal; a copy kept elsewhere
    // doesn't.
    const node = each.footnote ?? each.figure;
    const put: NodeJSON = node
      ? withoutProposal(nodeOf(node))
      : { type: CITATION_NODE, attrs: withoutNulls(each.citation ?? {}) };
    return { before, put: keeps?.copies ? withIdsOf(put, keeps.copies) : put };
  });
  const { nodes, refused } = options.visuals
    ? placeVisuals(parsedNodes, pictures, options.visuals, before)
    : { nodes: parsedNodes, refused: [] };
  // A token the parse took into a formula or a link's address is neither a Citation nor words:
  // it never came back, or its held place is still there.
  const kept = JSON.stringify(nodes);
  const lost =
    tokens.some((each) => each.back !== each.held) ||
    kept.search(HOLDING) >= 0 ||
    kept.search(HOLDING_PICTURES) >= 0 ||
    handles.some((each) => !each.back) ||
    kept.search(HOLDING_KEPT) >= 0;
  if (lost) throw new ChangeRefused("agents.propose.lost", name);
  return {
    nodes: placeTabs(nodes),
    cited,
    refused,
    kept: {
      citations: handles.flatMap((each) => (each.citation ? [each.citation] : [])),
      footnotes: handles.flatMap((each) => (each.footnote ? [each.footnote] : [])),
      figures: handles.flatMap((each) => (each.figure ? [each.figure] : [])),
    },
  };
}

/** A Block as it reads once `request`'s changes in it are accepted. */
function acceptedNode(element: Y.XmlElement, request: string): NodeJSON {
  const scratch = new Y.Doc().getXmlFragment(MIND_CONTENT_FIELD);
  scratch.insert(0, [element.clone()]);
  resolveProposals(scratch, (ref) => ref.request === request, "accept");
  const [copy] = scratch.toArray();
  return nodeOf(copy instanceof Y.XmlElement ? copy : element);
}

/** A whole new Block, or list item, as a Proposal of `request` that adds it. */
function proposedElement(node: NodeJSON, options: ProposeOptions): Y.XmlElement {
  const proposal = blockProposal({ id: options.newId(), request: options.request }, "insert", "");
  return createElement({ ...node, attrs: { ...node.attrs, [PROPOSAL_ATTRIBUTE]: proposal } });
}

/**
 * Puts new Blocks after a paragraph: items of a list of its own kind go into its list, right
 * after its item; anything else goes after the top-level Block it is in.
 */
function addAfter(
  blocks: Y.XmlFragment,
  paragraph: Y.XmlElement,
  nodes: readonly NodeJSON[],
  options: ProposeOptions,
): void {
  const item = paragraph.parent instanceof Y.XmlElement ? paragraph.parent : null;
  const list =
    item?.nodeName === "listItem" && item.parent instanceof Y.XmlElement ? item.parent : null;
  if (item && list && nodes.every((node) => node.type === list.nodeName)) {
    const items = nodes.flatMap((node) =>
      (node.content ?? []).map((each) => proposedElement(each, options)),
    );
    list.insert(pastAdded(list.toArray(), list.toArray().indexOf(item)), items);
    return;
  }
  blocks.insert(wordsAfter(blocks, paragraph), proposedBlocks(nodes, options));
}

/**
 * Where `addAfter` puts what is no item of the paragraph's list: after its top-level Block. `own`:
 * the requests whose added Blocks are written in as the Note's own text by then.
 */
function wordsAfter(
  blocks: Y.XmlFragment,
  paragraph: Y.XmlElement,
  own?: ReadonlySet<string>,
): number {
  let top: Y.XmlElement = paragraph;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return pastAdded(blocks.toArray(), blocks.toArray().indexOf(top), own);
}

/**
 * Where what is added after the Block at `at` goes: after the Blocks already waiting to be added
 * right after it, so a second addition after one paragraph comes after the first (#3747).
 */
function pastAdded(siblings: readonly unknown[], at: number, own?: ReadonlySet<string>): number {
  let next = at + 1;
  while (true) {
    const sibling = siblings[next];
    if (!(sibling instanceof Y.XmlElement)) return next;
    const proposal = readProposalAttribute(sibling.getAttribute(PROPOSAL_ATTRIBUTE));
    if (proposal?.kind !== "insert" || own?.has(proposal.request)) return next;
    next += 1;
  }
}

/**
 * New top-level Blocks, each a Proposal of `request` that adds it. A tab's start, which the User
 * never sees in the text, is one Proposal with the Block after it (#3414).
 */
function proposedBlocks(nodes: readonly NodeJSON[], options: ProposeOptions): Y.XmlElement[] {
  const holds = (index: number) =>
    nodes[index]?.type === NOTE_TAB_NODE &&
    nodes[index + 1] !== undefined &&
    nodes[index + 1]?.type !== NOTE_TAB_NODE;
  const proposals = nodes.map((_, index) =>
    holds(index)
      ? null
      : blockProposal({ id: options.newId(), request: options.request }, "insert", ""),
  );
  return nodes.map((node, index) => {
    const proposal = proposals[index] ?? proposals[index + 1];
    return createElement({ ...node, attrs: { ...node.attrs, [PROPOSAL_ATTRIBUTE]: proposal } });
  });
}

/** One uncited sentence in a proposal, with its Block's id so callers can name its paragraph (#3941). */
export interface UncitedSentence {
  blockId: string;
  sentence: string;
}

/**
 * The sentences a request's changes leave with no Citation, as the bar of each of them counts
 * them (`uncitedSpans`): each paragraph they are in, read with them accepted and no other.
 */
function uncitedOf(blocks: Y.XmlFragment, request: string): UncitedSentence[] {
  const found: UncitedSentence[] = [];
  for (const { element } of textBlocks(blocks)) {
    let wholly = false;
    let skipped = false;
    let kind: ChangedParagraph["kind"] = element.nodeName === "heading" ? "heading" : "paragraph";
    for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
      if (at.nodeName === "tableCell" || at.nodeName === "tableHeader") kind = "cell";
      const whole = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
      if (!whole) continue;
      if (whole.kind === "insert" && whole.request === request) wholly = true;
      else if (whole.kind === "insert" || whole.request === request) skipped = true;
    }
    if (skipped) continue;
    let text = "";
    const mine = new Set<number>();
    const cited = new Set<number>();
    for (const { node } of layout(element)) {
      if (node instanceof Y.XmlText) {
        for (const run of node.toDelta() as { insert: unknown; attributes?: Attributes }[]) {
          if (typeof run.insert !== "string") continue;
          const adds = readProposalRef(markValueOf(PROPOSAL_INSERT_MARK, run.attributes));
          const removes = readProposalRef(markValueOf(PROPOSAL_DELETE_MARK, run.attributes));
          if ((adds && adds.request !== request) || removes?.request === request) continue;
          for (const character of run.insert.split("")) {
            if (wholly || adds) mine.add(text.length);
            text += character;
          }
        }
        continue;
      }
      const own = readProposalAttribute(node.getAttribute(PROPOSAL_ATTRIBUTE));
      if (own && (own.kind === "insert" ? own.request !== request : own.request === request)) {
        continue;
      }
      if (wholly || own?.kind === "insert") mine.add(text.length);
      if (node.nodeName === CITATION_NODE) cited.add(text.length);
      text += INLINE_NODE;
    }
    const rawId = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    const blockId = typeof rawId === "string" ? rawId : "";
    const paragraph: ChangedParagraph = { text, mine, cited, kind };
    found.push(
      ...uncitedSpans(paragraph).map((span) => ({
        blockId,
        sentence: sentenceWords(paragraph, span),
      })),
    );
  }
  return found;
}

/**
 * Writes the agent's changes into the Note as Proposals of `options.request`, waiting for the
 * User, and records who made them. `note` must be the Note as named in this same Yjs
 * transaction. Nothing is written unless every change can be: a paragraph held is refused
 * (`HeldParagraph`), and a change that can't be written as it is (`ChangeRefused`), with the
 * reason the one check gives for any writer (../proposals/apply). Returns how many changes wait,
 * the sentences they leave uncited, and the pictures and charts left out.
 */
export function proposeNamed(
  blocks: Y.XmlFragment,
  note: NamedNote,
  changes: readonly NamedChange[],
  options: ProposeOptions,
): Written {
  const doc = blocks.doc;
  if (!doc || doc.getXmlFragment(MIND_CONTENT_FIELD) !== blocks) {
    throw new Error("The Note's Blocks aren't in its document.");
  }
  // This one Note, already in the caller's transaction: any id names it.
  const notes: Pick<MindContent, "read" | "edit"> = {
    read: (_mindId, look) => look(blocks),
    edit: (_mindId, change) => doc.transact(() => change(blocks)),
  };
  const { createdAt, ...made } = options.made;
  const change = createChanges({ notes, now: () => new Date(createdAt) }).start({
    mindId: doc.guid,
    request: options.request,
    made,
    ...(options.checkpoint && { checkpoint: options.checkpoint }),
  });
  const outcome = change.write((copy) => writeNamed(copy, note, changes, options));
  switch (outcome.kind) {
    case "written":
      return outcome.value;
    case "unchanged":
      return { waiting: 0, uncited: [], refused: [] };
    case "changed":
      throw new Error(
        `An outside agent's request ${options.request} would change the User's text.`,
      );
    default:
      throw new ChangeRefused(REFUSAL_WORDS[outcome.kind].agent, outcome.at ?? "");
  }
}

/** Whether Markdown holds a Block other than paragraphs and tables, which a rewrite writes as words. */
function holdsOtherBlocks(written: string): boolean {
  return markdownToBlocks(withoutName(written)).some(
    (block) => block.type !== "paragraph" && block.type !== "table",
  );
}

/**
 * The Blocks of a Note that holds only empty lines, as a new Note does; null when it holds anything
 * else, or a change waits in it.
 */
function emptyLines(blocks: Y.XmlFragment): Y.XmlElement[] | null {
  const all = blocks.toArray();
  const lines = all.filter(
    (block): block is Y.XmlElement =>
      block instanceof Y.XmlElement &&
      isEmptyLine(block) &&
      !block.getAttribute(PROPOSAL_ATTRIBUTE),
  );
  return lines.length > 0 && lines.length === all.length ? lines : null;
}

/**
 * What is added to a Note of empty lines takes their place, as text written into an empty document
 * does, so it starts at the Note's first line (#3759): each line is taken out with the first Block
 * added, one change for the User to decide, so Undo or Reject leaves the Note as it was.
 */
function replaceEmptyLines(
  blocks: Y.XmlFragment,
  lines: readonly Y.XmlElement[],
  added: Y.XmlElement[],
): void {
  blocks.insert(0, added);
  const first = readProposalAttribute(added[0]?.getAttribute(PROPOSAL_ATTRIBUTE));
  if (!first) return;
  for (const line of lines) {
    setProposal(
      line,
      blockProposal({ id: first.id, request: first.request }, "delete", targetText(line)),
    );
  }
}

/**
 * Where "¶0+" adds: before the Note's first named paragraph, at its top, after a tab's start that
 * opens it; at the end of a Note with none and something else in it.
 */
function topIndex(
  blocks: Y.XmlFragment,
  note: NamedNote,
  elements: ReadonlyMap<string, Y.XmlElement>,
): number {
  const first = note.paragraphs[0];
  let top = first ? elements.get(first.blockId) : undefined;
  if (!top) return blocks.length;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  return blocks.toArray().indexOf(top);
}

/** A handle as the once-only check knows it, by kind and number however it is written ("01" is 1). */
const handleKey = (kind: string, n: number) => `${kind}:${n}`;

/** What a change keeps of a paragraph by handle: its own Citations and footnotes. */
interface Kept {
  citations: Attributes[];
  footnotes: Y.XmlElement[];
  figures: Y.XmlElement[];
}

/**
 * A paragraph that changes rewrite or take out: what it holds, which its rewrite and what is
 * added after it may keep by handle, and the handles kept so far, each kept once.
 */
interface Keeps {
  selection: Pick<Selection, "citations" | "footnotes" | "figures">;
  named: Set<string>;
  /**
   * Ids for what is kept, when it is kept in what is added after the paragraph: that is decided
   * apart from the paragraph, so it is a copy with ids of its own (#1933), never a second
   * Citation or footnote under the paragraph's ids while the paragraph stays.
   */
  copies?: () => string;
  /** A handle it can't keep is refused, never words: a table's, which names one thing once (#3958). */
  strict?: boolean;
}

const withoutProposal = (node: NodeJSON): NodeJSON => ({
  ...node,
  attrs: Object.fromEntries(
    Object.entries(node.attrs ?? {}).filter(([key]) => key !== PROPOSAL_ATTRIBUTE),
  ),
});

/** `node` with an id of its own, and each Citation and footnote in it one of its own too. */
function withIdsOf(node: NodeJSON, newId: () => string): NodeJSON {
  const owned =
    node.type === CITATION_NODE ||
    node.type === FOOTNOTE_NODE ||
    node.type === CALCULATED_FIGURE_NODE;
  return {
    ...node,
    ...(owned && { attrs: { ...node.attrs, [BLOCK_ID_ATTRIBUTE]: newId() } }),
    ...(node.content && { content: node.content.map((each) => withIdsOf(each, newId)) }),
  };
}

/** Puts what a change keeps by handle into `placed`. */
function tallyBack(placed: CitingNodes, kept: Kept, request: string): void {
  for (const footnote of kept.footnotes) {
    tally(placed, citingKey(footnote), 1);
    tallyCiting(placed, footnote, request);
  }
  for (const citation of kept.citations) tally(placed, citationKey(citation), 1);
  for (const figure of kept.figures) tally(placed, citingKey(figure), 1);
}

/** Takes the citing nodes of a paragraph a change rewrites out of `placed`, and what it keeps back in. */
function tallyKept(placed: CitingNodes, element: Y.XmlElement, request: string, kept: Kept): void {
  tallyCiting(placed, element, request, -1);
  tallyBack(placed, kept, request);
}

/** A Block this run's own change adds, opened (`openOwn`), with the Proposal that adds it. */
interface Opened {
  element: Y.XmlElement;
  proposal: ProposalAttribute;
}

/**
 * Opens the Blocks this run's own changes add, so a later change of the same run writes in them as
 * in the Note's own text: their Proposals come off, for `closeOwn` to put back. What a change adds
 * inside a paragraph's words, a Citation among them, stays as it is, for `takeBackOwnIn`: opened,
 * it would count among the paragraph's own, and a handle would keep another than the one read.
 */
function openOwn(blocks: Y.XmlFragment, own: ReadonlySet<string>): Opened[] {
  const opened: Opened[] = [];
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (proposal?.kind === "insert" && own.has(proposal.request)) {
        opened.push({ element: child, proposal });
        child.removeAttribute(PROPOSAL_ATTRIBUTE);
      }
      if (!TEXT_BLOCKS.has(child.nodeName)) visit(child);
    }
  };
  visit(blocks);
  return opened;
}

/**
 * Puts what Proposal `id` takes out with it into `into`: a Block that change put new Blocks in the
 * place of, when a later change takes those out or puts others there, goes with the later one.
 */
function movedTakingOut(
  blocks: Y.XmlFragment,
  id: string,
  into: ProposalAttribute,
  keep: (child: Y.XmlElement) => boolean,
): void {
  const visit = (parent: Y.XmlFragment | Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (proposal?.kind === "delete" && proposal.id === id) {
        if (!keep(child)) {
          setProposal(child, { ...proposal, id: into.id, request: into.request });
        }
        continue;
      }
      if (!TEXT_BLOCKS.has(child.nodeName)) visit(child);
    }
  };
  visit(blocks);
}

/**
 * Closes what `openOwn` opened, once `request` has written there: a Block it takes out goes, as it
 * was never in the Note, and what the earlier change took out in its place goes with this change;
 * one it took over is its own (`writeTableRows`); every other takes what it wrote in it alone, or
 * with `reject` drops it, and waits again, whole, as the earlier change that adds it. With
 * `reject`, what `takeOver` took back waits again too.
 */
function closeOwn(
  blocks: Y.XmlFragment,
  opened: readonly Opened[],
  request: string,
  outcome: "accept" | "reject",
  takenBack: readonly Opened[],
): void {
  if (outcome === "reject") {
    for (const { element, proposal } of takenBack) {
      if (!removedFromNote(element)) setProposal(element, proposal);
    }
  }
  const partsIn = (root: Y.XmlFragment | Y.XmlElement) => {
    const counts = new Map<string, number>();
    for (const ref of proposalParts(root)) {
      if (ref.request === request) counts.set(ref.id, (counts.get(ref.id) ?? 0) + 1);
    }
    return counts;
  };
  // Counted again only once this loop has changed the Note.
  let parts: Map<string, number> | null = null;
  for (const { element, proposal } of opened) {
    if (removedFromNote(element)) continue;
    const now = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
    const parent = element.parent;
    if (
      outcome === "accept" &&
      now?.kind === "delete" &&
      now.request === request &&
      (parent instanceof Y.XmlElement || parent instanceof Y.XmlFragment)
    ) {
      movedTakingOut(blocks, proposal.id, now, (child) => {
        const next = child.nextSibling;
        return (
          next instanceof Y.XmlElement &&
          next !== element &&
          opened.some(
            ({ element: other, proposal: otherProp }) =>
              other === next &&
              otherProp.id === proposal.id &&
              !removedFromNote(other) &&
              readProposalAttribute(other.getAttribute(PROPOSAL_ATTRIBUTE))?.kind !== "delete",
          )
        );
      });
      parent.delete(parent.toArray().indexOf(element), 1);
      parts = null;
      continue;
    }
    if (outcome === "accept" && now?.kind === "insert" && now.request === request) continue;
    // A change with parts outside it, a column's in the User's rows, stays a change of its own.
    parts ??= partsIn(blocks);
    const all = parts;
    const inside = new Set(
      [...partsIn(element)].flatMap(([id, count]) => (all.get(id) === count ? [id] : [])),
    );
    if (inside.size > 0) {
      resolveProposals(blocks, (ref) => inside.has(ref.id), outcome);
      parts = null;
    }
    setProposal(element, proposal);
  }
}

/** What `takeOver` found in the tables a call takes over. */
interface TakenOver {
  takenBack: Opened[];
  besides: Set<Y.XmlElement>;
  /** Parts taken back of a change that was out of date: the User changed what it takes out. */
  outOfDate: Opened[];
}

/**
 * Before a call takes over the run's changes to these tables' rows and columns (#3958): takes back
 * the rows and cells they take out, so the call plans from the table as the User has it, and finds
 * the User's cells in the place of a column the run put in (`cellsInColumnsOf`), which go with it.
 * Run before `openOwn`, which takes the marks of what the run put in off.
 */
function takeOver(
  blocks: Y.XmlFragment,
  tables: readonly Y.XmlElement[],
  own: ReadonlySet<string>,
): TakenOver {
  const taken: TakenOver = { takenBack: [], besides: new Set(), outOfDate: [] };
  if (tables.length === 0) return taken;
  const stale = outOfDateProposals(blocks);
  for (const table of tables) {
    const rows = table.toArray().filter((row): row is Y.XmlElement => row instanceof Y.XmlElement);
    for (const place of cellsInColumnsOf(gridOf(table)).places) {
      if (place.on !== "reject" || place.within !== null || !own.has(place.ref.request)) continue;
      const cell = rows[place.row]
        ?.toArray()
        .filter((each): each is Y.XmlElement => each instanceof Y.XmlElement)[place.cell];
      if (cell) taken.besides.add(cell);
    }
    for (const part of rows.flatMap((row) => [row, ...row.toArray()])) {
      if (!(part instanceof Y.XmlElement) || !TABLE_PARTS.has(part.nodeName)) continue;
      const proposal = readProposalAttribute(part.getAttribute(PROPOSAL_ATTRIBUTE));
      if (proposal?.kind !== "delete" || !own.has(proposal.request)) continue;
      part.removeAttribute(PROPOSAL_ATTRIBUTE);
      taken.takenBack.push({ element: part, proposal });
      if (stale.has(proposal.id)) taken.outOfDate.push({ element: part, proposal });
    }
  }
  return taken;
}

/**
 * After a call took over a table's changes: the change that takes out a part the User changed
 * while the earlier one waited records what that one did, so it is out of date as that one was.
 */
function stillOutOfDate(parts: readonly Opened[], request: string): void {
  for (const { element, proposal } of parts) {
    if (removedFromNote(element) || proposal.target === undefined) continue;
    let table: Y.XmlElement | null = null;
    let id: string | null = null;
    for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
      const now = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
      if (id === null && now?.kind === "delete" && now.request === request) id = now.id;
      if (at.nodeName === "table") table = at;
    }
    if (id === null || table === null) continue;
    const target = proposal.target;
    const visit = (parent: Y.XmlElement) => {
      for (const child of parent.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        const now = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
        if (now?.id === id) setProposal(child, { ...now, target });
        if (child.nodeName === "tableRow") visit(child);
      }
    };
    visit(table);
  }
}

/**
 * Takes this run's own changes out of a paragraph of the Note, and off the Blocks it is in that
 * take it out with them, so the change that replaces them is written over the User's words. One
 * of `kept` stays: it has parts elsewhere, as a column taken out has a cell in each row.
 * Returns the changes it took out.
 */
function takeBackOwnIn(
  blocks: Y.XmlFragment,
  element: Y.XmlElement,
  own: ReadonlySet<string>,
  kept: ReadonlySet<string> = new Set(),
): Set<string> {
  const took = new Set<string>();
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    const proposal = readProposalAttribute(at.getAttribute(PROPOSAL_ATTRIBUTE));
    if (proposal?.kind === "delete" && own.has(proposal.request)) {
      at.removeAttribute(PROPOSAL_ATTRIBUTE);
      took.add(proposal.id);
    }
  }
  const inside = new Set(
    pendingProposals(element)
      .filter((ref) => own.has(ref.request) && !kept.has(ref.id))
      .map((ref) => ref.id),
  );
  if (inside.size > 0) resolveProposals(blocks, (ref) => inside.has(ref.id), "reject");
  for (const id of inside) took.add(id);
  return took;
}

/**
 * `writeChanges`, where a change may be for what this run's own earlier changes wrote
 * (`ProposeOptions.own`): the Blocks they add are written in as the Note's own text and closed
 * again after, and a paragraph of the Note they changed has them taken back first, so the Note
 * takes this change there in their place.
 */
function writeNamed(
  blocks: Y.XmlFragment,
  note: NamedNote,
  asked: readonly NamedChange[],
  options: ProposeOptions,
): Wrote<Written> {
  const own = options.own;
  const tabled = tableChangesIn(blocks, note, asked, own);
  const changes = tabled.changes;
  if (!own || own.size === 0) return writeChanges(blocks, note, changes, options, tabled);
  // What this change does to a table never leaves an earlier change of the run undecidable (#3958).
  return keepingTablesDecidable(
    blocks,
    () => {
      const elements = namedElements(blocks);
      const taken = takeOver(
        blocks,
        tabled.tables.flatMap((work) => {
          const table = work.takeover && elements.get(note.paragraphs[work.at]?.blockId ?? "");
          return table ? [table] : [];
        }),
        own,
      );
      const opened = openOwn(blocks, own);
      const writing = {
        ...options,
        opened: new Map(opened.map(({ element, proposal }) => [element, proposal])),
        besides: taken.besides,
      };
      let wrote: Wrote<Written> | null = null;
      try {
        let tookBack = false;
        for (const change of changes) {
          if (change.kind === "add") continue;
          const paragraph = note.paragraphs[change.at];
          if (paragraph?.yours !== "changed" && paragraph?.yours !== "removed") continue;
          const element = elements.get(paragraph.blockId);
          if (element && takeBackOwnIn(blocks, element, own).size > 0) tookBack = true;
        }
        wrote = writeChanges(blocks, note, changes, writing, tabled);
        // Written back as the User had it, a paragraph or a table holds no new Proposal, yet
        // taking the earlier change out is what reaches the Note.
        tookBack ||= opened.some(({ element }) => removedFromNote(element));
        if ((tookBack || taken.takenBack.length > 0) && !wrote.changed && !refusalOf(wrote)) {
          wrote = { ...wrote, changed: true };
        }
        if (!refusalOf(wrote)) stillOutOfDate(taken.outOfDate, options.request);
        return wrote;
      } finally {
        closeOwn(
          blocks,
          opened,
          options.request,
          wrote && !refusalOf(wrote) ? "accept" : "reject",
          taken.takenBack,
        );
      }
    },
    (ref) => own.has(ref.request),
  );
}

function writeChanges(
  blocks: Y.XmlFragment,
  note: NamedNote,
  changes: readonly NamedChange[],
  options: ProposeOptions,
  { tables, used }: Pick<ReturnType<typeof tableChangesIn>, "tables" | "used"> = {
    tables: [],
    used: new Map(),
  },
): Wrote<Written> {
  const elements = namedElements(blocks);
  // What a table holds is kept by handle once, wherever its changes send it (#3958).
  const tableKeeps = new Map<Y.XmlElement, Keeps>();
  const keepsOfTable = (table: Y.XmlElement): Keeps => {
    const id = table.getAttribute(BLOCK_ID_ATTRIBUTE);
    const keeps = tableKeeps.get(table) ?? {
      selection: tableHeldNodes(table),
      named: new Set(typeof id === "string" ? used.get(id) : []),
      strict: true,
    };
    tableKeeps.set(table, keeps);
    return keeps;
  };
  // Read before any change is written in them, as the agent read them.
  for (const change of changes) {
    const at = change.kind === "add" ? change.after : change.at;
    const paragraph = at === null ? undefined : note.paragraphs[at];
    const element = paragraph && elements.get(paragraph.blockId);
    const table = element && (paragraph.table ? element : namedTableOf(element));
    if (table) keepsOfTable(table);
  }
  for (const { at } of tables) {
    const table = elements.get(note.paragraphs[at]?.blockId ?? "");
    if (table) keepsOfTable(table);
  }
  const elementAt = (index: number): { paragraph: NamedParagraph; element: Y.XmlElement } => {
    const paragraph = note.paragraphs[index];
    const element = paragraph ? elements.get(paragraph.blockId) : undefined;
    if (!paragraph || !element) throw new Error(`No paragraph ${index + 1} in the Note as named.`);
    return { paragraph, element };
  };

  const rewrites: {
    element: Y.XmlElement;
    selection: Selection;
    name: string;
    text: string;
    fresh: Map<number, Attributes>;
    kept: string[];
  }[] = [];
  const adds = new Map<number | null, string[]>();
  const replaces: { element: Y.XmlElement; name: string; text: string; keeps?: Keeps }[] = [];
  const citedAnew: Attributes[] = [];
  const leftOut: VisualRefused[] = [];
  // What is added after a paragraph these changes rewrite or take out may keep what it held by
  // handle, as its rewrite may (#3747): a model asked for a paragraph as a title and a list writes
  // the title in its place, or takes the paragraph out, and adds the list after it.
  const keepsAt = new Map<number, Keeps>();
  for (const change of changes) {
    if (change.kind === "add") {
      if (change.after !== null) elementAt(change.after);
      adds.set(change.after, [...(adds.get(change.after) ?? []), change.text]);
      continue;
    }
    const { paragraph, element } = elementAt(change.at);
    if (paragraph.held) throw new HeldParagraph(paragraph, paragraph.held);
    if (paragraph.visual || paragraph.whole || paragraph.table) {
      const keeps = paragraph.table ? keepsOfTable(element) : undefined;
      if (keeps) keepsAt.set(change.at, keeps);
      replaces.push({
        element,
        name: paragraph.name,
        text: change.kind === "remove" ? "" : change.text,
        ...(keeps && { keeps }),
      });
      continue;
    }
    // A paragraph's rewrite is its words: a picture, a chart or a tab is a Block of its own, added.
    if (
      change.kind === "rewrite" &&
      (holdsTab(change.text) || (options.visuals && holdsVisual(change.text)))
    ) {
      throw new ChangeRefused("agents.propose.visualAdded", paragraph.name);
    }
    const { from, to } = wholeOf(element, paragraph.blockId);
    const read = readSelection(blocks, from, to, null, undefined, true);
    if (!read.ok) throw new HeldParagraph(paragraph, read.reason === "busy" ? "busy" : "waiting");
    const keeps: Keeps = { selection: read.selection, named: new Set() };
    keepsAt.set(change.at, keeps);
    // A top-level paragraph written as a heading, a list, a quote, code or a rule takes its place
    // whole, as the Blocks it means (#3747), with what it keeps by handle: a rewrite of its words
    // would keep their marks as words. One inside a list or a table is rewritten as one there,
    // its marks read as its kind.
    if (change.kind === "rewrite" && element.parent === blocks && holdsOtherBlocks(change.text)) {
      replaces.push({ element, name: paragraph.name, text: change.text, keeps });
      continue;
    }
    const written =
      change.kind === "remove"
        ? { text: "", fresh: new Map<number, Attributes>(), kept: [] }
        : rewriteText(
            enclosingTable(element) !== null ? unescapeTableCell(change.text) : change.text,
            read.selection,
            paragraph.name,
            options,
          );
    for (const marker of written.kept) {
      keeps.named.add(
        handleKey(marker.startsWith("[^") ? "note" : "kept", Number(/\d+/.exec(marker)?.[0])),
      );
    }
    rewrites.push({ element, selection: read.selection, name: paragraph.name, ...written });
  }

  const placed = tallyCiting(new Map(), blocks, options.request);
  for (const { element, selection, fresh, kept } of rewrites) {
    const numbers = (prefix: "[" | "[^" | "[=") =>
      kept
        .filter((marker) => (/^\[[\^=]?/.exec(marker)?.[0] ?? "") === prefix)
        .map((marker) => Number(/\d+/.exec(marker)?.[0]) - 1);
    tallyKept(placed, element, options.request, {
      citations: numbers("[").flatMap((n) => selection.citations.slice(n, n + 1)),
      footnotes: numbers("[^").flatMap((n) => selection.footnotes.slice(n, n + 1)),
      figures: numbers("[=").flatMap((n) => selection.figures.slice(n, n + 1)),
    });
    for (const attributes of fresh.values()) tally(placed, citationKey(attributes), 1);
  }

  const refused = (report: WriteReport) => ({
    changed: false,
    value: { waiting: 0, uncited: [], refused: [] },
    ...report,
  });
  for (const { selection, name, text, fresh } of rewrites) {
    const written = proposeRewrite(selection, text, options.request, options.newId, fresh, {
      oneForOne: true,
    });
    if (refusalOf(written)) return refused({ ...written, at: name });
  }

  // Drawn once the rewrites are written: a chart is drawn from its table as these changes leave it.
  const tableAbove = (element: Y.XmlElement | null) => {
    const table = element && tableOf(element);
    return table && acceptedNode(table, options.request);
  };
  const removableTarget = (element: Y.XmlElement): Y.XmlElement => {
    let target = element;
    while (
      target.parent instanceof Y.XmlElement &&
      EMPTY_WRAPPERS.has(target.parent.nodeName) &&
      target.parent.length === 1
    ) {
      target = target.parent;
    }
    return target;
  };
  // Taken out and put in its place, a Block is one change for the User to decide.
  const replaceWhole = (
    element: Y.XmlElement,
    nodes: readonly NodeJSON[],
    follows: readonly string[] = [],
  ) => {
    const proposal = {
      id: options.newId(),
      request: options.request,
      ...(follows.length > 0 && { follows: [...follows] }),
    };
    const target = nodes.length === 0 ? removableTarget(element) : element;
    setProposal(target, blockProposal(proposal, "delete", targetText(target)));
    if (nodes.length === 0) return;
    const parent = element.parent instanceof Y.XmlElement ? element.parent : blocks;
    parent.insert(
      parent.toArray().indexOf(element) + 1,
      nodes.map((node) =>
        createElement({
          ...node,
          attrs: { ...node.attrs, [PROPOSAL_ATTRIBUTE]: blockProposal(proposal, "insert", "") },
        }),
      ),
    );
  };
  for (const { element, name, text, keeps } of replaces) {
    const above =
      element.parent === blocks ? blocks.get(blocks.toArray().indexOf(element) - 1) : null;
    const made = newBlocks(
      text,
      name,
      options,
      tableAbove(above instanceof Y.XmlElement ? above : null),
      keeps,
    );
    const [left] = made.refused;
    if (left) throw new ChangeRefused("agents.propose.visualKept", name, left);
    citedAnew.push(...made.cited);
    if (keeps) tallyKept(placed, element, options.request, made.kept);
    else tallyCiting(placed, element, options.request, -1);
    replaceWhole(element, made.nodes);
  }
  // A table's new cells are made from their words, keeping by handle what the table holds, with
  // the look of their column's cells.
  const cellMaker =
    (keeps: Keeps): CellMaker =>
    (texts, header, look, name) => {
      const content = texts.flatMap((text) => {
        const made = newBlocks(pipeRow([text], [null]), name, options, null, keeps);
        citedAnew.push(...made.cited);
        leftOut.push(...made.refused);
        tallyBack(placed, made.kept, options.request);
        const cell = made.nodes[0]?.content?.[0]?.content?.[0];
        return (cell?.content ?? []).map((node) => ({
          ...node,
          attrs: { ...look.paragraph, ...withoutNulls(node.attrs ?? {}) },
        }));
      });
      return {
        type: header ? "tableHeader" : "tableCell",
        attrs: { colspan: 1, rowspan: 1, ...look.cell },
        content: content.length > 0 ? content : [{ type: "paragraph", attrs: look.paragraph }],
      };
    };
  const reshaped = tables.map((each) => {
    const { paragraph, element } = elementAt(each.at);
    const keeps = keepsOfTable(element);
    if (each.before.trim() !== "") {
      const made = newBlocks(each.before, each.name, options, null, {
        ...keeps,
        copies: options.newId,
      });
      citedAnew.push(...made.cited);
      leftOut.push(...made.refused);
      tallyBack(placed, made.kept, options.request);
      const parent = element.parent instanceof Y.XmlElement ? element.parent : blocks;
      parent.insert(parent.toArray().indexOf(element), proposedBlocks(made.nodes, options));
    }
    // Beside the cells it keeps, a new cell is a change of its own: what it keeps is a copy
    // (#1933). Rows and columns written as one change take what they keep with them.
    const make = {
      apart: cellMaker({ ...keeps, copies: options.newId }),
      together: cellMaker(keeps),
    };
    return writeTableRows(blocks, element, paragraph, each, options, placed, keeps, make);
  });
  // A chart drawn from a table these changes correct is drawn again from it, as Update draws it.
  const corrected = new Map<unknown, Y.XmlElement>();
  for (const element of [...rewrites.map((each) => each.element), ...reshaped]) {
    const table = tableOf(element);
    if (table) corrected.set(table.getAttribute(BLOCK_ID_ATTRIBUTE), table);
  }
  const replaced = new Set(replaces.map(({ element }) => element));
  for (const chart of blocks.toArray()) {
    if (!(chart instanceof Y.XmlElement) || chart.nodeName !== CHART_NODE || !options.visuals) {
      continue;
    }
    if (replaced.has(chart) || chart.getAttribute(PROPOSAL_ATTRIBUTE)) continue;
    const drawn = readChart(chart.getAttributes());
    const table = drawn.source.kind === "table" ? corrected.get(drawn.source.blockId) : undefined;
    if (!table) continue;
    const grid = gridOfTable(acceptedNode(table, options.request));
    const data = redrawnData(grid, drawn, options.visuals.language);
    if (!data) continue;
    const same = JSON.stringify(data.series) === JSON.stringify(drawn.data.series);
    const kept = Object.entries(chart.getAttributes()).filter(
      ([key]) => key !== BLOCK_ID_ATTRIBUTE && key !== CLAIM_CHECK_MARK,
    );
    // Drawn from the table as these changes leave it, it is decided with them (#3958).
    const follows = pendingProposals(table)
      .filter((ref) => ref.request === options.request)
      .map((ref) => ref.id);
    replaceWhole(
      chart,
      [
        {
          type: CHART_NODE,
          attrs: { ...Object.fromEntries(kept), data, ...(same ? {} : { drawn: null }) },
        },
      ],
      follows,
    );
  }
  const additions = [...adds.entries()].map(([after, texts]) => {
    const anchor = after === null ? null : elementAt(after);
    const inTable =
      anchor && (anchor.paragraph.table ? anchor.element : namedTableOf(anchor.element));
    const keeps = after === null ? undefined : inTable ? keepsOfTable(inTable) : keepsAt.get(after);
    const name = `${anchor?.paragraph.name ?? "¶0"}+`;
    // Rows that make no table would land as words: a table's rows go after one of its cells.
    if (texts.some((text) => unmadeRows(withoutName(text)))) {
      throw new ChangeRefused("agents.propose.table", name);
    }
    // What is added first after a table's paragraph follows the table: a chart there draws it.
    const nodes = texts.flatMap((text, index) => {
      const made = newBlocks(
        text,
        name,
        options,
        index === 0 ? tableAbove(anchor?.element ?? null) : null,
        keeps && { ...keeps, copies: options.newId },
      );
      citedAnew.push(...made.cited);
      tallyBack(placed, made.kept, options.request);
      leftOut.push(...made.refused);
      return made.nodes;
    });
    // A tab is decided with the first Block it holds: an empty one would wait unseen.
    if (!options.checkpoint && !options.allowEmptyTab && emptyTab(nodes)) {
      throw new ChangeRefused("agents.propose.emptyTab", name);
    }
    return { element: anchor?.element ?? null, nodes };
  });
  for (const attributes of citedAnew) tally(placed, citationKey(attributes), 1);
  const empty = note.paragraphs.length === 0 ? emptyLines(blocks) : null;
  for (const { element, nodes } of additions) {
    if (nodes.length === 0) continue;
    if (element) addAfter(blocks, element, nodes, options);
    else if (empty) replaceEmptyLines(blocks, empty, proposedBlocks(nodes, options));
    else blocks.insert(topIndex(blocks, note, elements), proposedBlocks(nodes, options));
  }
  if (!holdsOnlyPlaced(blocks, options.request, placed)) return refused({ notPlaced: true });
  const waiting = waitingChanges(blocks, (each) => each.request === options.request);
  return {
    changed: waiting > 0,
    value: { waiting, uncited: uncitedOf(blocks, options.request), refused: leftOut },
  };
}

/** A table's footnotes and Citations as its handles number them (`tableHeldIds`), to keep by handle. */
function tableHeldNodes(
  table: Y.XmlElement,
): Pick<Selection, "citations" | "footnotes" | "figures"> {
  const held = {
    citations: [] as Attributes[],
    footnotes: [] as Y.XmlElement[],
    figures: [] as Y.XmlElement[],
  };
  for (const { element } of textBlocksOf(table)) {
    const own = heldNodes(element);
    for (const node of own.citations) {
      const { [PROPOSAL_ATTRIBUTE]: _waiting, ...attributes } = node.getAttributes();
      held.citations.push({ ...attributes, [BLOCK_ID_ATTRIBUTE]: inlineIdOf(node) });
    }
    held.footnotes.push(...own.footnotes);
    held.figures.push(...own.figures);
  }
  return held;
}

/** The handles of a table's numbering (`tableHeldIds`) that keep what an element of it holds. */
function handlesHeldIn(element: Y.XmlElement, ids: TableIds): string[] {
  return textBlocksOf(element).flatMap(({ element: paragraph }) => {
    const own = heldIds(paragraph);
    return [
      ...own.footnotes.map((id) => handleKey("note", ids.footnotes.indexOf(id) + 1)),
      ...own.citations.map((id) => handleKey("kept", ids.citations.indexOf(id) + 1)),
      ...own.figures.map((id) => handleKey("figure", ids.figures.indexOf(id) + 1)),
    ];
  });
}

type TableIds = ReturnType<typeof tableHeldIds>;

/** The keys of the handles in `text` as its table numbers them; refuses one it numbers nothing by. */
function handlesOf(text: string, ids: TableIds, name: string): string[] {
  return [...text.matchAll(HANDLE)].map((match) => {
    const n = Number(match[2]);
    const known = ids[listOf(match[1] ?? "")][n - 1];
    if (known === undefined) refuseHandle(name, match[0]);
    return handleKey(match[1] ?? "", n);
  });
}

function refuseHandle(name: string, handle: string): never {
  const key = handle.startsWith("[figure:")
    ? "agents.propose.tableFigureHandle"
    : "agents.propose.tableHandle";
  throw new ChangeRefused(key, name, null, { handle });
}

/**
 * Refuses a figure's handle that shows another figure than the one its number names: kept by
 * it, the figure would stand where words were sent that say it is something else (#3958).
 */
function refuseFigureShown(name: string, figures: readonly Y.XmlElement[], written: string): void {
  for (const match of written.matchAll(HANDLE)) {
    if (match[1] !== "figure") continue;
    const n = Number(match[2]);
    const node = figures[n - 1];
    const sent = /^\[figure:\d+ ([^\]\n]*)\]$/.exec(match[0])?.[1]?.trim() ?? "";
    if (!node || sent === "" || sent === figureShown(node)) continue;
    throw new ChangeRefused("agents.propose.figureShown", name, null, {
      handle: match[0],
      kept: handle("figure", n, figureShown(node)),
    });
  }
}

function refuseFigure(name: string, handle: string): never {
  throw new ChangeRefused("agents.propose.figureHandle", name, null, { handle });
}

/** The figures of `figures` whose handle `kept` leaves out, with the handle each was read by. */
function figuresLeft(
  figures: readonly Y.XmlElement[],
  kept: readonly string[],
): { shown: string; handle: string }[] {
  return figures.flatMap((node, at) =>
    kept.includes(handleKey("figure", at + 1))
      ? []
      : [{ shown: figureShown(node), handle: handle("figure", at + 1, figureShown(node)) }],
  );
}

/**
 * Refuses words that write out a calculated figure whose handle they leave out: more of its
 * figure as words than the words read held, so it would stand there as words no one calculated.
 */
function refuseFigureAsWords(
  name: string,
  figures: readonly { shown: string; handle: string }[],
  read: string,
  written: string,
): void {
  const count = (text: string, shown: string) => {
    const at = new RegExp(
      `(?<![\\p{L}\\p{N}])${shown.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`,
      "gu",
    );
    return (text.replace(HANDLE, " ").match(at) ?? []).length;
  };
  for (const { shown, handle } of figures) {
    if (!/\p{N}/u.test(shown)) continue;
    if (count(written, shown) > count(read, shown)) {
      throw new ChangeRefused("agents.propose.figureWords", name, null, { figure: shown, handle });
    }
  }
}

/**
 * A cell paragraph's text with each handle its table numbers (`tableHeldIds`) numbered as the
 * paragraph numbers its own, as its rewrite keeps them; null when one is another paragraph's.
 */
function ownHandles(text: string, table: HeldIds, paragraph: HeldIds): string | null {
  let foreign = false;
  const own = text.replace(HANDLE, (whole, kind: string, n: string) => {
    const list = listOf(kind);
    const id = table[list][Number(n) - 1];
    const at = id === undefined ? -1 : paragraph[list].indexOf(id);
    if (at < 0) foreign = true;
    return at < 0
      ? whole
      : handle(kind === "note" ? "note" : kind === "figure" ? "figure" : "kept", at + 1);
  });
  return foreign ? null : own;
}

/** The Note's named Blocks by id: its paragraphs and headings, pictures and charts, and the tables they are in. */
function namedElements(blocks: Y.XmlFragment): Map<string, Y.XmlElement> {
  const elements = new Map<string, Y.XmlElement>();
  const add = (element: Y.XmlElement) => {
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    if (typeof id === "string" && !elements.has(id)) elements.set(id, element);
  };
  for (const { element } of namedBlocks(blocks)) {
    const table = enclosingTable(element);
    if (table) add(table);
    add(element);
  }
  return elements;
}

/** A table's rows and columns as a call's changes leave it (#3958), for `writeTableRows`. */
interface TableRows {
  /** The table's own name's place in the reading's paragraphs. */
  at: number;
  read: ReadTable;
  plan: TablePlan;
  /** Its rows as the changes leave them, the heading row first, each cell as sent. */
  rows: readonly (readonly string[])[];
  align: readonly TableAlign[] | null;
  name: string;
  /** Cells it keeps whose words are written anew, by "row,cell" of `read`: each paragraph's words. */
  rebuilt: ReadonlyMap<string, readonly string[]>;
  /** Words sent before the table, which go in before it. */
  before: string;
  /** This run took the table out, and its rows are written anew in it (`writeTableRows`). */
  taken: boolean;
  /**
   * This call takes over the run's own changes to the table's rows and columns (`heldTable`):
   * they become one change of its own, from the table as the User has it.
   */
  takeover: boolean;
}

/** Whether a plan adds a row or a column, or takes a column out: it reshapes the table. */
const reshapes = (plan: TablePlan): boolean =>
  plan.rows.some((pair) => pair.old === null) ||
  plan.columns.some((pair) => pair.old === null || pair.next === null);

/** Whether one of `own`'s requests adds or takes out a row or cell of a table. */
function reshapedBy(table: Y.XmlElement, own: ReadonlySet<string>): boolean {
  return table.toArray().some((row) => {
    if (!(row instanceof Y.XmlElement)) return false;
    return [row, ...row.toArray()].some((part) => {
      if (!(part instanceof Y.XmlElement)) return false;
      const proposal = readProposalAttribute(part.getAttribute(PROPOSAL_ATTRIBUTE));
      return proposal !== null && own.has(proposal.request);
    });
  });
}

/** Whether an element holds a figure, a Citation or a footnote. */
const holdsCiting = (element: Y.XmlElement): boolean =>
  element
    .toArray()
    .some(
      (child) =>
        child instanceof Y.XmlElement && (CITING.has(child.nodeName) || holdsCiting(child)),
    );

/**
 * A table this run reshaped as the User has it, with what the run's changes put in (#3958): the
 * rows and cells they take out, read as gone, are in it again, each with its paragraphs' words,
 * and `kept` finds the agent's rows and columns among them. Planned from this, a later call keeps
 * each value the agent never saw in its row and column, or takes it out with them.
 */
function heldTable(
  table: Y.XmlElement,
  read: ReadTable,
  note: NamedNote,
  own: ReadonlySet<string>,
): { read: ReadTable; kept(parts: KeptParts): KeptParts } {
  const places = new Map(note.paragraphs.map((paragraph, at) => [paragraph.blockId, at]));
  const gone = (cell: Y.XmlElement, index: number): ReadCell => {
    const at: number[] = [];
    const names: string[] = [];
    const parts: string[] = [];
    for (const { element } of textBlocksOf(cell)) {
      const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
      const place = typeof id === "string" ? places.get(id) : undefined;
      const paragraph = place === undefined ? undefined : note.paragraphs[place];
      if (place === undefined || !paragraph) continue;
      at.push(place);
      names.push(paragraph.name);
      parts.push(escapeTableCell(paragraph.text));
    }
    return { index, shown: readWords(parts), at, names, parts };
  };
  const rows: ReadRow[] = [];
  for (const [index, row] of table.toArray().entries()) {
    if (!(row instanceof Y.XmlElement) || row.nodeName !== "tableRow") continue;
    const known = read.rows.find((each) => each.index === index);
    if (!known && !takenOutBy(row, own)) continue;
    const cells = row.toArray().flatMap((cell, at): ReadCell[] => {
      if (!(cell instanceof Y.XmlElement) || !TABLE_PARTS.has(cell.nodeName)) return [];
      return [known?.cells.find((each) => each.index === at) ?? gone(cell, at)];
    });
    const holds = () =>
      row.toArray().some((cell) => cell instanceof Y.XmlElement && holdsCiting(cell));
    rows.push({ index, cells, ...(!known && { hidden: true, ...(holds() && { holds: true }) }) });
  }
  const rowOf = (at: number | null) => {
    const index = at === null ? undefined : read.rows[at]?.index;
    const place = rows.findIndex((row) => row.index === index);
    return place < 0 ? null : place;
  };
  const columnOf = (at: number | null) => {
    const index = at === null ? undefined : read.rows[0]?.cells[at]?.index;
    const place = rows[0]?.cells.findIndex((cell) => cell.index === index) ?? -1;
    return place < 0 ? null : place;
  };
  return {
    read: { ...read, rows },
    kept: (parts) => ({ rows: parts.rows.map(rowOf), columns: parts.columns.map(columnOf) }),
  };
}

const TABLE_REFUSALS = {
  twice: "agents.propose.tableTwice",
  merged: "agents.propose.tableMerged",
  width: "agents.propose.tableWidth",
  large: "agents.propose.tableLarge",
  heading: "agents.propose.tableHeading",
} as const;

/** `TableRefused` in the words that say what to send. */
function tableRefusal(error: unknown, name: string): unknown {
  if (!(error instanceof TableRefused)) return error;
  return new ChangeRefused(
    TABLE_REFUSALS[error.reason],
    error.paragraph || name,
    null,
    error.values,
  );
}

/**
 * A call's changes with those that change a table as one (#3958) read as what they mean: each of
 * its cells' own changes, and the rows and columns `writeTableRows` adds and takes out. One taken
 * out whole is its name's removal; one whose rows and columns can't each change in place is
 * replaced whole. A handle carried in a table names what the table holds wherever it is sent,
 * once (`tableHeldIds`); `used` are those that stay where they were, for no other to keep again.
 */
function tableChangesIn(
  blocks: Y.XmlFragment,
  note: NamedNote,
  changes: readonly NamedChange[],
  own?: ReadonlySet<string>,
): { changes: NamedChange[]; tables: TableRows[]; used: Map<string, Set<string>> } {
  const used = new Map<string, Set<string>>();
  for (const change of changes) {
    const at = change.kind === "add" ? change.after : change.at;
    const paragraph = at === null ? undefined : note.paragraphs[at];
    // Written, it took the run's own change out of the whole table and emptied the cell (#3958).
    if (paragraph?.gone) throw new ChangeRefused("agents.propose.tableGone", paragraph.name);
  }
  if (note.tables.size === 0) return { changes: [...changes], tables: [], used };
  const elements = namedElements(blocks);
  const asked = new Map<
    number,
    {
      id: string;
      read: ReadTable;
      asks: TableAsk[];
      removes: NamedChange[];
      before: string;
      after: string;
    }
  >();
  const out: NamedChange[] = [];
  const idsOf = new Map<string, TableIds>();
  const tableIds = (id: string) => {
    const table = elements.get(id);
    const ids =
      idsOf.get(id) ??
      (table ? tableHeldIds(table) : { citations: [], footnotes: [], figures: [] });
    idsOf.set(id, ids);
    return ids;
  };
  const usedIn = (id: string) => {
    const keys = used.get(id) ?? new Set<string>();
    used.set(id, keys);
    return keys;
  };
  const heading = (cells: readonly string[] | undefined, labels: readonly string[]) =>
    (cells ?? []).map((cell) => cellWords(cell, labels)).join("\u0000");
  /**
   * The name words added after land just before the table at `at`, a table by its name: none when
   * they would land elsewhere, as after a list the table is inside or in the tab before its own.
   */
  const addBefore = (at: number): string | null => {
    const previous = note.paragraphs[at - 1];
    const element = previous && !previous.table ? elements.get(previous.blockId) : undefined;
    const id = element && enclosingTable(element)?.getAttribute(BLOCK_ID_ATTRIBUTE);
    const table = typeof id === "string" ? note.tables.get(id) : undefined;
    const before = table ? note.paragraphs[table.at] : previous;
    const anchor = before && elements.get(before.blockId);
    const itself = elements.get(note.paragraphs[at]?.blockId ?? "");
    const lands = anchor ? wordsAfter(blocks, anchor, own) : topIndex(blocks, note, elements);
    return itself?.parent === blocks && blocks.toArray().indexOf(itself) === lands
      ? `${before?.name ?? "¶0"}+`
      : null;
  };
  for (const change of changes) {
    const index = change.kind === "add" ? change.after : change.at;
    const paragraph = index === null ? undefined : note.paragraphs[index];
    const element = paragraph && elements.get(paragraph.blockId);
    const table = element && (paragraph.table ? element : enclosingTable(element));
    const tableId = table?.getAttribute(BLOCK_ID_ATTRIBUTE);
    const read = typeof tableId === "string" ? note.tables.get(tableId) : undefined;
    if (index === null || !paragraph || !element || !read || typeof tableId !== "string") {
      out.push(change);
      continue;
    }
    const entry = asked.get(read.at) ?? {
      id: tableId,
      read,
      asks: [],
      removes: [],
      before: "",
      after: "",
    };
    asked.set(read.at, entry);
    const row = paragraph.table
      ? read.rows.length - 1
      : read.rows.findIndex((each) => each.cells.some((cell) => cell.at.includes(index)));
    const name = change.kind === "add" ? `${paragraph.name}+` : paragraph.name;
    if (change.kind === "remove") {
      entry.asks.push(
        paragraph.table
          ? { kind: "remove-table", name }
          : { kind: "remove", name, paragraph: index },
      );
      entry.removes.push(change);
      continue;
    }
    const text = withoutName(change.text);
    if (table) refuseFigureShown(name, tableHeldNodes(table).figures, text);
    const sent = tableTextOf(text);
    if (change.kind === "add") {
      // A table sent after one of its own cells under the same heading row is more of its rows.
      const rows =
        sent?.kind === "rows"
          ? sent.rows
          : sent?.kind === "table" &&
              heading(sent.rows[0], read.labels) ===
                heading(
                  read.rows[0]?.cells.map((cell) => cell.shown),
                  read.labels,
                )
            ? sent.rows.slice(1)
            : null;
      if (rows && row >= 0) entry.asks.push({ kind: "rows", name, row, replace: false, rows });
      else out.push(change);
      continue;
    }
    // The table sent, in whatever shape it comes: a table among words is never words.
    const readHeading = heading(
      read.rows[0]?.cells.map((cell) => cell.shown),
      read.labels,
    );
    const found = sentTableOf(
      text,
      read.rows[0]?.cells.length ?? 0,
      (cells) => heading(cells, read.labels) === readHeading,
    );
    // Sent without its heading row, its first row would become the heading (#3958).
    const headless = (rows: readonly (readonly string[])[]) => {
      const first = heading(rows[0], read.labels);
      return (
        first !== readHeading &&
        read.rows.slice(1).some(
          (each) =>
            heading(
              each.cells.map((cell) => cell.shown),
              read.labels,
            ) === first,
        )
      );
    };
    if ((sent?.kind === "table" && headless(sent.rows)) || (found && headless(found.rows))) {
      throw new ChangeRefused("agents.propose.table", name);
    }
    if (sent?.kind === "table") {
      entry.asks.push({ kind: "table", name, rows: sent.rows, align: sent.align });
    } else if (paragraph.table) {
      if (found) {
        entry.asks.push({ kind: "table", name, rows: found.rows, align: found.align });
        entry.before = found.before;
        entry.after = found.after;
      } else if (sent?.kind === "mixed" && sent.table) {
        throw new ChangeRefused("agents.propose.tableAndText", name);
      } else if (
        sent?.kind === "rows" ||
        sent?.kind === "mixed" ||
        unmadeRows(text) ||
        rowsOfWidth(text, read.rows[0]?.cells.length ?? 0)
      ) {
        throw new ChangeRefused("agents.propose.table", name);
      } else if (paragraph.yours === "removed") {
        entry.asks.push({ kind: "whole", name, text: change.text });
      } else {
        // Words alone sent to a table's name would take the place of all its rows (#4033).
        const before = addBefore(read.at);
        const rows = rowsShown(read.rows);
        throw before === null
          ? new ChangeRefused("agents.propose.tableWordsWithTable", name, null, { rows })
          : new ChangeRefused("agents.propose.tableWords", name, null, { rows, before });
      }
    } else if (found) {
      if (`${found.before}${found.after}`.trim() !== "") {
        throw new ChangeRefused("agents.propose.tableAndText", name);
      }
      entry.asks.push({ kind: "table", name, rows: found.rows, align: found.align });
    } else if (sent?.kind === "rows" && row >= 0) {
      // Rows sent to a cell's name take its row's place: the table's own rows again would be
      // there twice, and body rows in place of the heading row would be its heading (#3958).
      if (row === 0 && sent.rows.length > 1) {
        throw new ChangeRefused("agents.propose.tableHeading", name);
      }
      const others = read.rows
        .filter((_, at) => at > 0 && at !== row)
        .map((each) =>
          heading(
            each.cells.map((cell) => cell.shown),
            read.labels,
          ),
        );
      if (sent.rows.some((cells) => others.includes(heading(cells, read.labels)))) {
        throw new ChangeRefused("agents.propose.tableRowTwice", name);
      }
      entry.asks.push({ kind: "rows", name, row, replace: true, rows: sent.rows });
    } else if (sent?.kind === "mixed" && sent.table) {
      throw new ChangeRefused("agents.propose.tableAndText", name);
    } else {
      // A cell's own rewrite keeps by handle only what its paragraph holds, as its own numbers.
      const own = ownHandles(change.text, tableIds(tableId), heldIds(element));
      const keys = handlesOf(change.text, tableIds(tableId), name);
      if (own === null) {
        const foreign = [...change.text.matchAll(HANDLE)].find(
          (match) => ownHandles(match[0], tableIds(tableId), heldIds(element)) === null,
        );
        refuseHandle(name, foreign?.[0] ?? "");
      }
      for (const key of keys) usedIn(tableId).add(key);
      entry.asks.push({ kind: "cell", name, row });
      out.push({ ...change, text: own });
    }
  }
  const tables: TableRows[] = [];
  for (const { id, read: asRead, asks, removes, before, after } of asked.values()) {
    const named = asks.find((ask) => ask.kind !== "cell")?.name ?? asks[0]?.name ?? "";
    let outcome: ReturnType<typeof tableOutcome>;
    let plan: TablePlan;
    let read = asRead;
    let takeover = false;
    try {
      outcome = tableOutcome(read, asks);
      const sentText =
        outcome.kind === "rows"
          ? [...outcome.rows.flat(), before, after].join("\n")
          : outcome.kind === "whole"
            ? outcome.text
            : "";
      const table = elements.get(id);
      const sentHandles = [...sentText.matchAll(HANDLE)].map((match) =>
        handleKey(match[1] ?? "", Number(match[2])),
      );
      refuseFigureAsWords(
        outcome.kind === "cells" ? named : outcome.name,
        figuresLeft(table ? tableHeldNodes(table).figures : [], sentHandles),
        read.rows.flatMap((each) => each.cells.map((cell) => cell.shown)).join("\n"),
        sentText,
      );
      if (outcome.kind !== "rows") {
        if (outcome.kind === "cells") out.push(...removes);
        else if (outcome.kind === "remove-table") out.push({ kind: "remove", at: read.at });
        else out.push({ kind: "rewrite", at: read.at, text: outcome.text });
        continue;
      }
      plan = planTable(read, outcome.rows, outcome.kept);
      const element = elements.get(id);
      // The run's last word on a table it reshaped: this call takes over the run's changes to its
      // rows and columns there, planned from the table as the User has it (#3958).
      if (
        own &&
        element &&
        note.paragraphs[read.at]?.yours !== "removed" &&
        reshapes(plan) &&
        reshapedBy(element, own)
      ) {
        const held = heldTable(element, read, note, own);
        read = held.read;
        plan = planTable(read, outcome.rows, outcome.kept && held.kept(outcome.kept));
        takeover = true;
      }
    } catch (error) {
      throw tableRefusal(error, named);
    }
    const ids = tableIds(id);
    const keys = [...outcome.rows.flat(), before, after].flatMap((text) =>
      handlesOf(text, ids, outcome.name),
    );
    const twice = keys.find((key, at) => keys.indexOf(key) !== at);
    if (twice) refuseHandle(outcome.name, `[${twice}]`);
    // Each cell kept says what becomes of it, so a cell of more than one paragraph sent without
    // their names is refused however the table is written.
    const works = plan.rows.flatMap((rowPair) =>
      plan.columns.flatMap((columnPair) => {
        if (rowPair.old === null || rowPair.next === null) return [];
        if (columnPair.old === null || columnPair.next === null) return [];
        const cell = read.rows[rowPair.old]?.cells[columnPair.old];
        const sentCell = outcome.rows[rowPair.next]?.[columnPair.next];
        if (!cell || sentCell === undefined) return [];
        const work = cellWork(cell, sentCell, read, note, elements, ids, outcome.name);
        return [{ at: `${rowPair.old},${columnPair.old}`, work }];
      }),
    );
    // A table this run took out reads as gone, so one sent to its name is new rows in its place.
    if (note.paragraphs[read.at]?.yours === "removed") {
      tables.push({
        at: read.at,
        read,
        plan,
        ...outcome,
        rebuilt: new Map(),
        before,
        taken: true,
        takeover: false,
      });
      if (after.trim() !== "") out.push({ kind: "add", after: read.at, text: after });
      continue;
    }
    const rebuilt = new Map<string, readonly string[]>();
    const tableElement = elements.get(id);
    let cellsChanged = false;
    for (const { at, work } of works) {
      if (work.kind === "rebuilt") rebuilt.set(at, work.texts);
      else {
        out.push(...work.changes);
        cellsChanged ||= work.changes.length > 0;
        for (const key of work.used) usedIn(id).add(key);
      }
    }
    if (after.trim() !== "") out.push({ kind: "add", after: read.at, text: after });
    const reshaped =
      rebuilt.size > 0 ||
      plan.rows.some((pair) => pair.old === null || pair.next === null) ||
      plan.columns.some((pair) => pair.old === null || pair.next === null);
    const sentOnlyAlignment =
      !reshaped &&
      !cellsChanged &&
      before.trim() === "" &&
      after.trim() === "" &&
      (outcome.align ?? []).some((align, column) => {
        const old = plan.columns.find((pair) => pair.next === column)?.old ?? null;
        const heading =
          tableElement && old !== null ? readCellAt(tableElement, read, 0, old) : null;
        return align !== null && align !== (heading?.getAttribute("align") ?? null);
      });
    if (sentOnlyAlignment) throw new ChangeRefused("agents.propose.tableAlign", outcome.name);
    if ((reshaped || before.trim() !== "") && tableElement) {
      tables.push({ at: read.at, read, plan, ...outcome, rebuilt, before, taken: false, takeover });
    }
  }
  return { changes: out, tables, used };
}

/**
 * What becomes of a cell a table sent keeps, by its words as sent: nothing when they are as read,
 * its paragraphs' own changes when each keeps only what it holds, or its words written anew
 * (`rebuilt`) when it had none or they keep what another cell holds. A cell of more than one
 * paragraph is sent with their names, as read, for each to keep its own words.
 */
function cellWork(
  cell: ReadCell,
  sent: string,
  read: ReadTable,
  note: NamedNote,
  elements: ReadonlyMap<string, Y.XmlElement>,
  ids: TableIds,
  name: string,
):
  | { kind: "changes"; changes: NamedChange[]; used: string[] }
  | { kind: "rebuilt"; texts: string[] } {
  const keysOf = (text: string) => handlesOf(text, ids, name);
  if (cellWords(sent, read.labels) === cell.shown) {
    return { kind: "changes", changes: [], used: keysOf(cell.shown) };
  }
  const pieces = cellPieces(sent, read.labels);
  const text = cellText(sent, read.labels);
  if (text === "") {
    return {
      kind: "changes",
      changes: cell.at.map((at): NamedChange => ({ kind: "remove", at })),
      used: [],
    };
  }
  if (cell.at.length === 0) return { kind: "rebuilt", texts: [text] };
  const sameNames =
    pieces.length === cell.names.length &&
    pieces.every((piece, at) => piece.name === cell.names[at]);
  if (cell.at.length > 1 && !sameNames) {
    throw new ChangeRefused("agents.propose.tableParagraphs", cell.names[0] ?? name, null, {
      names: cell.names.join(", "),
    });
  }
  const texts = cell.at.length === 1 ? [text] : pieces.map((piece) => piece.text);
  const own = texts.map((each, at) => {
    const paragraph = note.paragraphs[cell.at[at] ?? -1];
    const element = paragraph && elements.get(paragraph.blockId);
    return element ? ownHandles(each, ids, heldIds(element)) : null;
  });
  if (own.some((each) => each === null)) return { kind: "rebuilt", texts };
  return {
    kind: "changes",
    changes: own.flatMap((each, at): NamedChange[] => {
      const paragraph = cell.at[at];
      if (paragraph === undefined || each === null) return [];
      if (readWords([texts[at] ?? ""]) === readWords([cell.parts[at] ?? ""])) return [];
      return each === ""
        ? [{ kind: "remove", at: paragraph }]
        : [{ kind: "rewrite", at: paragraph, text: each }];
    }),
    used: texts.flatMap(keysOf),
  };
}

const delimiterOf = (align: TableAlign) =>
  align === "center" ? ":---:" : align === "right" ? "---:" : align === "left" ? ":---" : "---";

/** One row of cells as a pipe table's heading row, to make its cells' Blocks from. */
const pipeRow = (texts: readonly string[], align: readonly TableAlign[] | null) =>
  `| ${texts.join(" | ")} |\n| ${texts.map((_, at) => delimiterOf(align?.[at] ?? null)).join(" | ")} |`;

/**
 * A cell moved to a new place as one change with its old place's removal: its words and all they
 * hold as they were, its paragraphs with ids of their own. With `own`, the run's requests, it is
 * the cell as the run's reading shows it: what their changes take out isn't in it, and what they
 * put in is its own.
 */
function movedCell(
  cell: Y.XmlElement,
  type: "tableHeader" | "tableCell",
  own?: ReadonlySet<string>,
): NodeJSON {
  const runs = (value: unknown) => {
    const ref = readProposalRef(value);
    return ref !== null && own?.has(ref.request) === true;
  };
  const renewed = (node: NodeJSON): NodeJSON => {
    // Kept whole with their ids: what looks a figure up by its id still finds it (#3958).
    if (
      node.type === CITATION_NODE ||
      node.type === FOOTNOTE_NODE ||
      node.type === CALCULATED_FIGURE_NODE
    ) {
      if (!runs(node.attrs?.[PROPOSAL_ATTRIBUTE])) return node;
      const { [PROPOSAL_ATTRIBUTE]: _, ...rest } = node.attrs ?? {};
      return { ...node, attrs: rest };
    }
    const attrs = Object.fromEntries(
      Object.entries(node.attrs ?? {}).filter(
        ([key]) => key !== BLOCK_ID_ATTRIBUTE && key !== PROPOSAL_ATTRIBUTE,
      ),
    );
    const content = node.content?.flatMap((child): NodeJSON[] => {
      const proposal = readProposalAttribute(child.attrs?.[PROPOSAL_ATTRIBUTE]);
      if (proposal?.kind === "delete" && own?.has(proposal.request)) return [];
      if (child.marks?.some((mark) => mark.type === PROPOSAL_DELETE_MARK && runs(mark.attrs))) {
        return [];
      }
      const marks = child.marks?.filter(
        (mark) => !(mark.type === PROPOSAL_INSERT_MARK && runs(mark.attrs)),
      );
      return [renewed(marks && marks.length > 0 ? { ...child, marks } : omitMarks(child))];
    });
    return { ...node, attrs, ...(content && { content }) };
  };
  return { ...renewed(nodeOf(cell)), type };
}

const omitMarks = ({ marks: _, ...node }: NodeJSON): NodeJSON => node;

/** What a new cell takes from the cells of its column: the cell's look and its paragraphs'. */
interface CellLook {
  cell: Attributes;
  paragraph: Attributes;
}

/** Makes a new cell from its paragraphs' words as sent, keeping by handle what its table holds. */
type CellMaker = (
  texts: readonly string[],
  header: boolean,
  look: CellLook,
  name: string,
) => NodeJSON;

const CELL_LOOK = ["wordLook", "align"];
/** Its column's own: a new cell in another column doesn't take them. */
const COLUMN_LOOK = ["colwidth", "figureColumnRole"];
const PARAGRAPH_LOOK = ["wordLook", "paragraphFormat"];

/**
 * The look a new cell takes from `like`, a cell of its column, or the cell beside it in its row
 * for a cell of a new column (`sameColumn` false), as Word gives an inserted row or column.
 */
function lookOf(like: Y.XmlElement | null, sameColumn: boolean): CellLook {
  const picked = (element: Y.XmlElement | undefined, keys: readonly string[]): Attributes => {
    const attributes: Attributes = element?.getAttributes() ?? {};
    return Object.fromEntries(
      keys.flatMap((key) => (attributes[key] == null ? [] : [[key, attributes[key]]])),
    );
  };
  if (!like) return { cell: {}, paragraph: {} };
  return {
    cell: picked(like, sameColumn ? [...CELL_LOOK, ...COLUMN_LOOK] : CELL_LOOK),
    paragraph: picked(textBlocksOf(like)[0]?.element, PARAGRAPH_LOOK),
  };
}

/** A cell of `read` by its row and place there, as the Note holds it. */
function readCellAt(table: Y.XmlElement, read: ReadTable, row: number, cell: number) {
  const rowElement = table.get(read.rows[row]?.index ?? -1);
  if (!(rowElement instanceof Y.XmlElement)) return null;
  const element = rowElement.get(read.rows[row]?.cells[cell]?.index ?? -1);
  return element instanceof Y.XmlElement ? element : null;
}

/**
 * A plan's rows or columns with what a call adds between two it keeps put among what it takes out
 * there as the User had them: one moved goes before one taken out that came after it, and one new
 * goes with the moved one after it. Whichever of them the User keeps, each stays in an order the
 * User's table or the agent's had it in (#3958).
 */
function inUsersOrder(pairs: readonly Pair[], from: ReadonlyMap<number, number>): Pair[] {
  const ordered: Pair[] = [];
  let gone: number[] = [];
  let added: { next: number; before: number }[] = [];
  const place = () => {
    let first = Number.POSITIVE_INFINITY;
    for (const each of [...added].reverse()) {
      first = Math.min(first, each.before);
      each.before = first;
    }
    for (const { next, before } of added) {
      while (gone.length > 0 && (gone[0] ?? 0) < before) {
        ordered.push({ old: gone.shift() ?? 0, next: null });
      }
      ordered.push({ old: null, next });
    }
    ordered.push(...gone.map((old): Pair => ({ old, next: null })));
    gone = [];
    added = [];
  };
  for (const pair of pairs) {
    if (pair.old === null) {
      added.push({ next: pair.next, before: from.get(pair.next) ?? Number.POSITIVE_INFINITY });
    } else if (pair.next === null) gone.push(pair.old);
    else {
      place();
      ordered.push(pair);
    }
  }
  place();
  return ordered;
}

/**
 * Adds and takes out a table's rows and columns as `work` plans them (#3958), inside the table:
 * each row added, taken out or moved is one change for the User to decide, and so is each
 * column, all its cells. Rows and columns that change in one call are one change: a row added
 * has a cell in each column and a column added one in each row, so either decided apart would
 * leave rows of another width or a cell under another heading. Writes anew the cells `work`
 * rebuilds: what the cells it keeps hold stays as it is. A row or column sent as one taken out,
 * elsewhere, moves there, with all it holds. A table this run took out gets the rows sent in
 * place of its own, as one change. `makers` make new cells from their words: `together` those of
 * one change with what they keep the place of, `apart` the others.
 */
function writeTableRows(
  blocks: Y.XmlFragment,
  table: Y.XmlElement,
  paragraph: NamedParagraph,
  work: TableRows,
  options: ProposeOptions,
  placed: CitingNodes,
  keeps: Keeps,
  makers: { apart: CellMaker; together: CellMaker },
): Y.XmlElement {
  const { read, rows, name } = work;
  const own = options.own;
  const others = [...pendingIn(table)].some(
    (request) => request !== options.request && !own?.has(request),
  );
  if (others) throw new HeldParagraph(paragraph, "waiting");
  const ids = tableHeldIds(table);
  const insertAfter = (
    parent: Y.XmlElement,
    previous: Y.XmlElement | null,
    node: NodeJSON,
    id: string,
    all: string,
  ): Y.XmlElement => {
    const element = createElement({
      ...node,
      attrs: {
        ...node.attrs,
        [PROPOSAL_ATTRIBUTE]: blockProposal({ id, request: options.request }, "insert", all),
      },
    });
    parent.insert(previous ? parent.toArray().indexOf(previous) + 1 : 0, [element]);
    return element;
  };
  // What one change takes out: each part records all of it, in the order the Note holds it
  // (`outOfDateProposals`), once this run's own changes in it are taken back.
  const removing = new Map<string, Y.XmlElement[]>();
  /**
   * Takes the run's own changes out of `parts` (`takeBackOwnIn`), and what those changes put in
   * them goes with them: each part is as the User has it, and a copy of it made before, as the
   * run's reading shows it (`movedCell`), holds the run's words once (#3958).
   */
  const takeBack = (parts: readonly Y.XmlElement[], kept?: ReadonlySet<string>) => {
    if (!own) return;
    const took = new Set<string>();
    for (const part of parts) for (const id of takeBackOwnIn(blocks, part, own, kept)) took.add(id);
    if (took.size === 0) return;
    const goes: Y.XmlElement[] = [];
    const visit = (element: Y.XmlElement) => {
      const proposal = options.opened?.get(element);
      if (proposal && took.has(proposal.id)) goes.push(element);
      else for (const child of element.toArray()) if (child instanceof Y.XmlElement) visit(child);
    };
    for (const part of parts) visit(part);
    for (const element of goes) {
      const parent = element.parent;
      if (!(parent instanceof Y.XmlElement)) continue;
      tallyCiting(placed, element, options.request, -1);
      parent.delete(parent.toArray().indexOf(element), 1);
    }
    for (const [id, elements] of removing) {
      removing.set(
        id,
        elements.filter((element) => !goes.includes(element)),
      );
    }
  };
  const toRemove = (element: Y.XmlElement | null, id: string) => {
    if (!element) return;
    removing.set(id, [...(removing.get(id) ?? []), element]);
  };
  // Taken out again, what only the run put in goes, as it was never in the Note: no part of a
  // removal recorded here, as the Note won't hold it (#3958).
  const vanish: Y.XmlElement[] = [];
  const textOf = (element: Y.XmlElement) =>
    element.nodeName === "tableRow"
      ? element
          .toArray()
          .map((cell) =>
            cell instanceof Y.XmlElement && !vanish.includes(cell) ? targetText(cell) : "",
          )
          .join("")
      : targetText(element);
  const allOf = (id: string) => (removing.get(id) ?? []).map(textOf).join("");
  const removeAll = () => {
    const parts = [...removing.values()].flat();
    // The run's change with parts in the rest of the table, a column it took out, stays (#3958).
    takeBack(parts, pendingBeside(table, new Set(parts)));
    for (const [id, elements] of removing) {
      const all = allOf(id);
      for (const element of elements) {
        tallyCiting(placed, element, options.request, -1);
        setProposal(element, blockProposal({ id, request: options.request }, "delete", all));
      }
    }
  };
  const moved = (from: Y.XmlElement | null, header: boolean): NodeJSON => {
    if (!from) throw new Error(`A cell of ${name} to move isn't in the Note.`);
    for (const key of handlesHeldIn(from, ids)) keeps.named.add(key);
    tallyCiting(placed, from, "", 1);
    return movedCell(from, header ? "tableHeader" : "tableCell", own);
  };
  const cellOf = (row: Y.XmlElement | undefined, at: number) => {
    const cell = row?.toArray().filter((child) => child instanceof Y.XmlElement)[at];
    return cell instanceof Y.XmlElement ? cell : null;
  };
  // While one change waits, every row has as many cells as the others, or the editor fills a
  // short row with cells of its own: a row it takes out has the cells it adds to the other rows,
  // empty, and a row it adds the ones it takes out of them, to go with it either way.
  const blank = (header: boolean, id: string, kind: "insert" | "delete"): NodeJSON => ({
    type: header ? "tableHeader" : "tableCell",
    attrs: {
      colspan: 1,
      rowspan: 1,
      [PROPOSAL_ATTRIBUTE]: blockProposal({ id, request: options.request }, kind, allOf(id)),
    },
    content: [{ type: "paragraph" }],
  });

  if (work.taken) {
    if (own && takenOutBy(table, own)) table.removeAttribute(PROPOSAL_ATTRIBUTE);
    const old = table
      .toArray()
      .filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);
    const id = options.newId();
    for (const row of old) toRemove(row, id);
    removeAll();
    const all = allOf(id);
    const width = (row: Y.XmlElement) =>
      row.toArray().filter((child) => child instanceof Y.XmlElement).length;
    const oldWidth = Math.max(0, ...old.map(width));
    const newWidth = Math.max(0, ...rows.map((cells) => cells.length));
    for (const [at, row] of old.entries()) {
      for (let column = width(row); column < newWidth; column++) {
        row.push([createElement(blank(at === 0, id, "insert"))]);
      }
    }
    let previous = old.at(-1) ?? null;
    for (const [at, cells] of rows.entries()) {
      const like = at === 0 ? old[0] : (old[1] ?? old[0]);
      const content = [
        ...cells.map((text, column) =>
          makers.together(
            [cellText(text, read.labels)],
            at === 0,
            lookOf(cellOf(like, column), true),
            name,
          ),
        ),
        ...Array.from({ length: Math.max(0, oldWidth - cells.length) }, () =>
          blank(at === 0, id, "delete"),
        ),
      ];
      previous = insertAfter(table, previous, { type: "tableRow", content }, id, all);
    }
    return table;
  }

  const rowElements = read.rows.map((row) => {
    const element = table.get(row.index);
    return element instanceof Y.XmlElement ? element : null;
  });
  // Found before any cell is put in: a cell put in before another moves it along its row.
  const grid = read.rows.map((row, at) =>
    row.cells.map((_, place) => readCellAt(table, read, at, place)),
  );
  const cellAt = (row: number, cell: number) => grid[row]?.[cell] ?? null;
  const sentWords = (row: number, column: number) =>
    cellWords(rows[row]?.[column] ?? "", read.labels);
  // A row or column taken out and one added with its words in the columns or rows both keep is a
  // move: its removal and its new place are one change, and its cells go there whole, with all
  // they hold, a check mark too, beside the cells of a column or row put in or taken out.
  const moves = (
    pairs: readonly Pair[],
    across: readonly Pair[],
    same: (old: number, next: number, other: { old: number; next: number }) => boolean,
  ) => {
    const from = new Map<number, number>();
    const kept = across.flatMap((pair) =>
      pair.old !== null && pair.next !== null ? [{ old: pair.old, next: pair.next }] : [],
    );
    if (kept.length === 0) return from;
    const gone = pairs.flatMap((pair) => (pair.next === null ? [pair.old] : []));
    const taken = new Set<number>();
    for (const pair of pairs) {
      if (pair.old !== null) continue;
      const old = gone.find(
        (each) => !taken.has(each) && kept.every((other) => same(each, pair.next, other)),
      );
      if (old === undefined) continue;
      taken.add(old);
      from.set(pair.next, old);
    }
    return from;
  };
  const rowMoves = moves(
    work.plan.rows,
    work.plan.columns,
    (old, next, column) =>
      read.rows[old]?.holds !== true &&
      sentWords(next, column.next) === read.rows[old]?.cells[column.old]?.shown,
  );
  const columnMoves = moves(
    work.plan.columns,
    work.plan.rows,
    (old, next, row) => sentWords(row.next, next) === read.rows[row.old]?.cells[old]?.shown,
  );
  const plan = {
    rows: inUsersOrder(work.plan.rows, rowMoves),
    columns: inUsersOrder(work.plan.columns, columnMoves),
  };
  // Taken over, the run's rows and columns here are one change: this call's (#3958).
  const together = work.takeover || reshapesBoth(plan) ? options.newId() : null;
  /** What the run put in, opened, or the User's cell in the place of a column it put in. */
  const runs = (element: Y.XmlElement | null) =>
    work.takeover &&
    element !== null &&
    (options.opened?.has(element) === true || options.besides?.has(element) === true);
  const runsRow = (old: number) => runs(rowElements[old] ?? null);
  const runsColumn = (old: number) =>
    work.takeover && read.rows.every((_, row) => runsRow(row) || runs(cellAt(row, old)));
  const besideAdded: Y.XmlElement[] = [];
  const make = together ? makers.together : makers.apart;
  // A new cell looks like its column's cells in the row nearest it, or, in a new column, like the
  // cell before it in its row.
  const lookAt = (row: number | null, place: number): CellLook => {
    if (row === null) return lookOf(null, true);
    const column = plan.columns[place];
    if (column?.old != null) return lookOf(cellAt(row, column.old), true);
    const beside = [...plan.columns.slice(0, place).reverse(), ...plan.columns.slice(place + 1)];
    const old = beside.find((pair) => pair.old !== null)?.old ?? null;
    return lookOf(old === null ? null : cellAt(row, old), false);
  };
  const madeCell = (next: number, place: number, header: boolean, like: number | null) =>
    make(
      [cellText(rows[next]?.[plan.columns[place]?.next ?? -1] ?? "", read.labels)],
      header,
      lookAt(like, place),
      name,
    );

  for (const [at, texts] of work.rebuilt) {
    const [row = -1, place = -1] = at.split(",").map(Number);
    const element = cellAt(row, place);
    if (!element) throw new Error(`A cell of ${name} to write isn't in the Note.`);
    const made = makers.apart(texts, row === 0, lookOf(element, true), name);
    const id = options.newId();
    // What it takes out is the cell as the User has it: the run's own change there taken back first.
    takeBack(element.toArray().filter((child) => child instanceof Y.XmlElement));
    const old = element.toArray().filter((child) => child instanceof Y.XmlElement);
    const all = old.map((child) => targetText(child)).join("");
    let previous: Y.XmlElement | null = null;
    for (const node of made.content ?? []) previous = insertAfter(element, previous, node, id, all);
    for (const child of old) {
      tallyCiting(placed, child, options.request, -1);
      setProposal(child, blockProposal({ id, request: options.request }, "delete", all));
    }
  }

  /** Each row's or column's change by its old place when taken out, by its new place when added. */
  const idsOf = (pairs: readonly Pair[], from: ReadonlyMap<number, number>) => {
    const gone = new Map<number, string>();
    const added = new Map<number, string>();
    for (const pair of pairs) {
      if (pair.old !== null && pair.next === null) gone.set(pair.old, together ?? options.newId());
    }
    for (const pair of pairs) {
      if (pair.old !== null) continue;
      const source = from.get(pair.next);
      added.set(
        pair.next,
        (source !== undefined && gone.get(source)) || together || options.newId(),
      );
    }
    return { gone, added };
  };
  const rowIds = idsOf(plan.rows, rowMoves);
  const columnIds = idsOf(plan.columns, columnMoves);
  const idOf = (ids: Map<number, string>, at: number) => {
    const id = ids.get(at);
    if (id === undefined) throw new Error(`No change for a part of ${name}.`);
    return id;
  };

  for (const pair of plan.rows) {
    if (pair.old === null) continue;
    if (pair.next === null) {
      const row = rowElements[pair.old] ?? null;
      if (row && runsRow(pair.old)) vanish.push(row);
      else toRemove(row, idOf(rowIds.gone, pair.old));
      continue;
    }
    for (const column of plan.columns) {
      if (column.old === null || column.next !== null || runsColumn(column.old)) continue;
      const cell = cellAt(pair.old, column.old);
      // In a row the run put in, which this call adds whole, a cell is taken out with its column
      // only while the row waits: no part of what that change takes out (`outOfDateProposals`).
      if (cell && runsRow(pair.old)) besideAdded.push(cell);
      else toRemove(cell, idOf(columnIds.gone, column.old));
    }
  }
  for (const column of plan.columns) {
    if (column.old === null || column.next !== null || !runsColumn(column.old)) continue;
    for (const [row] of read.rows.entries()) {
      const cell = cellAt(row, column.old);
      if (!cell) continue;
      // The User's words in a column the run put in and takes out again stay theirs to decide.
      if (options.besides?.has(cell) && targetText(cell) !== "") {
        throw new HeldParagraph(paragraph, "waiting");
      }
      vanish.push(cell);
    }
  }
  // Read before anything is put in or marked: a moved row or cell is a copy of it as it was.
  const copies = new Map<Y.XmlElement, NodeJSON>();
  const copyOf = (element: Y.XmlElement | null, header: boolean) => {
    if (!element) return moved(element, header);
    const copy = copies.get(element) ?? moved(element, header);
    copies.set(element, copy);
    return copy;
  };
  for (const pair of plan.rows) {
    if (pair.old === null || pair.next === null) continue;
    for (const column of plan.columns) {
      if (column.old !== null || column.next === null) continue;
      const from = columnMoves.get(column.next);
      if (from !== undefined) copyOf(cellAt(pair.old, from), pair.old === 0);
    }
  }
  for (const pair of plan.rows) {
    if (pair.old !== null || pair.next === null) continue;
    const from = rowMoves.get(pair.next);
    if (from === undefined) continue;
    for (const column of plan.columns) {
      if (column.old !== null) copyOf(cellAt(from, column.old), false);
    }
  }
  removeAll();

  const headingAdded = new Map<Y.XmlElement, Y.XmlElement | null>();
  for (const pair of plan.rows) {
    if (pair.old === null) continue;
    const element = rowElements[pair.old];
    if (!element) continue;
    let previous: Y.XmlElement | null = null;
    for (const [place, column] of plan.columns.entries()) {
      if (column.old !== null) {
        previous = cellAt(pair.old, column.old);
        continue;
      }
      if (column.next === null) continue;
      if (pair.next === null) {
        if (together && !runsRow(pair.old))
          previous = insertAfter(
            element,
            previous,
            blank(false, together, "insert"),
            together,
            allOf(together),
          );
        continue;
      }
      const from = columnMoves.get(column.next);
      const source = from === undefined ? null : cellAt(pair.old, from);
      const node = source
        ? copyOf(source, pair.old === 0)
        : madeCell(pair.next, place, pair.old === 0, pair.old);
      const id = idOf(columnIds.added, column.next);
      previous = insertAfter(element, previous, node, id, allOf(id));
      if (pair.old === 0) headingAdded.set(previous, source);
    }
  }
  // A new row looks like the row before it, or the first row of the table's body after it.
  const bodyRows = plan.rows.flatMap((pair, at) =>
    pair.old !== null && pair.old > 0 ? [{ at, old: pair.old }] : [],
  );
  const likeRow = (at: number) =>
    ([...bodyRows].reverse().find((row) => row.at < at) ?? bodyRows.find((row) => row.at > at))
      ?.old ?? null;
  const rowsAdded = new Map<Y.XmlElement, Y.XmlElement | null>();
  let previous: Y.XmlElement | null = null;
  for (const [at, pair] of plan.rows.entries()) {
    if (pair.old !== null) {
      previous = rowElements[pair.old] ?? previous;
      continue;
    }
    const from = rowMoves.get(pair.next);
    const content = plan.columns.flatMap((column, place) => {
      if (column.next === null) {
        const gone = column.old !== null && runsColumn(column.old);
        return together && !gone ? [blank(false, together, "delete")] : [];
      }
      if (from !== undefined && column.old !== null)
        return [copyOf(cellAt(from, column.old), false)];
      return [madeCell(pair.next, place, false, likeRow(at))];
    });
    const id = idOf(rowIds.added, pair.next);
    previous = insertAfter(table, previous, { type: "tableRow", content }, id, allOf(id));
    rowsAdded.set(previous, from === undefined ? null : (rowElements[from] ?? null));
  }
  if (work.takeover && together) {
    const all = allOf(together);
    for (const cell of besideAdded) {
      setProposal(cell, blockProposal({ id: together, request: options.request }, "delete", all));
    }
    for (const element of vanish) {
      const parent = element.parent;
      if (!(parent instanceof Y.XmlElement) || removedFromNote(element)) continue;
      tallyCiting(placed, element, options.request, -1);
      parent.delete(parent.toArray().indexOf(element), 1);
    }
    // What the run put in and this call keeps is this call's to add now, and so is an empty cell
    // of the User's in its place: the decision that takes the run's column out takes it too.
    const runsCell = (cell: Y.XmlElement) =>
      options.opened?.has(cell) === true ||
      (options.besides?.has(cell) === true && targetText(cell) === "");
    const proposal = blockProposal({ id: together, request: options.request }, "insert", all);
    for (const row of table.toArray()) {
      if (!(row instanceof Y.XmlElement)) continue;
      const rowAdded = options.opened?.has(row) === true && !row.getAttribute(PROPOSAL_ATTRIBUTE);
      if (rowAdded) setProposal(row, proposal);
      for (const cell of row.toArray()) {
        if (!(cell instanceof Y.XmlElement)) continue;
        const now = readProposalAttribute(cell.getAttribute(PROPOSAL_ATTRIBUTE));
        if (rowAdded && now?.id === together && now.kind === "insert") {
          cell.removeAttribute(PROPOSAL_ATTRIBUTE);
        } else if (!rowAdded && !now && runsCell(cell)) setProposal(cell, proposal);
      }
    }
    return table;
  }
  const heading = rowElements[0];
  if (own && own.size > 0 && heading) {
    const shown = {
      rows: new Set(rowElements.filter((row): row is Y.XmlElement => row !== null)),
      heading: new Set((grid[0] ?? []).filter((cell): cell is Y.XmlElement => cell !== null)),
    };
    squareUp(table, heading, shown, headingAdded, rowsAdded, options.request);
  }
  return table;
}

/** The Proposals in a table outside some of its rows and cells, by id. */
function pendingBeside(table: Y.XmlElement, parts: ReadonlySet<Y.XmlElement>): Set<string> {
  const ids = new Set<string>();
  const visit = (parent: Y.XmlElement) => {
    for (const child of parent.toArray()) {
      if (!(child instanceof Y.XmlElement) || parts.has(child)) continue;
      const proposal = readProposalAttribute(child.getAttribute(PROPOSAL_ATTRIBUTE));
      if (proposal) ids.add(proposal.id);
      if (child.nodeName === "tableRow") visit(child);
      else for (const ref of pendingProposals(child)) ids.add(ref.id);
    }
  };
  visit(table);
  return ids;
}

/**
 * Rows and cells this run took out read as gone, but wait in the Note until it ends (#3958). A
 * row of them gets the cells of the columns `request` adds, and the marks of those it takes out,
 * and a row it adds gets a cell, waiting with theirs, in each column of them: every row stays as
 * wide as the others whichever change is decided first, and the editor puts in no cells of its
 * own. `headingAdded` and `rowsAdded` are what `request` put in, each with the cell or row it
 * moved there; the cells of a row that moved go with it.
 */
function squareUp(
  table: Y.XmlElement,
  heading: Y.XmlElement,
  shown: { rows: ReadonlySet<Y.XmlElement>; heading: ReadonlySet<Y.XmlElement> },
  headingAdded: ReadonlyMap<Y.XmlElement, Y.XmlElement | null>,
  rowsAdded: ReadonlyMap<Y.XmlElement, Y.XmlElement | null>,
  request: string,
): void {
  const elementsIn = (parent: Y.XmlElement) =>
    parent.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);
  const proposalOf = (element: Y.XmlElement) =>
    readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
  const columns = elementsIn(heading);
  let count = 0;
  // Each heading cell's place among those there before `request`, null for one it put in.
  const before = columns.map((cell) => (headingAdded.has(cell) ? null : count++));
  const cellWith = (proposal: ProposalAttribute, from: Y.XmlElement | undefined) => {
    const node: NodeJSON = from
      ? movedCell(from, "tableCell")
      : { type: "tableCell", attrs: { colspan: 1, rowspan: 1 }, content: [{ type: "paragraph" }] };
    return createElement({ ...node, attrs: { ...node.attrs, [PROPOSAL_ATTRIBUTE]: proposal } });
  };
  for (const row of elementsIn(table)) {
    if (row === heading || shown.rows.has(row)) continue;
    if (rowsAdded.has(row)) {
      const moved = rowsAdded.get(row);
      const from = moved ? elementsIn(moved) : [];
      for (const [at, cell] of columns.entries()) {
        const proposal = proposalOf(cell);
        if (before[at] === null || shown.heading.has(cell) || !proposal) continue;
        row.insert(Math.min(at, row.length), [cellWith(proposal, from[at])]);
      }
      continue;
    }
    const cells = elementsIn(row);
    for (const [at, cell] of columns.entries()) {
      const proposal = proposalOf(cell);
      const place = before[at];
      if (proposal?.request !== request) continue;
      if (place === null) {
        const moved = headingAdded.get(cell);
        const from = moved ? cells[before[columns.indexOf(moved)] ?? -1] : undefined;
        row.insert(Math.min(at, row.length), [cellWith(proposal, from)]);
      } else if (proposal.kind === "delete" && place !== undefined) {
        const own = cells[place];
        if (own && !proposalOf(own)) setProposal(own, proposal);
      }
    }
  }
}

/** Whether a plan adds or takes out both rows and columns, which are then one change. */
function reshapesBoth(plan: TablePlan): boolean {
  const changes = (pairs: readonly Pair[]) =>
    pairs.some((pair) => pair.old === null || pair.next === null);
  return changes(plan.rows) && changes(plan.columns);
}

/** What `proposeNamed` wrote: how many changes wait, what they leave uncited, and what was left out. */
interface Written {
  waiting: number;
  uncited: UncitedSentence[];
  refused: VisualRefused[];
}

const CHART_FENCE_LINE = /^ {0,3}(?:`{3,}|~{3,})[ \t]*chart\b/m;

const holdsVisual = (text: string) =>
  holdPictures(text).pictures.length > 0 || CHART_FENCE_LINE.test(text);
