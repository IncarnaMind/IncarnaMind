import type { NodeJSON } from "../../shared/blockJson";
import { sentenceSpans } from "../../shared/sentences";
import { CITATION_NODE } from "../api";
import type { NamedChange, NamedNote } from "./proposals";

const INLINE_TOKENS = /\[(?:cite|kept|note|figure):[^\]]*\]|\[:[^\]]+\]/g;
const CLOSING_PUNCTUATION = /^[.,;:!?)\]。，、；：！？）”’】」』]/u;
const TRAILING_SPACES = /[^\S\r\n]+$/u;

function plainProse(text: string): string {
  return text.replace(INLINE_TOKENS, "").replace(/\s+/g, " ").trim();
}

/**
 * Refuses `propose_changes` during an Update-the-sentence turn when the AI deletes a Block,
 * leaves a rewritten Block empty/citation-only, or drops a sentence from it (#4285).
 */
export function rejectsUpdateCitationDelete(
  placed: readonly NamedChange[],
  note: NamedNote,
): boolean {
  for (const change of placed) {
    if (change.kind === "remove") return true;
    if (change.kind !== "rewrite") continue;
    const afterPlain = plainProse(change.text);
    if (afterPlain === "") return true;
    const before = note.paragraphs[change.at];
    if (!before) continue;
    const beforePlain = plainProse(before.text);
    if (beforePlain === "") continue;
    if (sentenceSpans(afterPlain).length < sentenceSpans(beforePlain).length) return true;
  }
  return false;
}

function tightenInline(content: readonly NodeJSON[]): NodeJSON[] {
  const out: NodeJSON[] = content.map((node) =>
    node.content && node.type !== "codeBlock"
      ? { ...node, content: tightenInline(node.content) }
      : { ...node },
  );
  for (let i = 0; i < out.length; i++) {
    const node = out[i];
    if (node?.type !== "text" || typeof node.text !== "string") continue;
    if (!TRAILING_SPACES.test(node.text)) continue;
    let j = i + 1;
    let sawCitation = false;
    while (j < out.length && out[j]?.type === CITATION_NODE) {
      sawCitation = true;
      j++;
    }
    if (!sawCitation) continue;
    const after = out[j];
    if (after?.type !== "text" || typeof after.text !== "string") continue;
    if (!CLOSING_PUNCTUATION.test(after.text)) continue;
    const trimmed = node.text.replace(TRAILING_SPACES, "");
    out[i] = { ...node, text: trimmed };
  }
  return out.filter((node) => node.type !== "text" || (node.text ?? "") !== "");
}

/**
 * Removes an added space right before a Citation that stands before closing punctuation
 * ("days [cite]." -> "days[cite].") when `enabled` is true so Update the sentence keeps
 * the sentence's punctuation tight (#4285).
 */
export function tightenStopCitationSpaces(blocks: readonly NodeJSON[], enabled = true): NodeJSON[] {
  if (!enabled) return [...blocks];
  return blocks.map((block) =>
    block.content && block.type !== "codeBlock"
      ? { ...block, content: tightenInline(block.content) }
      : block,
  );
}
