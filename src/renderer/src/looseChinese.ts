/**
 * A Chinese name as people half remember it: 十月 and 10月 are one month, 二〇二五年 and 2025年
 * one year, and 的 between two words is left out as often as it is typed.
 */
const DIGITS = "零一二三四五六七八九";
const NUMERALS =
  /[〇零一二三四五六七八九]{4}(?=年)|[一二三四五六七八九]?十[一二三四五六七八九]?(?=[月日号])|[一二三四五六七八九](?=[月日号])/gu;

const digitOf = (character: string) => (character === "〇" ? 0 : DIGITS.indexOf(character));

function numberOf(numeral: string): string {
  const tens = numeral.indexOf("十");
  if (tens === -1) return [...numeral].map(digitOf).join("");
  const before = numeral.slice(0, tens);
  const after = numeral.slice(tens + 1);
  return String((before ? digitOf(before) : 1) * 10 + (after ? digitOf(after) : 0));
}

/** `text` read loosely, each of its units pointing at the unit of `text` it came from; null when it reads the same. */
export function readLoosely(text: string): { text: string; of: number[] } | null {
  let loose = "";
  const of: number[] = [];
  const add = (written: string, from: (unit: number) => number) => {
    for (let unit = 0; unit < written.length; unit++) {
      if (written[unit] === "的") continue;
      loose += written[unit];
      of.push(from(unit));
    }
  };
  let at = 0;
  for (const numeral of text.matchAll(NUMERALS)) {
    const start = numeral.index;
    const plain = at;
    add(text.slice(plain, start), (unit) => plain + unit);
    const written = numberOf(numeral[0]);
    add(written, (unit) => start + Math.min(unit, numeral[0].length - 1));
    at = start + numeral[0].length;
  }
  add(text.slice(at), (unit) => at + unit);
  return loose === text ? null : { text: loose, of };
}
