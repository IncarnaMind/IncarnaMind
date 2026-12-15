/**
 * Reading a Folder's Documents by parts while they change (#3970), as seeded runs through the core
 * interface every transport uses: 2 to 12 Documents from a few lines to several parts, their parts
 * counted, random changes between calls, another reader and retries of part 1, the app starting
 * again, and an AI that does exactly what each result's words say. What each result says of each
 * Document, whole, how many Passages `next` leads to, which parts of which plan hold the rest, is
 * true when it is said; each Document there throughout and not edited comes once, word for word;
 * on a Library unchanged since the count only a Passage longer than a part cuts a planned segment;
 * a part comes in its plan's `cited`; a later part is refused only once its plan can be gone;
 * every result stays within the bound, every handle quotes the words it stands before, and the
 * read ends.
 */
import { describe, expect, it } from "vitest";
import {
  type AgentPartResult,
  type AgentReadResult,
  AgentRefusedError,
} from "../../src/core/agents/access";
import {
  createPassageCiteRegistry,
  MAX_ENTRIES_PER_PAIRING,
} from "../../src/core/agents/passageCites";
import {
  DEFAULT_RESULT_BOUND,
  partBoundFor,
  type ResultBound,
  resultSize,
} from "../../src/core/agents/resultBound";
import type { CitationSource } from "../../src/core/documents/index";
import { buildPassages } from "../../src/core/documents/passages";
import type { WindowedPassage } from "../../src/core/documents/search";
import { type MessageKey, translate } from "../../src/shared/i18n";
import { accessAnswering } from "../helpers/fakeAgentAccess";
import { random } from "../helpers/random";

/** How many runs, and the first one's seed: PARTS_RUNS=5000 PARTS_SEED=100000 runs 5,000 others. */
const PARTS_RUNS = Number(process.env.PARTS_RUNS ?? 300);
const PARTS_BATCH = 40;
const PARTS_SEED = Number(process.env.PARTS_SEED ?? 3970);
/** The most changes in one run: a Document growing faster than it is read is never read whole. */
const MAX_CHANGES = 12;
/** The plans one connection keeps besides those list_minds gave last. */
const PLANS_KEPT = 16;
/** More plans than one connection keeps, so the one being read is pushed out. */
const PUSHING_PLANS = PLANS_KEPT + 1;

/**
 * Plain lines; dialogue whose sentences end in a quote mark or a bracket; lines longer than a part;
 * minutes, each motion followed by the same short sentences as every other.
 */
type Style = "plain" | "quoted" | "long" | "repeated";

/** The words a Library's lines are in: English, Chinese, or the two line by line. */
type Script = "english" | "chinese" | "mixed";

/**
 * The bound parts are read in, the words, how many times longer than at the default bound a
 * Document's lines run, and the most Documents a Folder starts with.
 */
interface Setting {
  bound: ResultBound;
  script: Script;
  scale: number;
  most: number;
}

const DEFAULT_SETTING: Setting = {
  bound: DEFAULT_RESULT_BOUND,
  script: "english",
  scale: 1,
  most: 12,
};

/** How many runs in each script at the bound of the Claude Code a Note's conversation starts. */
const STARTED_RUNS = Number(process.env.STARTED_PARTS_RUNS ?? 40);
const STARTED_BATCH = 10;

interface Held {
  id: string;
  name: string;
  kind: "markdown" | "transcript";
  style: Style;
  version: number;
  lines: string[];
  /** The most lines one Passage of a Transcript holds. */
  per: number;
  inFolder: boolean;
  /** Changed other than at its end, renamed, left the Folder, or filed after the count. */
  excluded: boolean;
  renamed: boolean;
}

/**
 * A Library of Documents stored as the Library stores them, every version under new ids: a Markdown
 * one in the Passages the Library builds, each repeating up to 200 of its 500 tokens of the one
 * before, inside a line split into words too; a Transcript in lines said once each.
 */
