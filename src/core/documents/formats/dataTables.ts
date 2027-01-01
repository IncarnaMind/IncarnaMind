/** The tables of a page that hold its data (#5152): an article found without one of them isn't all the page says. */
import type { parseHTML } from "linkedom";
import { CJK } from "../../../shared/text";

const CJK_LETTER = new RegExp(`[${CJK}]`, "u");

type Page = Pick<ReturnType<typeof parseHTML>["document"], "querySelectorAll">;

export const squeezed = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, "");

/** Letters and digits; a CJK character counts as three. */
export function letters(text: string): number {
  let count = 0;
  for (const letter of text.match(/[\p{L}\p{N}]/gu) ?? []) count += CJK_LETTER.test(letter) ? 3 : 1;
  return count;
}

/** Its menus, its footer, a list of its cookies, a calendar of its posts. */
export const ABOUT_THE_SITE = [
  "nav, footer, dialog, [role=navigation], [role=dialog], [role=alertdialog], #wp-calendar",
  ...["cookie", "consent"].flatMap((name) => [`[id*=${name} i]`, `[class*=${name} i]`]),
].join(", ");

/** The words of each, without its spaces; not of one that lays the page out, or lists links. */
export function dataTables(page: Page): string[] {
  return Array.from(page.querySelectorAll("table")).flatMap((table) => {
    if (table.querySelector("table") || table.closest(ABOUT_THE_SITE)) return [];
    const rows = Array.from(table.querySelectorAll("tr")).filter(
      (row) =>
        Array.from(row.querySelectorAll("td, th")).filter((cell) => squeezed(cell.textContent))
          .length > 1,
    );
    const words = squeezed(table.textContent);
    const linked = Array.from(table.querySelectorAll("a")).map((each) =>
      squeezed(each.textContent),
    );
    return rows.length > 1 && linked.join("").length * 2 <= words.length ? [words] : [];
  });
}

export const HIDDEN = [
  "[hidden]",
  ...["display:none", "display: none", "visibility:hidden", "visibility: hidden"].map(
    (style) => `[style*="${style}" i]`,
  ),
].join(", ");

/** Takes out what a page doesn't show, as finding its article does; a table behind a tab stays. */
export function withoutHidden<Body extends Pick<Page, "querySelectorAll">>(body: Body): Body {
  for (const each of Array.from(body.querySelectorAll(HIDDEN)))
    if (!each.closest("table") && !each.querySelector("table")) each.remove();
  return body;
}

export const leavesOutTable = (tables: readonly string[], article: string | null | undefined) =>
  tables.some((table) => !squeezed(article).includes(table));
