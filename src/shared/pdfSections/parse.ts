/**
 * Line-level parsing for PDF clause and section headings (#1381).
 */
import {
  foldKangxiRadicals,
  isTabularOrTocLine,
  looksLikeHeadingTitle,
  parseRoman,
} from "./numerals";
import { parseChineseHeading } from "./parseChinese";

export interface ParsedCandidate {
  scheme: string;
  parentPath: string;
  seq: number;
  seqTo: number;
  depth: number;
  explicit: boolean;
  numberText: string;
  title: string;
  standalone: boolean;
  bareBody: boolean;
  boundary?: true;
  combinesWithParent?: "chapter" | "cjkTop";
}

function splitTitleAndBody(rest: string): {
  title: string;
  standalone: boolean;
  bareBody: boolean;
} {
  const trimmed = rest.trim();
  if (!trimmed) return { title: "", standalone: true, bareBody: false };
  const bracketed = /^[【[（(]([^】\]）)。！？]{1,30})[】\]）)]/.exec(trimmed);
  if (bracketed?.[1]) {
    const after = trimmed.slice(bracketed[0].length).trim();
    if (after === "") return { title: bracketed[1].trim(), standalone: true, bareBody: false };
    if (/^[,;)]|^[a-z]/.test(after)) return { title: "", standalone: false, bareBody: true };
    const afterPunct = after.replace(/^[.:：]\s*/u, "");
    if (/^[A-Z0-9("“\u4e00-\u9fff]/u.test(afterPunct)) {
      return { title: bracketed[1].trim(), standalone: false, bareBody: false };
    }
    return { title: "", standalone: false, bareBody: true };
  }
  const withoutTrail = trimmed.replace(/[.:：]+$/u, "").trim();
  if (looksLikeHeadingTitle(withoutTrail)) {
    return { title: withoutTrail, standalone: true, bareBody: false };
  }
  const runIn = /^([^.?!\n]{2,80}?)[.:](?:\s+(.*))$/.exec(trimmed);
  if (runIn?.[1] && runIn[2]?.trim()) {
    const candidate = runIn[1].trim();
    const after = runIn[2].trim();
    if (looksLikeHeadingTitle(candidate) && /^[A-Z0-9("“\u4e00-\u9fff]/u.test(after)) {
      return { title: candidate, standalone: false, bareBody: false };
    }
    return { title: "", standalone: false, bareBody: true };
  }
  const cjkRunIn = /^([^。！？\n]{1,30})。(.*)$/u.exec(trimmed);
  if (cjkRunIn?.[1] && cjkRunIn[2]?.trim()) {
    return { title: cjkRunIn[1].trim(), standalone: false, bareBody: false };
  }
  return { title: "", standalone: false, bareBody: true };
}

const UNNUMBERED_BOUNDARY =
  /^(?:References|Bibliography|Works\s+Cited|Acknowledg(?:e)?ments?|Certificate\s+of\s+compliance|Exhibits|Signatures?|Signature\s+Page|IN\s+WITNESS\s+WHEREOF\b.*|Syllabus|Held|Opinion\s+of\s+the\s+Court|Concurring\s+Opinion|Dissenting\s+Opinion|参考文献|致谢|签署页|签字盖章页)\s*:?$/iu;

const SENTENCE_TAIL =
  /^(?:\([^)]+\)\s*(?:[,;)]|[a-z])|[A-Z][A-Za-z-]*,\s+(?:which|that|where|when|who|whose)\b)/;

const KEYWORD_SPECS: Readonly<
  Record<string, { canonical: string; depth: number; boundary?: true }>
> = {
  part: { canonical: "part", depth: 1 },
  chapter: { canonical: "chapter", depth: 2 },
  ch: { canonical: "chapter", depth: 2 },
  article: { canonical: "article", depth: 2 },
  art: { canonical: "article", depth: 2 },
  exhibit: { canonical: "exhibit", depth: 2, boundary: true },
  schedule: { canonical: "schedule", depth: 2, boundary: true },
  appendix: { canonical: "appendix", depth: 2, boundary: true },
  annex: { canonical: "annex", depth: 2, boundary: true },
  section: { canonical: "section", depth: 3 },
  sec: { canonical: "section", depth: 3 },
  clause: { canonical: "clause", depth: 3 },
  clauses: { canonical: "clause", depth: 3 },
  cl: { canonical: "clause", depth: 3 },
  item: { canonical: "item", depth: 3 },
  note: { canonical: "note", depth: 3 },
};

