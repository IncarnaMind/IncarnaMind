/** Word style definitions for fresh and patched `.docx` exports. */
import { INDENT } from "./docxNumbering";
import { escapeXml, fontsXml, W_NAMESPACE } from "./wordml";

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const CODE_FONT = '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>';

/** A style the export writes in, by what it is for. */
export type StyleRole =
  | "title"
  | `heading${1 | 2 | 3 | 4 | 5 | 6}`
  | "quote"
  | "question"
  | "listParagraph"
  | "code"
  | "math"
  | "caption"
  | "footnoteText"
  | "footnoteReference"
  | "hyperlink"
  | "codeChar"
  | "tableGrid"
  | "commentText"
  | "commentReference";

/** The ids of the styles a document's styles are based on, where it has them. */
export interface StyleBases {
  paragraph: string | null;
  character: string | null;
  table: string | null;
}

/** A style the export writes in: Word's name for it, its kind, and its definition under an id. */
export interface StyleDefinition {
  /** Word's own name for a built-in style ("heading 1", "footnote text"), or ours. */
  name: string;
  type: "paragraph" | "character" | "table";
  xml(id: string, bases: StyleBases): string;
}

const basedOn = (id: string | null) => (id ? `<w:basedOn w:val="${escapeXml(id)}"/>` : "");

function paragraphStyle(
  name: string,
  { pPr = "", rPr = "", next = false }: { pPr?: string; rPr?: string; next?: boolean },
): StyleDefinition {
  return {
    name,
    type: "paragraph",
    xml: (id, bases) =>
      `<w:style w:type="paragraph" w:styleId="${escapeXml(id)}"><w:name w:val="${name}"/>${basedOn(bases.paragraph)}${next && bases.paragraph ? `<w:next w:val="${escapeXml(bases.paragraph)}"/>` : ""}<w:qFormat/>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}</w:style>`,
  };
}

const border = (color: string) =>
  `<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="${color}"/></w:pBdr>`;

const HEADING_SIZES = [32, 28, 26, 24, 22, 22];

/** The export's styles, in the order a new document defines them. */
export const STYLE_DEFINITIONS: Readonly<Record<StyleRole, StyleDefinition>> = {
  title: paragraphStyle("Title", {
    next: true,
    pPr: '<w:spacing w:after="240"/>',
    rPr: '<w:sz w:val="48"/><w:szCs w:val="48"/>',
  }),
  ...(Object.fromEntries(
    HEADING_SIZES.map((size, index) => [
      `heading${index + 1}`,
      paragraphStyle(`heading ${index + 1}`, {
        next: true,
        pPr: `<w:keepNext/><w:keepLines/><w:spacing w:before="${index === 0 ? 360 : 240}" w:after="80"/><w:outlineLvl w:val="${index}"/>`,
        rPr: `<w:b/>${index >= 3 ? "<w:i/>" : ""}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`,
      }),
    ]),
  ) as Record<`heading${1 | 2 | 3 | 4 | 5 | 6}`, StyleDefinition>),
  quote: paragraphStyle("Quote", {
    pPr: `${border("D1D5DB")}<w:ind w:left="${INDENT}"/>`,
    rPr: '<w:i/><w:color w:val="4B5563"/>',
  }),
  question: paragraphStyle("Question", {
    next: true,
    pPr: border("0EA5E9"),
    rPr: '<w:color w:val="374151"/>',
  }),
  listParagraph: paragraphStyle("List Paragraph", {
    pPr: `<w:ind w:left="${INDENT}"/><w:contextualSpacing/>`,
  }),
  code: paragraphStyle("Code", {
    pPr: '<w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/>',
    rPr: `${CODE_FONT}<w:sz w:val="20"/><w:szCs w:val="20"/>`,
  }),
  math: paragraphStyle("Math", { pPr: '<w:jc w:val="center"/>' }),
  // Word's own "caption" style, so its captions list picks a chart's up.
  caption: paragraphStyle("caption", {
    pPr: '<w:spacing w:after="160"/>',
    rPr: '<w:i/><w:color w:val="4A4F57"/><w:sz w:val="18"/><w:szCs w:val="18"/>',
  }),
  footnoteText: {
    name: "footnote text",
    type: "paragraph",
    xml: (id, bases) =>
      `<w:style w:type="paragraph" w:styleId="${escapeXml(id)}"><w:name w:val="footnote text"/>${basedOn(bases.paragraph)}<w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>`,
  },
  footnoteReference: {
    name: "footnote reference",
    type: "character",
    xml: (id, bases) =>
      `<w:style w:type="character" w:styleId="${escapeXml(id)}"><w:name w:val="footnote reference"/>${basedOn(bases.character)}<w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>`,
  },
  hyperlink: {
    name: "Hyperlink",
    type: "character",
    xml: (id, bases) =>
      `<w:style w:type="character" w:styleId="${escapeXml(id)}"><w:name w:val="Hyperlink"/>${basedOn(bases.character)}<w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>`,
  },
  codeChar: {
    name: "Inline Code",
    type: "character",
    xml: (id, bases) =>
      `<w:style w:type="character" w:styleId="${escapeXml(id)}"><w:name w:val="Inline Code"/>${basedOn(bases.character)}<w:rPr>${CODE_FONT}<w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/></w:rPr></w:style>`,
  },
  commentText: {
    name: "annotation text",
    type: "paragraph",
    xml: (id, bases) =>
      `<w:style w:type="paragraph" w:styleId="${escapeXml(id)}"><w:name w:val="annotation text"/>${basedOn(bases.paragraph)}<w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>`,
  },
  commentReference: {
    name: "annotation reference",
    type: "character",
    xml: (id, bases) =>
      `<w:style w:type="character" w:styleId="${escapeXml(id)}"><w:name w:val="annotation reference"/>${basedOn(bases.character)}<w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr></w:style>`,
  },
  tableGrid: {
    name: "Table Grid",
    type: "table",
    xml: (id, bases) =>
      `<w:style w:type="table" w:styleId="${escapeXml(id)}"><w:name w:val="Table Grid"/>${basedOn(bases.table)}<w:uiPriority w:val="39"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders></w:tblPr></w:style>`,
  },
};

