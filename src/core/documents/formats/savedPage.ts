/**
 * The article of a page a browser saved (#5152), found as a page fetched by its address has its
 * article found: without the site's menu, related articles, comments and cookie notice. The whole
 * page is read where that would lose something of it.
 */
import { Readability } from "@mozilla/readability";
// The build with no canvas to look for, for the viewer's window too.
import { parseHTML } from "linkedom/worker";
import { escapeXml } from "../../../shared/escaping";
import { CJK } from "../../../shared/text";
import { dataTables, leavesOutTable, squeezed } from "./dataTables";
import { htmlTitle } from "./htmlTitle";

/** Less than this isn't an article; a CJK character counts as three letters. */
const LEAST_ARTICLE = 300;
/** Of an article there is at least this part of the page's text. */
const LEAST_SHARE = 0.25;

const CJK_LETTER = new RegExp(`[${CJK}]`, "u");
const NOT_TEXT = "script, style, noscript, template, svg";

function letters(text: string): number {
  let count = 0;
  for (const letter of text.match(/[\p{L}\p{N}]/gu) ?? []) count += CJK_LETTER.test(letter) ? 3 : 1;
  return count;
}

/** Null where the page is better read whole: hardly an article, or one that leaves out a table. */
export function articleOf(source: string): string | null {
  const page = parseHTML(source).document;
  for (const element of Array.from(page.querySelectorAll(NOT_TEXT))) element.remove();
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
