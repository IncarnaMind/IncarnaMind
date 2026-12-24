/** The tables of a page that hold its data (#5152): an article found without one of them isn't all the page says. */
import type { parseHTML } from "linkedom";

type Page = Pick<ReturnType<typeof parseHTML>["document"], "querySelectorAll">;

export const squeezed = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, "");

/** Its menus, its footer, a list of its cookies, a calendar of its posts. */
const ABOUT_THE_SITE = [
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

export const leavesOutTable = (tables: readonly string[], article: string | null | undefined) =>
  tables.some((table) => !squeezed(article).includes(table));
