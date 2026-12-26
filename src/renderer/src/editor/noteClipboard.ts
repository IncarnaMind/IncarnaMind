/**
 * What a copy of a Note puts on the clipboard (#5017): the Note's own HTML, with its Citations'
 * sources and quotes, ids and checks, in a format of IncarnaMind's own, and in the format every
 * app pastes, only what the page shows. A paste or drop into a Note reads the first.
 */
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { footnoteCommentsHtml, wordFootnoteHtml } from "./wordFootnoteMarks";

export const NOTE_HTML_TYPE = "application/x-incarnamind-note";

const SHOWN_ATTRIBUTES: ReadonlySet<string> = new Set([
  "alt",
  "checked",
  "colspan",
  "dir",
  "height",
  "href",
  "lang",
  "name",
  "rowspan",
  "src",
  "start",
  "style",
  "type",
  "value",
  "width",
]);

/** The classes and ids Word finds a pasted footnote's parts by, and a code block's language. */
const READ_BY_OTHER_APPS: Readonly<Record<string, RegExp>> = {
  class: /^(?:Mso\w+|language-[\w+#-]+)$/,
  id: /^ftn\d+$/,
};

const BORDER = "border: 1px solid #000";

const addStyle = (element: Element, style: string) => {
  const own = (element.getAttribute("style") ?? "").replace(/;\s*$/, "");
  element.setAttribute("style", own === "" ? style : `${own}; ${style}`);
};

const directChild = (parent: Element, tag: string): Element | undefined => {
  for (const child of parent.children) {
    if (child.tagName.toLowerCase() === tag) return child;
  }
  return undefined;
};

/**
 * Turns a Tiptap checklist into plain list items prefixed with ☒ or ☐ so mail programs that strip
 * form controls still show done tasks apart from open ones (#5134).
 */
function flattenTaskLists(doc: Document, body: HTMLElement): void {
  for (const list of body.querySelectorAll('ul[data-type="taskList"]')) {
    addStyle(list, "list-style-type: none");
  }
  for (const item of body.querySelectorAll('li[data-type="taskItem"]')) {
    const label = directChild(item, "label");
    const box = label?.querySelector('input[type="checkbox"]');
    const checked =
      item.getAttribute("data-checked") === "true" || box?.hasAttribute("checked") === true;
    if (box) label?.remove();
    const wrapper = directChild(item, "div");
    if (wrapper) wrapper.replaceWith(...wrapper.childNodes);
    const first = item.firstElementChild;
    const firstTag = first?.tagName.toLowerCase();
    const target = first && firstTag !== "ul" && firstTag !== "ol" ? first : item;
    const mark = checked ? "☒" : "☐";
    const hasContent =
      (target.textContent ?? "") !== "" || target.querySelector("img, br") !== null;
    target.prepend(doc.createTextNode(hasContent ? `${mark} ` : mark));
  }
}

/** A Note's HTML with nothing in it but what the page shows, its tables with plain borders. */
export function shownHtml(html: string): string {
  if (html === "") return "";
  const doc = document.implementation.createHTMLDocument("");
  const { body } = doc;
  body.innerHTML = footnoteCommentsHtml(html);
  for (const element of body.querySelectorAll("[hidden]")) element.remove();
  flattenTaskLists(doc, body);
  for (const element of body.querySelectorAll("*")) {
    const formula = element.getAttribute("data-latex");
    if (formula) element.textContent = `$${formula}$`;
    for (const { name, value } of [...element.attributes]) {
      if (!SHOWN_ATTRIBUTES.has(name) && !READ_BY_OTHER_APPS[name]?.test(value))
        element.removeAttribute(name);
    }
    const tag = element.tagName.toLowerCase();
    if (tag === "table") addStyle(element, "border-collapse: collapse");
    if (tag === "td" || tag === "th") addStyle(element, BORDER);
    if (tag === "span" && element.attributes.length === 0) {
      element.replaceWith(...element.childNodes);
    }
  }
  return wordFootnoteHtml(body.innerHTML);
}

/** Puts a Note's copy into `data`, each format with its own HTML. */
export function setNoteHtml(data: DataTransfer, html: string): void {
  data.setData(NOTE_HTML_TYPE, html);
  data.setData("text/html", shownHtml(html));
}

/** The HTML a paste or drop into a Note reads: a Note's own when the copy has it. */
export const noteHtmlOf = (data: DataTransfer | null | undefined): string =>
  data?.getData(NOTE_HTML_TYPE) || data?.getData("text/html") || "";

export const NoteClipboard = Extension.create({
  name: "noteClipboard",
  // After every other extension: it splits the HTML they leave, and its swap is the last a paste gets.
  priority: 1,

  addProseMirrorPlugins() {
    let given = "";
    const take = (data: DataTransfer | null) => {
      given = data?.getData(NOTE_HTML_TYPE) ?? "";
      return false;
    };
    return [
      new Plugin({
        key: new PluginKey("noteClipboard"),
        view: ({ dom }) => {
          const split = (data: DataTransfer | null) => {
            const html = data?.getData("text/html") ?? "";
            // An editor inside another's page has split it already.
            if (data && html !== "" && !data.getData(NOTE_HTML_TYPE)) setNoteHtml(data, html);
          };
          const copied = (event: ClipboardEvent) => split(event.clipboardData);
          const dragged = (event: DragEvent) => split(event.dataTransfer);
          const forget = () => {
            given = "";
          };
          dom.addEventListener("copy", copied);
          dom.addEventListener("cut", copied);
          dom.addEventListener("dragstart", dragged);
          dom.addEventListener("paste", forget);
          dom.addEventListener("drop", forget);
          return {
            destroy: () => {
              dom.removeEventListener("copy", copied);
              dom.removeEventListener("cut", copied);
              dom.removeEventListener("dragstart", dragged);
              dom.removeEventListener("paste", forget);
              dom.removeEventListener("drop", forget);
            },
          };
        },
        props: {
          handleDOMEvents: {
            paste: (_view, event) => take(event.clipboardData),
            drop: (_view, event) => take(event.dataTransfer),
          },
          transformPastedHTML: (html) => given || html,
        },
      }),
    ];
  },
});
