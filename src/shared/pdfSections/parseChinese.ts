/**
 * Chinese heading line parser for PDF clause/section detection (#1381):
 * 第X条/节/章/篇/编/款/项, 附注/附件/附录, 一、, （一）.
 */
import { parseCjkNumber } from "./numerals";
import type { ParsedCandidate } from "./parse";

const ZH_PROSE_AFTER =
  /^(?:规定|所述|约定|要求|适用|除外|项下|之规定|的内容|是指|应当|应该|不得|可以|须在|均应)/u;

const ZH_EXPLICIT_RE =
  /^(第([零〇一二两三四五六七八九十百千\d]+)([编篇章节目条款项]))(?:\s*[、:：.\-—–]?\s*(.*))?$/u;

const ZH_NOTE_RE =
  /^((?:附注|附件|附录)\s*(?:([零〇一二两三四五六七八九十百千\d]+)|[（(]([零〇一二两三四五六七八九十百千\d]+)[）)]|([A-Z])))(?:\s*[、:：.\-—–]?\s*(.*))?$/u;

type SplitFn = (rest: string) => { title: string; standalone: boolean; bareBody: boolean };

export function parseChineseHeading(
  line: string,
  splitTitleAndBody: SplitFn,
): ParsedCandidate | null {
  const zhExplicit = ZH_EXPLICIT_RE.exec(line);
  if (zhExplicit?.[1] && zhExplicit[2] && zhExplicit[3]) {
    const unit = zhExplicit[3];
    const num = parseCjkNumber(zhExplicit[2]);
    const rest = (zhExplicit[4] ?? "").trim();
    if (num !== null && !ZH_PROSE_AFTER.test(rest)) {
      const split = splitTitleAndBody(rest);
      const depth =
        unit === "编" || unit === "篇"
          ? 1
          : unit === "章"
            ? 2
            : unit === "节" || unit === "目" || unit === "条"
              ? 3
              : 4;
      return {
        scheme: `zh:${unit}`,
        parentPath: "",
        seq: num,
        seqTo: num,
        depth,
        explicit: true,
        numberText: zhExplicit[1],
        ...split,
        ...(unit === "节" ? { combinesWithParent: "chapter" as const } : {}),
      };
    }
  }
  const zhNote = ZH_NOTE_RE.exec(line);
  if (zhNote?.[1]) {
    const id = zhNote[2] ?? zhNote[3] ?? zhNote[4] ?? "";
    const num = zhNote[4] ? zhNote[4].charCodeAt(0) - 64 : parseCjkNumber(id);
    const rest = (zhNote[5] ?? "").trim();
    if (num !== null && !ZH_PROSE_AFTER.test(rest)) {
      const prefix = zhNote[1].slice(0, 2);
      return {
        scheme: `zh:${prefix}`,
        parentPath: "",
        seq: num,
        seqTo: num,
        depth: prefix === "附注" ? 3 : 2,
        explicit: true,
        numberText: zhNote[1].replace(/\s+/g, ""),
        ...splitTitleAndBody(rest),
        ...(prefix !== "附注" ? { boundary: true as const } : {}),
      };
    }
  }
  const cjkDun = /^([零〇一二三四五六七八九十百]+)[、．]\s*(.+)$/u.exec(line);
  if (cjkDun?.[1] && cjkDun[2]) {
    const num = parseCjkNumber(cjkDun[1]);
    const split = num !== null && num <= 50 ? splitTitleAndBody(cjkDun[2]) : null;
    if (split?.title && num !== null) {
      return {
        scheme: "zh:dun",
        parentPath: "",
        seq: num,
        seqTo: num,
        depth: 3,
        explicit: false,
        numberText: `${cjkDun[1]}、`,
        title: split.title,
        standalone: split.standalone,
        bareBody: false,
      };
    }
  }
  const cjkParen = /^([（(]([零〇一二三四五六七八九十百]+)[）)])\s*(.+)$/u.exec(line);
  if (cjkParen?.[1] && cjkParen[2] && cjkParen[3]) {
    const num = parseCjkNumber(cjkParen[2]);
    const split = num !== null && num <= 50 ? splitTitleAndBody(cjkParen[3]) : null;
    if (split?.title && num !== null) {
      return {
        scheme: "zh:paren",
        parentPath: "",
        seq: num,
        seqTo: num,
        depth: 4,
        explicit: false,
        numberText: cjkParen[1],
        title: split.title,
        standalone: split.standalone,
        bareBody: false,
        combinesWithParent: "cjkTop",
      };
    }
  }
  return null;
}
