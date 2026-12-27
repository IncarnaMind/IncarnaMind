import type * as Y from "yjs";
import type { NodeJSON } from "../../../shared/blockJson";
import { proposalRequestOf } from "../../../shared/proposals";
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
    token.kind === "special"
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
  if (!inserted || !base) return changed;
  const typed = new Set(
    alignTokens(base(), changed).flatMap((each) => (each.step === "insert" ? [each.y] : [])),
  );
  return changed.map((token, y) => (typed.has(y) ? (tokens[y] ?? token) : token));
}
