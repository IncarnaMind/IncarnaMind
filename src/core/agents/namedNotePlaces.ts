import type { MessageKey, MessageParams } from "../../shared/i18n";
import { type KeptParagraph, movedNames, type NamedChange, type NamedNote } from "./proposals";
import { AgentRefusedError } from "./refusals";

type Say = (key: MessageKey, params?: MessageParams) => string;

/** What last produced or read a told Note version for a pairing (#4033). */
export type ToldAct = "read" | "applied" | "waiting";

/** Why some paragraph numbers on a version are not in `known` (#4033). */
export type KnownReason = "moved" | "unread";

export interface ToldVersionEntry {
  version: string;
  settled: string;
  kept: ReadonlyMap<string, KeptParagraph>;
  blocks: ReadonlyMap<number, string>;
  act: ToldAct;
  /** Block the pairing's applied change that returned this version ended on (`TOP_ENDED_AT` for top). */
  endedAt?: string;
  /** When `act === "waiting"`, the proposal request id and end anchor so accept lets `¶+` continue. */
  waitingRequest?: string;
  waitingEnd?: ChangeEnd;
  /** Paragraph numbers whose current numbering the pairing has seen; null only after a whole named read. */
  known: ReadonlySet<number> | null;
  knownReason?: KnownReason;
}

export interface ToldVersionsState {
  wrote: string | null;
  told: ToldVersionEntry[];
}

/** Where a call's last change landed, so a follow-up opening with `¶+` continues there (#4033). */
export interface ChangeEnd {
  kind: NamedChange["kind"];
  target: string | null;
  predecessors: readonly string[];
  before: ReadonlySet<string>;
}

/** Sentinel `endedAt` meaning the top of the Note (before the first paragraph, like `¶0+`). */
export const TOP_ENDED_AT = "";

export function changeEndOf(placed: readonly NamedChange[], note: NamedNote): ChangeEnd | null {
  const last = placed.at(-1);
  if (!last) return null;
  const before = new Set(note.paragraphs.map((paragraph) => paragraph.blockId));
  if (last.kind === "add") {
    const target = last.after === null ? null : (note.paragraphs[last.after]?.blockId ?? null);
    if (last.after !== null && target === null) return null;
    const predecessors =
      last.after === null
        ? []
        : note.paragraphs.slice(0, last.after + 1).map((paragraph) => paragraph.blockId);
    return { kind: "add", target, predecessors, before };
  }
  const target = note.paragraphs[last.at]?.blockId ?? null;
  const predecessors = note.paragraphs.slice(0, last.at).map((paragraph) => paragraph.blockId);
  return { kind: last.kind, target, predecessors, before };
}

/** The Block a call's last change ended on (`TOP_ENDED_AT` when at the very start of the Note). */
export function resolveChangeEnd(end: ChangeEnd, now: NamedNote): string | null {
  const ids = now.paragraphs.map((paragraph) => paragraph.blockId);
  const survivingPredecessor = (): string => {
    for (let i = end.predecessors.length - 1; i >= 0; i--) {
      const id = end.predecessors[i];
      if (id !== undefined && ids.includes(id)) return id;
    }
    return TOP_ENDED_AT;
  };
  if (end.kind === "remove") return survivingPredecessor();
  if (end.kind === "rewrite") {
    if (end.target !== null) {
      const idx = ids.indexOf(end.target);
      if (idx >= 0) {
        let ended = end.target;
        for (const id of ids.slice(idx + 1)) {
          if (end.before.has(id)) break;
          ended = id;
        }
        return ended;
      }
    }
    const prev = survivingPredecessor();
    const from = prev === TOP_ENDED_AT ? 0 : ids.indexOf(prev) + 1;
    let ended: string = prev;
    for (const id of ids.slice(from)) {
      if (end.before.has(id)) break;
      ended = id;
    }
    return ended;
  }
  const from = end.target === null ? 0 : ids.indexOf(end.target) + 1;
  if (from === 0 && end.target !== null) {
    const prev = survivingPredecessor();
    const altFrom = prev === TOP_ENDED_AT ? 0 : ids.indexOf(prev) + 1;
    let ended: string = prev;
    for (const id of ids.slice(altFrom)) {
      if (end.before.has(id)) break;
      ended = id;
    }
    return ended;
  }
  let ended: string | null = end.target ?? TOP_ENDED_AT;
  for (const id of ids.slice(from)) {
    if (end.before.has(id)) break;
    ended = id;
  }
  return ended;
}

