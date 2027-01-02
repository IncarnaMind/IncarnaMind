import { parseHTML } from "linkedom";
import { canvasExportPolicy } from "../../shared/canvasPolicy";
import {
  buildCompanionUris,
  type ExportCompanionFile,
  inlineCss,
  inlineJs,
  inlineSrcset,
  lookupCompanion,
} from "./inlineFiles";
import { MARKER_STYLE, MISSING_STYLE, TOKEN, textWithTokens, tokensIn } from "./markers";

export type { ExportCompanionFile };

export interface ExportCitationWords {
  sourcesHeading: string;
  label(token: string, n: number): string;
  source(token: string): string;
  notFound: string;
}

const WS = /^[\t\n\f\r ]+/;
const COMMENT = /^<!--[\s\S]*?(?:-->|$)/;
const DOCTYPE = /^<!doctype\b[^>]*>/i;
const HTML_OPEN = /^<html(?:\s[^>]*)?>/i;
const HEAD_OPEN = /^<head(?:\s[^>]*)?>/i;
const URL_ATTRS = ["src", "href", "poster", "data", "xlink:href"] as const;

const escapeAttr = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

function skipTrivia(html: string, from: number): number {
  let at = from;
  for (;;) {
    const rest = html.slice(at);
    const ws = WS.exec(rest);
    if (ws) {
      at += ws[0].length;
      continue;
    }
    const comment = COMMENT.exec(rest);
    if (comment) {
      at += comment[0].length;
      continue;
    }
    return at;
  }
}

/**
 * Inserts `<meta http-equiv="Content-Security-Policy">` as the very first child of `<head>`,
 * creating `<head>` after any `<!doctype>` and `<html>` opening tag when the page has none.
 */
export function insertExportPolicy(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(canvasExportPolicy())}">`;
  let at = html.startsWith("\uFEFF") ? 1 : 0;
  at = skipTrivia(html, at);
  const doctype = DOCTYPE.exec(html.slice(at));
  if (doctype) at += doctype[0].length;

  const afterHtmlCheck = skipTrivia(html, at);
  const htmlTag = HTML_OPEN.exec(html.slice(afterHtmlCheck));
  if (htmlTag) at = afterHtmlCheck + htmlTag[0].length;

  const afterHeadCheck = skipTrivia(html, at);
  const headTag = HEAD_OPEN.exec(html.slice(afterHeadCheck));
  if (headTag) {
    const headEnd = afterHeadCheck + headTag[0].length;
    return `${html.slice(0, headEnd)}${meta}${html.slice(headEnd)}`;
  }
  return `${html.slice(0, at)}<head>${meta}</head>${html.slice(at)}`;
}

const SOURCES_SECTION_STYLE = [
  "all: initial",
  "display: block",
  "clear: both",
  "box-sizing: border-box",
  "width: 100%",
  "flex: 0 0 100%",
  "grid-column: 1 / -1",
  "margin: 32px 0 0",
  "padding: 20px 24px 28px",
  "border-top: 1px solid rgba(128, 128, 128, 0.25)",
  "background: #fafaf9",
  "color: #1f2330",
  "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
  "font-size: 13px",
  "line-height: 1.5",
  "text-align: left",
].join("; ");

const SOURCES_HEADING_STYLE = [
  "all: initial",
  "display: block",
  "margin: 0 0 10px",
  "font-family: inherit",
  "font-size: 13px",
  "font-weight: 600",
  "line-height: 1.4",
  "color: #1f2330",
].join("; ");

const SOURCES_LIST_STYLE = [
  "all: initial",
  "display: block",
  "margin: 0",
  "padding: 0",
  "list-style: none",
  "font-family: inherit",
  "font-size: 13px",
  "line-height: 1.5",
  "color: #4b5563",
].join("; ");

const SOURCES_ITEM_STYLE = [
  "all: initial",
  "display: block",
  "margin: 4px 0",
  "font-family: inherit",
  "font-size: 13px",
  "line-height: 1.5",
  "color: #4b5563",
].join("; ");

