const ATTACHED_INDEX_BEFORE = /[\p{L}\p{N}_\])]/u;
const BLANK_LINE = /^(?: {0,3}> ?)*[ \t]*(?:\r?\n|$)/;
const LIST_ITEM_LINE = /^(?: {0,3}> ?)* {0,3}(?:[-*+]|\d+[.)])[ \t]/;
const INDENTED_CODE_LINE = /^(?: {0,3}> ?)*(?: {4}|\t)/;

/** Whether `at` directly follows a letter, digit, underscore, `]`, or `)` (ordinary index/slice, #4392). */
export const isAttachedShortIndex = (source: string, at: number, afterTagEnd: number): boolean =>
  at > 0 && at !== afterTagEnd && ATTACHED_INDEX_BEFORE.test(source[at - 1] ?? "");

/**
 * Tracks blank lines, list items, and 4-space/tab indented code lines while scanning Markdown
 * on the conversation-files path so only the loose files-path `[:…]` catch turns off on indented
 * lines, leaving real handles and `[cite:…]` tags to behave identically to `main` (#4392).
 */
export function createIndentedCodeGuard(enabled: boolean) {
  let prevLineBlank = true;
  let prevNonBlankWasList = false;
  let inIndentedCode = false;

  return {
    onFence(): void {
      prevLineBlank = true;
      prevNonBlankWasList = false;
      inIndentedCode = false;
    },
    enterLine(source: string, at: number): boolean {
      if (!enabled) return false;
      const lineEnd = source.indexOf("\n", at);
      const line = lineEnd === -1 ? source.slice(at) : source.slice(at, lineEnd + 1);
      if (BLANK_LINE.test(line)) {
        prevLineBlank = true;
        return false;
      }
      const allowed = inIndentedCode || (prevLineBlank && !prevNonBlankWasList);
      if (allowed && INDENTED_CODE_LINE.test(line.slice(0, 28))) {
        inIndentedCode = true;
        prevLineBlank = false;
        return true;
      }
      inIndentedCode = false;
      prevLineBlank = false;
      prevNonBlankWasList = LIST_ITEM_LINE.test(line.slice(0, 28));
      return false;
    },
  };
}
