import { keyedMarkOf } from "../../shared/markKeys";
import { COMMENT_MARK, PROPOSAL_DELETE_MARK, PROPOSAL_INSERT_MARK } from "../api";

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
    if (mark !== PROPOSAL_INSERT_MARK && mark !== PROPOSAL_DELETE_MARK) kept[key] = value;
  }
  return kept;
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
): [T[], Attributes] {
  if (!replaced.some((token) => token.text !== undefined)) return [[...added], marks];
  const base = withoutComments(marks);
  const commented = new Map<string, { value: unknown; words: string }>();
  for (const token of replaced) {
    for (const [key, value] of Object.entries(token.attributes ?? {})) {
      if (keyedMarkOf(key) !== COMMENT_MARK) continue;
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
