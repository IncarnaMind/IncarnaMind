/**
 * Incremental Markdown User-name streamer (#4893): seals completed top-level paragraphs so long
 * replies scan only the active paragraph per delta, and resets immediately on mid-stream Settings
 * name changes.
 */
import type { UserNameFormat, UserNameOptions } from "./userName";
import type { MarkdownScanResult } from "./userNameScan";

export type ReplaceMarkdownFn = (
  text: string,
  name: string,
  trimPartial: boolean,
  options: UserNameOptions | undefined,
  prevNonDecor?: string,
) => MarkdownScanResult;

export function makeUserNameStream(replaceInMarkdown: ReplaceMarkdownFn) {
  let cachedName: string | null = null;
  let cachedExactOnly = false;
  let cachedFormat: UserNameFormat = "markdown";
  let cachedPreserve: ReadonlySet<string> | undefined;
  let sealedRaw = "";
  let sealedShown = "";
  let sealedPrevNonDecor = "";
  let lastText: string | null = null;
  let lastGrowing = false;
  let lastResult = "";

  const reset = () => {
    sealedRaw = "";
    sealedShown = "";
    sealedPrevNonDecor = "";
    lastText = null;
    lastResult = "";
  };

  return {
    update(text: string, name: string | null, growing: boolean, options?: UserNameOptions): string {
      if (name === null || text === "") {
        reset();
        return text;
      }
      const exactOnly = options?.exactOnly === true;
      const format = options?.format ?? "markdown";
      const preserve = options?.preserve;
      if (exactOnly && preserve?.has("{{me}}")) return text;
      const sameConfig =
        name === cachedName &&
        exactOnly === cachedExactOnly &&
        format === cachedFormat &&
        preserve === cachedPreserve;
      if (sameConfig && text === lastText && growing === lastGrowing) return lastResult;
      if (!sameConfig || !text.startsWith(sealedRaw)) {
        cachedName = name;
        cachedExactOnly = exactOnly;
        cachedFormat = format;
        cachedPreserve = preserve;
        reset();
      }
      const tail = text.slice(sealedRaw.length);
      let result: string;
      if (tail === "") {
        result = sealedShown;
      } else if (!tail.includes("{") && !tail.includes("｛")) {
        result = sealedShown + tail;
      } else {
        const scanned = replaceInMarkdown(tail, name, growing, options, sealedPrevNonDecor);
        if (scanned.safeSealOffset > 0) {
          sealedRaw += tail.slice(0, scanned.safeSealOffset);
          sealedShown += scanned.text.slice(0, scanned.safeSealShownLen);
          sealedPrevNonDecor = scanned.safeSealPrevNonDecor;
          result = sealedShown + scanned.text.slice(scanned.safeSealShownLen);
        } else {
          result = sealedShown + scanned.text;
        }
      }
      lastText = text;
      lastGrowing = growing;
      lastResult = result;
      return result;
    },
    reset,
  };
}
