import { isWordChange, type Pendings } from "../../mindText";
import { alignTokens, type Token } from "./paragraph";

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
  if ((!inserted && !deleted) || !base) return changed;
  const typed = new Set(
    alignTokens(base(), changed).flatMap((each) => (each.step === "insert" ? [each.y] : [])),
  );
  return changed.map((token, y) => (typed.has(y) ? (tokens[y] ?? token) : token));
}
