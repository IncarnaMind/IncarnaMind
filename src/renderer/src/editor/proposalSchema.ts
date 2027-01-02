import { Extension, Mark } from "@tiptap/core";
import type { Fragment, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { ReplaceAroundStep, ReplaceStep } from "@tiptap/pm/transform";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import {
  CALCULATED_FIGURE_NODE,
  NOTE_BLOCK_TYPES,
  NOTE_TAB_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_ATOM_NODE,
  WORD_CHANGE_ID,
} from "../../../core/api";
import { LIST_ITEMS, LISTS } from "../../../shared/emptiedLists";
import { ySyncOf } from "../../../shared/markKeys";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { proposalRollbackUndoPlugin } from "./proposalRollbackUndo";
import { carryEscapedProposalText, isLocalEdit, ownProposalMarksPlugin } from "./proposalTyping";
import { proposalTypingLookPlugin } from "./proposalTypingLook";

/**
 * The node types that can carry a `proposal` attribute: every Block of a Note, and a tab's start
 * (#3414), which a Proposal adds or removes whole, with a list item, a table's row or cell (#3958),
 * a comparison table, and the inline nodes it adds or removes in a text, a calculated figure among
 * them (see `PROPOSAL_ATTRIBUTE`).
 */
export const PROPOSAL_NODE_TYPES = [
  ...NOTE_BLOCK_TYPES,
  NOTE_TAB_NODE,
  "listItem",
  "taskItem",
  "tableRow",
  "tableHeader",
  "tableCell",
  "comparisonTable",
  "citation",
  "footnote",
  "inlineMath",
  "hardBreak",
  CALCULATED_FIGURE_NODE,
  WORD_ATOM_NODE,
] as const;

/**
 * The Proposal a mark belongs to, and the text it changes (`ProposalRef`):
 * kept in the Mind, never read from pasted HTML.
 */
const refAttributes = () => ({
  id: { default: null, parseHTML: () => null, renderHTML: () => ({}) },
  request: { default: null, parseHTML: () => null, renderHTML: () => ({}) },
  target: { default: null, parseHTML: () => null, renderHTML: () => ({}) },
});

/** A change's class, and `proposal-theirs` for someone's from a Word file (#108): their words aren't AI text. */
const changeClass = (kind: string, id: string | undefined) =>
  id?.startsWith(WORD_CHANGE_ID) ? `${kind} proposal-theirs` : kind;

/**
 * Words a Proposal adds, drawn as an insertion: underlined, in the Answer's
 * ink. Not inclusive, so what the User types beside it is their own.
 */
export const ProposalInsert = Mark.create({
  name: PROPOSAL_INSERT_MARK,
  inclusive: false,
  excludes: `${PROPOSAL_INSERT_MARK} ${PROPOSAL_DELETE_MARK}`,
  addAttributes: refAttributes,
  // A copied Proposal pastes as plain text: a Proposal waits only where the AI made it.
  parseHTML: () => [],
  renderHTML({ mark }) {
    const ref = readProposalRef(mark.attrs);
    return [
      "ins",
      { class: changeClass("proposal-insert", ref?.id), "data-proposal-id": ref?.id ?? "" },
      0,
    ];
  },
  // Each change under a key of its own in the editor's Yjs sync (patches/y-tiptap/marks.mjs, #2996).
  extendMarkSchema: (extension) =>
    extension.name === PROPOSAL_INSERT_MARK ? ySyncOf(PROPOSAL_INSERT_MARK) : {},
});

/** Words a Proposal removes, kept until it is resolved, drawn struck. */
export const ProposalDelete = Mark.create({
  name: PROPOSAL_DELETE_MARK,
  inclusive: false,
  excludes: `${PROPOSAL_INSERT_MARK} ${PROPOSAL_DELETE_MARK}`,
  addAttributes: refAttributes,
  parseHTML: () => [],
  renderHTML({ mark }) {
    const ref = readProposalRef(mark.attrs);
    return [
      "del",
      { class: changeClass("proposal-delete", ref?.id), "data-proposal-id": ref?.id ?? "" },
      0,
    ];
  },
  extendMarkSchema: (extension) =>
    extension.name === PROPOSAL_DELETE_MARK ? ySyncOf(PROPOSAL_DELETE_MARK) : {},
});

/** Blocks that hold others: a Block the User adds inside one keeps it as it is. */
const HOLDERS: ReadonlySet<string> = new Set([...LISTS, ...LIST_ITEMS, "blockquote"]);

/**
 * A Block with no text: an empty paragraph or heading, or a list item or quote of only those. A
 * tab's start holds none, ever: it is decided with the Block after it (#3414).
 */
const blank = (node: ProseMirrorNode): boolean =>
  node.type.name !== NOTE_TAB_NODE &&
  (node.isTextblock
    ? node.content.size === 0
    : HOLDERS.has(node.type.name) &&
      node.childCount > 0 &&
      Array.from({ length: node.childCount }, (_, index) => node.child(index)).every(blank));

const proposalBlocksTypedKey = new PluginKey<boolean>("proposalBlocksTyped");

function holdsInsertBlock(content: Fragment): boolean {
  let found = false;
  content.descendants((node) => {
    if (found || !node.isBlock) return false;
    found = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE])?.kind === "insert";
    return !found;
  });
  return found;
}

