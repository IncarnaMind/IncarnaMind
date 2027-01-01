import type * as Y from "yjs";
import type { NodeJSON } from "../../../shared/blockJson";
import { proposalRequestOf, readProposalAttribute } from "../../../shared/proposals";
import { PROPOSAL_ATTRIBUTE, WORD_CHANGE_ID } from "../../api";
import { isWordChange, type Pendings, type ReviewReading } from "../../mindText";
import { type Counterpart, changesWithin, importedChangesWithin, nodePendings } from "./mind";
import { alignTokens, type Token } from "./paragraph";

/** A resolved inner change can leave the Block's fingerprint unchanged (#858). */
export function changesResolvedOrMade(
  doc: Y.Doc,
  element: Y.XmlElement,
  imported: NodeJSON | undefined,
): boolean {
  if (!imported) return false;
  const now = changesWithin(element);
  const before = [...importedChangesWithin(imported)].filter(
    ([, id]) => proposalRequestOf(doc, id) !== null,
  );
  return before.length !== now.size || before.some(([key]) => !now.has(key));
}

/** Someone's tracked changes from the file still waiting anywhere in the Note. */
export function waitingWordChangesOf(
  counterparts: readonly { kind: string; node: NodeJSON; pending: Pendings }[],
  tokensOf: (node: NodeJSON) => readonly Token[],
): Set<string> {
  const ids = new Set<string>();
  const add = ({ inserted, deleted }: Pendings) => {
    if (isWordChange(inserted)) ids.add(inserted.id);
    if (isWordChange(deleted)) ids.add(deleted.id);
  };
  for (const each of counterparts) {
    add(each.pending);
    if (each.kind === "paragraph") for (const token of tokensOf(each.node)) add(token.pending);
  }
  return ids;
}

const isUserToken = (token: Token | undefined): boolean =>
  token !== undefined && (!token.pending.inserted || isWordChange(token.pending.inserted));

/**
 * Mutates `tokens` in-place to attach pushed-down opposite-kind Word changes (when an enclosing
 * `<w:trPr>`/`<w:tcPr>` mark is stripped) while preserving `Token` object identities already held
 * by `Review.mark()`.
 */
export function applyPushDownInPlace(
  tokens: readonly Token[],
  pending: Pendings,
  pushDown: { del?: boolean; ins?: boolean } | undefined,
  typed?: ReadonlySet<number>,
): void {
  if (!pushDown?.del && !pushDown?.ins) return;
  const inserted = isWordChange(pending.inserted) ? pending.inserted : undefined;
  const deleted = isWordChange(pending.deleted) ? pending.deleted : undefined;
  for (let at = 0; at < tokens.length; at++) {
    if (typed?.has(at)) continue;
    const token = tokens[at] as Token;
    if (token.kind === "special") continue;
    const addDel =
      pushDown.del &&
      deleted &&
      isWordChange(token.pending.inserted) &&
      !isWordChange(token.pending.deleted);
    const addIns =
      pushDown.ins &&
      inserted &&
      isWordChange(token.pending.deleted) &&
      !isWordChange(token.pending.inserted);
    if (!addDel && !addIns) continue;
    token.pending = {
      ...token.pending,
      ...(addIns && { inserted }),
      ...(addDel && { deleted }),
    };
  }
}

/**
 * Applies an enclosing Word change (and any pushed-down opposite-kind change) in place to
 * tokens in `range` carried out of an imported paragraph into a split paragraph, leaving
 * newly typed tokens outside `range` untouched.
 */
export function applyCarriedPending(
  tokens: readonly Token[],
  range: { from: number; to: number },
  pending: Pendings,
  pushDown: { del?: boolean; ins?: boolean } | undefined,
): void {
  const inserted = isWordChange(pending.inserted) ? pending.inserted : undefined;
  const deleted = isWordChange(pending.deleted) ? pending.deleted : undefined;
  if (!inserted && !deleted) return;
  const typed = new Set<number>();
  for (let at = 0; at < tokens.length; at++) {
    if (at < range.from || at >= range.to) {
      typed.add(at);
      continue;
    }
    const token = tokens[at] as Token;
    if (
      token.kind === "special" ||
      isWordChange(token.pending.inserted) ||
      isWordChange(token.pending.deleted)
    )
      continue;
    token.pending = {
      ...(inserted && { inserted }),
      ...(deleted && { deleted }),
      ...token.pending,
    };
  }
  applyPushDownInPlace(tokens, pending, pushDown, typed);
}

