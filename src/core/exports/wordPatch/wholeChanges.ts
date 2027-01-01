import type * as Y from "yjs";
import type { NodeJSON } from "../../../shared/blockJson";
import { proposalRequestOf, readProposalAttribute } from "../../../shared/proposals";
import { INVISIBLE_WORD_ATOMS, readWordAtom, wordAtomText } from "../../../shared/wordFiles";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../../api";
import { isWordChange, type Pendings } from "../../mindText";
import { changesWithin, importedChangesWithin } from "./mind";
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
): Token[] {
  const inserted = isWordChange(pending.inserted) ? pending.inserted : undefined;
  const deleted = isWordChange(pending.deleted) ? pending.deleted : undefined;
  if (!inserted && !deleted) return tokens;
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
  if (!base) return changed;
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
      return changed.map((token, at) => (at < baseList.length ? token : (tokens[at] ?? token)));
    }
    const shift = changed.length - baseList.length;
    if (
      baseList.every(
        (token, at) =>
          !tokens[shift + at]?.pending.inserted && changed[shift + at]?.key === token.key,
      )
    ) {
      return changed.map((token, at) => (at >= shift ? token : (tokens[at] ?? token)));
    }
  }
  const ownWaiting = new Set<string>();
  for (const token of tokens) {
    if (isWordChange(token.pending.inserted)) ownWaiting.add(token.pending.inserted.id);
    if (isWordChange(token.pending.deleted)) ownWaiting.add(token.pending.deleted.id);
  }
  const outer = {
    ...(inserted && { inserted }),
    ...(deleted && { deleted }),
  };
  const alignBase = baseList.map((token) => {
    const innerIns = isWordChange(token.pending.inserted) ? token.pending.inserted : undefined;
    const innerDel = isWordChange(token.pending.deleted) ? token.pending.deleted : undefined;
    const resolvedInner =
      (innerIns !== undefined && innerIns.id !== inserted?.id && !ownWaiting.has(innerIns.id)) ||
      (innerDel !== undefined && innerDel.id !== deleted?.id && !ownWaiting.has(innerDel.id));
    return resolvedInner ? { ...token, pending: outer } : token;
  });
  const typed = new Set(
    alignTokens(alignBase, changed).flatMap((each) => (each.step === "insert" ? [each.y] : [])),
  );
  return changed.map((token, at) => (typed.has(at) ? (tokens[at] ?? token) : token));
}

const INLINE_LEAVES = new Set([
  "citation",
  "calculatedFigure",
  "inlineMath",
  "wordAtom",
  "footnote",
  "image",
]);

function wordChangeKeys(node: NodeJSON, kind: "insert" | "delete"): Set<string> {
  const suffix = ` ${kind}`;
  const found = new Set<string>();
  const own = readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE]);
  if (own && own.kind === kind && own.id.startsWith(WORD_CHANGE_ID)) {
    found.add(`${own.id} ${own.kind}`);
  }
  for (const key of importedChangesWithin(node).keys()) {
    if (key.startsWith(WORD_CHANGE_ID) && key.endsWith(suffix)) found.add(key);
  }
  return found;
}

function stableJson(value: unknown): string {
  if (!value || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

function liveContent(node: NodeJSON, skipKind: "insert" | "delete"): string {
  const skipMark = skipKind === "delete" ? PROPOSAL_DELETE_MARK : PROPOSAL_INSERT_MARK;
  if (node.type === "text") {
    return typeof node.text === "string" &&
      node.text.length > 0 &&
      !(node.marks ?? []).some((mark) => mark.type === skipMark)
      ? node.text
      : "";
  }
  if (node.type && INLINE_LEAVES.has(node.type)) {
    if (readProposalAttribute(node.attrs?.[PROPOSAL_ATTRIBUTE])?.kind === skipKind) return "";
    if (node.type === "wordAtom") {
      const atom = readWordAtom(node.attrs ?? {});
      if (
        INVISIBLE_WORD_ATOMS.has(atom.kind) ||
        atom.kind === "comment" ||
        atom.kind === "deletion" ||
        (atom.kind === "insertion" && (skipKind === "insert" || wordAtomText(atom) === ""))
      )
        return "";
      return `\u0001atom:${atom.kind}:${atom.source}:${wordAtomText(atom)}\u0001`;
    }
    const inner = (node.content ?? []).map((each) => liveContent(each, skipKind)).join("");
    return `\u0001${node.type}:${stableJson(node.attrs ?? {})}:${inner}\u0001`;
  }
  return (node.content ?? []).map((each) => liveContent(each, skipKind)).join("");
}

/**
 * Whether an imported Word revision mark (`w:cellDel`, `w:cellIns`, or `w:trPr`'s `w:del`/`w:ins`)
 * was resolved in the Note (accepted or refused) or superseded by live User edits.
 */
export function importedChangeResolved(
  baseNode: NodeJSON,
  currentNode: NodeJSON,
  kind: "insert" | "delete",
): boolean {
  const baseKeys = wordChangeKeys(baseNode, kind);
  if (baseKeys.size > 0) {
    const currentKeys = wordChangeKeys(currentNode, kind);
    for (const key of baseKeys) {
      if (!currentKeys.has(key)) return true;
    }
  }
  const before = liveContent(baseNode, kind);
  const now = liveContent(currentNode, kind);
  const absorbedOwn = readProposalAttribute(baseNode.attrs?.[PROPOSAL_ATTRIBUTE])?.kind === kind;
  return kind === "delete" || absorbedOwn
    ? now !== "" && now !== before
    : before === "" && now !== "";
}