/** Whether `tr` may bring a Block a Proposal adds: from the Mind's document, or in what it puts in. */
function mayBringInsertBlock(tr: Transaction): boolean {
  if (tr.getMeta(ySyncPluginKey)?.isChangeOrigin) return true;
  return tr.steps.some((step) =>
    step instanceof ReplaceStep || step instanceof ReplaceAroundStep
      ? holdsInsertBlock(step.slice.content)
      : true,
  );
}

/** The `proposal` attribute of whole Blocks and inline nodes a Proposal adds or removes. */
export const ProposalAttributes = Extension.create({
  name: "proposalAttributes",

  addGlobalAttributes() {
    return [
      {
        types: [...PROPOSAL_NODE_TYPES],
        attributes: {
          [PROPOSAL_ATTRIBUTE]: {
            default: null,
            parseHTML: () => null,
            renderHTML: (attributes: Record<string, unknown>) => {
              const value = readProposalAttribute(attributes[PROPOSAL_ATTRIBUTE]);
              return value ? { "data-proposal": value.kind, "data-proposal-id": value.id } : {};
            },
          },
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    return [
      ownProposalMarksPlugin(),
      proposalTypingLookPlugin(),
      proposalRollbackUndoPlugin(),
      new Plugin<boolean>({
        key: proposalBlocksTypedKey,
        state: {
          init: (_config, state) => holdsInsertBlock(state.doc.content),
          apply(tr, held, _oldState, state) {
            if (!tr.docChanged || (!held && !mayBringInsertBlock(tr))) return held;
            return holdsInsertBlock(state.doc.content);
          },
        },
        // Enter at an edge of a Block the assistant proposes makes an empty one that would carry
        // its Proposal: it is the User's, as words typed beside a Proposal are (#202). AI text
        // moved out of a pending Block carries its Proposal mark so rollback drops it cleanly (#4392).
        appendTransaction(transactions, before, state) {
          const local = transactions.filter(isLocalEdit);
          if (local.length === 0) return null;
          const inserts = proposalBlocksTypedKey.getState(before) === true;
          const splits = local.some((each) =>
            each.steps.some(
              (step) =>
                step instanceof ReplaceStep &&
                step.from === step.to &&
                step.slice.openStart > 0 &&
                step.slice.openEnd > 0,
            ),
          );
          const at = before.selection.$from;
          let removal: ReturnType<typeof readProposalAttribute> = null;
          if (
            splits &&
            before.selection.empty &&
            at.parent.isTextblock &&
            (at.parentOffset === 0 || at.parentOffset === at.parent.content.size)
          ) {
            for (let depth = at.depth; depth > 0; depth--) {
              const proposal = readProposalAttribute(at.node(depth).attrs[PROPOSAL_ATTRIBUTE]);
              if (proposal?.kind === "delete") {
                removal = proposal;
                break;
              }
            }
          }
          if (!inserts && !removal) return null;
          const oldEmpty = new Set<string>();
          const emptyKey = (node: ProseMirrorNode, pos: number, id: string, request: string) =>
            JSON.stringify([pos, node.type.name, id, request]);
          if (removal)
            before.doc.descendants((node, pos) => {
              const proposal = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
              if (node.isBlock && proposal?.kind === "delete" && blank(node)) {
                const mapped = transactions.reduce(
                  (value, each) => each.mapping.map(value, 1),
                  pos,
                );
                oldEmpty.add(emptyKey(node, mapped, proposal.id, proposal.request));
                return false;
              }
              return true;
            });
          let tr: Transaction | null = null;
          state.doc.descendants((node, pos) => {
            if (!node.isBlock) return false;
            const proposal = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
            if (!proposal) return true;
            if (!blank(node)) return true;
            if (proposal.kind === "insert" && !inserts) return false;
            if (
              proposal.kind === "delete" &&
              (!removal ||
                proposal.id !== removal.id ||
                proposal.request !== removal.request ||
                oldEmpty.has(emptyKey(node, pos, proposal.id, proposal.request)))
            )
              return false;
            tr = (tr ?? state.tr).setNodeAttribute(pos, PROPOSAL_ATTRIBUTE, null);
            return false;
          });
          return inserts ? carryEscapedProposalText(transactions, before, state, tr) : tr;
        },
      }),
    ];
  },
});
