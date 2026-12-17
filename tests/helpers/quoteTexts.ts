import type { MatchOptions, TextRange } from "../../src/shared/quoteMatch";

/** A small seeded random source, so a made text and its quotes are the same every run. */
export function seeded(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
  return {
    next,
    int: (below: number) => Math.floor(next() * below),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
  };
}

const ENGLISH = [
  "Revenue reached 4,812.50 million in the north region, up from £1,240 a year before.",
  "The board noted a loss of (4,812) on the fund, and costs held at 30 million.",
  "Our financial filing shows the firm's office in Fife kept its staff of 511 people.",
  "Inter-\nnational sales rose, while the coffee shop's profits fell 51 per cent.",
  "See note¹ and the reference [^36] for the figure 1,240.50¹ in the table.",
  "| Water filter | 0.4 kg |\n| Tent | 2 100 g |",
  "The ﬁrst quarter's ﬂow of funds was ﬁfty-one thousand, after the ofﬁce moved.",
  "A soft hy­phen splits inter­\nnational here, and “quotes” and — dashes stay.",
  "Figures: 4 812 and 4812 and 48 125 and 4812.05 and 3.0 and -4812 appear.",
  "Ca²⁺ and x² and 2ⁿᵈ read as Ca2+, x2 and 2nd, and 😀👩‍👩‍👧 𝒳 stay whole.",
];

const CHINESE = [
  "收入增长了百分之十二，北区先开始。預算已經確定了，讓全球的團隊知道。",
  "第二页：收入达到四千二百万。成本保持在三千万。",
  "我们在 2026 年完成了 4,812 万元的销售，其中 511 万来自海外。",
  "臺灣與香港的辦公室共有 51 名員工，比去年多了 11 名。",
];

/** Text as a PDF's reader gives it: short lines, words broken at line ends, ligatures lost. */
const PDF = [
  "The pro-\ncess of inter-\nnational ﬁnance is com-\nplex and the out-\nlook for ﬁrms re-\nmains uncertain.",
  "The fnal report on fnancial fows shows the frm's ofce stafng af-\nfects the fgures.",
  "Table 3\n4,812\n1,240.50\n(511)\n£ 30\nTotal 6,593.50",
];

export type TextShape = "english" | "chinese" | "pdf" | "mixed";

/**
 * A made text of about `length` characters of one shape, with long runs here and there: spaces,
 * digits and f-letters, which the normaliser reads as one unit or one number or word.
 */
export function madeText(shape: TextShape, length: number, seed: number): string {
  const random = seeded(seed);
  const sentences =
    shape === "english"
      ? ENGLISH
      : shape === "chinese"
        ? CHINESE
        : shape === "pdf"
          ? PDF
          : [...ENGLISH, ...CHINESE, ...PDF];
  let text = "";
  while (text.length < length) {
    const roll = random.int(400);
    if (roll === 0) text += " ".repeat(200 + random.int(1_400));
    else if (roll === 1) text += `${"1".repeat(50 + random.int(700))} `;
    else if (roll === 2) text += `${"f".repeat(20 + random.int(60))}i `;
    else text += random.pick(sentences);
    text += random.pick([" ", "\n", "\n\n", "\t", ""]);
  }
  return text;
}

/** A quote a model might give of `text`: a stretch of it, often changed as models change one. */
export function madeQuote(text: string, random: ReturnType<typeof seeded>, near?: number): string {
  const length = 4 + random.int(random.next() < 0.1 ? 3_000 : 240);
  const start = Math.max(
    0,
    Math.min(text.length - length, (near ?? random.int(text.length)) - random.int(length)),
  );
  let quote = text.slice(start, start + length);
  const change = random.int(8);
  if (change === 0) quote = quote.toUpperCase();
  else if (change === 1 && quote.length > 60) {
    const cut = 20 + random.int(quote.length - 40);
    quote = `${quote.slice(0, cut)} ... ${quote.slice(cut + 5 + random.int(30))}`;
  } else if (change === 2)
    quote = `${quote.slice(0, quote.length >> 1)}x${quote.slice(quote.length >> 1)}`;
  else if (change === 3) quote = quote.replace(/,/g, "");
  else if (change === 4) quote = quote.replace(/fi/g, "ﬁ");
  return quote;
}

/** The options a Document's text is searched with, chosen at random. */
export function madeOptions(random: ReturnType<typeof seeded>): MatchOptions {
  return {
    numbers: random.pick([false, true, "if-needed"] as const),
    lostLigatures: random.next() < 0.4,
  };
}

/** Refuses matches starting at `starts`, as a report refuses a place it may not cite. */
export const refusing = (starts: readonly number[]) => (ranges: readonly TextRange[]) =>
  !starts.includes(ranges[0]?.start ?? -1);
