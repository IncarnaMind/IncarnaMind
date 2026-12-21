/**
 * Sequence corroboration and sibling-list filtering for PDF heading candidates (#1381).
 */
import type { ParsedCandidate } from "./parse";

export interface RawCandidate extends ParsedCandidate {
  page: number;
  offset: number;
  lineIndex: number;
  nonEmptyPos: number;
  nonEmptyTotal: number;
  segment: number;
  inAttachment: boolean;
  bodySentenceBefore: boolean;
  rawLine: string;
  nextLineTitle: string;
}

export const ATTACHMENT_SCHEMES = new Set(["kw:exhibit", "kw:schedule", "kw:appendix", "kw:annex"]);

const TOP_LEVEL_EXPLICIT = new Set([
  "kw:part",
  "kw:chapter",
  "kw:article",
  "kw:section",
  "kw:clause",
  "kw:item",
  "kw:note",
  "zh:编",
  "zh:篇",
  "zh:章",
  "zh:节",
  "zh:条",
  "zh:dun",
]);

const SINGLE_LEVEL_SCHEMES = new Set(["num:1.", "num:1", "alpha:1"]);

/**
 * Drops candidates whose exact text repeats on 3+ distinct pages (running headers extracted
 * mid-stream by multi-column PDF layouts) and runs of adjacent or packed list items.
 */
export function dropConsecutiveSiblingLists(
  candidates: readonly RawCandidate[],
  pageCount = 0,
): RawCandidate[] {
  const repeatedLines = new Set<string>();
  if (pageCount >= 6) {
    const pagesByLine = new Map<string, Set<number>>();
    for (const c of candidates) {
      if (c.scheme === "boundary") continue;
      const set = pagesByLine.get(c.rawLine) ?? new Set<number>();
      set.add(c.page);
      pagesByLine.set(c.rawLine, set);
    }
    for (const [line, pages] of pagesByLine) {
      if (pages.size >= 3) repeatedLines.add(line);
    }
  }
  const filtered =
    repeatedLines.size === 0
      ? candidates
      : candidates.filter((c) => c.scheme === "boundary" || !repeatedLines.has(c.rawLine));

  const drop = new Set<number>();
  for (let i = 0; i < filtered.length; i++) {
    let j = i;
    while (j + 1 < filtered.length) {
      const cur = filtered[j] as RawCandidate;
      const next = filtered[j + 1] as RawCandidate;
      const strictAdj =
        (cur.page === next.page && next.nonEmptyPos - cur.nonEmptyPos <= 1) ||
        (next.page === cur.page + 1 &&
          cur.nonEmptyPos === cur.nonEmptyTotal - 1 &&
          next.nonEmptyPos === 0);
      const packedList =
        SINGLE_LEVEL_SCHEMES.has(cur.scheme) &&
        cur.standalone &&
        next.standalone &&
        !next.bodySentenceBefore &&
        ((cur.page === next.page && next.nonEmptyPos - cur.nonEmptyPos <= 3) ||
          (next.page === cur.page + 1 &&
            cur.nonEmptyPos >= cur.nonEmptyTotal - 3 &&
            next.nonEmptyPos <= 3));
      if (
        (strictAdj || packedList) &&
        cur.scheme === next.scheme &&
        cur.scheme !== "boundary" &&
        cur.seq !== next.seq
      ) {
        j++;
      } else {
        break;
      }
    }
    if (j > i) {
      const slice = filtered.slice(i, j + 1);
      const isAttachmentList = slice.every((c) => ATTACHMENT_SCHEMES.has(c.scheme));
      const allStrict = slice.every((c, idx) => {
        if (idx === 0) return true;
        const prev = slice[idx - 1] as RawCandidate;
        return (
          (prev.page === c.page && c.nonEmptyPos - prev.nonEmptyPos <= 1) ||
          (c.page === prev.page + 1 &&
            prev.nonEmptyPos === prev.nonEmptyTotal - 1 &&
            c.nonEmptyPos === 0)
        );
      });
      if (
        isAttachmentList ||
        (allStrict && slice.every((c) => c.standalone)) ||
        (slice.length >= 3 &&
          SINGLE_LEVEL_SCHEMES.has((slice[0] as RawCandidate).scheme) &&
          slice.every((c) => c.standalone))
      ) {
        for (let k = i; k <= j; k++) drop.add(k);
      }
      i = j;
    }
  }
  return filtered.filter((_, idx) => !drop.has(idx));
}

