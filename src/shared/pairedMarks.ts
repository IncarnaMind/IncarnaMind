/**
 * What stands around a quotation or bracket: the mark that closes it, and the letter or full stop
 * nearest it. Each part of the text is read once, however many marks nothing closes.
 */

export const CHINESE = /\p{Script=Han}/u;
export const LETTER = /\p{L}/u;
export const FULL_STOP = /[.!?。！？]/u;
export const PAIRED_MARKS = new Map([
  ["“", "”"],
  ['"', '"'],
  ["‘", "’"],
  ["「", "」"],
  ["『", "』"],
  ["（", "）"],
  ["(", ")"],
  ["《", "》"],
]);

/** An apostrophe between two letters of a word ("didn’t") closes no quotation; Chinese has none. */
const apostrophe = (text: string, at: number) =>
  [text.charAt(at - 1), text.charAt(at + 1)].every(
    (char) => LETTER.test(char) && !CHINESE.test(char),
  );

const OPENS = new Map([...PAIRED_MARKS].map(([open, close]) => [close, open]));

/** Where each paired mark from `start` to `end` is closed, by where it opens. */
export function closingMarks(text: string, start: number, end: number): Map<number, number> {
  const closes = new Map<number, number>();
  const waiting = new Map([...PAIRED_MARKS.keys()].map((open) => [open, [] as number[]]));
  for (let at = start; at < end; at++) {
    const char = text.charAt(at);
    const open = OPENS.get(char);
    if (open !== undefined && !(char === "’" && apostrophe(text, at))) {
      const opened = waiting.get(open)?.pop();
      if (opened !== undefined) closes.set(opened, at);
    }
    waiting.get(char)?.push(at);
  }
  return closes;
}

/** Finds the letter or full stop nearest a place, going over no part of the text twice. */
export function createSignFinder(text: string) {
  const isSign = (char: string) => LETTER.test(char) || FULL_STOP.test(char);
  let before = { at: 0, sign: -1 };
  let after = { from: 0, sign: -1 };
  return {
    /** The last one before `at`, which never goes down from one call to the next; "" for none. */
    lastBefore(at: number): string {
      let found = at - 1;
      while (found >= before.at && !isSign(text.charAt(found))) found--;
      before = { at, sign: found >= before.at ? found : before.sign };
      return text.charAt(before.sign);
    },
    firstFrom(from: number): string {
      if (from < after.from || from > after.sign) {
        let found = from;
        while (found < text.length && !isSign(text.charAt(found))) found++;
        after = { from, sign: found };
      }
      return text.charAt(after.sign);
    },
  };
}
