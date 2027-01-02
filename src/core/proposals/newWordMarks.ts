import { INLINE_CODE_MARK } from "../../shared/aiText";
import { keyedMarkOf } from "../../shared/markKeys";
import type { Look } from "../answers/markdown";
import {
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  GENERATED_MARK,
  KEPT_USER_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
} from "../api";
import { isRaised } from "../raisedDigits";

type Attributes = Record<string, unknown>;

interface ReplacedToken {
  text?: string;
  attributes?: Attributes;
}

interface NewWords {
  text?: string;
  marks?: Attributes;
}

/** Text a Proposal adds, and its marks, with no other Proposal's. */
export function withoutProposals(attributes: Attributes | undefined): Attributes {
  const kept: Attributes = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    const mark = keyedMarkOf(key);
    if (mark !== PROPOSAL_INSERT_MARK && mark !== PROPOSAL_DELETE_MARK && key !== KEPT_USER_MARK) {
      kept[key] = value;
    }
  }
  return kept;
}

/** The marks of words a Proposal adds: marked as AI text (`GENERATED_MARK`), leaving `KEPT_USER_MARK` runs as carried User text. */
export const asAiText = (marks: Attributes): Attributes =>
  KEPT_USER_MARK in marks || GENERATED_MARK in marks ? marks : { ...marks, [GENERATED_MARK]: {} };

export const sameMarks = (a: Attributes, b: Attributes): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export function withoutProposalAttribute(attributes: Attributes): Attributes {
  const { [PROPOSAL_ATTRIBUTE]: _proposal, ...rest } = attributes;
  return rest;
}

export const withoutCheck = (marks: Attributes): Attributes =>
  Object.fromEntries(
    Object.entries(marks).filter(([key]) => keyedMarkOf(key) !== CLAIM_CHECK_MARK),
  );

const LOOK_MARKS = ["bold", "italic", "strike"] as const;

/**
 * Words as the model wrote them: bold, italic and strikethrough exactly as it gave them, whatever
 * the words they replace had; but code, which holds no other look, stays as it is (#2362).
 */
export function withLook(marks: Attributes, look: Look): Attributes {
  if (INLINE_CODE_MARK in marks) return marks;
  const own = { ...marks };
  for (const name of LOOK_MARKS) {
    if (look[name]) own[name] = {};
    else delete own[name];
  }
  return own;
}

/** The marks words take from `token` beside them: raised for its own digits, never for new words. */
export function marksFrom(token: ReplacedToken | undefined): Attributes {
  const marks = withoutProposals(token?.attributes);
  if (!isRaised(token?.text)) return marks;
  const { [SUPERSCRIPT_MARK]: _up, [SUBSCRIPT_MARK]: _down, ...plain } = marks;
  return plain;
}

/** The marks of the text next to where words are added: no link or code, and no check or comment at its edge. */
export function besideMarks(
  segment: { tokens: readonly (ReplacedToken & { from: number; to: number })[] },
  at: number,
): Attributes {
  const before = [...segment.tokens]
    .reverse()
    .find((token) => token.text !== undefined && token.to <= at);
  const after = segment.tokens.find((token) => token.text !== undefined && token.from >= at);
  const { link: _link, code: _code, ...raw } = marksFrom(before ?? after);
  return Object.fromEntries(
    Object.entries(raw).filter(([key]) => {
      const kind = keyedMarkOf(key);
      if (kind !== CLAIM_CHECK_MARK && kind !== COMMENT_MARK) return true;
      return Boolean(
        before?.attributes &&
          key in before.attributes &&
          after?.attributes &&
          key in after.attributes,
      );
    }),
  );
}

/** Stands for an inline node in the new words' text, so no comment's words are found across one. */
const NODE = "\uFFFC";

const withoutComments = (marks: Attributes): Attributes =>
  Object.fromEntries(Object.entries(marks).filter(([key]) => keyedMarkOf(key) !== COMMENT_MARK));

/**
 * The new words of one change with the comments of the words they replace (#328), and the marks
 * for the rest: a comment's words that stand once in the new words keep it; otherwise it goes on
 * all the new words, so the person still finds it, never on none. `marks` are those the new words
 * take from the words they replace; no comment spreads with them.
 */
export function keptComments<T extends NewWords>(
  replaced: readonly ReplacedToken[],
  added: readonly T[],
  marks: Attributes,
  skipComments?: ReadonlySet<string>,
): [T[], Attributes] {
  if (!replaced.some((token) => token.text !== undefined)) return [[...added], marks];
  const base = withoutComments(marks);
  const alreadyPlaced = new Set<string>(skipComments);
  for (const token of added) {
    for (const key of Object.keys(token.marks ?? {})) {
      if (keyedMarkOf(key) === COMMENT_MARK) alreadyPlaced.add(key);
    }
  }
  const commented = new Map<string, { value: unknown; words: string }>();
  for (const token of replaced) {
    for (const [key, value] of Object.entries(token.attributes ?? {})) {
      if (keyedMarkOf(key) !== COMMENT_MARK || alreadyPlaced.has(key)) continue;
      const seen = commented.get(key);
      commented.set(key, { value, words: `${seen?.words ?? ""}${token.text ?? ""}` });
    }
  }
  let tokens: T[] = added.map((token) =>
    token.text === undefined ? token : { ...token, marks: token.marks ?? base },
  );
  for (const [key, { value, words }] of commented) {
    const range = onceIn(tokens, words.trim());
    tokens = range ? splitAt(splitAt(tokens, range.from), range.to) : tokens;
    let at = 0;
    tokens = tokens.map((token) => {
      const from = at;
      at += token.text?.length ?? NODE.length;
      const inside = range ? from >= range.from && from < range.to : true;
      return token.text !== undefined && inside
        ? { ...token, marks: { ...token.marks, [key]: value } }
        : token;
    });
  }
  return [tokens, base];
}

const textOf = (tokens: readonly NewWords[]) => tokens.map((token) => token.text ?? NODE).join("");

/** Where `words` stand in the tokens' text, when they stand there exactly once. */
function onceIn(tokens: readonly NewWords[], words: string): { from: number; to: number } | null {
  if (words === "") return null;
  const text = textOf(tokens);
  const from = text.indexOf(words);
  if (from < 0 || text.indexOf(words, from + 1) >= 0) return null;
  return { from, to: from + words.length };
}

/** The tokens with the one `offset` falls inside cut in two there. */
function splitAt<T extends NewWords>(tokens: readonly T[], offset: number): T[] {
  let at = 0;
  return tokens.flatMap((token) => {
    const from = at;
    at += token.text?.length ?? NODE.length;
    if (token.text === undefined || offset <= from || offset >= at) return [token];
    return [
      { ...token, text: token.text.slice(0, offset - from) },
      { ...token, text: token.text.slice(offset - from) },
    ];
  });
}
