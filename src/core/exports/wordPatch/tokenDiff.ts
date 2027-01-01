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
function wordDiffCostAgainst(now: readonly Token[]): (leftTokens: readonly Token[]) => number {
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

/** How many resolved changes in a paragraph its export weighs one by one when the User edited it too. */
const GREEDY_CHANGES = 16;

/** Someone's change a base token is part of, resolved since, and whether the token is what it adds. */
interface Resolved {
  id: string;
  adds: boolean;
}

/**
 * The base tokens that someone's changes from the file the User accepted or
 * rejected since took away: an insertion rejected, a deletion accepted. The
 * Mind no longer says which way each went, so it is read from the text now:
 * the ways that give it exactly, if any do (`exactly`), else the ways that
 * leave it nearest: all one way, then change by change.
 */
export function resolvedAway(
  base: readonly Token[],
  now: readonly Token[],
  stillWaiting?: ReadonlySet<string>,
): Set<number> {
  const waiting = new Set<string>();
  for (const token of now) {
    for (const each of [token.pending.inserted, token.pending.deleted])
      if (isWordChange(each)) waiting.add(each.id);
  }
  // A change still waiting elsewhere in the Note (moved out by splitting the paragraph, say) was
  // never resolved here: its base tokens are gone from this paragraph, not accepted.
  const moved = new Set<number>();
  const changeOf = base.map((token, index): Resolved | null => {
    const { inserted, deleted } = token.pending;
    const one = isWordChange(inserted)
      ? { id: inserted.id, adds: true }
      : isWordChange(deleted)
        ? { id: deleted.id, adds: false }
        : null;
    if (!one || waiting.has(one.id)) return null;
    if (!stillWaiting?.has(one.id)) return one;
    moved.add(index);
    return null;
  });
  const ids = new Set(changeOf.flatMap((change) => (change ? [change.id] : [])));
  if (ids.size === 0) return moved;
  const keysNow = now.map((token) => token.key);
  const exact = exactly(base, changeOf, keysNow, moved);
  const acceptedIds = exact ?? new Map<string, boolean>();
  const kept = (index: number) => {
    if (moved.has(index)) return false;
    const change = changeOf[index];
    return !change || change.adds === (acceptedIds.get(change.id) ?? true);
  };
  if (!exact) {
    const score = wordDiffCostAgainst(now);
    const cost = () => score(base.filter((_, i) => kept(i)));
    const all = (accepted: boolean) => {
      for (const id of ids) acceptedIds.set(id, accepted);
      return cost();
    };
    const allAccepted = all(true);
    if (all(false) > allAccepted) all(true);
    // Each change weighed on its own costs two comparisons of the paragraph: only for a few.
    if (ids.size <= GREEDY_CHANGES) {
      for (const id of ids) {
        const was = acceptedIds.get(id) ?? true;
        const before = cost();
        acceptedIds.set(id, !was);
        if (cost() >= before) acceptedIds.set(id, was);
      }
    }
  }
  return new Set(base.flatMap((_, index) => (kept(index) ? [] : [index])));
}

/**
 * Whether each resolved change was accepted, such that the text as imported
 * becomes the text now exactly; null if no way does (the User edited it too).
 */
function exactly(
  base: readonly Token[],
  changeOf: readonly (Resolved | null)[],
  now: readonly string[],
  moved: ReadonlySet<number>,
): Map<string, boolean> | null {
  /** The base in stretches: text no resolved change has, and each change's own. */
  const stretches: { id: string | null; from: number; to: number }[] = [];
  changeOf.forEach((change, index) => {
    const id = change?.id ?? null;
    const last = stretches.at(-1);
    if (last && last.id === id) last.to = index + 1;
    else stretches.push({ id, from: index, to: index + 1 });
  });
  const matches = (from: number, to: number, accepted: boolean | null, at: number) => {
    let y = at;
    for (let x = from; x < to; x++) {
      if (moved.has(x)) continue;
      if (accepted !== null && changeOf[x]?.adds !== accepted) continue;
      if (now[y] !== (base[x] as Token).key) return -1;
      y++;
    }
    return y;
  };
  /** After each stretch, each place in the text now it can end at, with how it got there. */
  const reached: Map<number, { from: number; accepted: boolean | null }>[] = [];
  let places = new Map<number, { from: number; accepted: boolean | null }>([
    [0, { from: 0, accepted: null }],
  ]);
  for (const stretch of stretches) {
    const next = new Map<number, { from: number; accepted: boolean | null }>();
    for (const at of places.keys()) {
      for (const accepted of stretch.id === null ? [null] : [true, false]) {
        const end = matches(stretch.from, stretch.to, accepted, at);
        if (end >= 0 && !next.has(end)) next.set(end, { from: at, accepted });
      }
    }
    if (next.size === 0) return null;
    reached.push(next);
    places = next;
  }
  if (!places.has(now.length)) return null;
  const accepted = new Map<string, boolean>();
  let at = now.length;
  for (let index = stretches.length - 1; index >= 0; index--) {
    const step = reached[index]?.get(at);
    if (!step) return null;
    const { id } = stretches[index] as { id: string | null };
    if (id !== null && step.accepted !== null) accepted.set(id, step.accepted);
    at = step.from;
  }
  return accepted;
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

const isWordChar = (token: Token | undefined): boolean =>
  token?.kind === "char" && /[\p{L}\p{N}_]/u.test(token.char);

/**
 * Matches the contiguous tail removed from `base` after `own` against consecutive split
 * paragraphs `after`, returning for each paragraph the `[from, to)` range of tokens carried
 * out of `base` (or `null` when the paragraph wasn't split from `base`).
 */
export function carriedRanges(
  base: readonly Token[],
  own: readonly Token[],
  after: readonly (readonly Token[])[],
  stillWaiting?: ReadonlySet<string>,
): readonly ({ from: number; to: number } | null)[] {
  const gone = resolvedAway(base, [...own, ...after.flat()], stillWaiting);
  const active = base.filter((_, i) => !gone.has(i));
  let prefix = 0;
  while (prefix < active.length && prefix < own.length && active[prefix]?.key === own[prefix]?.key)
    prefix++;
  let lastEqual = 0;
  let x = 0;
  for (const step of diffTokens(active, own)) {
    if (step === "equal") lastEqual = x + 1;
    if (step !== "insert") x++;
  }
  const tail = active.slice(Math.max(prefix, lastEqual));
  if (tail.length === 0) return after.map(() => null);
  let pos = 0;
  return after.map((tokens) => {
    if (pos < tail.length && tail[pos]?.char === " " && tokens[0]?.char !== " ") pos++;
    const rem = tail.slice(pos);
    if (rem.length === 0 || tokens.length === 0) return null;
    let len = 0;
    while (len < rem.length && len < tokens.length && rem[len]?.key === tokens[len]?.key) len++;
    if (
      len > 0 &&
      (len === tokens.length ||
        len === rem.length ||
        !isWordChar(tokens[len - 1]) ||
        !isWordChar(tokens[len])) &&
      tokens.slice(0, len).some((t) => t.kind !== "char" || t.char.trim() !== "")
    ) {
      pos += len;
      return { from: 0, to: len };
    }
    return null;
  });
}
