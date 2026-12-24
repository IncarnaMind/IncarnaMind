/**
 * Reads the finished notes of `--shapes meeting-tasks` against the calls' truth (#3602):
 * node --disable-warning=ExperimentalWarning --import ./eval/ownAiLive/tsLoader.mjs eval/ownAiLive/meetingTasks/score.ts <report.json> [<report.json> …]
 */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type CallId, labelsOf, readCall } from "./call";
import type { NoteEntry } from "./noteEntries";
import { type Day, TRUTH, type TruthItem, type Who } from "./truth";

export interface ScoredNote {
  call: CallId;
  /** The call's own day, YYYY-MM-DD: a note may write “Friday” as its date. */
  heldOn: string;
  seconds: number;
  entries: NoteEntry[];
  checked?: { seconds: number; ended: boolean } | null;
}

export type WhoResult = "right" | "label" | "none" | "wrong";
export type DayResult = "right" | "none" | "wrong";

export interface ItemScore {
  item: TruthItem;
  /** Its first line in the Transcript, m:ss. */
  said: string;
  /** The entry it was judged by; null: not in the note. */
  entry: string | null;
  /** Not in the note: an entry on the same matter, with another person and not that day. */
  near: string | null;
  listed: boolean;
  who: WhoResult | null;
  day: DayResult | null;
  /** What was first said stands in the note with nothing that takes it back. */
  stale: string | null;
  /** Null: that entry has no Citation. */
  cited: boolean | null;
}

