const ATTACHED_INDEX_BEFORE = /[\p{L}\p{N}_\])]/u;
const BLANK_LINE = /^(?: {0,3}> ?)*[ \t]*(?:\r?\n|$)/;
const LIST_ITEM_LINE = /^(?: {0,3}> ?)* {0,3}(?:[-*+]|\d+[.)])[ \t]/;
const INDENTED_CODE_LINE = /^(?: {0,3}> ?)*(?: {4}|\t)/;

/** Whether `at` directly follows a letter, digit, underscore, `]`, or `)` (ordinary index/slice, #4392). */
export const isAttachedShortIndex = (source: string, at: number, afterTagEnd: number): boolean =>
  at > 0 && at !== afterTagEnd && ATTACHED_INDEX_BEFORE.test(source[at - 1] ?? "");

/**
 * Tracks blank lines, list items, and 4-space/tab indented code blocks while scanning Markdown
 * on the conversation-files path so code blocks never have `[:…]` tokens stripped (#4392).
 */
export function createIndentedCodeGuard(enabled: boolean) {
  let prevLineBlank = true;
  let prevNonBlankWasList = false;
  let inIndentedCode = false;

  return {
    skipBlank(source: string, at: number): number {
      if (!enabled) return 0;
      const len = BLANK_LINE.exec(source.slice(at))?.[0].length ?? 0;
      if (len > 0) prevLineBlank = true;
      return len;
    },
    onFence(): void {
      prevLineBlank = true;
      prevNonBlankWasList = false;
      inIndentedCode = false;
    },
    skipIndentedCode(source: string, at: number): number {
      if (!enabled) return -1;
      const allowed = inIndentedCode || (prevLineBlank && !prevNonBlankWasList);
      if (allowed && INDENTED_CODE_LINE.test(source.slice(at, at + 28))) {
        inIndentedCode = true;
        prevLineBlank = false;
        const nl = source.indexOf("\n", at);
        return nl === -1 ? source.length : nl + 1;
      }
      inIndentedCode = false;
      prevLineBlank = false;
      prevNonBlankWasList = LIST_ITEM_LINE.test(source.slice(at, at + 28));
      return -1;
    },
  };
}
