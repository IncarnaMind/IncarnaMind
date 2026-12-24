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

const squeezed = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, "");

type Page = ReturnType<typeof parseHTML>["document"];

/** The words of each table that holds data rather than the page's layout. */
function dataTables(page: Page): string[] {
  return Array.from(page.querySelectorAll("table")).flatMap((table) => {
    if (table.querySelector("table")) return [];
    const rows = Array.from(table.querySelectorAll("tr")).filter(
      (row) =>
        Array.from(row.querySelectorAll("td, th")).filter((cell) => squeezed(cell.textContent))
          .length > 1,
    );
    return rows.length > 1 ? [squeezed(table.textContent)] : [];
  });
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
  const read = squeezed(article.textContent);
  if (tables.some((table) => !read.includes(table))) return null;
  const title = article.title?.trim() || htmlTitle(source);
  const titled = title && !read.startsWith(squeezed(title));
  return `${titled ? `<h1>${escapeXml(title)}</h1>` : ""}${article.content}`;
}