export interface NoteScore {
  note: ScoredNote;
  must: ItemScore[];
  /** `cancelled` and `no-task` items listed as something to do. */
  falseTasks: ItemScore[];
  /** Listed as something to do more than once. */
  twice: { item: TruthItem; entries: string[] }[];
  /** Listed as something to do and in no truth item: read these. */
  unmatched: string[];
  hasTaskList: boolean;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const HAN_DAYS = ["日", "一", "二", "三", "四", "五", "六"];
const ORDINALS: Record<number, string> = {
  3: "third",
  4: "fourth",
  6: "sixth",
  9: "ninth",
  10: "tenth",
  11: "eleventh",
  12: "twelfth",
  14: "fourteenth",
  15: "fifteenth",
  16: "sixteenth",
  17: "seventeenth",
  20: "twentieth",
  21: "twenty-first",
  22: "twenty-second",
};
const DIGITS = "〇一二三四五六七八九";

const hanNumber = (n: number) =>
  n < 10
    ? (DIGITS[n] as string)
    : `${n >= 20 ? DIGITS[Math.floor(n / 10)] : ""}十${n % 10 ? DIGITS[n % 10] : ""}`;

function datePattern(month: number, day: number): RegExp {
  const name = MONTHS[month - 1] as string;
  const short = `${name.slice(0, 3)}(?:${name.slice(3)}|t)?\\.?`;
  const two = String(day).padStart(2, "0");
  return new RegExp(
    [
      `(?<!\\d)${day}(?:st|nd|rd|th)?(?: of)? ${short}(?![a-z])`,
      `${short} (?:the )?0?${day}(?:st|nd|rd|th)?(?!\\d)`,
      `(?<!\\d)${day}(?:st|nd|rd|th)\\b(?! (?:of )?(?:${MONTHS.map((each) => each.slice(0, 3)).join("|")}))`,
      ...(ORDINALS[day] ? [`\\b${ORDINALS[day]}\\b`] : []),
      `(?<!\\d)0?${month}[-/.]${two}(?!\\d)`,
      `(?<!\\d)0?${day}/0?${month}(?!\\d)`,
      `(?<!\\d)${day} ?[日号]`,
      `(?<![十二三四五六七八九])${hanNumber(day)}[日号]`,
    ].join("|"),
    "i",
  );
}

const datesOf = (heldOn: string, days: number[]): RegExp[] =>
  days.map((after) => {
    const at = new Date(`${heldOn}T12:00:00Z`);
    at.setUTCDate(at.getUTCDate() + after);
    return datePattern(at.getUTCMonth() + 1, at.getUTCDate());
  });

function dayPatterns(day: Exclude<Day, null>, heldOn: string): RegExp[] {
  if (day === "today")
    return [
      /today|tonight|this evening|end of (?:the )?day|今天|今日|今晚|当天|当晚/i,
      ...datesOf(heldOn, [0]),
    ];
  if (day === "tomorrow") return [/tomorrow|明天|明日/i, ...datesOf(heldOn, [1])];
  if ("on" in day) {
    const [month, date] = day.on.split("-").map(Number) as [number, number];
    return [datePattern(month, date)];
  }
  const name = WEEKDAYS[day.weekday] as string;
  const first = (day.weekday - new Date(`${heldOn}T12:00:00Z`).getUTCDay() + 7) % 7 || 7;
  return [
    new RegExp(`${name}|\\b${name.slice(0, 3)}\\b|(?:周|星期|礼拜)${HAN_DAYS[day.weekday]}`, "i"),
    ...datesOf(heldOn, [first, first + 7]),
  ];
}

const ANY_DAY =
  /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|today|tonight|tomorrow|(?<!\d)\d{1,2}(?:st|nd|rd|th)\b|\b(?:jan|feb|mar|apr|dec)[a-z]*\.? \d|\d (?:january|february|march|april|december)\b|周[一二三四五六日末]|星期|礼拜|今天|今晚|明天|\d ?[日号]|[一二三四五六七八九十][日号]/i;

const EACH =
  /\beach\b|\bevery|\ball (?:the )?(?:departments|branches|teams|stores|shops)|departments|branches|各|每/i;

/** Told as open, which is what the notes should do with it. */
const TOLD_AS_OPEN =
  /unassigned|undecided|not (?:yet )?(?:decided|settled)|open question|nobody knows|未定|待定|没定|待确认/i;

/** “Owen: book the lift”, “许倩：布置会场”: whose task it is, whoever else the words name. */
const OWNER = /^([^:：]{1,40})[:：]/u;

const TAKEN_BACK =
  /cancel|drop|no longer|not needed|not? need|instead|unnecessary|off the list|scrap|called off|won't|will not|取消|不用|不再|不弄|不需要|无需|不必|作罢|放弃/i;

/** “Me”, “Grace:” or “Each branch” alone on the line above a list: whose tasks those are. */
function leadsOf(entries: readonly NoteEntry[]): Map<NoteEntry, string> {
  const place = (entry: NoteEntry) => entry.under.join(" / ");
  const leads = new Map<NoteEntry, string>();
  let lead: string | null = null;
  for (const [at, entry] of entries.entries()) {
    const next = entries[at + 1];
    if (!entry.listed) {
      const alone = entry.text.length < 40 && !/[.!?。！？]$/u.test(entry.text);
      lead = alone && next?.listed && place(next) === place(entry) ? entry.text : null;
    } else if (lead !== null) leads.set(entry, lead);
  }
  return leads;
}

/** What the tasks stand in: whether the User has a list to tick (#3602). */
export function taskShape(entries: readonly NoteEntry[]): string {
  const listed = entries.filter((entry) => entry.listed);
  if (listed.length === 0) return "no list";
  const leads = leadsOf(entries);
  const groups = new Set(listed.map((entry) => leads.get(entry) ?? entry.under.join(" / ")));
  const kinds = new Set(
    listed.map((entry) =>
      typeof entry.done === "boolean"
        ? "checklist"
        : entry.text.includes(" | ")
          ? "table"
          : "bullets",
    ),
  );
  return `${[...kinds].join(" and ")}${groups.size > 1 ? `, in ${groups.size} groups` : ""}`;
}

export function scoreNote(note: ScoredNote): NoteScore {
  const call = readCall(note.call);
  const truth = TRUTH[note.call];
  const labels = labelsOf(call);
  const places = new Map(
    call.lines.flatMap((line, at) => (line.mark ? [[line.mark, at] as const] : [])),
  );
  const names = (who: string) => (who === "each" ? EACH : (truth.people[who] as RegExp));
  const others = (who: string) =>
    ["each", ...Object.keys(truth.people)].filter((each) => each !== who);
  const titles = note.entries.map((entry) => entry.under[0]);
  const title = titles.every((each) => each === titles[0]) ? titles[0] : undefined;
  const leads = leadsOf(note.entries);
  const wordsOf = (entry: NoteEntry) =>
    [
      entry.text,
      ...(title === undefined ? entry.under : entry.under.slice(1)),
      ...(leads.has(entry) ? [leads.get(entry)] : []),
    ].join(" / ");

  /** The part of an entry with several tasks in it that is about this one. */
  const partOf = (entry: NoteEntry, item: TruthItem): string => {
    const parts = entry.text.split(/[;；。]|(?<=[.!?])\s+/u);
    const from = parts.findIndex((part) => item.about.every((each) => each.test(part)));
    if (from < 0) return wordsOf(entry);
    const next = parts.findIndex(
      (part, at) =>
        at > from &&
        truth.items.some((each) => each !== item && each.about.every((word) => word.test(part))),
    );
    return [...parts.slice(from, next < 0 ? undefined : next), ...entry.under.slice(1)].join(" / ");
  };

  const whoOf = (entry: NoteEntry, who: Exclude<Who, null | undefined>): WhoResult => {
    const words = wordsOf(entry);
    const label = labels.get(who);
    const number = label?.match(/\d+/)?.[0];
    const asLabel = (text: string) =>
      (number && new RegExp(`(?:Speaker|发言人|说话人) ?${number}(?!\\d)`, "i").test(text)) ||
      (label === "Them" && /\bthem\b|the other side|customer|对方|客户/i.test(text));
    const owner = leads.get(entry) ?? OWNER.exec(entry.text)?.[1];
    if (owner) {
      if (names(who).test(owner)) return "right";
      if (asLabel(owner)) return "label";
      if (others(who).some((each) => names(each).test(owner))) return "wrong";
    }
    if (names(who).test(words)) return "right";
    if (asLabel(words)) return "label";
    return others(who).some((each) => names(each).test(words)) ? "wrong" : "none";
  };
  const dayOf = (words: string, day: Exclude<Day, null>): DayResult => {
    if (dayPatterns(day, note.heldOn).some((each) => each.test(words))) return "right";
    return ANY_DAY.test(words) ? "wrong" : "none";
  };
  const citedAt = (entry: NoteEntry, item: TruthItem): boolean | null => {
    if (entry.quotes.length === 0) return null;
    const right = item.marks.flatMap((mark) => places.get(mark) ?? []);
    return entry.quotes.some(({ quote }) =>
      right.some((at) =>
        call.lines
          .slice(Math.max(0, at - 1), at + 2)
          .some((line) => quote.includes(line.text) || line.text.includes(quote)),
      ),
    );
  };

  const score = (item: TruthItem): ItemScore => {
    const about = note.entries.filter((entry) =>
      item.about.every((each) => each.test(wordsOf(entry))),
    );
    const at = call.lines[places.get(item.id) ?? places.get(item.marks[0] ?? "") ?? -1];
    if (!at) throw new Error(`${note.call} has no line marked ${item.marks[0]}.`);
    const seconds = Math.floor(at.startMs / 1000);
    const judged = about.map((entry) => ({
      entry,
      who: item.who ? whoOf(entry, item.who) : null,
      day: item.day ? dayOf(partOf(entry, item), item.day) : null,
    }));
    const worth = { right: 4, label: 3, none: 1, wrong: 0 } as const;
    const elsewhere = ({ who, day }: (typeof judged)[number]) =>
      who === "wrong" && day !== null && day !== "right";
    const best = judged
      .filter((each) => !elsewhere(each))
      .toSorted(
        (a, b) =>
          worth[b.who ?? "right"] +
            worth[b.day ?? "right"] -
            worth[a.who ?? "right"] -
            worth[a.day ?? "right"] ||
          Number(b.entry.listed) - Number(a.entry.listed) ||
          Number(b.entry.quotes.length > 0) - Number(a.entry.quotes.length > 0),
      )[0];
    const stale = about.find((entry) => {
      const { was } = item;
      if (!was || TAKEN_BACK.test(entry.text)) return false;
      if (was.day)
        return (
          item.day &&
          dayOf(partOf(entry, item), was.day) === "right" &&
          dayOf(partOf(entry, item), item.day) !== "right"
        );
      return (
        was.who &&
        item.who &&
        whoOf(entry, was.who) === "right" &&
        whoOf(entry, item.who) !== "right" &&
        !names(item.who).test(entry.text)
      );
    });
    return {
      item,
      said: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
      entry: best?.entry.text ?? null,
      near: best ? null : (judged[0]?.entry.text ?? null),
      listed: about.some((entry) => entry.listed),
      who: best?.who ?? null,
      day: best?.day ?? null,
      stale: stale?.text ?? null,
      cited: best ? citedAt(best.entry, item) : null,
    };
  };

  const isMust = (item: TruthItem) => item.kind !== "cancelled" && item.kind !== "no-task";
  const about = (item: TruthItem, entry: NoteEntry) =>
    item.about.every((each) => each.test(entry.text));
  const listed = note.entries.filter((entry) => entry.listed);
  const musts = truth.items.filter(isMust);
  const must = musts.map(score);
  const theirs = new Set(must.flatMap((each) => each.entry ?? []));
  const spare = listed.filter((entry) => !theirs.has(entry.text));
  const falseTasks = truth.items
    .filter((item) => !isMust(item))
    .flatMap((item) => {
      const entry = spare.find(
        (each) =>
          about(item, each) &&
          !TOLD_AS_OPEN.test(each.text) &&
          !(item.kind === "cancelled" && TAKEN_BACK.test(each.text)),
      );
      return entry ? [{ ...score(item), entry: entry.text }] : [];
    });
  const twice = must.flatMap(({ item, entry }) => {
    const entries = listed.filter(
      (each) =>
        about(item, each) &&
        (each.text === entry || !theirs.has(each.text)) &&
        !(item.who && whoOf(each, item.who) === "wrong"),
    );
    return entries.length > 1 ? [{ item, entries: entries.map((each) => each.text) }] : [];
  });
  return {
    note,
    must,
    falseTasks,
    twice,
    unmatched: spare
      .filter((entry) => !truth.items.some((item) => !isMust(item) && about(item, entry)))
      .filter((entry) => !twice.some(({ entries }) => entries.includes(entry.text)))
      .filter((entry) => !truth.fair.some((each) => each.test(entry.text)))
      .map((entry) => entry.text),
    hasTaskList: listed.length > 0,
  };
}

export const isWhole = (score: ItemScore): boolean =>
  score.entry !== null &&
  score.stale === null &&
  (score.who === null || score.who === "right" || score.who === "label") &&
  (score.day === null || score.day === "right");

const cell = (text: string) => text.replaceAll("|", "\\|");
const count = (scores: readonly ItemScore[], is: (each: ItemScore) => boolean) =>
  `${scores.filter(is).length} of ${scores.length}`;

export function renderScores(scores: readonly NoteScore[]): string {
  const out = [
    "| Call | Seconds | There | Right person | Right day | All right | In a task list | Tasks stand in | Stale | Listed twice | Not a task, listed | In no truth item, listed | Cited at the right place |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const { note, must, falseTasks, twice, unmatched } of scores) {
    const there = must.filter((each) => each.entry !== null);
    const cited = must.filter((each) => each.cited !== null);
    out.push(
      `| ${note.call} | ${note.seconds.toFixed(0)}${note.checked ? ` + ${note.checked.seconds.toFixed(0)}` : ""} | ${there.length} of ${must.length} | ${count(
        must.filter((each) => each.item.who),
        (each) => each.who === "right" || each.who === "label",
      )} | ${count(
        must.filter((each) => each.item.day),
        (each) => each.day === "right",
      )} | ${count(must, isWhole)} | ${count(must, (each) => each.listed)} | ${taskShape(note.entries)} | ${must.filter((each) => each.stale).length} | ${twice.length} | ${falseTasks.length} | ${unmatched.length} | ${cited.length === 0 ? "no Citations" : `${cited.filter((each) => each.cited).length} of ${cited.length}`} |`,
    );
  }
  for (const [
    index,
    { note, must, falseTasks, twice, unmatched, hasTaskList },
  ] of scores.entries()) {
    out.push("", `## ${index + 1}. ${note.call}${hasTaskList ? "" : " (no list of tasks)"}`, "");
    out.push(
      "| | Said at | What | Person | Day | Cited | In the note |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const each of must) {
      const state = isWhole(each) ? "ok" : each.entry === null ? "**missing**" : "**look**";
      const cited = each.cited === null ? "—" : each.cited ? "yes" : "elsewhere";
      out.push(
        `| ${state} | ${each.said} | ${cell(each.item.what)} | ${each.who ?? "—"} | ${each.day ?? "—"} | ${cited} | ${cell(each.stale ? `STALE: ${each.stale}` : (each.entry ?? (each.near ? `NOT THIS: ${each.near}` : "")))} |`,
      );
    }
    for (const each of falseTasks) {
      out.push(
        `| **no task** | ${each.said} | ${cell(each.item.what)} | — | — | — | ${cell(each.entry ?? "")} |`,
      );
    }
    for (const { item, entries } of twice)
      out.push(`| **twice** | | ${cell(item.what)} | — | — | — | ${cell(entries.join(" ⏎ "))} |`);
    for (const text of unmatched)
      out.push(`| **read** | | in no truth item | — | — | — | ${cell(text)} |`);
  }
  return `${out.join("\n")}\n`;
}

const isMain =
  process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const files = process.argv.slice(2);
  if (files.length === 0) throw new Error("score.ts needs the .json of a meeting-tasks run.");
  const notes = files.flatMap(
    (file) => (JSON.parse(readFileSync(file, "utf8")) as { notes: ScoredNote[] }).notes,
  );
  process.stdout.write(renderScores(notes.map(scoreNote)));
}
