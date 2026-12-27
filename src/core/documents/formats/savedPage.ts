/**
 * The article of a page a browser saved (#5152), found as a page fetched by its address has its
 * article found: without the site's menu, related articles, comments and cookie notice. The whole
 * page is read where that would lose something of it.
 */
import { Readability } from "@mozilla/readability";
// The renderer build aliases "linkedom" to "linkedom/worker" (electron.vite.config.ts) so the
// browser bundle skips canvas while the CommonJS main build resolves "linkedom" cleanly.
import { parseHTML } from "linkedom";
import { escapeXml } from "../../../shared/escaping";
import { dataTables, HIDDEN, leavesOutTable, letters, squeezed, withoutHidden } from "./dataTables";
import { htmlTitle } from "./htmlTitle";
import { openParts } from "./openParts";

/** Less than this isn't an article. */
const LEAST_ARTICLE = 300;
/** Of an article there is at least this part of the page's text. */
const LEAST_SHARE = 0.25;

const NOT_TEXT = "script, style, noscript, template, svg";

/** The page as its reader sees it (#5198); null for one that hides nothing. */
export function shownPage(source: string): string | null {
  const page = parseHTML(/<html[\s>]/i.test(source) ? source : `<html><body>${source}`).document;
  const opened = openParts(page);
  const hidden = page.querySelectorAll(HIDDEN).length;
  if (!opened && hidden === 0) return null;
  return withoutHidden(page).toString();
}

export const savedPage = (source: string): string | null => articleOf(source) ?? shownPage(source);

/** Null where the page is better read whole: hardly an article, or one that leaves out a table. */
export function articleOf(source: string): string | null {
  const page = parseHTML(source).document;
  for (const element of Array.from(page.querySelectorAll(NOT_TEXT))) element.remove();
  openParts(page);
  const whole = letters(page.body?.textContent ?? "");
  const tables = dataTables(page);
  const article = new Readability(page).parse();
  if (!article?.content) return null;
  const found = letters(article.textContent ?? "");
  if (found < LEAST_ARTICLE || found < whole * LEAST_SHARE) return null;
  if (leavesOutTable(tables, article.textContent)) return null;
  const title = article.title?.trim() || htmlTitle(source);
  const titled = title && !squeezed(article.textContent).startsWith(squeezed(title));
  return `${titled ? `<h1>${escapeXml(title)}</h1>` : ""}${article.content}`;
}
