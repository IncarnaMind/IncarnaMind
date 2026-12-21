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
  nextLineTitle: string;
}

const ATTACHMENT_SCHEMES = new Set(["kw:exhibit", "kw:schedule", "kw:appendix", "kw:annex"]);

/**
 * Drops runs of 2+ adjacent same-scheme headings with no body lines between them (like a list of
 * exhibits at the end of a contract clause or a mini-index).
 */
export function dropConsecutiveSiblingLists(candidates: readonly RawCandidate[]): RawCandidate[] {
  const drop = new Set<number>();
  for (let i = 0; i < candidates.length; i++) {
    let j = i;
    while (j + 1 < candidates.length) {
      const cur = candidates[j] as RawCandidate;
      const next = candidates[j + 1] as RawCandidate;
      const adjacent =
        (cur.page === next.page && next.nonEmptyPos - cur.nonEmptyPos <= 1) ||
        (next.page === cur.page + 1 &&
          cur.nonEmptyPos === cur.nonEmptyTotal - 1 &&
          next.nonEmptyPos === 0);
      if (
        adjacent &&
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
      const slice = candidates.slice(i, j + 1);
      const isAttachmentList = slice.every((c) => ATTACHMENT_SCHEMES.has(c.scheme));
      if (isAttachmentList || slice.every((c) => c.standalone)) {
        for (let k = i; k <= j; k++) drop.add(k);
      }
      i = j;
    }
  }
  return candidates.filter((_, idx) => !drop.has(idx));
}

/** Keeps only candidates corroborated by adjacent numbering or a corroborated parent heading. */
export function corroborateCandidates(candidates: readonly RawCandidate[]): RawCandidate[] {
  const groups = new Map<string, RawCandidate[]>();
  const crossParentRoots = new Map<string, Set<number>>();
  const familyOf = (scheme: string) => (ATTACHMENT_SCHEMES.has(scheme) ? "kw:attachment" : scheme);
  for (const cand of candidates) {
    if (cand.scheme === "boundary") continue;
    const key = `${familyOf(cand.scheme)}\0${cand.parentPath}`;
    const list = groups.get(key) ?? [];
    list.push(cand);
    groups.set(key, list);
    if (cand.scheme === "num:2" && cand.seq === 1 && /^\d+$/.test(cand.parentPath)) {
      const set = crossParentRoots.get(cand.scheme) ?? new Set<number>();
      set.add(Number(cand.parentPath));
      crossParentRoots.set(cand.scheme, set);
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

  const rootNums = crossParentRoots.get("num:2");
  if (rootNums && rootNums.size >= 2) {
    for (const c of candidates) {
      if (c.scheme === "num:2" && c.seq === 1 && /^\d+$/.test(c.parentPath)) {
        const root = Number(c.parentPath);
        if (rootNums.has(root - 1) || rootNums.has(root + 1)) corroborated.add(c);
      }
    }
  }

  const corroboratedParents = new Set<string>();
  const registerParent = (c: RawCandidate) => {
    const full = `${c.parentPath ? `${c.parentPath}.` : ""}${c.seq}`;
    corroboratedParents.add(`${c.scheme}\0${full}`);
    corroboratedParents.add(`any\0${full}`);
    if (c.scheme === "alpha:1") corroboratedParents.add(`alpha\0${c.numberText}`);
  };
  for (const c of corroborated) registerParent(c);
  let addedParent = true;
  while (addedParent) {
    addedParent = false;
    for (const c of candidates) {
      if (corroborated.has(c) || !c.parentPath) continue;
      if (
        corroboratedParents.has(`${c.scheme}\0${c.parentPath}`) ||
        corroboratedParents.has(`any\0${c.parentPath}`) ||
        corroboratedParents.has(`alpha\0${c.parentPath}`)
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