/** Keeps only candidates corroborated by adjacent numbering or a corroborated parent heading. */
export function corroborateCandidates(candidates: readonly RawCandidate[]): RawCandidate[] {
  const groups = new Map<string, RawCandidate[]>();
  const crossParentRoots = new Map<string, Set<number>>();
  const familyOf = (scheme: string) => (ATTACHMENT_SCHEMES.has(scheme) ? "kw:attachment" : scheme);
  for (const cand of candidates) {
    if (cand.scheme === "boundary") continue;
    const segScope = cand.explicit || cand.scheme === "alpha:1" ? "" : `${cand.segment}\0`;
    const key = `${familyOf(cand.scheme)}\0${segScope}${cand.parentPath}`;
    const list = groups.get(key) ?? [];
    list.push(cand);
    groups.set(key, list);
    if (cand.scheme === "num:2" && cand.seq === 1 && /^\d+$/.test(cand.parentPath)) {
      const rootKey = `${cand.scheme}\0${cand.segment}`;
      const set = crossParentRoots.get(rootKey) ?? new Set<number>();
      set.add(Number(cand.parentPath));
      crossParentRoots.set(rootKey, set);
    }
  }

  const corroborated = new Set<RawCandidate>();
  for (const list of groups.values()) {
    const seqs = new Set<number>();
    for (const c of list) {
      if (!Number.isSafeInteger(c.seq) || !Number.isSafeInteger(c.seqTo)) continue;
      const to = Math.min(c.seqTo, c.seq + 50);
      for (let s = c.seq; s <= to; s++) seqs.add(s);
    }
    for (const c of list) {
      if (!Number.isSafeInteger(c.seq) || !Number.isSafeInteger(c.seqTo)) continue;
      const hasNeighbor =
        seqs.has(c.seq - 1) ||
        seqs.has(c.seqTo + 1) ||
        (list.length >= 3 && (seqs.has(c.seq - 2) || seqs.has(c.seqTo + 2)));
      if (hasNeighbor) corroborated.add(c);
    }
  }

  for (const [rootKey, rootNums] of crossParentRoots) {
    if (rootNums.size < 2) continue;
    const seg = Number(rootKey.split("\0")[1]);
    for (const c of candidates) {
      if (c.scheme === "num:2" && c.segment === seg && c.seq === 1 && /^\d+$/.test(c.parentPath)) {
        const root = Number(c.parentPath);
        if (rootNums.has(root - 1) || rootNums.has(root + 1)) corroborated.add(c);
      }
    }
  }

  const corroboratedParents = new Set<string>();
  const registerParent = (c: RawCandidate) => {
    const full = `${c.parentPath ? `${c.parentPath}.` : ""}${c.seq}`;
    corroboratedParents.add(`${c.segment}\0${c.scheme}\0${full}`);
    corroboratedParents.add(`${c.segment}\0any\0${full}`);
    if (c.scheme === "alpha:1") corroboratedParents.add(`${c.segment}\0alpha\0${c.numberText}`);
  };
  for (const c of corroborated) registerParent(c);
  let addedParent = true;
  while (addedParent) {
    addedParent = false;
    for (const c of candidates) {
      if (corroborated.has(c) || !c.parentPath) continue;
      if (
        corroboratedParents.has(`${c.segment}\0${c.scheme}\0${c.parentPath}`) ||
        corroboratedParents.has(`${c.segment}\0any\0${c.parentPath}`) ||
        corroboratedParents.has(`${c.segment}\0alpha\0${c.parentPath}`)
      ) {
        corroborated.add(c);
        registerParent(c);
        addedParent = true;
      }
    }
  }

  // A Chinese chapter ("第三章") directly preceding corroborated sections ("第一节", "第二节") is corroborated by them.
  let pendingChapter: RawCandidate | null = null;
  for (const c of candidates) {
    if (c.scheme === "zh:章") pendingChapter = c;
    else if (c.scheme === "boundary" || c.boundary) pendingChapter = null;
    else if (c.scheme === "zh:节" && corroborated.has(c) && pendingChapter) {
      corroborated.add(pendingChapter);
    }
  }

  const hasRichHeadings = [...corroborated].some(
    (c) => c.explicit || c.scheme === "num:2" || c.scheme === "num:3",
  );
  const singleIntPages = new Map<string, Set<number>>();
  for (const c of corroborated) {
    if (c.scheme === "num:1." || c.scheme === "num:1") {
      const set = singleIntPages.get(c.scheme) ?? new Set<number>();
      set.add(c.page);
      singleIntPages.set(c.scheme, set);
    }
  }

  const explicitTopSegments = new Set<number>();
  const firstNum2BySegment = new Map<number, number>();
  const firstSingleBySegment = new Map<number, number>();
  for (let idx = 0; idx < candidates.length; idx++) {
    const c = candidates[idx] as RawCandidate;
    if (!corroborated.has(c)) continue;
    if (TOP_LEVEL_EXPLICIT.has(c.scheme)) explicitTopSegments.add(c.segment);
    if ((c.scheme === "num:2" || c.scheme === "num:3") && !firstNum2BySegment.has(c.segment)) {
      firstNum2BySegment.set(c.segment, idx);
    }
    if ((c.scheme === "num:1." || c.scheme === "num:1") && !firstSingleBySegment.has(c.segment)) {
      firstSingleBySegment.set(c.segment, idx);
    }
  }

  const out: RawCandidate[] = [];
  for (const c of candidates) {
    if (c.scheme === "boundary") {
      out.push(c);
      continue;
    }
    if (!corroborated.has(c)) {
      if (c.boundary && c.explicit) out.push({ ...c, scheme: "boundary", boundary: true });
      continue;
    }
    if (SINGLE_LEVEL_SCHEMES.has(c.scheme)) {
      if (c.bareBody || !c.title || c.inAttachment || explicitTopSegments.has(c.segment)) continue;
      if (c.scheme !== "alpha:1") {
        const firstNum2 = firstNum2BySegment.get(c.segment);
        const firstSingle = firstSingleBySegment.get(c.segment);
        if (firstNum2 !== undefined && firstSingle !== undefined && firstNum2 < firstSingle) {
          continue;
        }
      }
    }
    if (
      hasRichHeadings &&
      (c.scheme === "num:1." || c.scheme === "num:1") &&
      (singleIntPages.get(c.scheme)?.size ?? 0) <= 1 &&
      !c.standalone
    ) {
      continue;
    }
    out.push(c);
  }
  return out;
}
