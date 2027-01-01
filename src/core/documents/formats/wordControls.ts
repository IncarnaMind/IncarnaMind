/** Content controls around whole paragraphs: which the import reads as ordinary Blocks (#4978). */
import * as Y from "yjs";
import { begunWithControlsClosed } from "../../../shared/wordFiles";
import { WORD_BLOCK_NODE } from "../../api";
import { child, elements, type XmlElement } from "./xml";

/**
 * What a control only for text may say of itself. Any other property makes it more than that: Word
 * fills it from somewhere (a data binding, a table of contents), shows its placeholder, or takes a
 * choice, a date or a picture in it.
 */
const TEXT_ONLY = new Set([
  "w:rPr",
  "w:alias",
  "w:tag",
  "w:id",
  "w:lock",
  "w:placeholder",
  "w:temporary",
  "w:label",
  "w:tabIndex",
  "w:richText",
  "w:text",
  "w15:color",
  "w15:appearance",
  "w15:repeatingSection",
  "w15:repeatingSectionItem",
]);

const LOCKED = new Set(["contentLocked", "sdtContentLocked"]);

const propertiesOf = (sdt: XmlElement): XmlElement[] => elements(child(sdt, "w:sdtPr") ?? sdt);

/** Whether a control's paragraphs are the Note's own, to read and to edit, rather than one kept-as-is Block. */
export const opensControl = (sdt: XmlElement): boolean =>
  !child(sdt, "w:sdtPr") ||
  propertiesOf(sdt).every(
    ({ name, attrs }) =>
      TEXT_ONLY.has(name) && !(name === "w:lock" && LOCKED.has(attrs["w:val"] ?? "")),
  );

/** `sdt` if it is kept as one Block; null for one whose paragraphs are the Note's own. */
export const closedControl = (sdt: XmlElement): XmlElement | null =>
  opensControl(sdt) ? null : sdt;

/** Whether a control takes plain text, in one paragraph: a new one goes after it, not into it. */
export const takesOneParagraph = (sdt: XmlElement): boolean =>
  sdt.name === "w:sdt" && propertiesOf(sdt).some(({ name }) => name === "w:text");

export type KeptWhole = Pick<ReadonlySet<string>, "has">;

/** A run, or someone's insertion, of the text or of a note's part ("word/footnotes.xml!w:r#3"). */
const HOLDS_HIDDEN = /^(?:[^!]+!)?w:(?:r|ins)#/u;

/**
 * For a check of a file: each run of its hidden text is kept as is, and so is an insertion that
 * holds one, so no check reads the words (#5198).
 */
export const HIDDEN_KEPT: KeptWhole = { has: (place) => HOLDS_HIDDEN.test(place) };

/**
 * The controls and tables a Note holds as kept-as-is Blocks, by place: one imported before they
 * opened keeps them so. The runs of hidden text and the insertions it holds as such, too.
 */
export function keptWholeIn(blocks: Y.XmlFragment): KeptWhole {
  const closed = new Set<string>();
  const visit = (node: Y.XmlFragment) => {
    for (const each of node.toArray()) {
      if (!(each instanceof Y.XmlElement)) continue;
      const source: unknown = each.getAttribute("source");
      if (typeof source === "string") {
        const kind: unknown = each.getAttribute("kind");
        const kept =
          each.nodeName === WORD_BLOCK_NODE
            ? /^w:(?:sdt|tbl)#/u.test(source)
            : (kind === "hidden" || kind === "insertion") && HOLDS_HIDDEN.test(source);
        if (kept) closed.add(source);
      }
      visit(each);
    }
  };
  visit(blocks);
  return closed;
}

/** The controls to keep closed so an import goes on by the count it began with. */
export const closedToResume = (blocks: Y.XmlFragment): KeptWhole =>
  blocks.doc && begunWithControlsClosed(blocks.doc)
    ? { has: (place) => !HIDDEN_KEPT.has(place) }
    : keptWholeIn(blocks);
