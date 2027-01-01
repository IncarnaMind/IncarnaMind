/** Word paragraphs whose citations and reference list are fields, as reference managers write them. */
import { escapeXml, run } from "./word";

const mark = (type: "begin" | "separate" | "end") =>
  `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const opening = (instruction: string) =>
  `${mark("begin")}<w:r><w:instrText xml:space="preserve"> ${escapeXml(instruction)} </w:instrText></w:r>${mark("separate")}`;

export const LIST_FIELDS = {
  Zotero: 'ADDIN ZOTERO_BIBL {"uncited":[],"omitted":[],"custom":[]} CSL_BIBLIOGRAPHY',
  EndNote: "ADDIN EN.REFLIST",
  Word: "BIBLIOGRAPHY",
};

/** A citation in a line, `shown` as the reader sees it. */
export const citedBy = (instruction: string, shown: string, vertical?: "superscript") =>
  `${opening(instruction)}${run(shown, vertical && { vertical })}${mark("end")}`;

/** One field over a paragraph for each of `lines`. */
export const fieldOver = (instruction: string, lines: readonly string[]): string =>
  lines
    .map(
      (line, at) =>
        `<w:p>${at === 0 ? opening(instruction) : ""}${line && run(line)}${at === lines.length - 1 ? mark("end") : ""}</w:p>`,
    )
    .join("");

const controlOf = (gallery: string) => (inside: string) =>
  `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="${gallery}"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${inside}</w:sdtContent></w:sdt>`;

/** The content controls Word puts its own list and its table of contents in. */
export const listControl = controlOf("Bibliographies");
export const contentsControl = controlOf("Table of Contents");