const EN_KEYWORD_RE =
  /^(Part|Chapter|Ch\.|Article|Art\.|Exhibit|Schedule|Appendix|Annex|Section|Sec\.|Clauses?|Cl\.|Item|Note)\s+(\d+(?:\.\d+){0,3}[A-Z]?|[IVXLC]{1,7}|[A-Z](?:\.\d+){0,2})(?:\s+(?:to|and|-|–)\s+(\d+(?:\.\d+){0,3}))?(.*)$/i;

const MAX_ORDINAL = 10_000;

function parseBoundedInt(digits: string): number | null {
  if (digits.length > 5) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n >= 1 && n <= MAX_ORDINAL ? n : null;
}

function parseNumberOrdinal(
  id: string,
): { parentPath: string; seq: number; depthDelta: number } | null {
  const clean = id.replace(/\.$/, "");
  const parts = clean.split(".");
  if (parts.length === 1) {
    const num = /^(\d+)[A-Z]?$/.exec(clean);
    if (num?.[1]) {
      const seq = parseBoundedInt(num[1]);
      return seq === null ? null : { parentPath: "", seq, depthDelta: 0 };
    }
    const rom = parseRoman(clean);
    if (rom !== null) return { parentPath: "", seq: rom, depthDelta: 0 };
    if (/^[A-Z]$/.test(clean))
      return { parentPath: "", seq: clean.charCodeAt(0) - 64, depthDelta: 0 };
    return null;
  }
  const last = parts.at(-1) ?? "";
  const seq = /^\d+$/.test(last) ? parseBoundedInt(last) : null;
  return seq === null
    ? null
    : { parentPath: parts.slice(0, -1).join("."), seq, depthDelta: parts.length - 1 };
}

