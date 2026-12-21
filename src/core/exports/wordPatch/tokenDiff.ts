import { diffSteps, splitWords } from "../../proposals/diff";
import type { Token } from "./paragraph";

/**
 * The steps from one paragraph's tokens to another's, comparing text by words (`splitWords`),
 * so a word replaced is replaced whole rather than kept letter by letter where the two happen
 * to share some.
 */
export function diffTokens(a: readonly Token[], b: readonly Token[]): ReturnType<typeof diffSteps> {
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
      for (; tokens[end]?.kind === "char"; end++) text += (tokens[end] as Token).char;
      for (const word of splitWords(text))
        words.push({ key: word, length: Array.from(word).length });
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
