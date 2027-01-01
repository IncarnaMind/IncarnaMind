/**
 * The parts of a web page that its reader opens (#5198): a tab's panel, an accordion's part, what
 * the browser's own search opens. Each stands where it is with the words that open it; what
 * nothing shown opens, a menu, a dialog and a cookie notice stay as the page has them.
 */
import type { parseHTML } from "linkedom";
import { isCookieNotice } from "../web/cookieNotice";
import { ABOUT_THE_SITE, HIDDEN, letters, squeezed } from "./dataTables";

type Page = Pick<
  ReturnType<typeof parseHTML>["document"],
  "querySelector" | "querySelectorAll" | "createElement"
>;
type Element = NonNullable<ReturnType<Page["querySelector"]>>;

const TAB = "[role=tab], [role=tablist] *";
const OPENERS = [
  "[aria-controls]",
  "[data-bs-target]",
  "[data-target]",
  "[role=tab]",
  'a[href^="#"]',
].join(", ");
const FOUND_BY_SEARCH = '[hidden="until-found" i]';

const SITE_ONLY = [
  ABOUT_THE_SITE,
  "[role=menu], [role=menubar], [role=listbox], [role=search], [role=tooltip], [aria-modal=true]",
  "menu, [popover], [class*=dropdown i], [class*=modal i], [class*=gdpr i], [id*=gdpr i]",
].join(", ");
const OPENS_A_MENU = "[aria-haspopup]:not([aria-haspopup=false])";
/** What a filter, a menu or a form is made of, and a part with something to say is not. */
const CONTROLS = "a, button, label, legend, option";
const HOLDS_ITEMS = /^(?:table|ul|ol|dl|p)$/;
const HOLDS_ROWS = /^(?:tbody|thead|tfoot|tr|td|th|li|dt|dd)$/;

/** How many of the elements around a part are looked at for a cookie notice. */
const MOST_AROUND = 5;
/** How often parts inside parts are looked through again. */
const MOST_ROUNDS = 5;

const nameOf = (element: Element) => element.localName.toLowerCase();

function wordsOf(opener: Element): string {
  if (opener.closest(HIDDEN)) return "";
  const copy = opener.cloneNode(true) as Element;
  for (const each of Array.from(copy.querySelectorAll(`${HIDDEN}, svg, style, script`)))
    each.remove();
  const words = (copy.textContent ?? "").replace(/\s+/g, " ").trim();
  return /[\p{L}\p{N}]/u.test(words) ? words : "";
}

/** Whether one of the few elements around it is the notice a site shows for its cookies. */
function inCookieNotice(part: Element): boolean {
  let around: Element | null = part;
  for (let at = 0; at < MOST_AROUND && around; at++) {
    if (around.matches("article, main, body")) return false;
    if (isCookieNotice([around.textContent ?? ""], [], letters)) return true;
    around = around.parentElement;
  }
  return false;
}

function isOfTheSite(part: Element, opener: Element | null): boolean {
  if (part.closest(SITE_ONLY) || opener?.closest(SITE_ONLY) || opener?.matches(OPENS_A_MENU))
    return true;
  const header = part.closest("header");
  if (header && !header.closest("article, main")) return true;
  const controls = Array.from(part.querySelectorAll(CONTROLS)).filter(
    (each) => !each.parentElement?.closest(CONTROLS),
  );
  const inControls = controls.reduce((sum, each) => sum + squeezed(each.textContent).length, 0);
  return inControls * 2 > squeezed(part.textContent).length || inCookieNotice(part);
}

function show(part: Element): void {
  part.removeAttribute("hidden");
  part.removeAttribute("aria-hidden");
  const style = part.getAttribute("style");
  if (style) part.setAttribute("style", style.replace(/(?:display|visibility)\s*:[^;]*;?/gi, ""));
}

