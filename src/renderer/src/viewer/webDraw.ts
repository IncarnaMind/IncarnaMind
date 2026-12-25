/** A saved web page's article, drawn for its viewer. */
import { inlineText, raisedBy } from "../../../core/documents/formats/webText";
import type { XmlNode } from "../../../core/documents/formats/xml";
import { shiftedDigits } from "../../../core/documents/tableCells";
import type { MessageKey } from "../../../shared/i18n";
import { loadDocumentPicture, picturePlaceholder } from "./documentPicture";

/** Any other element is drawn as its content alone. */
const DRAWN = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "dl",
  "dt",
  "dd",
  "figure",
  "figcaption",
  "hr",
  "br",
  "strong",
  "em",
  "code",
  "sub",
  "sup",
  "s",
  "mark",
]);

const count = (value: string | undefined, below = 1000) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 && number < below ? String(number) : null;
};

/** A picture the page shows from its own saved files (#756): "pictures/<hash>.png". */
const SAVED_PICTURE = /^pictures\/[0-9a-f]{64}\.(?:png|jpg|gif|webp|avif)$/;

/** Where a snapshot is drawn: its Document, and what stops its pictures' loading. */
interface DrawContext {
  documentId: string;
  signal: AbortSignal;
  t: (key: MessageKey) => string;
  /** Pictures shown so far, numbered as the page shows them. */
  pictures: number;
}

/** The page the viewer draws into (the name `Document` is the Library's). */
type Page = HTMLElement["ownerDocument"];

/**
 * A picture saved with the page, read from its file once drawn; a box of its
 * size meanwhile, so the page doesn't move as it comes in.
 */
function savedPicture(
  owner: Page,
  src: string,
  alt: string,
  size: { width: string | null; height: string | null },
  context: DrawContext,
): HTMLElement {
  const picture = owner.createElement("img");
  picture.alt = alt;
  picture.className = "document-image document-web-picture";
  picture.dataset.quoteSkip = "";
  picture.dataset.testid = "web-picture";
  picture.dataset.pictureViewer = "";
  context.pictures += 1;
  picture.dataset.figure = String(context.pictures);
  if (size.width && size.height) {
    picture.style.aspectRatio = `${size.width} / ${size.height}`;
    picture.style.width = `min(100%, ${size.width}px)`;
  }
  // A button, so the keyboard reaches the picture too; its own click opens the viewer.
  const button = owner.createElement("button");
  button.type = "button";
  button.dataset.pictureButton = "";
  Object.assign(button.style, {
    display: "block",
    maxWidth: "100%",
    border: "0",
    padding: "0",
    background: "none",
    cursor: "zoom-in",
  });
  button.append(picture);
  loadDocumentPicture(context.documentId, src, context.signal).then(
    (url) => {
      if (!context.signal.aborted) picture.src = url;
    },
    () => {
      if (context.signal.aborted) return;
      button.replaceWith(
        picturePlaceholder(owner, alt, context.t("viewer.markdown.imageMissing"), context.t),
      );
    },
  );
  return button;
}

const withDigits = (nodes: readonly XmlNode[], raised: boolean): XmlNode[] =>
  nodes.map((node) =>
    typeof node === "string"
      ? shiftedDigits(node, raised)
      : { ...node, children: withDigits(node.children, raised) },
  );

/**
 * Draws a snapshot's article with DOM calls, never as markup: only the
 * elements in `DRAWN`, links to web addresses (which open in the browser),
 * the pictures saved with the page, from its own files, and a placeholder
 * for each picture that wasn't saved, which isn't fetched.
 */
export function drawWebPage(
  nodes: readonly XmlNode[],
  parent: HTMLElement,
  blocks: ReadonlyMap<XmlNode, number>,
  context: DrawContext,
): void {
  const owner = parent.ownerDocument;
  for (const node of nodes) {
    if (typeof node === "string") {
      parent.append(owner.createTextNode(node));
      continue;
    }
    const raised = raisedBy(node);
    // Drawn as the page is read, so a quote with "km²" in it is found here too (#5198).
    if (raised !== null && /^\d+$/.test(inlineText(node.children))) {
      drawWebPage(withDigits(node.children, raised), parent, blocks, context);
      continue;
    }
    const name = node.name.toLowerCase();
    let element: HTMLElement | null = null;
    let inner: HTMLElement | null = null;
    if (name === "img") {
      const alt = node.attrs.alt?.trim() ?? "";
      const src = node.attrs.src ?? "";
      parent.append(
        SAVED_PICTURE.test(src)
          ? savedPicture(
              owner,
              src,
              alt,
              { width: count(node.attrs.width, 20_000), height: count(node.attrs.height, 20_000) },
              context,
            )
          : picturePlaceholder(owner, alt, context.t("viewer.web.pictureNotSaved"), context.t),
      );
      continue;
    }
    if (name === "a") {
      const href = node.attrs.href ?? "";
      if (/^https?:\/\//i.test(href)) {
        const link = owner.createElement("a");
        link.href = href;
        link.target = "_blank";
        link.rel = "noreferrer";
        element = link;
      }
    } else if (name === "table") {
      element = owner.createElement("div");
      element.className = "document-table";
      inner = owner.createElement("table");
      element.append(inner);
    } else if (DRAWN.has(name)) {
      element = owner.createElement(name);
      const start = name === "ol" ? count(node.attrs.start) : null;
      if (start) element.setAttribute("start", start);
      for (const span of name === "td" || name === "th" ? ["colspan", "rowspan"] : []) {
        const value = count(node.attrs[span]);
        if (value) element.setAttribute(span, value);
      }
    }
    const block = blocks.get(node);
    if (element && block !== undefined) element.dataset.block = String(block);
    drawWebPage(node.children, inner ?? element ?? parent, blocks, context);
    if (element) parent.append(element);
  }
}
