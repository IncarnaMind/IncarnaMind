/**
 * A long meeting's speech, made the same way every time: the User chairs on the microphone, and
 * Priya, Marcus and Dana speak on the call's sound, naming each other as people on a call do. One
 * fact is planted in the middle of each third, in words no other line uses, so notes that cite it
 * show which part of the Transcript the AI read (#4341).
 */

/** Spoken English runs at about this many words a minute. */
export const WORDS_PER_MINUTE = 145;

export type LongMeetingSide = "me" | "them";

export interface PlantedFact {
  id: "first-third" | "middle-third" | "last-third";
  /** 0, 1 or 2. */
  third: number;
  side: LongMeetingSide;
  text: string;
  /** Words only this line says: notes mentioning any of them carry the fact. */
  keyPhrases: readonly string[];
  /** Where it is said, counted over both sides' lines in turn. */
  lineIndex: number;
}

export interface LongMeetingTranscript {
  minutes: number;
  /** Every line in the order said: the User's on even indexes, theirs on odd ones. */
  lines: readonly string[];
  me: readonly string[];
  them: readonly string[];
  words: number;
  facts: readonly PlantedFact[];
}

const FACTS: readonly Omit<PlantedFact, "lineIndex">[] = [
  {
    id: "first-third",
    third: 0,
    side: "me",
    text: "Quick decision before I forget: the Porto warehouse opening moves to the ninth of March, because the fire inspection was rebooked.",
    keyPhrases: ["Porto", "ninth of March"],
  },
  {
    id: "middle-third",
    third: 1,
    side: "them",
    text: "Priya here, and Aisha will send the revised vendor contract to all three carriers by the twenty-second of April.",
    keyPhrases: ["Aisha", "vendor contract", "twenty-second of April"],
  },
  {
    id: "last-third",
    third: 2,
    side: "them",
    text: "Marcus here, and we agreed to drop the Gdansk pilot and move its 140,000 euros to the Leeds expansion instead.",
    keyPhrases: ["Gdansk", "140,000 euros"],
  },
];

const TOPICS = [
  "carrier onboarding",
  "the returns portal",
  "the driver app release",
  "supplier scorecards",
  "the pallet tracking trial",
  "the weekend rota",
  "the invoice backlog",
  "the safety audit",
  "the customer survey",
  "the demand forecast",
  "the training plan",
  "the loading bay schedule",
];
const ITEMS = [
  "the label printers",
  "the handheld scanners",
  "the overtime budget",
  "the haulier agreements",
  "the shift handover notes",
  "the damaged stock reports",
  "the new picking routes",
  "the dock door repairs",
  "the temperature logs",
  "the onboarding checklist",
  "the spare parts order",
  "the dashboard access",
];
const TEAMS = [
  "finance",
  "procurement",
  "the night shift",
  "customer service",
  "IT",
  "site operations",
  "HR",
  "transport planning",
];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const PEOPLE = ["Priya", "Marcus", "Dana"];

type Slots = {
  topic: string;
  item: string;
  team: string;
  day: string;
  num: number;
  pct: number;
  self: string;
  other: string;
};

/** One sentence each, so every sentence handle quotes a line no other line says. */
const MINE: readonly ((s: Slots) => string)[] = [
  (s) => `Okay, moving on to ${s.topic}: ${s.other}, where are we with ${s.item} this week?`,
  (s) =>
    `So if I understand you, ${s.topic} is on track, but we still need a decision from ${s.team} on ${s.item}.`,
  (s) =>
    `Can we get a clearer number on ${s.item}, because last time we said ${s.num} and I'd like to know if it moved?`,
  (s) =>
    `That makes sense, so let's keep ${s.topic} on the list for ${s.day} and hear what ${s.team} says about ${s.item}.`,
  (s) =>
    `I spoke to ${s.team} yesterday, and they think ${s.item} could slip by about ${s.num} days if nothing changes.`,
  (s) =>
    `Good, let me note that down: ${s.other} owns ${s.item}, and we check in on ${s.topic} again on ${s.day}.`,
  (s) =>
    `One thing I'd add is that ${s.team} asked whether ${s.item} would change the timeline for ${s.topic} at all.`,
  (s) =>
    `Before we go further, does anyone have a worry about ${s.item} or ${s.topic} that we haven't covered yet?`,
];

