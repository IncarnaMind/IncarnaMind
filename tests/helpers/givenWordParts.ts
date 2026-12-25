/** The pieces a made Word file is put together from, each with the words Word shows for it. */

import { type GivenFigure, givenFigure } from "./givenFigures";
import type { GivenText } from "./givenText";
import { type Random, sentWords } from "./sentWords";
import { field, NUMBERING, run, STYLES, tracked } from "./word";

export interface Piece {
  xml: string;
  shown: string;
}

const level = (at: number, format: string, text: string) =>
  `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`;

/** Beside bullets (1) and a list (2): headings "1." "1.1", and clauses "第一条" "（一）" "(a)". */
export const GIVEN_NUMBERING = NUMBERING.replace(
  "<w:num ",
  `<w:abstractNum w:abstractNumId="2">${level(0, "decimal", "%1.")}${level(1, "decimal", "%1.%2")}${level(2, "decimal", "%1.%2.%3")}</w:abstractNum><w:abstractNum w:abstractNumId="3">${level(0, "chineseCounting", "第%1条")}${level(1, "chineseCounting", "（%2）")}</w:abstractNum><w:num `,
).concat(
  '<w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num><w:num w:numId="4"><w:abstractNumId w:val="3"/></w:num>',
);

/** Headings as an English Word names their styles, and as a Chinese one does ("1", "2", "3"). */
export const GIVEN_STYLES = `<w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault></w:docDefaults>${STYLES}${[
  1, 2, 3,
]
  .map(
    (at) =>
      `<w:style w:type="paragraph" w:styleId="${at}"><w:name w:val="heading ${at}"/><w:basedOn w:val="Normal"/></w:style>`,
  )
  .join(
    "",
  )}<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/></w:style>`;

const DIGITS = "零一二三四五六七八九";
export const inChinese = (value: number): string =>
  value < 10
    ? (DIGITS[value] ?? "")
    : `${value < 20 ? "" : DIGITS[Math.floor(value / 10)]}十${value % 10 ? DIGITS[value % 10] : ""}`;

/** The text in several runs, cut anywhere, as Word cuts it. */
function cut(text: string, { next }: Random): string {
  const letters = [...text];
  const runs: string[] = [];
  while (letters.length > 0) {
    const piece = run(letters.splice(0, 1 + Math.floor(next() * 9)).join(""), {
      ...(next() < 0.2 && { b: true }),
    });
    runs.push(
      next() < 0.1
        ? `<w:proofErr w:type="spellStart"/>${piece}<w:proofErr w:type="spellEnd"/>`
        : piece,
    );
  }
  return runs.join("");
}

const math = (inside: string) => `<m:oMath>${inside}</m:oMath>`;
const mathRun = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;

/** Sentences, each with a figure of its own, written in the ways Word writes them. */
export function wordPieces(rng: Random) {
  const { next, pick } = rng;
  const { language, words, figure, sentence } = sentWords(rng);
  const leftOut: GivenText["leftOut"] = [];
  let ids = 100;
  const id = () => ++ids;
  const gap = language === "en" ? " " : "";
  const amount = (): GivenFigure => givenFigure(rng, figure());

  const said = (text = sentence()): Piece => ({
    xml: next() < 0.4 ? cut(text, rng) : run(text),
    shown: text,
  });
  const gone = (how: string): string => {
    const text = figure();
    leftOut.push({ text, how });
    return text;
  };
  const around = (inside: Piece): Piece => {
    const before = said(`${pick(words.subjects)}${gap}`);
    const after = said(`${gap}${pick(words.ends)}`);
    return {
      xml: before.xml + inside.xml + after.xml,
      shown: before.shown + inside.shown + after.shown,
    };
  };
  const who = () => pick(words.people);
  const wrap = (open: string, close: string): Piece => {
    const inside = said(figure());
    return { xml: `${open}${inside.xml}${close}`, shown: inside.shown };
  };

  /** A figure inside a sentence, by how the file writes it. */
  const ways: Record<string, () => Piece> = {
    link: () => wrap('<w:hyperlink r:id="rIdLink">', "</w:hyperlink>"),
    "smart tag": () => wrap('<w:smartTag w:element="amount">', "</w:smartTag>"),
    "custom XML": () => wrap('<w:customXml w:element="amount">', "</w:customXml>"),
    control: () =>
      wrap(
        `<w:sdt><w:sdtPr><w:id w:val="${id()}"/><w:text/></w:sdtPr><w:sdtContent>`,
        "</w:sdtContent></w:sdt>",
      ),
    field: () => {
      const shown = figure();
      return { xml: field("DOCPROPERTY Amount", shown), shown };
    },
    "simple field": () => {
      const shown = figure();
      return {
        xml: `<w:fldSimple w:instr=" DOCPROPERTY Amount ">${run(shown)}</w:fldSimple>`,
        shown,
      };
    },
    "field in a field": () => {
      const shown = figure();
      const xml = field("= PLACE * 2", shown).replace(
        /<w:r><w:instrText[^>]*>.*?<\/w:instrText><\/w:r>/,
        `<w:r><w:instrText xml:space="preserve"> = </w:instrText></w:r>${field("MERGEFIELD Net", gone("a field's own field"))}<w:r><w:instrText xml:space="preserve"> * 2 </w:instrText></w:r>`,
      );
      return { xml, shown };
    },
    replaced: () => {
      const shown = figure();
      return {
        xml: tracked("del", id(), who(), gone("deleted")) + tracked("ins", id(), who(), shown),
        shown,
      };
    },
    "hidden beside it": () => {
      const shown = figure();
      const hidden = `<w:r><w:rPr><w:vanish/></w:rPr><w:t>${gone("hidden")}</w:t></w:r>`;
      return { xml: hidden + run(shown), shown };
    },
    "hyphen that doesn't break": () => {
      const shown = figure();
      return { xml: `<w:r><w:noBreakHyphen/><w:t>${shown}</w:t></w:r>`, shown: `-${shown}` };
    },
    "raised note mark": () => {
      const shown = figure();
      return { xml: run(shown) + run("2", { vertical: "superscript" }), shown: `${shown}²` };
    },
    fraction: () => {
      const [above, below] = [figure(), figure()];
      return {
        xml: math(`<m:f><m:num>${mathRun(above)}</m:num><m:den>${mathRun(below)}</m:den></m:f>`),
        shown: `${above}/${below}`,
      };
    },
    power: () => {
      const base = figure();
      return {
        xml: math(`<m:sSup><m:e>${mathRun(base)}</m:e><m:sup>${mathRun("2")}</m:sup></m:sSup>`),
        shown: `${base}^2`,
      };
    },
    "reading aid": () => {
      const shown = figure();
      return {
        xml: `<w:r><w:ruby><w:rubyPr/><w:rt><w:r><w:t>běi</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>北</w:t></w:r></w:rubyBase></w:ruby></w:r>${run(` ${shown}`)}`,
        shown: `北 ${shown}`,
      };
    },
  };

  return { language, words, figure, sentence, amount, leftOut, id, who, said, around, ways, gone };
}

export type WordPieces = ReturnType<typeof wordPieces>;

export const spanned = (span: number) => (span > 1 ? `<w:gridSpan w:val="${span}"/>` : "");
export const cellOf = (inside: string, tcPr = "") =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${tcPr}</w:tcPr>${inside}</w:tc>`;
export const plainCell = (text: string, tcPr = "") =>
  cellOf(`<w:p>${text ? run(text) : ""}</w:p>`, tcPr);
export const controlled = (id: number, inside: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="${id}"/></w:sdtPr><w:sdtContent>${inside}</w:sdtContent></w:sdt>`;
