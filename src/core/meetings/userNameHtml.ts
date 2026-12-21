/**
 * Linear HTML text-node scanner for replacing User placeholders in Canvases (#4893):
 * skips tags, quoted attributes, comments, `<script>`, `<style>`, `<code>`, `<pre>`, `<textarea>`.
 */
import type { ReplacedToken, TokenMatch } from "./userNameScan";

const SKIP_HTML_ELEMENTS = new Set(["script", "style", "code", "pre", "textarea"]);

export function scanHtmlUserName(
  html: string,
  matchToken: (text: string, at: number) => TokenMatch | null,
  replaceToken: (text: string, token: string, start: number, end: number) => ReplacedToken | null,
): string {
  if (!html.includes("{") && !html.includes("｛")) return html;
  let out = "";
  let i = 0;
  let plainStart = 0;
  let skipTag: string | null = null;

  const flush = (end: number) => {
    if (end > plainStart) {
      out += html.slice(plainStart, end);
      plainStart = end;
    }
  };

  while (i < html.length) {
    if (html[i] === "<") {
      if (html.startsWith("<!--", i)) {
        const end = html.indexOf("-->", i + 4);
        i = end === -1 ? html.length : end + 3;
        continue;
      }
      let j = i + 1;
      let quote: string | null = null;
      while (j < html.length) {
        const c = html[j];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === ">") {
          j += 1;
          break;
        }
        j += 1;
      }
      const tagText = html.slice(i, j);
      const closeMatch = /^<\/([a-zA-Z][\w:-]*)/.exec(tagText);
      if (closeMatch) {
        const closedName = closeMatch[1]?.toLowerCase() ?? "";
        if (skipTag === closedName) skipTag = null;
      } else if (skipTag === null) {
        const openMatch = /^<([a-zA-Z][\w:-]*)/.exec(tagText);
        const openedName = openMatch?.[1]?.toLowerCase() ?? "";
        if (!/\/>$/.test(tagText) && SKIP_HTML_ELEMENTS.has(openedName)) {
          skipTag = openedName;
        }
      }
      i = j;
      continue;
    }

    if (skipTag === null && (html[i] === "{" || html[i] === "｛")) {
      const tok = matchToken(html, i);
      if (tok) {
        const end = i + tok.length;
        const replaced = replaceToken(html, tok.token, i, end);
        if (replaced) {
          flush(i);
          out += replaced.text;
          i = end + replaced.consumeAfter;
          plainStart = i;
          continue;
        }
        i = end;
        continue;
      }
    }

    i += 1;
  }

  flush(html.length);
  return out;
}
