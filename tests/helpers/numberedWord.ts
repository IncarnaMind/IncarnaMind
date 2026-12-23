/** Word files whose clauses Word numbers by itself, as contracts and reports have them (#5023). */
import { paragraph, wordFile } from "./word";

const level = (at: number, format: string, text: string) =>
  `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`;

/** numId 1: "1." with "1.1" and "(a)" under it; numId 2: "第一条" with "（一）" under it; numId 3: bullets. */
const NUMBERING = [
  `<w:abstractNum w:abstractNumId="0">${level(0, "decimal", "%1.")}${level(1, "decimal", "%1.%2")}${level(2, "lowerLetter", "(%3)")}</w:abstractNum>`,
  `<w:abstractNum w:abstractNumId="1">${level(0, "chineseCounting", "第%1条")}${level(1, "chineseCounting", "（%2）")}</w:abstractNum>`,
  `<w:abstractNum w:abstractNumId="2">${level(0, "bullet", "•")}</w:abstractNum>`,
  ...[1, 2, 3].map((id) => `<w:num w:numId="${id}"><w:abstractNumId w:val="${id - 1}"/></w:num>`),
].join("");

/** A clause in a list by its `numId` and level, with a heading style if it has one. */
export const clause = (text: string, numId: number, ilvl = 0, style?: string): string =>
  paragraph(text, { numId, ilvl, ...(style && { style }) });

export const numberedWord = (body: readonly string[]): Buffer =>
  wordFile({ body: body.join(""), numbering: NUMBERING });
