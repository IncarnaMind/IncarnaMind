/** Whether a Document's text lost its f-ligatures, counted all at once or a stretch at a time. */

/** At least this many "f"s before a letter, for a text's lost ligatures to show. */
const MIN_F_BEFORE_LETTER = 200;

/**
 * Below this share of them followed by "f", "i" or "l", a text lost its
 * f-ligatures. In the evaluation's Documents that keep them, with enough
 * "f"s to tell, it is 24 to 39%; JP Morgan's ESG report, whose text lost
 * them, has 1.3% (#67).
 */
const MAX_LIGATURE_SHARE = 0.05;

/**
 * Whether a Document's text shows that it lost its f-ligatures: it has many
 * "f"s before a letter, and hardly any are followed by "f", "i" or "l", as
 * in English text a fifth or more are. Read the whole Document's text: a
 * page alone can have too few, or a table of names with none.
 */
export function lostLigatures(text: string): boolean {
  return lostLigaturesBy(ligatureCounts(text));
}

/** What `lostLigatures` counts in a text: "f"s before a letter, and those before "f", "i" or "l". */
export interface LigatureCounts {
  before: number;
  ligatures: number;
}

/**
 * `lostLigatures`' counts of the "f"s from `from` to before `to`: counts of consecutive stretches
 * add up to the whole text's.
 */
export function ligatureCounts(text: string, from = 0, to = text.length): LigatureCounts {
  // One character more, which an "f" just before `to` is followed by.
  const stretch = from === 0 && to === text.length ? text : text.slice(from, to + 1);
  return {
    before: stretch.match(/f(?=[a-z])/g)?.length ?? 0,
    ligatures: stretch.match(/f(?=[fil])/g)?.length ?? 0,
  };
}

/** `lostLigatures` from a text's counts (`ligatureCounts`). */
export function lostLigaturesBy({ before, ligatures }: LigatureCounts): boolean {
  return before >= MIN_F_BEFORE_LETTER && ligatures / before < MAX_LIGATURE_SHARE;
}