/** A new document's ids for the styles, which `NEW_DOCUMENT_STYLES` writes in. */
export const NEW_DOCUMENT_STYLE_IDS: Readonly<Record<StyleRole, string>> = {
  title: "Title",
  heading1: "Heading1",
  heading2: "Heading2",
  heading3: "Heading3",
  heading4: "Heading4",
  heading5: "Heading5",
  heading6: "Heading6",
  quote: "Quote",
  question: "Question",
  listParagraph: "ListParagraph",
  code: "Code",
  math: "Math",
  caption: "Caption",
  footnoteText: "FootnoteText",
  footnoteReference: "FootnoteReference",
  hyperlink: "Hyperlink",
  codeChar: "CodeChar",
  tableGrid: "TableGrid",
  commentText: "CommentText",
  commentReference: "CommentReference",
};

/** The styles only a document with comments needs. */
const COMMENT_ROLES: ReadonlySet<StyleRole> = new Set(["commentText", "commentReference"]);

const DEFAULT_BODY_FONT = "Calibri";
/** Word's own Chinese face beside Calibri: with none named, each program picks its own, often a serif. */
const DEFAULT_CHINESE_FONT = "等线";

export function stylesPart(
  chinese: boolean,
  comments: boolean,
  font: string | null,
  lineSpacing: number | null,
): string {
  const fonts =
    font === null
      ? `<w:rFonts w:ascii="${DEFAULT_BODY_FONT}" w:hAnsi="${DEFAULT_BODY_FONT}"${chinese ? ` w:eastAsia="${DEFAULT_CHINESE_FONT}"` : ""} w:cs="${DEFAULT_BODY_FONT}"/>`
      : fontsXml(font);
  const bases: StyleBases = {
    paragraph: "Normal",
    character: "DefaultParagraphFont",
    table: "TableNormal",
  };
  const defined = (Object.keys(STYLE_DEFINITIONS) as StyleRole[])
    .filter((role) => comments || !COMMENT_ROLES.has(role))
    .map((role) => STYLE_DEFINITIONS[role].xml(NEW_DOCUMENT_STYLE_IDS[role], bases))
    .join("");
  return (
    `${XML_DECLARATION}<w:styles xmlns:w="${W_NAMESPACE}">` +
    `<w:docDefaults><w:rPrDefault><w:rPr>${fonts}<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"${chinese ? ' w:eastAsia="zh-CN"' : ""}/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="${lineSpacing === null ? 259 : Math.round(lineSpacing * 240)}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
    '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>' +
    '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
    '<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/></w:style>' +
    defined +
    "</w:styles>"
  );
}