const numberOfName = (name: string): number | null => {
  const match = /^¶(\d+)/.exec(name);
  return match?.[1] === undefined ? null : Number(match[1]);
};

/**
 * Paragraph numbers whose numbering this pairing still holds after a `propose_changes` call (#4033):
 * only paragraphs still at the same number (before any shift) that were already known, plus what
 * this call returned in `wrote` and `outline`. Never returns `null` ("every name known" belongs
 * strictly to a whole named read of that version).
 */
export function nextKnownNames(options: {
  prevKnown: ReadonlySet<number> | null;
  prevKnownReason?: KnownReason;
  before: readonly { name: string; blockId: string }[];
  now: NamedNote;
  wroteNames: readonly string[];
  outlineLines: readonly string[];
}): { known: ReadonlySet<number>; knownReason: KnownReason } {
  const { prevKnown, prevKnownReason, before, now, wroteNames, outlineLines } = options;
  const currentNums = new Set(now.paragraphs.map((paragraph) => Number(paragraph.name.slice(1))));
  const wroteNums = new Set<number>();
  for (const name of wroteNames) {
    const n = numberOfName(name);
    if (n !== null && currentNums.has(n)) wroteNums.add(n);
  }
  for (const line of outlineLines) {
    const n = numberOfName(line);
    if (n !== null && currentNums.has(n)) wroteNums.add(n);
  }
  const shifted = movedNames(before, now.paragraphs).length > 0;
  const known = new Set<number>(wroteNums);
  if (!shifted) {
    const beforeByNum = new Map<number, string>();
    for (const prev of before) {
      const n = numberOfName(prev.name);
      if (n !== null) beforeByNum.set(n, prev.blockId);
    }
    for (const curr of now.paragraphs) {
      const n = Number(curr.name.slice(1));
      const prevId = beforeByNum.get(n);
      if (prevId === undefined) continue;
      const sameBlock = curr.blockId === prevId || curr.takes === prevId;
      if (sameBlock && (prevKnown === null || prevKnown.has(n))) known.add(n);
    }
    return { known, knownReason: prevKnownReason ?? "unread" };
  }
  const limit = Math.min(before.length, now.paragraphs.length);
  for (let i = 0; i < limit; i++) {
    const prev = before[i];
    const curr = now.paragraphs[i];
    if (!prev || !curr || curr.name !== prev.name) break;
    const n = Number(curr.name.slice(1));
    const sameBlock = curr.blockId === prev.blockId || curr.takes === prev.blockId;
    if (sameBlock) {
      if (prevKnown === null || prevKnown.has(n)) known.add(n);
      continue;
    }
    // An in-place block-kind rewrite before the first shift keeps the untouched prefix intact.
    if (wroteNums.has(n)) continue;
    break;
  }
  return { known, knownReason: "moved" };
}

/**
 * Updates `known` after a named `read_mind` call: a whole-Note read makes every paragraph known
 * (`null`), while a ranged or paged read keeps strictly the names shown on this version (plus any
 * names already known for the same Block at the same number on this version). No earlier record
 * means only what this read showed, never all names.
 */
