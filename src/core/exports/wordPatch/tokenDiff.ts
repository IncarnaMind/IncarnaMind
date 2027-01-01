import { isWordChange, type Pendings } from "../../mindText";
import { diffSteps, splitWords } from "../../proposals/diff";
import type { Token } from "./paragraph";

const splitTokens = (text: string): string[] =>
  splitWords(text).flatMap((word) => (/^\s+$/.test(word) ? Array.from(word) : [word]));

/** Splits tokens into word-sized keys and character lengths for word-level diff cost. */
export function tokenWords(tokens: readonly Token[]): { key: string; length: number }[] {
  const words: { key: string; length: number }[] = [];
  for (let i = 0; i < tokens.length; ) {
    const token = tokens[i] as Token;
    if (token.kind !== "char") {
      words.push({ key: token.key, length: 1 });
      i++;
      continue;
    }
    let end = i;
    let text = "";
    for (; end < tokens.length && (tokens[end] as Token).kind === "char"; end++)
      text += (tokens[end] as Token).char;
    for (const word of splitTokens(text))
      words.push({ key: word, length: Array.from(word).length });
    i = end;
  }
  return words;
}

/** Word-level edit-distance scorer against `now` for `resolvedAway`. */
export function wordDiffCostAgainst(
  now: readonly Token[],
): (leftTokens: readonly Token[]) => number {
  const right = tokenWords(now);
  const rightKeys = right.map((word) => word.key);
  return (leftTokens) => {
    const left = tokenWords(leftTokens);
    let x = 0;
    let y = 0;
    let total = 0;
    for (const step of diffSteps(
      left.map((word) => word.key),
      rightKeys,
    )) {
      if (step === "equal") {
        x++;
        y++;
      } else if (step === "delete") {
        total += (left[x++] as { length: number }).length;
      } else {
        total += (right[y++] as { length: number }).length;
      }
    }
    return total;
  };
}

/**
 * Remaps surviving base tokens from already-resolved inner Word changes onto the enclosing Word
 * change so `diffTokens` treats retained inner words as part of the enclosing change rather than
 * User-typed text.
 */
export function remapResolvedInner(
  compared: readonly Token[],
  now: readonly Token[],
  enclosing: Pendings | undefined,
): readonly Token[] {
  const outerIns = isWordChange(enclosing?.inserted) ? enclosing.inserted : undefined;
  const outerDel = isWordChange(enclosing?.deleted) ? enclosing.deleted : undefined;
  if (!outerIns && !outerDel) return compared;
  const waitingNow = new Set<string>();
  for (const token of now) {
    if (isWordChange(token.pending.inserted)) waitingNow.add(token.pending.inserted.id);
    if (isWordChange(token.pending.deleted)) waitingNow.add(token.pending.deleted.id);
  }
  const outer: Pendings = {
    ...(outerIns && { inserted: outerIns }),
    ...(outerDel && { deleted: outerDel }),
  };
  return compared.map((token) => {
    const innerIns = isWordChange(token.pending.inserted) ? token.pending.inserted : undefined;
    const innerDel = isWordChange(token.pending.deleted) ? token.pending.deleted : undefined;
    const resolvedInner =
      (innerIns !== undefined && innerIns.id !== outerIns?.id && !waitingNow.has(innerIns.id)) ||
      (innerDel !== undefined && innerDel.id !== outerDel?.id && !waitingNow.has(innerDel.id));
    return resolvedInner ? { ...token, pending: outer } : token;
  });
}

/**
 * The steps from one paragraph's tokens to another's, comparing text by words (`splitWords`),
 * so a word replaced is replaced whole rather than kept letter by letter where the two happen
 * to share some. Words of someone's change from the file that waits in both are words of their
 * own: joined to the User's beside them, theirs would be written again as the User's.
 */
export function diffTokens(a: readonly Token[], b: readonly Token[]): ReturnType<typeof diffSteps> {
  const changesOf = ({ pending: { inserted, deleted } }: Token) => [
    ...(isWordChange(inserted) ? [`+${inserted.id}`] : []),
    ...(isWordChange(deleted) ? [`-${deleted.id}`] : []),
  ];
  const [was, now] = [a, b].map((tokens) => new Set(tokens.flatMap(changesOf)));
  const partOf = (token: Token) =>
    changesOf(token)
      .filter((id) => was?.has(id) && now?.has(id))
      .join();
  const wordsOf = (tokens: readonly Token[]) => {
    const words: { key: string; length: number }[] = [];
    for (let index = 0; index < tokens.length; ) {
      const token = tokens[index] as Token;
      if (token.kind !== "char") {
        words.push({ key: token.key, length: 1 });
        index++;
        continue;
      }
      let end = index;
      let text = "";
      const change = partOf(token);
      for (; end < tokens.length; end++) {
        const next = tokens[end] as Token;
        if (next.kind !== "char" || partOf(next) !== change) break;
        text += next.char;
      }
      for (const word of splitTokens(text))
        words.push({ key: change + word, length: Array.from(word).length });
      index = end;
    }
    return words;
  };
  const left = wordsOf(a);
  const right = wordsOf(b);
  const steps: ReturnType<typeof diffSteps> = [];
  let x = 0;
  let y = 0;
  for (const step of diffSteps(
    left.map((word) => word.key),
    right.map((word) => word.key),
  )) {
    if (step === "equal") {
      for (let at = 0; at < (left[x] as { length: number }).length; at++) steps.push("equal");
      x++;
      y++;
    } else if (step === "delete") {
      for (let at = 0; at < (left[x] as { length: number }).length; at++) steps.push("delete");
      x++;
    } else {
      for (let at = 0; at < (right[y] as { length: number }).length; at++) steps.push("insert");
      y++;
    }
  }
  return steps;
}
