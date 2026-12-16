/** A fact said once in a seeded Transcript, with the words notes that carry it would use. */
export interface PlantedPhrases {
  readonly keyPhrases: readonly string[];
}

/** Case, accents, full-width forms, typographic quotes and spacing don't change what a note says. */
const folded = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[‘’ʼ′]/gu, "'")
    .replace(/[“”]/gu, '"')
    .replace(/\s+/gu, " ")
    .toLowerCase();

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A phrase as a whole word or number: "Ben" not in "Bench", "Nov 18" in "Nov 18th" not "Nov 180". */
function phraseRe(phrase: string): RegExp {
  const text = folded(phrase);
  const before = /^[a-z]/.test(text) ? "(?<![a-z])" : /^\d/.test(text) ? "(?<!\\d)" : "";
  const after = /[a-z]$/.test(text) ? "(?![a-z])" : /\d$/.test(text) ? "(?!\\d)" : "";
  return new RegExp(`${before}${escaped(text)}${after}`, "u");
}

/**
 * On the conversation-files path a note carries no Citations until a Check makes them, so the
 * planted facts it states show it was written from the Transcript (#4392). Returns the indexes of
 * `facts` that `blocks` (the Note's paragraphs, headings left out) carry, with the User's own
 * `leaveOut` text taken out first.
 */
export function groundedFacts(
  blocks: readonly string[],
  facts: readonly PlantedPhrases[],
  leaveOut: readonly string[] = [],
): number[] {
  let text = folded(blocks.join("\n"));
  for (const own of leaveOut) text = text.split(folded(own)).join(" ");
  return facts.flatMap((fact, index) =>
    fact.keyPhrases.some((phrase) => phraseRe(phrase).test(text)) ? [index] : [],
  );
}