const THEIRS: readonly ((s: Slots) => string)[] = [
  (s) =>
    `${s.self} here, and on ${s.topic} we closed ${s.num} of the open tickets this week, with the rest waiting on ${s.team}.`,
  (s) =>
    `I think the real risk is ${s.item}, because if ${s.team} can't staff it we lose about ${s.num} days on ${s.topic}.`,
  (s) =>
    `From the numbers I have, ${s.topic} is running about ${s.pct} percent over plan, mostly because of ${s.item}.`,
  (s) =>
    `I can take ${s.item} and send a short update to ${s.team} by ${s.day}, so everyone works from the same figures.`,
  (s) =>
    `Sorry, my connection dropped for a second, so were we still on ${s.topic} or did we move on to ${s.item}?`,
  (s) =>
    `${s.other} and I looked at ${s.item} on ${s.day}, and honestly it's in better shape than the report suggests.`,
  (s) =>
    `Just to add to what ${s.other} said, ${s.team} wants a firmer date before they commit people to ${s.topic}.`,
  (s) =>
    `We tried the new process for ${s.item} at two sites, and the error rate came down to about ${s.pct} percent.`,
];

/** Mulberry32: a small seeded generator, so a length always gives the same meeting. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The fewest lines that hold each fact in a third of its own, on its own side: a short run too. */
const FACT_LINES = 8;

export function longMeetingTranscript(minutes: number): LongMeetingTranscript {
  const random = seeded(4341 + minutes);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const targetWords = minutes * WORDS_PER_MINUTE;
  const lines: string[] = [];
  const said = new Set<string>();
  let words = 0;
  let topic = pick(TOPICS);
  const lastTemplate = { me: -1, them: -1 };
  while (words < targetWords || lines.length < FACT_LINES) {
    const index = lines.length;
    if (index % 12 === 0) topic = pick(TOPICS);
    const self = PEOPLE[Math.floor(index / 2) % PEOPLE.length] ?? "Priya";
    let line = "";
    for (let attempt = 0; attempt < 50 && (!line || said.has(line)); attempt += 1) {
      const slots: Slots = {
        topic,
        item: pick(ITEMS),
        team: pick(TEAMS),
        day: pick(DAYS),
        num: 3 + Math.floor(random() * 38),
        pct: 2 + Math.floor(random() * 17),
        self,
        other: pick(PEOPLE.filter((each) => each !== self)),
      };
      const side = index % 2 === 0 ? "me" : "them";
      const templates = side === "me" ? MINE : THEIRS;
      let template = Math.floor(random() * templates.length);
      if (template === lastTemplate[side]) template = (template + 1) % templates.length;
      lastTemplate[side] = template;
      line = templates[template]?.(slots) ?? "";
    }
    said.add(line);
    lines.push(line);
    words += wordCount(line);
  }
  const facts = FACTS.map((fact): PlantedFact => {
    const parity = fact.side === "me" ? 0 : 1;
    const last = lines.length - 1;
    let at = Math.round((lines.length * (2 * fact.third + 1)) / 6);
    if (at % 2 !== parity) at += 1;
    at = Math.min(at, last % 2 === parity ? last : last - 1);
    words += wordCount(fact.text) - wordCount(lines[at] ?? "");
    lines[at] = fact.text;
    return { ...fact, lineIndex: at };
  });
  return {
    minutes,
    lines,
    me: lines.filter((_, index) => index % 2 === 0),
    them: lines.filter((_, index) => index % 2 === 1),
    words,
    facts,
  };
}