/** Fast pre-filter: skips >95% of ordinary prose lines before running full heading regexes. */
const MAYBE_HEADING =
  /^(?:[\d§(（\u4e00-\u9fff]|[A-Z][. ]|(?:Part|Ch|Art|Exh|Sch|App|Ann|Sec|Cl|Item|Note|Ref|Bib|Work|Ack|Cert|Sig|Syl|Held|Op|Con|Dis|IN\s+WITNESS))/i;

/** Parses one trimmed PDF line into a candidate heading, or null if it cannot be a heading. */
export function parseHeadingLine(rawLine: string): ParsedCandidate | null {
  const line = foldKangxiRadicals(rawLine.trim());
  if (!line || line.length > 260 || !MAYBE_HEADING.test(line) || isTabularOrTocLine(line))
    return null;
  if (UNNUMBERED_BOUNDARY.test(line)) {
    return {
      scheme: "boundary",
      parentPath: "",
      seq: 0,
      seqTo: 0,
      depth: 2,
      explicit: true,
      numberText: line,
      title: "",
      standalone: true,
      bareBody: false,
      boundary: true,
    };
  }
  const zh = parseChineseHeading(line, splitTitleAndBody);
  if (zh) return zh;

  const enKw = EN_KEYWORD_RE.exec(line);
  if (enKw?.[1] && enKw[2]) {
    const kwRaw = enKw[1];
    const spec = KEYWORD_SPECS[kwRaw.replace(/\.$/, "").toLowerCase()];
    const idRaw = enKw[2];
    const rangeEnd = enKw[3];
    const tail = enKw[4] ?? "";
    const singleOk = idRaw.length !== 1 || /^[A-Z\d]$/.test(idRaw);
    const ord =
      spec && !/^\s*[,);]/.test(tail) && singleOk && /^[A-Z]/.test(kwRaw)
        ? parseNumberOrdinal(idRaw)
        : null;
    if (spec && ord) {
      const sepMatch = /^\s*([:.\-–—])\s*(.*)$/.exec(tail);
      const spaceMatch = !sepMatch ? /^\s+(.*)$/.exec(tail) : null;
      const sep = sepMatch?.[1] ?? "";
      const rest = (sepMatch?.[2] ?? spaceMatch?.[1] ?? "").trim();
      if (tail.trim() === "" || sep !== "" || /^[A-Z("“\u4e00-\u9fff]/u.test(rest)) {
        const split = splitTitleAndBody(rest);
        if (!split.bareBody || sep === ".") {
          const ordTo = rangeEnd ? parseNumberOrdinal(rangeEnd)?.seq : undefined;
          const exactNumber = rangeEnd
            ? line.slice(0, line.length - tail.length).trim()
            : `${kwRaw} ${idRaw}`;
          return {
            scheme: `kw:${spec.canonical}`,
            parentPath: ord.parentPath,
            seq: ord.seq,
            seqTo: ordTo ?? ord.seq,
            depth: spec.depth + ord.depthDelta,
            explicit: true,
            numberText: exactNumber,
            ...split,
            ...(spec.boundary ? { boundary: true as const } : {}),
          };
        }
      }
    }
  }

  const dotted = /^((?:\d+|[A-Z])(?:\.\d+){1,3})(?:\s*\.)?\s+(.+)$/.exec(line);
  if (dotted?.[1] && dotted[2]) {
    const rawNum = dotted[1];
    const rest = dotted[2].trim();
    if (/^[A-Z("“\u4e00-\u9fff]/u.test(rest) && !/^\d/.test(rest) && !SENTENCE_TAIL.test(rest)) {
      const parts = rawNum.split(".");
      const isAlpha = /^[A-Z]$/.test(parts[0] ?? "");
      const seq = Number(parts.at(-1));
      const firstNum = isAlpha ? 0 : Number(parts[0]);
      if (Number.isInteger(seq) && seq >= 0 && seq <= 99 && firstNum <= 99) {
        const hasDot = new RegExp(`^${rawNum.replace(/\./g, "\\.")}\\s*\\.`).test(line);
        return {
          scheme: isAlpha ? `alpha:${parts.length}` : `num:${parts.length}`,
          parentPath: parts.slice(0, -1).join("."),
          seq,
          seqTo: seq,
          depth: 2 + parts.length,
          explicit: false,
          numberText: hasDot ? `${rawNum}.` : rawNum,
          ...splitTitleAndBody(rest),
        };
      }
    }
  }

  const singleNum = /^(\d{1,2})(\.)?\s+(.+)$/.exec(line);
  if (singleNum?.[1] && singleNum[3]) {
    const seq = Number(singleNum[1]);
    const hasDot = singleNum[2] === ".";
    const rest = singleNum[3].trim();
    if (
      seq >= 1 &&
      seq <= 60 &&
      /^[A-Z\u4e00-\u9fff]/u.test(rest) &&
      !/[,;]\s*$/.test(rest) &&
      !SENTENCE_TAIL.test(rest)
    ) {
      const split = splitTitleAndBody(rest);
      if (hasDot ? !split.bareBody && split.title !== "" : split.standalone && split.title !== "") {
        return {
          scheme: hasDot ? "num:1." : "num:1",
          parentPath: "",
          seq,
          seqTo: seq,
          depth: 3,
          explicit: false,
          numberText: hasDot ? `${seq}.` : `${seq}`,
          ...split,
        };
      }
    }
  }

  const singleAlpha = /^([A-Z])\s+([A-Z][A-Za-z0-9\-:,\s()]{2,80})$/.exec(line);
  if (singleAlpha?.[1] && singleAlpha[2]) {
    const rest = singleAlpha[2].trim();
    if (!/[.!?]$/.test(rest) && /[a-z]/.test(rest) && looksLikeHeadingTitle(rest)) {
      return {
        scheme: "alpha:1",
        parentPath: "",
        seq: singleAlpha[1].charCodeAt(0) - 64,
        seqTo: singleAlpha[1].charCodeAt(0) - 64,
        depth: 2,
        explicit: false,
        numberText: singleAlpha[1],
        title: rest,
        standalone: true,
        bareBody: false,
        boundary: true,
      };
    }
  }

  return null;
}