/** Whether nothing with words stands between the opener and its part, as in an accordion. */
function standsBefore(opener: Element, part: Element): boolean {
  for (let at: Element | null = opener; at; at = at.parentElement) {
    let next = at.nextSibling as Element | null;
    while (next && next !== part && squeezed(next.textContent) === "")
      next = next.nextSibling as Element | null;
    if (next) return next === part;
  }
  return false;
}

interface Pair {
  opener: Element;
  part: Element;
}

function pairsOf(page: Page): Pair[] {
  const byId = new Map<string, Element>();
  for (const each of Array.from(page.querySelectorAll("[id]")))
    if (!byId.has(each.id)) byId.set(each.id, each);
  const pairs = Array.from(page.querySelectorAll(OPENERS)).flatMap((opener) => {
    const named = ["data-bs-target", "data-target", "href"].flatMap((name) => {
      const value = opener.getAttribute(name) ?? "";
      return value.startsWith("#") ? [value.slice(1)] : [];
    });
    const ids = new Set([...(opener.getAttribute("aria-controls") ?? "").split(/\s+/), ...named]);
    return [...ids].flatMap((id) => {
      const part = byId.get(id);
      return part && !part.contains(opener) ? [{ opener, part }] : [];
    });
  });
  for (const part of Array.from(page.querySelectorAll("[role=tabpanel][aria-labelledby]"))) {
    const opener = byId.get(part.getAttribute("aria-labelledby") ?? "");
    if (opener && !part.contains(opener)) pairs.push({ opener, part });
  }
  return pairs;
}

function name(page: Page, opener: Element, part: Element, words: string, tab: boolean): void {
  const said = squeezed(part.textContent).startsWith(squeezed(words));
  const button = nameOf(opener) === "button" || opener.matches("[role=button]");
  const heading = opener.closest("h1, h2, h3, h4, h5, h6");
  if (!tab && standsBefore(opener, part)) {
    if (!button) return;
    const written = page.createElement(heading ? "span" : "p");
    written.textContent = words;
    opener.replaceWith(written);
    // Finding the article drops a heading whose class says "header", as an accordion's does.
    heading?.removeAttribute("class");
    heading?.removeAttribute("id");
    return;
  }
  if (!said && !HOLDS_ROWS.test(nameOf(part))) {
    const label = page.createElement("p");
    const strong = page.createElement("strong");
    strong.textContent = words;
    label.append(strong);
    if (HOLDS_ITEMS.test(nameOf(part))) part.before(label);
    else part.prepend(label);
  }
  if (tab) opener.remove();
}

/** Shows them in `page`, and says whether it changed anything there. */
export function openParts(page: Page): boolean {
  const named = new Set<Element>();
  const pairs = pairsOf(page);
  const waiting = openPairs(page, pairs, named);
  let searched = false;
  for (const part of Array.from(page.querySelectorAll(FOUND_BY_SEARCH))) {
    if (isOfTheSite(part, null)) continue;
    show(part);
    searched = true;
  }
  if (searched) openPairs(page, waiting, named);
  return searched || named.size > 0;
}

/** Opens the parts whose openers are shown, and gives the pairs whose openers aren't yet. */
function openPairs(page: Page, pairs: readonly Pair[], named: Set<Element>): readonly Pair[] {
  let waiting = pairs;
  for (let round = 0; round < MOST_ROUNDS && waiting.length > 0; round++) {
    const left: Pair[] = [];
    for (const { opener, part } of waiting) {
      const tab = opener.matches(TAB) || part.matches("[role=tabpanel]");
      const hidden = part.matches(HIDDEN);
      if (!hidden && !tab && !opener.hasAttribute("aria-expanded")) continue;
      const words = wordsOf(opener);
      if (words === "") {
        left.push({ opener, part });
        continue;
      }
      if (squeezed(part.textContent) === "" || isOfTheSite(part, opener)) continue;
      show(part);
      if (!named.has(part)) name(page, opener, part, words, tab);
      else if (tab) opener.remove();
      named.add(part);
    }
    if (left.length === waiting.length) break;
    waiting = left;
  }
  return waiting;
}