function library(seed: number, setting: Setting) {
  const rand = random(seed);
  const between = (low: number, high: number) => low + Math.floor(rand.next() * (high - low + 1));
  const held = new Map<string, Held>();
  let made = 0;
  const english = (tag: string, at: number, style: Style) =>
    style === "long"
      ? `${tag} line ${at}: ${`the harbour office counted ${at * 7} sailings at berth ${at % 9} and the duty manager noted each one `.repeat(60)}end.`
      : style === "quoted"
        ? `${tag} Q-${String(at).padStart(4, "0")} "Ok." "No." "Yes." (Sure.)(Fine.)"Right.""Go." "Stop."`
        : style === "repeated"
          ? `${tag} motion ${at} on berth ${at % 9} was put to the vote. Carried. Yes. No change.`
          : `${tag} line ${at}: the harbour office counted ${at * 7 + 3} sailings at berth ${at % 9}.`;
  const chinese = (tag: string, at: number, style: Style) =>
    style === "long"
      ? `${tag} 第${at}行：${`港务办公室在${at % 9}号泊位统计了${at * 7}次航行，值班经理逐一记下，`.repeat(60)}完。`
      : style === "quoted"
        ? `${tag} 问-${String(at).padStart(4, "0")} “好。”“不。”“是。”（当然。）（好的。）“对。”“走。” “停。”`
        : style === "repeated"
          ? `${tag} 第${at}项动议在${at % 9}号泊位付诸表决。通过。是。不变。`
          : `${tag} 第${at}行：港务办公室在${at % 9}号泊位统计了${at * 7 + 3}次航行。`;
  const lineOf = (tag: string, at: number, style: Style) =>
    setting.script === "chinese" || (setting.script === "mixed" && at % 2 === 1)
      ? chinese(tag, at, style)
      : english(tag, at, style);
  const add = (excluded: boolean) => {
    made += 1;
    const id = `d${made}`;
    const kind = rand.next() < 0.2 ? "transcript" : "markdown";
    const roll = kind === "markdown" && rand.next() < 0.08 ? null : rand.next();
    const style: Style =
      roll === null ? "long" : roll < 0.3 ? "quoted" : roll < 0.45 ? "repeated" : "plain";
    const size = rand.next();
    const count =
      style === "long"
        ? between(2, 24)
        : setting.scale *
          (size < 0.5 ? between(5, 40) : size < 0.85 ? between(40, 300) : between(300, 1_200));
    const per = style === "long" ? between(8, 10) : between(2, 16);
    const document: Held = {
      id,
      name: `${String.fromCharCode(96 + made)}-report ${made}`,
      kind,
      style,
      version: 1,
      lines: Array.from({ length: count }, (_, at) => lineOf(id, at, style)),
      per,
      inFolder: true,
      excluded,
      renamed: false,
    };
    held.set(id, document);
    return document;
  };
  for (let at = between(2, setting.most); at > 0; at -= 1) add(false);

  /** A version's Passages, under ids of one length, as the store's are. */
  const versions = new Map<string, { version: number; passages: WindowedPassage[] }>();
  const textsOf = (document: Held): string[] => {
    if (document.kind === "markdown")
      return buildPassages([{ page: null, text: document.lines.join("\n") }]).map(
        (passage) => passage.text,
      );
    const texts: string[] = [];
    for (let start = 0; start < document.lines.length; start += document.per)
      texts.push(document.lines.slice(start, start + document.per).join("\n"));
    return texts;
  };
  const passagesOf = (document: Held): WindowedPassage[] => {
    const kept = versions.get(document.id);
    if (kept?.version === document.version) return kept.passages;
    const key = `${document.id}.${String(document.version).padStart(4, "0")}`;
    const passages = textsOf(document).map(
      (text, position): WindowedPassage => ({
        passageId: `${key}.${String(position).padStart(5, "0")}`,
        documentId: document.id,
        documentName: document.name,
        documentKind: document.kind,
        contentHash: `v${document.version}`,
        pageFrom: null,
        pageTo: null,
        position,
        seq: position,
        windowFrom: 0,
        windowTo: 0,
        text,
      }),
    );
    versions.set(document.id, { version: document.version, passages });
    return passages;
  };

  /**
   * One change as a User or a Meeting makes them, half the time to `near`, the Document about to
   * be read on; what it was, to say on a failure.
   */
  const change = (near?: string): string | null => {
    const present = [...held.values()].filter((each) => each.inFolder);
    const close = near === undefined ? undefined : held.get(near);
    const one = close?.inFolder && rand.next() < 0.5 ? close : rand.pick(present);
    if (!one) return null;
    // The Document being read on grows, as a Meeting being recorded does.
    const kind = one === close ? rand.next() * 0.35 : rand.next();
    const tag = one.id;
    if (kind < 0.35 || (kind < 0.45 && one.kind === "transcript")) {
      const more = kind < 0.15 || one.style === "long" ? between(1, 5) : between(100, 900);
      const from = one.lines.length;
      one.lines.push(...Array.from({ length: more }, (_, at) => lineOf(tag, from + at, one.style)));
      one.version += 1;
      return `${tag} grew by ${more}`;
    }
    if (kind < 0.58) {
      const at = between(0, Math.max(0, Math.floor((one.lines.length * 2) / 3)));
      if (rand.next() < 0.5) one.lines[at] = `${one.lines[at] ?? ""} Revised.`;
      else one.lines.splice(at, 0, `${tag} inserted line: a berth was added.`);
      one.version += 1;
      one.excluded = true;
      return `${tag} edited at line ${at}`;
    }
    if (kind < 0.64 && one.lines.length > 2) {
      const keep = between(1, one.lines.length - 1);
      one.lines.length = keep;
      one.version += 1;
      one.excluded = true;
      return `${tag} cut to ${keep} lines`;
    }
    if (kind < 0.7 && one.lines.length > 2) {
      const keep = between(1, Math.floor(one.lines.length / 2));
      const added = between(1, keep);
      one.lines = [
        ...one.lines.slice(0, keep),
        ...Array.from({ length: added }, (_, at) => `${tag} replaced line ${at}: a new berth.`),
      ];
      one.version += 1;
      one.excluded = true;
      return `${tag} replaced by ${keep + added} lines with the same start`;
    }
    if (kind < 0.78) {
      one.name = `${one.name} (renamed)`;
      one.renamed = true;
      const kept = versions.get(one.id);
      if (kept) {
        kept.passages = kept.passages.map((each) => ({ ...each, documentName: one.name }));
      }
      return `${tag} renamed`;
    }
    if (kind < 0.88 && present.length > 1) {
      one.inFolder = false;
      one.excluded = true;
      return `${tag} left`;
    }
    return `${add(true).id} filed`;
  };

  /** A Passage's Document, version and place, from its id. */
  const issued = (passageId: string) => {
    const [documentId = "", version, position] = passageId.split(".");
    const document = held.get(documentId);
    return document ? { document, version: Number(version), position: Number(position) } : null;
  };
  const live = (passageId: string) => {
    const record = issued(passageId);
    if (record?.document.version !== record?.version) return null;
    return (record && passagesOf(record.document)[record.position]) ?? null;
  };
  /** The app, as it starts: no plan, follow or handle from before it. */
  const connect = () => {
    const passageCites = createPassageCiteRegistry();
    const access = accessAnswering(
      { asked: false, reason: "not-ready" },
      {
        folders: () => [{ id: "coast", name: "Coast", parentId: null, keepInside: false }],
        documentsIn: (folderIds) =>
          folderIds.includes("coast")
            ? [...held.values()].filter((each) => each.inFolder).map((each) => each.id)
            : [],
        documentsNamed: (ids) =>
          ids.flatMap((id) => {
            const document = held.get(id);
            return document ? [{ id, name: document.name, kind: document.kind }] : [];
          }),
        passageCites,
        passage: live,
        citationSource: (passageId): CitationSource | null => {
          const record = issued(passageId);
          if (!record) return null;
          const { document } = record;
          return {
            passageId,
            text: "",
            pageFrom: null,
            pageTo: null,
            documentId: document.id,
            documentName: document.name,
            documentKind: document.kind,
            contentHash: `v${record.version}`,
            documentDeleted: false,
            notCited: false,
            citedBy: null,
            yourNoteAt: null,
          };
        },
        passagesBetween: (documentId, from, to) => {
          const document = held.get(documentId);
          return document ? passagesOf(document).slice(from, to + 1) : [];
        },
        partBound: () => setting.bound,
      },
    );
    return { access, passageCites };
  };
  return { rand, held, connect, change, passagesOf };
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A line's English wording with each of `holes` matched by its pattern and captured by name. */
function wording(key: MessageKey, holes: Record<string, string>): RegExp {
  const marked = translate(
    "en",
    key,
    Object.fromEntries(Object.keys(holes).map((name) => [name, `⟪${name}⟫`])),
  );
  const pattern = marked
    .split(/⟪(\w+)⟫/)
    .map((piece, at) => (at % 2 === 1 ? `(?<${piece}>${holes[piece]})` : escaped(piece)))
    .join("");
  return new RegExp(`^${pattern}$`);
}

/** What a result says of a Document: all of it, its end, `count` more by `next`, later parts. */
interface Said {
  kind: "whole" | "end" | "endAfter" | "later" | "nextLater" | "next";
  count?: number;
  total?: number;
  parts?: readonly [from: number, to: number];
  /** The plan whose later parts hold the rest. */
  plan?: string;
}

const PLAN = "[a-z0-9]+";
const SAYINGS = [
  ["whole", wording("agents.read.state.whole", {})],
  ["end", wording("agents.read.state.end", {})],
  ["endAfter", wording("agents.read.state.endAfter", { parts: ".+?" })],
  ["later", wording("agents.read.state.later", { parts: ".+?", plan: PLAN })],
  ["later", wording("agents.read.state.laterBeyond", { parts: ".+?", plan: PLAN })],
  [
    "nextLater",
    wording("agents.read.state.nextLater", { count: "\\d+", parts: ".+?", plan: PLAN }),
  ],
  [
    "nextLater",
    wording("agents.read.state.nextLaterBeyond", { count: "\\d+", parts: ".+?", plan: PLAN }),
  ],
  ["next", wording("agents.read.left.one", { total: "\\d+" })],
  ["next", wording("agents.read.left.other", { count: "\\d+", total: "\\d+" })],
] as const;
const ONE_PART = wording("agents.read.parts.one", { from: "\\d+" });
const PARTS = wording("agents.read.parts.other", { from: "\\d+", to: "\\d+" });

/** A state's words read back, or null when they aren't any of the wordings. */
function saidOf(state: string | undefined): Said | null {
  for (const [kind, pattern] of SAYINGS) {
    const matched = state?.match(pattern);
    if (!matched) continue;
    const found = matched.groups;
    const named = found?.parts;
    const range = named === undefined ? undefined : (named.match(PARTS) ?? named.match(ONE_PART));
    if (named !== undefined && !range) return null;
    const from = Number(range?.groups?.from);
    return {
      kind,
      ...(found?.plan !== undefined && { plan: found.plan }),
      ...(found?.count !== undefined && { count: Number(found.count) }),
      ...(kind === "next" && found?.count === undefined && { count: 1 }),
      ...(found?.total !== undefined && { total: Number(found.total) }),
      ...(range && { parts: [from, Number(range.groups?.to ?? from)] as const }),
    };
  }
  return null;
}

/** Text without its spaces: a Passage read in pieces may be cut between two words or inside one. */
const words = (text: string) => text.replace(/\s+/g, "");
const HANDLE = /\[:(\d+)\.(\d+)([a-z]{2})\] /g;

/** Where a chunk of a Document's text came in reading order: its part, then each read on from it. */
type Place = readonly [part: number, step: number];
const before = (a: Place, b: Place) => a[0] - b[0] || a[1] - b[1];

/**
 * One run: list_minds, then every part with its plan, in order or all in one turn in any order,
 * every `next`, every Document named to read again or since, as each result says, with changes
 * between calls, another reader's and a retried part 1, a later part sent first without its plan,
 * and the app starting again; ended within a stated number of calls. The problems it found, and
 * what it read.
 */
async function run(
  seed: number,
  setting: Setting = DEFAULT_SETTING,
): Promise<{ problems: string[]; said: string }> {
  const { rand, held, connect, change, passagesOf } = library(seed, setting);
  let { access, passageCites } = connect();
  const citedOften = rand.pick([0, 0.5, 1]);
  const often = rand.pick([0, 0.05, 0.15, 0.3]);
  const inOneTurn = rand.next() < 0.5;
  const byIds = rand.next() < 0.25;
  const pushing = rand.next() < 0.15;
  const twice = rand.pick([0, 0.1]);
  const restarting = rand.next() < 0.15;
  const listedOften = rand.pick([0.5, 1]);
  const unplanned = rand.pick([0, 0.15]);
  const another = rand.pick([0, 0.15]);
  const retried = rand.pick([0, 0.15]);
  /** The app's starts and the plans made since the run began: a plan may be gone after either. */
  let restarts = 0;
  let plansMade = 0;
  const problems: string[] = [];
  const changes: string[] = [];
  const chunks = new Map<string, { at: Place; text: string }[]>();
  /** Each Document's text and version as the plan the AI reads was counted. */
  let counted = new Map<string, string>();
  let versions = new Map<string, number>();
  let changesAtCount = 0;
  let calls = 0;
  let parts = 0;
  let extra = 0;
  const cap = () => 12 + extra + 6 * (held.size + parts) * (1 + changes.length);

  const called = async <T extends object>(
    name: string,
    ask: () => Promise<T>,
    near?: string,
  ): Promise<T> => {
    if (changes.length < MAX_CHANGES && rand.next() < often) {
      for (let gap = rand.pick([1, 1, 1, 2, 3]); gap > 0; gap -= 1) {
        const what = change(near);
        if (what) changes.push(what);
      }
    }
    calls += 1;
    if (calls > cap()) throw new Error(`no end after ${calls - 1} calls`);
    const result = await ask();
    const bound = name.startsWith("read_passages") ? setting.bound : DEFAULT_RESULT_BOUND;
    const size = resultSize(result, bound);
    if (size.bytes > bound.bytes || size.tokens > bound.tokens) {
      problems.push(`${name} over the bound: ${size.bytes} bytes, ${size.tokens} tokens`);
    }
    const characters = JSON.stringify(result).length;
    if (bound.declaredChars !== undefined && characters > bound.declaredChars) {
      problems.push(`${name} over the characters it declares: ${characters}`);
    }
    return result;
  };
  const cited = () => rand.next() < citedOften;

  /** Each handle a result gives, as it comes, against the words after it. */
  const given: {
    passageNumber: number;
    index: number;
    check: string;
    passageId: string;
    quote: string;
  }[] = [];
  const quoting = (name: string, passages: AgentReadResult["passages"]) => {
    for (const passage of passages) {
      for (const found of passage.text.matchAll(HANDLE)) {
        const passageNumber = Number(found[1]);
        const index = Number(found[2]);
        const check = found[3] ?? "";
        const resolved = passageCites.resolveShort("pairing", passageNumber, index, check);
        const quoted = resolved.status === "ok" ? resolved : null;
        const after = passage.text.slice((found.index ?? 0) + found[0].length);
        if (quoted?.passageId !== passage.passageId || !after.startsWith(quoted.quote)) {
          problems.push(`${name}: ${found[0].trim()} doesn't quote what follows it`);
        } else {
          given.push({
            passageNumber,
            index,
            check,
            passageId: quoted.passageId,
            quote: quoted.quote,
          });
        }
      }
    }
  };

  /**
   * A part's Document as its Passages: those given, or its one text with handles cut where the
   * handles start to name another Passage, what comes before the first handle with the first. Lines
   * longer than a Passage end in pieces no handle names: then its last Passage is not known.
   */
  const piecesOf = (document: AgentPartResult["documents"][number]) => {
    if (document.passages) return document.passages;
    const unknown = held.get(document.documentId)?.style === "long";
    const text = document.text ?? "";
    const pieces: AgentReadResult["passages"] = [];
    let start = 0;
    let passageId: string | null = null;
    for (const found of text.matchAll(HANDLE)) {
      const resolved = passageCites.resolveShort(
        "pairing",
        Number(found[1]),
        Number(found[2]),
        found[3] ?? "",
      );
      const at = resolved.status === "ok" ? resolved.passageId : undefined;
      if (at === undefined || at === passageId) continue;
      if (passageId !== null) {
        pieces.push({ passageId, location: null, text: text.slice(start, found.index) });
        start = found.index ?? start;
      }
      passageId = at;
    }
    if (passageId !== null) pieces.push({ passageId, location: null, text: text.slice(start) });
    else if (text !== "") pieces.push({ passageId: "", location: null, text });
    if (unknown) pieces.push({ passageId: "", location: null, text: "" });
    return pieces;
  };

  /** A Passage's place in its Document, from its id or a `next` that names it. */
  const positionOf = (passageId: string) => Number(passageId.split("~")[0]?.split(".")[2]);
  const onward = (said: Said | null) => said?.kind === "next" || said?.kind === "nextLater";

  /**
   * What a result says of a Document, read back and held against the Document as it is now: all
   * of it given, its end reached, as many Passages left as it counts, more past what a segment
   * gives. Null when it says nothing a wording says. Which parts it names is held against the
   * plan's parts once they are all read; how many Passages `next` leads to, against the follow.
   */
  const heard = (
    name: string,
    documentId: string,
    state: string | undefined,
    next: string | null | undefined,
    passages: AgentReadResult["passages"],
  ): Said | null => {
    const said = saidOf(state);
    const tell = (what: string) =>
      problems.push(`${name} says “${state ?? "nothing"}” of ${documentId}: ${what}`);
    if (!said) {
      tell("no wording of a state");
      return null;
    }
    if (onward(said) !== Boolean(next)) tell(next ? "and gives a next" : "and gives no next");
    const document = held.get(documentId);
    if (!document) return said;
    const now = passagesOf(document);
    const last = passages.at(-1)?.passageId;
    const current = (id: string) => Number(id.split("~")[0]?.split(".")[1]) === document.version;
    if (said.kind === "whole") {
      const got = words(passages.map((each) => each.text.replace(HANDLE, "")).join(""));
      if (got !== words(document.lines.join("\n"))) tell("not all of it is given");
    } else if (said.kind === "end" || said.kind === "endAfter") {
      if (last !== undefined && current(last) && positionOf(last) !== now.length - 1) {
        tell(`its last Passage given is ${positionOf(last)} of ${now.length}`);
      }
    } else if (said.kind === "later") {
      if (last !== undefined && current(last) && positionOf(last) >= now.length - 1) {
        tell("nothing is past what it gives");
      }
    } else if (said.kind === "next" && next && current(next)) {
      const left = now.length - positionOf(next);
      if (said.count !== left || said.total !== now.length) {
        tell(`${left} of its ${now.length} Passages are left from next`);
      }
    }
    return said;
  };

  const take = (documentId: string, at: Place, passages: AgentReadResult["passages"]) => {
    const into = chunks.get(documentId) ?? [];
    into.push({ at, text: passages.map((each) => each.text.replace(HANDLE, "")).join("") });
    chunks.set(documentId, into);
  };

  const readWhole = async (documentId: string): Promise<void> => {
    chunks.set(documentId, []);
    let read: AgentReadResult;
    try {
      read = await called(
        "read_passages",
        () => access.readPassages({ documentId, cited: cited() }),
        documentId,
      );
    } catch (error) {
      if (error instanceof AgentRefusedError && error.problem === "not-found") return;
      throw error;
    }
    quoting("read_passages", read.passages);
    take(documentId, [0, 0], read.passages);
    const said = heard("read_passages", documentId, read.state, read.next, read.passages);
    if (read.next && onward(said)) await follow(documentId, read.next, [0, 0], said);
  };

  /**
   * Reads on from `next` while each result says there is more by it, each result placed after
   * `at`; read whole again when the Document changed under it. `said`, what the result that gave
   * `next` said, and each count said on the way, is held against the Passages read on to the end.
   */
  const follow = async (
    documentId: string,
    next: string,
    at: Place,
    said: Said | null,
  ): Promise<void> => {
    let step = at[1];
    const counts: { count: number; from: number; version?: number }[] = [];
    const reads: number[][] = [];
    const version = () => held.get(documentId)?.version;
    const counting = (claim: Said | null) => {
      if (claim?.count !== undefined) {
        counts.push({ count: claim.count, from: reads.length, version: version() });
      }
    };
    counting(said);
    for (let from: string | null = next; from !== null; ) {
      let read: AgentReadResult;
      const ask = (on: string) => () => access.readPassages({ from: on, cited: cited() });
      try {
        read = await called("read_passages from", ask(from), documentId);
        if (rand.next() < twice) {
          const again = await called("read_passages from, again", ask(from), documentId);
          quoting("read_passages from, again", again.passages);
          heard("read_passages from, again", documentId, again.state, again.next, again.passages);
        }
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
        if (error.problem === "changed") return readWhole(documentId);
        if (error.problem === "not-found") return;
        throw error;
      }
      quoting("read_passages from", read.passages);
      step += 1;
      take(documentId, [at[0], step], read.passages);
      reads.push(read.passages.map((each) => positionOf(each.passageId)));
      const now = heard("read_passages from", documentId, read.state, read.next, read.passages);
      if (said?.parts && now?.parts && now.parts.join() !== said.parts.join()) {
        problems.push(
          `a follow of ${documentId} names parts ${now.parts.join(" to ")}, its part ${said.parts.join(" to ")}`,
        );
      }
      if (now?.plan !== undefined && now.plan !== said?.plan) {
        problems.push(`a follow of ${documentId} names plan ${now.plan}, its part ${said?.plan}`);
      }
      counting(now);
      from = onward(now) ? read.next : null;
    }
    // Each count said on the way is how many Passages the reads after it gave, while none changed.
    for (const { count, from, version: then } of counts) {
      if (then !== version()) continue;
      const given = new Set(reads.slice(from).flat()).size;
      if (given !== count) {
        problems.push(
          `next of ${documentId} was said to lead to ${count} Passages, and gave ${given}`,
        );
      }
    }
  };

  /** The app starts again: its plans, follows and handles are gone, so the AI's handles are too. */
  const restart = () => {
    ({ access, passageCites } = connect());
    given.length = 0;
    restarts += 1;
  };

  /** Many reads by part of single Documents, so the plan being read is pushed out. */
  const pushOut = async () => {
    const ids = [...held.values()].filter((each) => each.inFolder).map((each) => each.id);
    extra += PUSHING_PLANS;
    plansMade += PUSHING_PLANS;
    for (let at = 0; at < PUSHING_PLANS; at += 1) {
      const one = rand.pick(ids);
      if (!one) return;
      const others = ids.filter((id) => id !== one && rand.next() < 0.3);
      try {
        await called("read_passages part, pushing", () =>
          access.readParts({ documentIds: [one, ...others], part: 1 }),
        );
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
      }
    }
  };

  /**
   * Parts 1 to N of a Folder or of Documents named, part 1 with the plan `list_minds` gave or
   * without one, every later part with the plan part 1 gave, in order or all asked in one turn,
   * from part 1 again when a result says so; "relist" when one says to count the parts again
   * with list_minds.
   */
  const readParts = async (
    asked: { folderId: string } | { documentIds: string[] },
    after: Set<string>,
    listed?: { plan: string; restarts: number },
  ): Promise<"relist" | null> => {
    const ids = () => ("documentIds" in asked ? asked.documentIds : [...held.keys()]);
    // A Document named that left the Folder is refused as not found: the AI lists again.
    const gone = "documentIds" in asked ? "relist" : null;
    const again = () => {
      for (const id of ids()) chunks.set(id, []);
    };
    const refusedWords = (part: number) => translate("en", "agents.read.planGone", { part });
    let pushed = !pushing;
    let fromList = listed;
    fromPartOne: for (;;) {
      again();
      const results = new Map<number, AgentPartResult>();
      const saids = new Map<string, Said | null>();
      const saidIn = (part: number, documentId: string) =>
        saids.get(`${part} ${documentId}`) ?? null;
      let plan = fromList?.plan;
      let planCited = fromList !== undefined;
      /**
       * When the plan was given: a refusal of it is wrong before the app starts again or, for a
       * plan not list_minds', before enough plans are made since to push it out.
       */
      let since = {
        restarts: fromList?.restarts ?? restarts,
        made: plansMade,
        listed: fromList !== undefined,
      };
      const ask = async (part: number): Promise<"again" | "gone" | "each" | AgentPartResult> => {
        const citing = cited();
        const asking = () =>
          access.readParts({ ...asked, part, cited: citing, ...(plan !== undefined && { plan }) });
        try {
          if (part > 1 && rand.next() < unplanned) {
            extra += 1;
            const without = await called("read_passages part without its plan", () =>
              access.readParts({ ...asked, part, cited: citing }),
            ).then(
              () => null,
              (error: unknown) => error,
            );
            if (!(without instanceof AgentRefusedError) || without.message !== refusedWords(part)) {
              problems.push(`part ${part} without its plan: ${String(without ?? "served")}`);
            }
          }
          if (part === 1 && rand.next() < retried) {
            // A retried call: the first answer never reaches the AI.
            extra += 1;
            if (plan === undefined) plansMade += 1;
            await called("read_passages part 1, lost", asking).catch(() => undefined);
          }
          const read = await called("read_passages part", asking);
          // A part of a plan says so when the call's cited is not the plan's, and only then.
          const served = plan !== undefined ? planCited : null;
          if ((read.handles !== undefined) !== (served !== null && citing !== served)) {
            problems.push(
              `part ${part} of a plan ${served ? "with" : "without"} cited, asked with ${citing}, ${read.handles ? "says" : "doesn't say"} so`,
            );
          }
          if (part === 1) {
            if (plan !== undefined && read.plan !== plan) {
              problems.push(`part 1 asked with plan ${plan} came from plan ${read.plan}`);
            }
            planCited = plan !== undefined || citing;
            since = { restarts, made: plansMade, listed: plan !== undefined };
            plan = read.plan;
          } else if (read.plan !== plan) {
            problems.push(`part ${part} asked with plan ${plan} came from plan ${read.plan}`);
          }
          return read;
        } catch (error) {
          if (!(error instanceof AgentRefusedError)) throw error;
          if (error.problem === "not-found" || error.problem === "outside-scope") return "gone";
          if (error.message === translate("en", "agents.read.partsTooMuch")) return "each";
          if (error.message !== refusedWords(part)) throw error;
          if (
            restarts === since.restarts &&
            (since.listed || plansMade - since.made < PLANS_KEPT)
          ) {
            problems.push(`part ${part} refused with its plan ${plan} still kept`);
          }
          fromList = undefined;
          return "again";
        }
      };
      /** Another reader of the same Documents, or the same AI's subagent, counts its own parts. */
      const meanwhile = async (often: number) => {
        if (rand.next() >= often) return;
        extra += 2;
        plansMade += 1;
        const other = await called("read_passages part 1, another reader", () =>
          access.readParts({ ...asked, part: 1, cited: cited() }),
        ).catch(() => null);
        if (other && other.parts > 1) {
          await called("read_passages part 2, another reader", () =>
            access.readParts({ part: 2, plan: other.plan }),
          ).catch(() => undefined);
        }
      };
      const first = await ask(1);
      if (first === "gone") return gone;
      if (first === "again") continue;
      // Too much to read by parts: one Document at a time, as the refusal says.
      if (first === "each") {
        for (const id of ids()) if (held.get(id)?.inFolder) await readWhole(id);
        return null;
      }
      if ("documentIds" in asked) changesAtCount = changes.length;
      results.set(1, first);
      const of = first.parts;
      if ("folderId" in asked) parts = Math.max(parts, of);
      const rest = Array.from({ length: of - 1 }, (_, at) => at + 2);
      if (inOneTurn) rest.sort(() => rand.next() - 0.5);
      const settle = async (part: number, read: AgentPartResult): Promise<boolean> => {
        if (read.documents.some((each) => (each.text !== undefined) !== planCited)) {
          problems.push(
            `part ${part} of a plan ${planCited ? "with" : "without"} cited mixes up its shape`,
          );
        }
        const given = new Map(read.documents.map((each) => [each.documentId, piecesOf(each)]));
        const passages = [...given.values()].flat();
        quoting("read_passages part", passages);
        const handles = passages.some((each) => each.text.match(HANDLE));
        // Lines longer than a Passage come in pieces no handle stands before.
        const quotable = read.documents.some(
          (each) =>
            (given.get(each.documentId) ?? []).length > 0 &&
            held.get(each.documentId)?.style !== "long",
        );
        if (planCited ? quotable && !handles : handles) {
          problems.push(
            `part ${part} of a plan counted ${planCited ? "with" : "without"} cited gives ${handles ? "handles" : "none"}`,
          );
        }
        guard(part, read, asked, planCited);
        for (const document of read.documents) {
          const pieces = given.get(document.documentId) ?? [];
          take(document.documentId, [part, 0], pieces);
          const said = heard(
            `part ${part}`,
            document.documentId,
            document.state,
            document.next,
            pieces,
          );
          saids.set(`${part} ${document.documentId}`, said);
          if (
            said?.parts &&
            said.parts[0] !== (said.kind === "endAfter" ? said.parts[0] : part + 1)
          ) {
            problems.push(
              `part ${part} names parts ${said.parts.join(" to ")} for ${document.documentId}`,
            );
          }
          if (said?.plan !== undefined && said.plan !== read.plan) {
            problems.push(`part ${part} of plan ${read.plan} names plan ${said.plan}`);
          }
        }
        for (const id of read.rereadIds ?? []) {
          chunks.set(id, []);
          after.add(id);
        }
        for (const id of read.sinceIds ?? []) after.add(id);
        return true;
      };
      const followAll = async (part: number, read: AgentPartResult) => {
        for (const document of read.documents) {
          const said = saidIn(part, document.documentId);
          if (document.next && onward(said)) {
            await follow(document.documentId, document.next, [part, 0], said);
          }
        }
      };
      /**
       * Which parts a Document's words name, held against the parts that gave it, for a Document
       * neither edited nor gone since the count, whose parts all hold it.
       */
      const named = () => {
        const holding = new Map<string, number[]>();
        for (const [part, read] of [...results].sort(([a], [b]) => a - b)) {
          for (const { documentId } of read.documents) {
            holding.set(documentId, [...(holding.get(documentId) ?? []), part]);
          }
        }
        for (const [documentId, inParts] of holding) {
          if (held.get(documentId)?.excluded) continue;
          const first = inParts[0] ?? 0;
          const last = inParts.at(-1) ?? 0;
          for (const part of inParts) {
            const said = saidIn(part, documentId);
            const truth: Said["parts"] =
              said?.kind === "endAfter" ? [first, part - 1] : [part + 1, last];
            const wrong =
              said?.parts !== undefined
                ? said.parts.join() !== truth.join()
                : said?.kind === "whole"
                  ? first !== last
                  : said?.kind === "next" && part !== last;
            if (wrong) {
              problems.push(
                `part ${part} says “${said?.kind} ${said?.parts?.join(" to ") ?? ""}” of ${documentId}, in parts ${inParts.join(",")}`,
              );
            }
          }
        }
      };
      if (!(await settle(1, first))) continue;
      if (!inOneTurn) await followAll(1, first);
      for (const part of rest) {
        if (!pushed && rand.next() < 0.3) {
          pushed = true;
          await pushOut();
        }
        // Once the app starts again, another reader often counts the same Documents first.
        const starting = restarting && restarts === 0 && rand.next() < 0.3;
        if (starting) restart();
        await meanwhile(starting ? 0.5 : another);
        const read = await ask(part);
        if (read === "gone") return gone;
        if (read === "again" || read === "each") continue fromPartOne;
        results.set(part, read);
        if (!(await settle(part, read))) continue fromPartOne;
        if (!inOneTurn) await followAll(part, read);
        if (read.since && !read.sinceIds) return "relist";
      }
      named();
      if (inOneTurn) {
        if (!pushed) {
          pushed = true;
          await pushOut();
        }
        for (const [part, read] of [...results].sort(([a], [b]) => a - b)) {
          await followAll(part, read);
        }
      }
      if (first.since && !first.sinceIds) return "relist";
      return null;
    }
  };

  /**
   * What a plan counted fits its part: on a Library unchanged since the count, only a Passage
   * longer than a part cuts a planned segment; after a change, an edit, a rename or a line beside
   * it may, never text written since.
   */
  const guard = (
    part: number,
    read: AgentPartResult,
    asked: { folderId: string } | { documentIds: string[] },
    withHandles: boolean,
  ) => {
    const beside = read.since ?? read.reread ?? read.unread ?? read.notRead;
    const touched = read.documents.some((each) => {
      const one = held.get(each.documentId);
      return one?.excluded || one?.renamed;
    });
    for (const document of read.documents) {
      const one = held.get(document.documentId);
      if (!document.next || one?.style === "long") continue;
      if (changes.length === changesAtCount) {
        problems.push(
          `part ${part} cut ${document.documentId} (${one?.style}, cited ${withHandles}) on a Library unchanged since the count`,
        );
      } else if (
        "folderId" in asked &&
        !beside &&
        !touched &&
        one?.version === versions.get(document.documentId)
      ) {
        problems.push(`part ${part} cut ${document.documentId}, which had nothing written since`);
      }
    }
  };

  /** list_minds, every part it counts, then what the parts named to read: false to list again. */
  const readFolder = async (): Promise<boolean> => {
    chunks.clear();
    const listed = await called("list_minds", () => access.listMinds({}));
    counted = new Map(
      [...held.values()].map((each) => [each.id, words(each.lines.join("\n"))] as const),
    );
    versions = new Map([...held.values()].map((each) => [each.id, each.version] as const));
    changesAtCount = changes.length;
    const row = listed.folders.find((each) => each.id === "coast");
    parts = Math.max(parts, row?.parts ?? 0);
    if ((row?.parts ?? 0) > 1 && !row?.plan) problems.push("list_minds counts parts with no plan");
    const after = new Set<string>();
    const inFolder = [...held.values()].filter((each) => each.inFolder).map((each) => each.id);
    const whole = byIds ? { documentIds: inFolder } : { folderId: "coast" };
    const fromList =
      !byIds && row?.plan !== undefined && rand.next() < listedOften
        ? { plan: row.plan, restarts }
        : undefined;
    if ((await readParts(whole, after, fromList)) === "relist") return false;
    while (after.size > 0) {
      const documentIds = [...after];
      after.clear();
      for (const id of documentIds) chunks.set(id, []);
      changesAtCount = changes.length;
      if ((await readParts({ documentIds }, after)) === "relist") return false;
    }
    return true;
  };

  try {
    while (!(await readFolder())) {}
    // The AI cites once it has read: every handle still quotes its words then, unless what came
    // past the plan (grown ends, Documents read again) took the read past the handles one
    // connection keeps, when citing one says to read it again.
    const lost = given.filter((each) => {
      const now = passageCites.resolveShort("pairing", each.passageNumber, each.index, each.check);
      return now.status !== "ok" || now.passageId !== each.passageId || now.quote !== each.quote;
    });
    const passagesGiven = new Set(given.map((each) => each.passageId)).size;
    if (lost.length > 0 && passagesGiven <= MAX_ENTRIES_PER_PAIRING) {
      problems.push(`${lost.length} of ${given.length} handles no longer quote their words`);
    }
    for (const document of held.values()) {
      if (document.excluded) continue;
      const got = words(
        [...(chunks.get(document.id) ?? [])]
          .sort((a, b) => before(a.at, b.at))
          .map((each) => each.text)
          .join(""),
      );
      const whole = words(document.lines.join("\n"));
      const counting = counted.get(document.id) ?? "";
      if (!whole.startsWith(got) || !got.startsWith(counting)) {
        const first = [...got].findIndex((each, at) => whole[at] !== each);
        problems.push(
          `${document.id} (${document.kind}, ${document.style}, ${document.lines.length} lines) not read once: ${got.length} of ${whole.length} characters, differing at ${first}: “${got.slice(Math.max(0, first - 40), first + 60)}”`,
        );
      }
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  const made = changes.join(", ") || "none";
  const how = `${inOneTurn ? "one turn" : "in order"}${byIds ? ", by ids" : ""}${pushing ? ", pushed out" : ""}${restarts > 0 ? ", started again" : ""}`;
  const said = `${held.size} Documents, ${parts} parts, ${how}, changes: ${made}`;
  return { problems, said };
}

describe("reading a Folder's Documents by parts while they change (#3970)", () => {
  const seedBatches = (total: number, batchSize: number) =>
    Array.from({ length: Math.ceil(total / batchSize) }, (_, at) => {
      const first = PARTS_SEED + at * batchSize;
      return { first, count: Math.min(batchSize, PARTS_SEED + total - first) };
    });

  // protects=whatever Documents a Folder holds and however they grow, are edited, shrink, are replaced, renamed, leave or arrive between calls, an AI that reads every part in any order, follows every next and reads again what a result names gets each Document there throughout and not edited exactly once, a planned segment is cut on an unchanged Library only by a Passage longer than a part, every result within the bound, every handle quoting the words after it, and the read ends; fails_when=a part or a follow repeats or drops a Passage without a word, the plan's weighing and the read's disagree, a result passes the bound, a handle quotes other words, or reading never ends
  const batches = seedBatches(PARTS_RUNS, PARTS_BATCH);
  it.each(batches)(
    "reads each Document once in $count seeded runs from $first",
    async ({ first, count }) => {
      const failures: string[] = [];
      for (let seed = first; seed < first + count; seed += 1) {
        const { problems, said } = await run(seed);
        if (problems.length > 0) failures.push(`seed ${seed} (${said}): ${problems.join("; ")}`);
      }
      expect(failures).toEqual([]);
    },
  );

  // protects=at the bound of the Claude Code a Note's conversation starts, a part as large as the Tool declares, the same reading of English, Chinese and mixed Documents gives each Document there throughout and not edited exactly once, and every part within its bytes, its tokens counted at their most and the characters read_passages declares, as its JSON is sent; fails_when=a larger part drops or repeats a sentence, or a part passes either bound or the declared characters in any script, so Claude Code saves it to a file
  const startedBatches = (["english", "chinese", "mixed"] as const).flatMap((script) =>
    seedBatches(STARTED_RUNS, STARTED_BATCH).map((batch) => ({ script, ...batch })),
  );
  it.each(startedBatches)(
    "reads each Document once in parts as large as the started Claude Code takes, in $script ($count runs from $first)",
    async ({ script, first, count }) => {
      const setting: Setting = {
        bound: partBoundFor("claude-code", true),
        script,
        scale: 6,
        most: 6,
      };
      const failures: string[] = [];
      for (let seed = first; seed < first + count; seed += 1) {
        const { problems, said } = await run(seed, setting);
        if (problems.length > 0) failures.push(`seed ${seed} (${said}): ${problems.join("; ")}`);
      }
      expect(failures).toEqual([]);
    },
  );
});
