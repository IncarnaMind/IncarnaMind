/**
 * Searching conversations (ADR-0017): their names and messages are indexed as
 * Passages are (../documents/keywords), and searched as ../wordSearch searches.
 */
import { keywordText } from "../documents/keywords";

export { plainText } from "../../shared/plainText";

/** What the index stores for a piece of text: its words (see `keywordText`). */
export const indexText = (text: string) => keywordText(text);