function rewriteFilesInDocument(document: Document, files: readonly ExportCompanionFile[]): void {
  const uris = buildCompanionUris(files);
  const resolveTrim = (raw: string) => lookupCompanion(raw, (n) => uris.get(n) ?? null, true);
  const resolveExact = (raw: string) => lookupCompanion(raw, (n) => uris.get(n) ?? null, false);
  const walk = (node: Node) => {
    if (node.nodeType === 1) {
      const el = node as Element;
      for (const attr of URL_ATTRS) {
        const val = el.getAttribute(attr);
        if (val !== null) {
          const uri = resolveTrim(val);
          if (uri !== null) el.setAttribute(attr, uri);
        }
      }
      const srcset = el.getAttribute("srcset");
      if (srcset !== null) {
        const next = inlineSrcset(srcset, resolveTrim);
        if (next !== srcset) el.setAttribute("srcset", next);
      }
      const styleAttr = el.getAttribute("style");
      if (styleAttr?.toLowerCase().includes("url(")) {
        const next = inlineCss(styleAttr, resolveTrim);
        if (next !== styleAttr) el.setAttribute("style", next);
      }
      const tag = el.nodeName.toUpperCase();
      if (tag === "STYLE" && el.textContent) {
        const next = inlineCss(el.textContent, resolveTrim);
        if (next !== el.textContent) el.textContent = next;
        return;
      }
      if (tag === "SCRIPT" && !el.hasAttribute("src") && el.textContent) {
        const next = inlineJs(el.textContent, resolveExact);
        if (next !== el.textContent) el.textContent = next;
        return;
      }
    }
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  walk(document);
}

function rewriteCitationsInDocument(
  document: Document,
  citationNodes: readonly Text[],
  cited: ReadonlySet<string>,
  words: ExportCitationWords,
): void {
  const numbers = new Map<string, number>();
  const ordered: { token: string; n: number }[] = [];
  const marker = (token: string): Node => {
    if (!cited.has(token)) {
      const missing = document.createElement("span");
      missing.setAttribute("data-missing", "");
      missing.setAttribute("style", MISSING_STYLE);
      missing.setAttribute("title", words.notFound);
      missing.textContent = `[${words.notFound}]`;
      return missing;
    }
    let n = numbers.get(token);
    if (n === undefined) {
      n = numbers.size + 1;
      numbers.set(token, n);
      ordered.push({ token, n });
    }
    const label = words.label(token, n);
    const link = document.createElement("a");
    link.setAttribute("href", `#incarnamind-source-${n}`);
    link.setAttribute("title", label);
    link.setAttribute("aria-label", label);
    link.setAttribute("style", MARKER_STYLE);
    link.textContent = `[${n}]`;
    return link;
  };
  for (const node of citationNodes) {
    const text = node.data;
    const parts: Node[] = [];
    let at = 0;
    for (const match of text.matchAll(TOKEN)) {
      if (match.index > at) parts.push(document.createTextNode(text.slice(at, match.index)));
      parts.push(marker(match[1] ?? ""));
      at = match.index + match[0].length;
    }
    if (at < text.length) parts.push(document.createTextNode(text.slice(at)));
    node.replaceWith(...parts);
  }
  if (ordered.length === 0) return;
  const section = document.createElement("section");
  section.setAttribute("id", "incarnamind-sources");
  section.setAttribute("data-incarnamind-sources", "");
  section.setAttribute("aria-label", words.sourcesHeading);
  section.setAttribute("style", SOURCES_SECTION_STYLE);
  const heading = document.createElement("h2");
  heading.setAttribute("style", SOURCES_HEADING_STYLE);
  heading.textContent = words.sourcesHeading;
  const list = document.createElement("ol");
  list.setAttribute("style", SOURCES_LIST_STYLE);
  for (const { token, n } of ordered) {
    const item = document.createElement("li");
    item.setAttribute("id", `incarnamind-source-${n}`);
    item.setAttribute("style", SOURCES_ITEM_STYLE);
    item.textContent = `[${n}] ${words.source(token)}`;
    list.appendChild(item);
  }
  section.appendChild(heading);
  section.appendChild(list);
  (document.body ?? document).appendChild(section);
}

/**
 * Builds the standalone HTML file for an exported Canvas version: companion files inlined as
 * `data:` URIs, Citations numbered as links to an isolated Sources list at the end, and the
 * no-network CSP `<meta>` placed first in `<head>`. Pages with no companion files and no Citations
 * keep their markup byte-for-byte with only the policy `<meta>` added.
 */
export function buildCanvasExportHtml(input: {
  html: string;
  files: readonly ExportCompanionFile[];
  cited: ReadonlySet<string>;
  words: ExportCitationWords;
}): string {
  const { html, files, cited, words } = input;
  const mayHaveTokens = html.includes("[cite:");
  if (files.length === 0 && !mayHaveTokens) return insertExportPolicy(html);

  const { document } = parseHTML(html);
  const citationNodes = mayHaveTokens
    ? textWithTokens(document).filter((node) => tokensIn(node.data).length > 0)
    : [];
  if (files.length === 0 && citationNodes.length === 0) return insertExportPolicy(html);

  if (files.length > 0) rewriteFilesInDocument(document, files);
  if (citationNodes.length > 0) rewriteCitationsInDocument(document, citationNodes, cited, words);
  return insertExportPolicy(document.toString());
}
