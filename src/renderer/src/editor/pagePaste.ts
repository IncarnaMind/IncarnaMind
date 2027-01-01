import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { MAIL_QUOTE_HTML } from "./mailQuoteSchema";

const FROM_A_PAGE =
  /<(?:a|pre|math|sup|sub|template|noscript|img)\b|\bhidden\b|display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all/i;
/** The quotes mail programs make of the mail answered: Apple Mail's, Outlook's and Thunderbird's, Gmail's, Proton Mail's and NetEase's. */
const MAIL_QUOTES =
  'blockquote[type="cite" i], div.gmail_quote blockquote, blockquote.protonmail_quote, blockquote#isReplyContent';
const FROM_A_MAIL =
  /<blockquote\b[^>]*(?:\btype=["']?cite|gmail_quote|protonmail_quote|isReplyContent)/i;
/** Part of a table without its table, which only the editor's own reader puts back in one. */
const PART_OF_A_TABLE =
  /^(?:\s|<meta[^>]*>|<!--.*?-->)*<(?:thead|tbody|tfoot|caption|col|tr|td|th)\b/i;

const HIDDEN_STYLE = /\b(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all)\b/i;

function pixelDimension(element: Element, name: "width" | "height"): number | null {
  const attr = element.getAttribute(name);
  if (attr !== null) {
    const parsed = Number.parseFloat(attr);
    if (Number.isFinite(parsed)) return parsed;
  }
  const style = element.getAttribute("style") ?? "";
  const match = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([\\d.]+)\\s*px`, "i").exec(style);
  if (match?.[1]) {
    const parsed = Number.parseFloat(match[1]);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Removes elements that were invisible in the source page or document (hidden attributes,
 * `display: none`, `visibility: hidden`, `mso-hide: all`, `<template>`, `<noscript>`, and 1–2 px
 * tracking pixels) while keeping IncarnaMind's own hidden clipboard carriers.
 */
export function dropInvisible(body: HTMLElement): void {
  for (const element of [...body.querySelectorAll("template, noscript")]) element.remove();
  for (const element of [...body.querySelectorAll("[hidden], [style]")]) {
    if (
      element.hasAttribute("data-incarnamind-figure-runs") ||
      element.getAttribute("data-type") === "noteTab"
    ) {
      continue;
    }
    if (element.hasAttribute("hidden") || HIDDEN_STYLE.test(element.getAttribute("style") ?? "")) {
      element.remove();
    }
  }
  for (const img of [...body.querySelectorAll("img")]) {
    if (img.getAttribute("data-type") === "picture" || img.hasAttribute("data-word-source")) {
      continue;
    }
    const width = pixelDimension(img, "width");
    const height = pixelDimension(img, "height");
    if ((width !== null && width <= 2) || (height !== null && height <= 2)) img.remove();
  }
}

const RAISED: Readonly<Record<string, string>> = Object.fromEntries(
  [..."0123456789+-−"].map((char, at) => [char, [..."⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻"][at] ?? char]),
);
const LOWERED: Readonly<Record<string, string>> = Object.fromEntries(
  [..."0123456789+-−"].map((char, at) => [char, [..."₀₁₂₃₄₅₆₇₈₉₊₋₋"][at] ?? char]),
);

const textOf = (node: Node): string => (node.textContent ?? "").trim();

/**
 * KaTeX and Wikipedia write a formula twice or three times over: for a screen reader, as its
 * LaTeX, and as it is drawn. One formula of the Note's own takes their place.
 */
function formulas(body: HTMLElement, document: Document): void {
  for (const annotation of [...body.querySelectorAll('annotation[encoding="application/x-tex"]')]) {
    const latex = textOf(annotation);
    const math = annotation.closest("math");
    const drawn = annotation.closest(".katex, .mwe-math-element") ?? math;
    if (!latex || !drawn?.parentNode) continue;
    const display = drawn.closest(".katex-display") ?? drawn;
    const block = display !== drawn || math?.getAttribute("display") === "block";
    const formula = document.createElement(block ? "div" : "span");
    formula.setAttribute("data-type", block ? "block-math" : "inline-math");
    formula.setAttribute("data-latex", latex);
    const holder = display.parentElement;
    const alone = block && holder?.tagName === "P" && textOf(holder) === textOf(display);
    (alone && holder ? holder : display).replaceWith(formula);
  }
}

/** A code block's page puts its language and Copy button inside the block: only the code is kept. */
function codeBlocks(body: HTMLElement): void {
  for (const block of [...body.querySelectorAll("pre")]) {
    const [code, ...more] = block.querySelectorAll("code");
    if (code && more.length === 0) block.replaceChildren(code);
  }
}

/** Raised and lowered digits as their own characters: as plain digits, 10² would be read as 102. */
function shiftedDigits(body: HTMLElement, document: Document): void {
  for (const shifted of [...body.querySelectorAll("sup, sub")]) {
    const characters = shifted.tagName === "SUP" ? RAISED : LOWERED;
    if (!/^[\d+\-−\s]*\d[\d+\-−\s]*$/.test(textOf(shifted))) continue;
    const walker = document.createTreeWalker(shifted, 4);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      text.nodeValue = [...(text.nodeValue ?? "")].map((char) => characters[char] ?? char).join("");
    }
    shifted.replaceWith(...shifted.childNodes);
  }
}

/** The character before `node` in its paragraph. */
function charBefore(node: Element): string {
  for (let at: Node | null = node; at && at.nodeName !== "P" && at.nodeName !== "LI"; ) {
    for (let before = at.previousSibling; before; before = before.previousSibling) {
      const words = before.nodeType === 8 ? "" : (before.textContent ?? "");
      if (words !== "") return words.at(-1) ?? "";
    }
    at = at.parentNode;
  }
  return "";
}

/** A link drawn as a small label in the text, as chat pages draw a source, or named one by its page. */
const isChip = (link: Element): boolean => {
  const holder = link.closest('[data-testid*="citation" i], [class*="citation" i], cite');
  return holder !== null || /(?:^|\s)rounded(?:-|\s|$)/.test(link.getAttribute("class") ?? "");
};

const NUMBER = /^\[?(\d{1,3}(?:[-–]\d{1,3})?)\]?$/;

/** Whether a link goes to another page, not to a note further down its own. */
const leavesThePage = (link: Element): boolean =>
  /^https?:\/\/[^#]*$/i.test(link.getAttribute("href") ?? "");

/**
 * An answer's own source marks stay its links, set apart from the words they stand after: a number
 * as "[1]", a source's name as "(City News)". Joined on, "12%" and a link "1" would
 * read as 12%1.
 */
function sourceMarks(body: HTMLElement, document: Document): void {
  for (const link of [...body.querySelectorAll("a[href]")]) {
    if (!leavesThePage(link)) continue;
    const before = charBefore(link);
    const number = NUMBER.exec(textOf(link))?.[1];
    if (number !== undefined) {
      if (before === "" || (/\s/.test(before) && !isChip(link) && !link.closest("sup"))) continue;
      link.textContent = `[${number}]`;
      const raised = link.closest("sup");
      if (raised && textOf(raised) === textOf(link)) raised.replaceWith(link);
      continue;
    }
    const name = textOf(link).replace(/\s*\+\d+$/, "");
    if (!isChip(link) || before === "" || name === "" || name.length > 80) continue;
    if (/^[([（【]/.test(name) || /[([（【]/.test(before)) continue;
    link.textContent = name;
    link.before(/\s/.test(before) || /[\u2e80-\u9fff\uff00-\uffef]/.test(before) ? "(" : " (");
    link.after(")");
  }
}

/** HTML copied from a web page or a mail without what its page added around the words; other HTML as it is. */
export function fromPage(html: string): string {
  const read = FROM_A_PAGE.test(html) || FROM_A_MAIL.test(html);
  if (!read || PART_OF_A_TABLE.test(html)) return html;
  const document = new DOMParser().parseFromString(html, "text/html");
  const { body } = document;
  dropInvisible(body);
  for (const quote of body.querySelectorAll(MAIL_QUOTES)) quote.setAttribute(MAIL_QUOTE_HTML, "");
  formulas(body, document);
  codeBlocks(body);
  sourceMarks(body, document);
  shiftedDigits(body, document);
  // A page's style names mean something else in the app's own style sheet, and would go out with a copy.
  for (const link of body.querySelectorAll("a[class]")) link.removeAttribute("class");
  return body.innerHTML;
}

export const PagePaste = Extension.create({
  name: "pagePaste",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("pagePaste"),
        props: { transformPastedHTML: fromPage },
      }),
    ];
  },
});