export function mergeReadKnown(options: {
  existing: ToldVersionsState | undefined;
  version: string;
  settled: string;
  blocks: ReadonlyMap<number, string>;
  readNumbers: readonly number[] | null;
}): { known: ReadonlySet<number> | null; knownReason: KnownReason } {
  const { existing, version, settled, blocks, readNumbers } = options;
  if (readNumbers === null) return { known: null, knownReason: "unread" };
  const prior =
    existing?.told.find((each) => each.version === version) ??
    [...(existing?.told ?? [])].reverse().find((each) => each.settled === settled);
  const known = new Set<number>();
  if (prior) {
    for (const [n, id] of prior.blocks) {
      if (blocks.get(n) === id && (prior.known === null || prior.known.has(n))) {
        known.add(n);
      }
    }
  }
  for (const n of readNumbers) {
    if (blocks.has(n)) known.add(n);
  }
  const knownReason: KnownReason =
    prior?.version === version && prior.knownReason === "moved" ? "moved" : "unread";
  return { known, knownReason };
}

/**
 * For an unknown paragraph number `n` after a shift, returns the start of the unknown stretch
 * containing `n` (`from`) and the known paragraph right before it (`after`, or null at the top).
 */
export function unknownMovedRange(
  n: number,
  known: ReadonlySet<number>,
  blocks: ReadonlyMap<number, string>,
): { after: string | null; from: string } {
  let start = n;
  while (start > 0 && blocks.has(start - 1) && !known.has(start - 1)) {
    start -= 1;
  }
  const after = start > 0 && blocks.has(start - 1) ? `¶${start - 1}` : null;
  return { after, from: `¶${start}` };
}

/** Whether `version` was told to this pairing for a different Note than `mindId` (#4033). */
export function versionFromOtherNote(
  versions: ReadonlyMap<string, ToldVersionsState>,
  pairingId: string,
  mindId: string,
  version: string,
): boolean {
  const prefix = `${pairingId}\u0000`;
  const selfKey = `${prefix}${mindId}`;
  for (const [entryKey, state] of versions) {
    if (!entryKey.startsWith(prefix) || entryKey === selfKey) continue;
    if (state.told.some((each) => each.version === version)) return true;
  }
  return false;
}

/** Whether another pairing wrote the current Note state (#4033). */
export function versionFromOtherAgent(
  versions: ReadonlyMap<string, ToldVersionsState>,
  pairingId: string,
  mindId: string,
  settledVersion: string,
  settledForOther?: (otherPairingId: string) => string | null,
): boolean {
  const suffix = `\u0000${mindId}`;
  const selfKey = `${pairingId}${suffix}`;
  for (const [entryKey, state] of versions) {
    if (!entryKey.endsWith(suffix) || entryKey === selfKey) continue;
    if (state.wrote === null) continue;
    if (state.wrote === settledVersion) return true;
    const otherPairingId = entryKey.slice(0, entryKey.length - suffix.length);
    if (settledForOther && settledForOther(otherPairingId) === state.wrote) return true;
  }
  return false;
}

const NON_CJK_WORD = /(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}_]/u;

/**
 * Moves `end` back if needed so a split never cuts a Citation/handle bracket, a `¶N` name, a
 * word (when `avoidWord` is true), or a UTF-16 surrogate pair (#4033).
 */