/**
 * Aligns a paragraph's current tokens against its imported base under an enclosing Word change
 * (`pending`), returning both the tokens with the enclosing change applied (leaving User-typed
 * tokens unmarked) and whether any User-typed token stands in the paragraph.
 */
export function wordChangeTokens(
  tokens: Token[],
  pending: Pendings,
  base?: () => readonly Token[],
  pushDown?: { del?: boolean; ins?: boolean },
): { tokens: Token[]; hasTyped: boolean; typed: ReadonlySet<number> } {
  const inserted = isWordChange(pending.inserted) ? pending.inserted : undefined;
  const deleted = isWordChange(pending.deleted) ? pending.deleted : undefined;
  if (!inserted && !deleted) {
    if (!base) return { tokens, hasTyped: false, typed: new Set() };
    const typed = new Set(
      alignTokens(base(), tokens).flatMap((each) => (each.step === "insert" ? [each.y] : [])),
    );
    return { tokens, hasTyped: typed.size > 0, typed };
  }
  const withPushDown = (list: Token[], typedSet: ReadonlySet<number>): Token[] => {
    applyPushDownInPlace(list, pending, pushDown, typedSet);
    return list;
  };
  const changed = tokens.map((token) =>
    token.kind === "special" ||
    isWordChange(token.pending.inserted) ||
    isWordChange(token.pending.deleted)
      ? token
      : {
          ...token,
          pending: {
            ...(inserted && { inserted }),
            ...(deleted && { deleted }),
            ...token.pending,
          },
        },
  );
  if (!base) return { tokens: withPushDown(changed, new Set()), hasTyped: false, typed: new Set() };
  const baseList = base();
  // Exact prefix/suffix match handles typing directly at the edge of an absorbed Word token
  // without a space, while word-level alignTokens prevents a replaced figure from inheriting
  // scattered digits' deletion marks from the old figure (#5192). Exclude tokens that already
  // carry a pending insertion (e.g. an AI insertion) and never split a single word or figure
  // (e.g. 1200 -> 12000 or 91200 stays whole-token aligned so Accept All keeps the new amount).
  const singleToken = (list: readonly Token[]) => {
    const text = list.map((t) => (t.kind === "char" ? t.char : "\u0000")).join("");
    return (
      /^[+-]?(?:\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/.test(text) || /^[\p{L}]+$/u.test(text)
    );
  };
  if (baseList.length > 0 && changed.length > baseList.length && !singleToken(changed)) {
    if (
      baseList.every((token, at) => !tokens[at]?.pending.inserted && changed[at]?.key === token.key)
    ) {
      const typed = new Set<number>();
      for (let at = baseList.length; at < tokens.length; at++) {
        if (isUserToken(tokens[at])) typed.add(at);
      }
      return {
        tokens: withPushDown(
          changed.map((token, at) => (at < baseList.length ? token : (tokens[at] ?? token))),
          typed,
        ),
        hasTyped: typed.size > 0,
        typed,
      };
    }
    const shift = changed.length - baseList.length;
    if (
      baseList.every(
        (token, at) =>
          !tokens[shift + at]?.pending.inserted && changed[shift + at]?.key === token.key,
      )
    ) {
      const typed = new Set<number>();
      for (let at = 0; at < shift; at++) {
        if (isUserToken(tokens[at])) typed.add(at);
      }
      return {
        tokens: withPushDown(
          changed.map((token, at) => (at >= shift ? token : (tokens[at] ?? token))),
          typed,
        ),
        hasTyped: typed.size > 0,
        typed,
      };
    }
  }
  const typed = new Set(
    alignTokens(baseList, changed, undefined, pending).flatMap((each) =>
      each.step === "insert" ? [each.y] : [],
    ),
  );
  return {
    tokens: withPushDown(
      changed.map((token, at) => (typed.has(at) ? (tokens[at] ?? token) : token)),
      typed,
    ),
    hasTyped: typed.size > 0,
    typed,
  };
}

/**
 * Tokens with someone's change to their whole paragraph from the file
 * (#108): kept as it was there, or resolved, word by word like the others.
 * What the User typed in a paragraph someone added isn't theirs, and never
 * goes out under their name.
 */
export function withWordChanges(
  tokens: Token[],
  pending: Pendings,
  base?: () => readonly Token[],
  pushDown?: { del?: boolean; ins?: boolean },
): Token[] {
  return wordChangeTokens(tokens, pending, base, pushDown).tokens;
}

/**
 * Whether any User-typed token stands in `cell` (recursing into nested tables, and pairing any
 * unbased paragraph split out of a preceding imported paragraph with that base paragraph so
 * splitting imported text with Enter isn't mistaken for typing).
 */
export function cellHasTyped(
  cell: NodeJSON,
  enclosing: Pendings,
  host: {
    reading: ReviewReading | undefined;
    currentOf: (blocks: readonly NodeJSON[]) => Counterpart[];
    basedOf: (key: string) => boolean;
    rawTokensOf: (node: NodeJSON) => Token[];
    baseTokensOf: (key: string) => Token[];
  },
): boolean {
  const cellPending = { ...enclosing, ...nodePendings(cell, host.reading) };
  const items = host.currentOf(cell.content ?? []);
  for (let i = 0; i < items.length; i++) {
    const inner = items[i] as Counterpart;
    if (inner.kind === "table") {
      for (const row of inner.node.content ?? []) {
        const rowPending = { ...cellPending, ...nodePendings(row, host.reading) };
        for (const nestedCell of row.content ?? []) {
          if (cellHasTyped(nestedCell, rowPending, host)) return true;
        }
      }
      continue;
    }
    const key = inner.key && host.basedOf(inner.key) ? inner.key : null;
    if (!key) {
      if (
        host
          .rawTokensOf(inner.node)
          .some(
            (t) => (!t.pending.inserted || isWordChange(t.pending.inserted)) && !t.pending.deleted,
          )
      )
        return true;
      continue;
    }
    const tokens = [...host.rawTokensOf(inner.node)];
    // Pair immediately following unbased paragraphs carried out of this paragraph by Enter.
    while (i + 1 < items.length) {
      const next = items[i + 1] as Counterpart;
      if (next.kind !== "paragraph" || (next.key && host.basedOf(next.key))) break;
      tokens.push(...host.rawTokensOf(next.node));
      i++;
    }
    const pending = { ...cellPending, ...inner.pending };
    const { hasTyped } = wordChangeTokens(tokens, pending, () => host.baseTokensOf(key));
    if (hasTyped) return true;
  }
  return false;
}

function wordChangeKeys(node: NodeJSON, kind: "insert" | "delete"): Set<string> {
  const suffix = ` ${kind}`;
  const found = new Set<string>();
  for (const key of importedChangesWithin(node).keys()) {
    if (key.startsWith(WORD_CHANGE_ID) && key.endsWith(suffix)) found.add(key);
  }
  return found;
}

/**
 * Whether an imported Word row/cell proposal (`w:trPr/w:del|ins`, `w:cellDel|cellIns`) was
 * decided in the Note. For absorbed proposals, only the node's own Proposal decides it (deciding
 * another author's inner change inside the row/cell never does). For unabsorbed pre-upgrade
 * Notes (`ownedByAncestor === false` and no Proposal on the node itself), resolving any imported
 * inline mark of that kind inside the node decides it.
 */
export function ownProposalResolved(
  baseNode: NodeJSON,
  currentNode: NodeJSON,
  kind: "insert" | "delete",
  ownedByAncestor = false,
): boolean {
  const baseOwn = readProposalAttribute(baseNode.attrs?.[PROPOSAL_ATTRIBUTE]);
  if (baseOwn && baseOwn.kind === kind && baseOwn.id.startsWith(WORD_CHANGE_ID)) {
    const curOwn = readProposalAttribute(currentNode.attrs?.[PROPOSAL_ATTRIBUTE]);
    return !curOwn || curOwn.id !== baseOwn.id || curOwn.kind !== kind;
  }
  if (ownedByAncestor) return false;
  const baseKeys = wordChangeKeys(baseNode, kind);
  if (baseKeys.size === 0) return false;
  const currentKeys = wordChangeKeys(currentNode, kind);
  for (const key of baseKeys) {
    if (!currentKeys.has(key)) return true;
  }
  return false;
}
