/** The pieces of a line's inline Markdown, and how its "*", "_" and "~~" pair into marks. */
import type { MarkJSON } from "../../shared/blockJson";

export type Token =
  | { kind: "text"; text: string; marks: MarkJSON[] }
  | { kind: "math"; latex: string }
  | { kind: "break" }
  | {
      kind: "delimiter";
      char: "*" | "_" | "~";
      count: number;
      canOpen: boolean;
      canClose: boolean;
      marks: MarkJSON[];
    };

export function addMark(token: Token, mark: MarkJSON): void {
  if (token.kind !== "text" && token.kind !== "delimiter") return;
  // Code excludes every other mark.
  if (token.marks.some((each) => each.type === "code")) return;
  if (token.marks.some((each) => each.type === mark.type)) return;
  token.marks.push(mark);
}

const markFor = (char: string, count: number): MarkJSON => ({
  type: char === "~" ? "strike" : count >= 2 ? "bold" : "italic",
  attrs: {},
});

/** Marks tokens without going again over those that already have the mark. */
function createMarker(tokens: readonly Token[]) {
  const marked = new Map<string, number[]>();
  return (mark: MarkJSON, from: number, to: number) => {
    const next = marked.get(mark.type) ?? [];
    marked.set(mark.type, next);
    for (let at = from; at < to; ) {
      const after = next[at];
      if (after === undefined) addMark(tokens[at] as Token, mark);
      next[at] = Math.max(after ?? 0, to);
      at = after ?? at + 1;
    }
  };
}

/** Pairs emphasis delimiters into bold, italic and strikethrough. With `open`, unclosed ones close at the end. */
export function matchDelimiters(tokens: Token[], open: boolean): void {
  const mark = createMarker(tokens);
  /** The delimiters before `at` that may still open emphasis, by their character. */
  const openers = { "*": [] as number[], _: [] as number[], "~": [] as number[] };
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at] as Token;
    if (token.kind !== "delimiter" || (token.char === "~" && token.count < 2)) continue;
    const waiting = openers[token.char];
    while (token.canClose && token.count > 0) {
      const openerAt = waiting.at(-1);
      const opener = openerAt === undefined ? undefined : tokens[openerAt];
      if (openerAt === undefined || opener?.kind !== "delimiter") break;
      const used = token.char === "~" || (opener.count >= 2 && token.count >= 2) ? 2 : 1;
      mark(markFor(token.char, used), openerAt + 1, at);
      opener.count -= used;
      token.count -= used;
      if (opener.count === 0) waiting.pop();
    }
    if (token.canOpen && token.count > 0) waiting.push(at);
  }
  if (!open) return;
  for (let at = 0; at < tokens.length; at++) {
    const opener = tokens[at] as Token;
    if (opener.kind !== "delimiter" || !opener.canOpen || opener.count === 0) continue;
    if (opener.char === "~" && opener.count < 2) continue;
    mark(markFor(opener.char, opener.count), at + 1, tokens.length);
    opener.count = 0;
  }
}