export function safeInlineBreak(
  textValue: string,
  floor: number,
  end: number,
  avoidWord = true,
): number {
  let cut = end;
  if (cut <= floor || cut >= textValue.length) return cut;
  const open = textValue.lastIndexOf("[", cut - 1);
  if (open > floor && cut - open <= 80) {
    const closedBefore = textValue.indexOf("]", open);
    if (closedBefore === -1 || closedBefore >= cut) {
      const closedAfter = textValue.indexOf("]", cut);
      if (closedAfter !== -1 && closedAfter - open <= 96) cut = open;
    }
  }
  const pilcrow = textValue.lastIndexOf("¶", cut - 1);
  if (pilcrow > floor && cut - pilcrow <= 16) {
    const between = textValue.slice(pilcrow + 1, cut);
    if (/^\d*[✓✗]?$/.test(between) && /^[\d✓✗ ]/.test(textValue[cut] ?? "")) {
      cut = pilcrow;
    }
  }
  if (
    avoidWord &&
    cut > floor &&
    NON_CJK_WORD.test(textValue[cut - 1] ?? "") &&
    NON_CJK_WORD.test(textValue[cut] ?? "")
  ) {
    let scan = cut - 1;
    while (scan > floor && cut - scan <= 128 && NON_CJK_WORD.test(textValue[scan - 1] ?? "")) {
      scan--;
    }
    if (scan > floor && cut - scan <= 128) cut = scan;
  }
  const code = textValue.charCodeAt(cut - 1);
  if (cut > floor + 1 && code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return cut;
}

export interface PipeTableSpan {
  start: number;
  end: number;
  headerEnd: number;
  header: string;
  name: string;
}

export interface NamedUnit {
  readonly start: number;
  readonly end: number;
  readonly minN: number | null;
  readonly maxN: number | null;
  readonly firstName: string | null;
  readonly tableHeader: string | null;
  readonly tableName: string | null;
}

export function namedNumbersIn(slice: string): number[] {
  const out: number[] = [];
  for (const match of slice.matchAll(/(?:^|\|[ \t]*)¶(\d+)/gm)) {
    if (match[1] !== undefined) out.push(Number(match[1]));
  }
  return out;
}

export function namedUnitsOf(
  markdown: string,
  pipeTableAt: (markdown: string, pos: number) => PipeTableSpan | null,
): NamedUnit[] {
  if (markdown === "") return [];
  const units: NamedUnit[] = [];
  let pos = 0;
  while (pos < markdown.length) {
    const nextGap = markdown.indexOf("\n\n", pos);
    const blockEnd = nextGap === -1 ? markdown.length : nextGap;
    const table = pipeTableAt(markdown, pos);
    if (table !== null && table.start === pos) {
      const headerNums = namedNumbersIn(markdown.slice(table.start, table.headerEnd));
      if (table.headerEnd >= table.end) {
        const minN = headerNums.length > 0 ? Math.min(...headerNums) : null;
        const maxN = headerNums.length > 0 ? Math.max(...headerNums) : null;
        units.push({
          start: table.start,
          end: table.end,
          minN,
          maxN,
          firstName: minN === null ? null : `¶${minN}`,
          tableHeader: null,
          tableName: null,
        });
      } else {
        let rowPos = table.headerEnd + 1;
        let firstRow = true;
        while (rowPos <= table.end) {
          const nl = markdown.indexOf("\n", rowPos);
          const rowEnd = nl === -1 || nl > table.end ? table.end : nl;
          const rowNums = namedNumbersIn(markdown.slice(rowPos, rowEnd));
          if (firstRow) {
            const all = [...headerNums, ...rowNums];
            const minN = all.length > 0 ? Math.min(...all) : null;
            const maxN = all.length > 0 ? Math.max(...all) : null;
            units.push({
              start: table.start,
              end: rowEnd,
              minN,
              maxN,
              firstName: minN === null ? null : `¶${minN}`,
              tableHeader: null,
              tableName: table.name || null,
            });
            firstRow = false;
          } else if (rowNums.length === 0 && units.length > 0) {
            const prev = units[units.length - 1];
            if (prev) units[units.length - 1] = { ...prev, end: rowEnd };
          } else {
            const minN = rowNums.length > 0 ? Math.min(...rowNums) : null;
            const maxN = rowNums.length > 0 ? Math.max(...rowNums) : null;
            units.push({
              start: rowPos,
              end: rowEnd,
              minN,
              maxN,
              firstName: minN === null ? null : `¶${minN}`,
              tableHeader: table.header,
              tableName: table.name,
            });
          }
          if (nl === -1 || nl >= table.end) break;
          rowPos = nl + 1;
        }
      }
    } else {
      const found = /^¶(\d+)/.exec(markdown.slice(pos, blockEnd));
      const n = found?.[1] === undefined ? null : Number(found[1]);
      units.push({
        start: pos,
        end: blockEnd,
        minN: n,
        maxN: n,
        firstName: n === null ? null : `¶${n}`,
        tableHeader: null,
        tableName: null,
      });
    }
    if (nextGap === -1) break;
    pos = nextGap + 2;
  }
  return units;
}

export function parseParagraphName(raw: unknown, field: "from" | "to", t: Say): number {
  if (typeof raw !== "string") {
    throw new AgentRefusedError("invalid", t("agents.mind.paragraphName", { field }));
  }
  const trimmed = raw.trim();
  const match = /^¶?(\d+)[✓✗]?$/.exec(trimmed);
  if (!match?.[1] || trimmed.length > 24) {
    throw new AgentRefusedError("invalid", t("agents.mind.paragraphName", { field }));
  }
  const value = Number(match[1]);
  if (!Number.isSafeInteger(value)) {
    throw new AgentRefusedError("invalid", t("agents.mind.paragraphName", { field }));
  }
  return value;
}

export interface NamedPageResult {
  mindId: string;
  title: string;
  folder: string;
  markdown: string;
  offset: number;
  nextOffset: number | null;
  nextFrom?: string;
  left?: string;
  version?: string;
  next?: string | null;
}

export interface NamedPagingHost {
  pageChars: number;
  pipeTableAt: (markdown: string, pos: number) => PipeTableSpan | null;
  fitWhile: <T extends object>(
    high: number,
    build: (count: number) => T,
  ) => { count: number; result: T };
  resultFits: (value: object) => boolean;
  t: Say;
}

/**
 * One page of a named Note over whole paragraph/table-row units (`slice`), ending strictly at
 * a paragraph or table row whenever a single unit fits the bound (#4033).
 */
export function pageNamedSlice(
  host: NamedPagingHost,
  base: Pick<NamedPageResult, "mindId" | "title" | "folder" | "version"> & {
    next: string | null;
  },
  markdown: string,
  slice: readonly NamedUnit[],
  options: { offsetNote: string | null; toLabel: string | null },
): NamedPageResult | null {
  const first = slice[0];
  if (!first) return { ...base, markdown: "", offset: 0, nextOffset: null };
  const build = (take: number, repeatHeader: boolean): NamedPageResult => {
    const last = slice[take - 1] ?? first;
    const repeated =
      first.tableHeader === null ? "" : repeatHeader ? first.tableHeader : (first.tableName ?? "");
    const prefix = repeated ? `${repeated}\n` : "";
    const more = take < slice.length;
    const nextUnit = more ? slice[take] : undefined;
    const nextFrom = more
      ? (slice.slice(take).find((each) => each.firstName !== null)?.firstName ?? undefined)
      : undefined;
    const nextOffset = more && nextUnit ? nextUnit.start : null;
    const moreLine =
      more && nextOffset !== null
        ? options.toLabel !== null && nextFrom !== undefined
          ? host.t("agents.mind.leftNamedTo", { from: nextFrom, to: options.toLabel })
          : nextFrom !== undefined
            ? host.t("agents.mind.leftNamed", {
                count: markdown.length - nextOffset,
                total: markdown.length,
                from: nextFrom,
              })
            : host.t("agents.mind.leftNamedOffset", {
                count: markdown.length - nextOffset,
                total: markdown.length,
                offset: nextOffset,
              })
        : null;
    const leftText = [options.offsetNote, moreLine].filter(Boolean).join(" ");
    return {
      ...base,
      markdown: `${prefix}${markdown.slice(first.start, last.end)}`,
      offset: first.start,
      nextOffset,
      ...(nextFrom !== undefined && { nextFrom }),
      ...(leftText !== "" && { left: leftText }),
    };
  };
  const fitCount = (repeatHeader: boolean): { count: number; result: NamedPageResult } => {
    const repeated =
      first.tableHeader === null ? "" : repeatHeader ? first.tableHeader : (first.tableName ?? "");
    const prefixLen = repeated ? repeated.length + 1 : 0;
    let maxByChars = 0;
    for (let k = 1; k <= slice.length; k++) {
      const unit = slice[k - 1];
      if (!unit || prefixLen + (unit.end - first.start) > host.pageChars) break;
      maxByChars = k;
    }
    if (maxByChars === 0) return { count: 0, result: build(1, repeatHeader) };
    const fitted = host.fitWhile(maxByChars, (k) => build(k, repeatHeader));
    let take = fitted.count;
    const hasNamedAfter =
      take < slice.length && slice.slice(take).some((each) => each.minN !== null);
    if (hasNamedAfter) {
      while (take > 1 && slice[take - 1]?.minN === null) {
        take -= 1;
      }
    }
    if (hasNamedAfter && slice.slice(0, take).every((each) => each.minN === null)) {
      return { count: 0, result: fitted.result };
    }
    if (take !== fitted.count) {
      const adjusted = build(take, repeatHeader);
      return { count: host.resultFits(adjusted) ? take : 0, result: adjusted };
    }
    return { count: fitted.count, result: fitted.result };
  };
  const withHeader = fitCount(true);
  if (withHeader.count > 0 && host.resultFits(withHeader.result)) return withHeader.result;
  if (first.tableHeader !== null) {
    const nameOnly = fitCount(false);
    if (nameOnly.count > 0 && host.resultFits(nameOnly.result)) return nameOnly.result;
  }
  return null;
}

/**
 * One page inside an oversized named unit (longer than a single page), keeping any leading
 * nameless unit (such as a tab divider) attached to the first piece of the paragraph after it and
 * emitting only read-on calls that work in `named: true` mode (#4033).
 */
function pageOversizedUnit(
  host: NamedPagingHost,
  base: Pick<NamedPageResult, "mindId" | "title" | "folder" | "version"> & {
    next: string | null;
  },
  markdown: string,
  slice: readonly NamedUnit[],
  options: {
    fromPos?: number;
    offsetNote: string | null;
    toLabel: string | null;
  },
): NamedPageResult {
  const first = slice[0];
  if (!first) return { ...base, markdown: "", offset: 0, nextOffset: null };
  const namedIdx =
    options.fromPos === undefined ? slice.findIndex((each) => each.minN !== null) : 0;
  const unitIdx = namedIdx >= 0 ? namedIdx : 0;
  const unit = slice[unitIdx] ?? first;
  const fromPos = options.fromPos ?? unit.start;
  const leadText = options.fromPos === undefined ? markdown.slice(first.start, unit.start) : "";
  const pageOffset = options.fromPos ?? first.start;
  const nameFloor =
    fromPos === unit.start && unit.firstName !== null
      ? Math.min(unit.end, unit.start + unit.firstName.length + 1)
      : Math.min(unit.end, fromPos + 1);
  const rest = slice.slice(unitIdx + 1);
  const nextUnitAfter = rest[0];
  const nextFromAfter = rest.find((each) => each.firstName !== null)?.firstName ?? undefined;

  const tryWith = (repeatHeader: boolean): { count: number; result: NamedPageResult } => {
    const pastTableName =
      unit.tableHeader === null &&
      unit.tableName !== null &&
      fromPos > unit.start &&
      fromPos >= unit.start + unit.tableName.length;
    const repeated =
      unit.tableHeader !== null
        ? repeatHeader
          ? unit.tableHeader
          : (unit.tableName ?? "")
        : pastTableName
          ? (unit.tableName ?? "")
          : "";
    const bodyStart = repeated !== "" && markdown[fromPos] === "\n" ? fromPos + 1 : fromPos;
    const headerPrefix = repeated ? `${repeated}\n` : "";
    const prefix = `${leadText}${headerPrefix}`;
    const remaining = Math.max(0, unit.end - bodyStart);
    const maxChars = Math.min(remaining, Math.max(1, host.pageChars - prefix.length));

    const build = (chars: number): NamedPageResult => {
      const rawEnd = Math.min(unit.end, bodyStart + Math.max(1, chars));
      let cut = rawEnd;
      if (rawEnd < unit.end) {
        const floor = Math.max(nameFloor, bodyStart + 1);
        const lineEnd = markdown.lastIndexOf("\n", rawEnd);
        if (lineEnd > floor) {
          cut = lineEnd;
        } else {
          const safe = safeInlineBreak(markdown, floor, rawEnd);
          cut = safe > bodyStart ? safe : rawEnd;
        }
        if (cut < unit.end && cut > floor) {
          const guarded = safeInlineBreak(markdown, floor, cut, false);
          if (guarded > bodyStart) cut = guarded;
        }
      }
      if (cut < unit.end) {
        const moreLine =
          unit.firstName !== null
            ? host.t("agents.mind.leftNamedMid", {
                paragraph: unit.firstName,
                count: markdown.length - cut,
                total: markdown.length,
                offset: cut,
              })
            : host.t("agents.mind.leftNamedOffset", {
                count: markdown.length - cut,
                total: markdown.length,
                offset: cut,
              });
        const leftText = [options.offsetNote, moreLine].filter(Boolean).join(" ");
        return {
          ...base,
          markdown: `${prefix}${markdown.slice(bodyStart, cut)}`,
          offset: pageOffset,
          nextOffset: cut,
          ...(leftText !== "" && { left: leftText }),
        };
      }
      const nextOffset = nextUnitAfter ? nextUnitAfter.start : null;
      const moreLine =
        nextOffset !== null
          ? options.toLabel !== null && nextFromAfter !== undefined
            ? host.t("agents.mind.leftNamedTo", { from: nextFromAfter, to: options.toLabel })
            : nextFromAfter !== undefined
              ? host.t("agents.mind.leftNamed", {
                  count: markdown.length - nextOffset,
                  total: markdown.length,
                  from: nextFromAfter,
                })
              : host.t("agents.mind.leftNamedOffset", {
                  count: markdown.length - nextOffset,
                  total: markdown.length,
                  offset: nextOffset,
                })
          : null;
      const leftText = [options.offsetNote, moreLine].filter(Boolean).join(" ");
      return {
        ...base,
        markdown: `${prefix}${markdown.slice(bodyStart, cut)}`,
        offset: pageOffset,
        nextOffset,
        ...(nextFromAfter !== undefined && { nextFrom: nextFromAfter }),
        ...(leftText !== "" && { left: leftText }),
      };
    };

    if (remaining === 0) return { count: 1, result: build(0) };
    return host.fitWhile(maxChars, build);
  };

  const withHeader = tryWith(true);
  if (withHeader.count > 0 && host.resultFits(withHeader.result)) return withHeader.result;
  if (unit.tableHeader !== null) {
    const nameOnly = tryWith(false);
    if (nameOnly.count > 0 && host.resultFits(nameOnly.result)) return nameOnly.result;
    return nameOnly.result;
  }
  return withHeader.result;
}

export function fittedNamedPage(
  host: NamedPagingHost,
  base: Pick<NamedPageResult, "mindId" | "title" | "folder" | "version"> & {
    next: string | null;
  },
  note: NamedNote,
  options: {
    offset: number;
    hasOffset: boolean;
    from?: number;
    to?: number;
  },
): NamedPageResult {
  const markdown = note.text;
  const units = namedUnitsOf(markdown, host.pipeTableAt);
  const firstParagraph = note.paragraphs[0];
  const lastParagraph = note.paragraphs.at(-1);

  const serveSlice = (
    slice: readonly NamedUnit[],
    offsetNote: string | null,
    toLabel: string | null,
  ): NamedPageResult => {
    const whole = pageNamedSlice(host, base, markdown, slice, { offsetNote, toLabel });
    if (whole !== null) return whole;
    return pageOversizedUnit(host, base, markdown, slice, { offsetNote, toLabel });
  };

  if (options.from !== undefined || options.to !== undefined) {
    if (!firstParagraph || !lastParagraph || units.length === 0) {
      if (options.from === 0 && options.to === undefined) {
        return { ...base, markdown: "", offset: 0, nextOffset: null };
      }
      const asked = options.from !== undefined ? `¶${options.from}` : `¶${options.to}`;
      throw new AgentRefusedError("invalid", host.t("agents.mind.emptyRange", { from: asked }));
    }
    const firstN = Number(firstParagraph.name.slice(1));
    const lastN = Number(lastParagraph.name.slice(1));
    const rawFrom = options.from ?? firstN;
    const fromN = rawFrom === 0 && firstN === 1 ? 1 : rawFrom;
    if (fromN > lastN) {
      throw new AgentRefusedError(
        "invalid",
        host.t("agents.mind.fromOutOfRange", {
          from: `¶${fromN}`,
          first: firstParagraph.name,
          last: lastParagraph.name,
        }),
      );
    }
    if (options.to !== undefined && options.to < fromN) {
      throw new AgentRefusedError(
        "invalid",
        host.t("agents.mind.rangeOrder", { from: `¶${fromN}`, to: `¶${options.to}` }),
      );
    }
    let toN = options.to !== undefined ? Math.min(options.to, lastN) : lastN;
    if (options.to !== undefined) {
      const toPara = note.paragraphs.find((each) => each.name === `¶${toN}`);
      const table = toPara?.table ? note.tables.get(toPara.blockId) : undefined;
      if (table) {
        for (const row of table.rows) {
          for (const cell of row.cells) {
            for (const at of cell.at) {
              const cellN = Number(note.paragraphs[at]?.name.slice(1));
              if (Number.isFinite(cellN) && cellN > toN) toN = cellN;
            }
          }
        }
      }
    }
    let startIdx = units.findIndex((unit) => unit.maxN !== null && unit.maxN >= fromN);
    if (startIdx === -1) startIdx = 0;
    while (startIdx > 0 && units[startIdx - 1]?.minN === null) {
      startIdx -= 1;
    }
    let endIdx = units.length - 1;
    if (options.to !== undefined) {
      for (let i = units.length - 1; i >= startIdx; i--) {
        const minN = units[i]?.minN ?? null;
        if (minN !== null && minN <= toN) {
          endIdx = i;
          break;
        }
      }
    }
    return serveSlice(
      units.slice(startIdx, endIdx + 1),
      null,
      options.to !== undefined ? `¶${toN}` : null,
    );
  }

  if (options.hasOffset && options.offset > 0) {
    if (units.length === 0 || options.offset >= markdown.length) {
      return {
        ...base,
        markdown: "",
        offset: options.offset,
        nextOffset: null,
        ...(lastParagraph && {
          left: host.t("agents.mind.offsetUsedEnd", {
            offset: options.offset,
            last: lastParagraph.name,
          }),
        }),
      };
    }
    const unitIdx = units.findIndex((unit) => options.offset < unit.end);
    const idx = unitIdx === -1 ? units.length - 1 : unitIdx;
    const unit = units[idx];
    if (!unit) return { ...base, markdown: "", offset: options.offset, nextOffset: null };
    const holdingName =
      unit.firstName ??
      units.slice(idx).find((each) => each.firstName !== null)?.firstName ??
      firstParagraph?.name ??
      "¶0";
    const offsetNote = host.t("agents.mind.offsetUsed", {
      offset: options.offset,
      paragraph: holdingName,
    });
    if (options.offset > unit.start) {
      const whole = pageNamedSlice(host, base, markdown, [unit], {
        offsetNote,
        toLabel: null,
      });
      if (whole === null) {
        const midNote = host.t("agents.mind.offsetUsedMid", {
          offset: options.offset,
          paragraph: holdingName,
        });
        return pageOversizedUnit(host, base, markdown, units.slice(idx), {
          fromPos: options.offset,
          offsetNote: midNote,
          toLabel: null,
        });
      }
    }
    return serveSlice(units.slice(idx), offsetNote, null);
  }

  if (units.length === 0) {
    return { ...base, markdown: "", offset: 0, nextOffset: null };
  }
  return serveSlice(units, null, null);
}
