/**
 * Reading a Folder's Documents by parts while they change (#3970), as seeded runs through the core
 * interface every transport uses: 2 to 12 Documents from a few lines to several parts, their parts
 * counted, random changes between calls, and an AI that does exactly what each result says. Each
 * Document there throughout and not edited comes once, word for word; only the plan itself, an
 * edit or a line beside it cuts a Document with nothing written since; every result stays within
 * the bound, every handle quotes the words it stands before, and the read ends.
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
import { DEFAULT_RESULT_BOUND, resultSize } from "../../src/core/agents/resultBound";
import type { CitationSource } from "../../src/core/documents/index";
import type { WindowedPassage } from "../../src/core/documents/search";
import { accessAnswering } from "../helpers/fakeAgentAccess";
import { random } from "../helpers/random";

/** How many runs, and the first one's seed: PARTS_RUNS=5000 PARTS_SEED=1 runs 5,000 fresh ones. */
const PARTS_RUNS = Number(process.env.PARTS_RUNS ?? 300);
const PARTS_SEED = Number(process.env.PARTS_SEED ?? 3970);
/** The most changes in one run: a Document growing faster than it is read is never read whole. */
const MAX_CHANGES = 12;

interface Held {
  id: string;
  name: string;
  kind: "markdown" | "transcript";
  version: number;
  lines: string[];
  /** The most lines one Passage holds. */
  per: number;
  /** Its Passages run longer than a part. */
  long: boolean;
  inFolder: boolean;
  /** Changed other than at its end, left the Folder, or filed after the count. */
  excluded: boolean;
}

/** A Library of Documents stored as Passages of whole lines, every version under new ids. */
function library(seed: number) {
  const rand = random(seed);
  const between = (low: number, high: number) => low + Math.floor(rand.next() * (high - low + 1));
  const held = new Map<string, Held>();
  let made = 0;
  const lineOf = (tag: string, at: number, long: boolean) =>
    long
      ? `${tag} line ${at}: ${`the harbour office counted ${at * 7} sailings at berth ${at % 9} and the duty manager noted each one `.repeat(60)}end.`
      : `${tag} line ${at}: the harbour office counted ${at * 7 + 3} sailings at berth ${at % 9}.`;
  const add = (excluded: boolean) => {
    made += 1;
    const id = `d${made}`;
    const kind = rand.next() < 0.2 ? "transcript" : "markdown";
    const long = kind === "markdown" && rand.next() < 0.08;
    const size = rand.next();
    const count = long
      ? between(2, 12)
      : size < 0.5
        ? between(5, 40)
        : size < 0.85
          ? between(40, 300)
          : between(300, 1_200);
    const document: Held = {
      id,
      name: `${String.fromCharCode(96 + made)}-report ${made}`,
      kind,
      version: 1,
      lines: Array.from({ length: count }, (_, at) => lineOf(id, at, long)),
      per: long ? between(6, 9) : between(2, 12),
      long,
      inFolder: true,
      excluded,
    };
    held.set(id, document);
    return document;
  };
  for (let at = between(2, 12); at > 0; at -= 1) add(false);

  /** A version's Passages of whole lines, a Markdown one repeating the last of the one before. */
  const versions = new Map<string, { version: number; passages: WindowedPassage[] }>();
  const passagesOf = (document: Held): WindowedPassage[] => {
    const kept = versions.get(document.id);
    if (kept?.version === document.version) return kept.passages;
    const key = `${document.id}.${document.version}`;
    const step = document.kind === "markdown" ? document.per - 1 : document.per;
    const passages: WindowedPassage[] = [];
    for (let start = 0, position = 0; start < document.lines.length; position += 1) {
      const text = document.lines.slice(start, start + document.per).join("\n");
      const passageId = `${key}.${position}`;
      passages.push({
        passageId,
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
      });
      if (start + document.per >= document.lines.length) break;
      start += step;
    }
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
    // The Document being read on grows, as a Meeting being recorded does.
    const kind = one === close ? rand.next() * 0.35 : rand.next();
    if (!one) return null;
    const tag = one.id;
    if (kind < 0.35 || (kind < 0.55 && one.kind === "transcript")) {
      const more = kind < 0.15 || one.long ? between(1, 5) : between(100, 900);
      const from = one.lines.length;
      one.lines.push(...Array.from({ length: more }, (_, at) => lineOf(tag, from + at, one.long)));
      one.version += 1;
      return `${tag} grew by ${more}`;
    }
    if (kind < 0.7) {
      const at = between(0, Math.max(0, Math.floor((one.lines.length * 2) / 3)));
      if (rand.next() < 0.5) one.lines[at] = `${one.lines[at] ?? ""} Revised.`;
      else one.lines.splice(at, 0, `${tag} inserted line: a berth was added.`);
      one.version += 1;
      one.excluded = true;
      return `${tag} edited at line ${at}`;
    }
    if (kind < 0.85 && present.length > 1) {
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
    },
  );
  return { rand, held, access, passageCites, change };
}

/** Text without its spaces: a Passage read in pieces may be cut between two words or inside one. */
const words = (text: string) => text.replace(/\s+/g, "");
const HANDLE = /\[cite:([a-z0-9]+)\.(\d+)\] /g;

/**
 * One run: list_minds, then every part, every `next`, every Document named to read again or
 * since, as each result says, with a change before a call now and then; ended within 12 + 4 ×
 * (Documents + parts) × (1 + changes) calls. The problems it found, and what it read.
 */
async function run(seed: number): Promise<{ problems: string[]; said: string }> {
  const { rand, held, access, passageCites, change } = library(seed);
  const cited = rand.next() < 0.5;
  const often = rand.pick([0, 0.05, 0.15, 0.3]);
  const problems: string[] = [];
  const changes: string[] = [];
  const collected = new Map<string, string[]>();
  /** Each Document's text and version as the plan the AI reads was counted. */
  let counted = new Map<string, string>();
  let versions = new Map<string, number>();
  let calls = 0;
  let parts = 0;
  const cap = () => 12 + 4 * (held.size + parts) * (1 + changes.length);

  const called = async <T extends object>(
    name: string,
    ask: () => Promise<T>,
    near?: string,
  ): Promise<T> => {
    if (changes.length < MAX_CHANGES && rand.next() < often) {
      const what = change(near);
      if (what) changes.push(what);
    }
    calls += 1;
    if (calls > cap()) throw new Error(`no end after ${calls - 1} calls`);
    const result = await ask();
    const size = resultSize(result);
    if (size.bytes > DEFAULT_RESULT_BOUND.bytes || size.tokens > DEFAULT_RESULT_BOUND.tokens) {
      problems.push(`${name} over the bound: ${size.bytes} bytes, ${size.tokens} tokens`);
    }
    return result;
  };

  /** Each handle a result gives, as it comes, against the words after it. */
  const given: { handle: string; index: number; passageId: string; quote: string }[] = [];
  const quoting = (name: string, passages: AgentReadResult["passages"]) => {
    for (const passage of passages) {
      for (const found of passage.text.matchAll(HANDLE)) {
        const handle = found[1] ?? "";
        const index = Number(found[2]);
        const quoted = passageCites.lookup("pairing", handle, index);
        const after = passage.text.slice((found.index ?? 0) + found[0].length);
        if (quoted?.passageId !== passage.passageId || !after.startsWith(quoted.quote)) {
          problems.push(`${name}: ${found[0].trim()} doesn't quote what follows it`);
        } else {
          given.push({ handle, index, passageId: quoted.passageId, quote: quoted.quote });
        }
      }
    }
  };

  const take = (documentId: string, passages: AgentReadResult["passages"]) => {
    const into = collected.get(documentId) ?? [];
    for (const passage of passages) into.push(passage.text.replace(HANDLE, ""));
    collected.set(documentId, into);
  };

  const readWhole = async (documentId: string): Promise<void> => {
    collected.set(documentId, []);
    let read: AgentReadResult;
    try {
      read = await called(
        "read_passages",
        () => access.readPassages({ documentId, cited }),
        documentId,
      );
    } catch (error) {
      if (error instanceof AgentRefusedError && error.problem === "not-found") return;
      throw error;
    }
    quoting("read_passages", read.passages);
    take(documentId, read.passages);
    if (read.next) await follow(documentId, read.next);
  };

  const follow = async (documentId: string, next: string): Promise<void> => {
    for (let from: string | null = next; from !== null; ) {
      let read: AgentReadResult;
      try {
        const at: string = from;
        read = await called(
          "read_passages from",
          () => access.readPassages({ from: at, cited }),
          documentId,
        );
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
        if (error.problem === "changed") return readWhole(documentId);
        if (error.problem === "not-found") return;
        throw error;
      }
      quoting("read_passages from", read.passages);
      take(documentId, read.passages);
      from = read.next;
    }
  };

  /**
   * Parts 1 to N of a Folder or of Documents named, from part 1 again when a result says so;
   * "relist" when one says to count the parts again with list_minds.
   */
  const readParts = async (
    asked: { folderId: string } | { documentIds: string[] },
    after: Set<string>,
  ): Promise<"relist" | null> => {
    const again = () => {
      for (const id of "documentIds" in asked ? asked.documentIds : held.keys()) {
        collected.set(id, []);
      }
    };
    for (let part = 1, of = 1; part <= of; part += 1) {
      let read: AgentPartResult;
      try {
        const at = part;
        read = await called("read_passages part", () =>
          access.readParts({ ...asked, part: at, cited }),
        );
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) throw error;
        if (error.problem === "not-found" || error.problem === "outside-scope") return null;
        if (!error.message.includes("read from part 1 again")) throw error;
        again();
        part = 0;
        continue;
      }
      if (read.recounted) {
        again();
        part = 0;
        continue;
      }
      of = read.parts;
      if ("folderId" in asked) parts = Math.max(parts, of);
      quoting(
        "read_passages part",
        read.documents.flatMap((each) => each.passages),
      );
      // What the plan counted fits its part: only the plan itself, an edit or a line beside it cuts
      // a Document that has had nothing written since.
      const beside = read.since ?? read.reread ?? read.unread ?? read.notRead;
      const edited = read.documents.some((each) => held.get(each.documentId)?.excluded);
      for (const document of read.documents) {
        const one = held.get(document.documentId);
        if (
          "folderId" in asked &&
          document.next &&
          !beside &&
          !edited &&
          !one?.long &&
          one?.version === versions.get(document.documentId)
        ) {
          problems.push(`part ${part} cut ${document.documentId}, which had nothing written since`);
        }
        take(document.documentId, document.passages);
        if (document.next) await follow(document.documentId, document.next);
      }
      for (const id of read.rereadIds ?? []) {
        collected.set(id, []);
        after.add(id);
      }
      for (const id of read.sinceIds ?? []) after.add(id);
      if (read.since && !read.sinceIds) return "relist";
    }
    return null;
  };

  /** list_minds, every part it counts, then what the parts named to read: false to list again. */
  const readFolder = async (round: number): Promise<boolean> => {
    collected.clear();
    const listed = await called("list_minds", () => access.listMinds({}));
    counted = new Map(
      [...held.values()].map((each) => [each.id, words(each.lines.join("\n"))] as const),
    );
    versions = new Map([...held.values()].map((each) => [each.id, each.version] as const));
    if (round === 0) parts = listed.folders.find((each) => each.id === "coast")?.parts ?? 0;
    const after = new Set<string>();
    if ((await readParts({ folderId: "coast" }, after)) === "relist") return false;
    while (after.size > 0) {
      const documentIds = [...after];
      after.clear();
      for (const id of documentIds) collected.set(id, []);
      if ((await readParts({ documentIds }, after)) === "relist") return false;
    }
    return true;
  };

  try {
    let round = 0;
    while (!(await readFolder(round))) round += 1;
    // The AI cites once it has read: every handle still quotes its words then, unless what came
    // past the plan (grown ends, Documents read again) took the read past the handles one
    // connection keeps, when citing one says to read it again.
    const lost = given.filter((each) => {
      const now = passageCites.lookup("pairing", each.handle, each.index);
      return now?.passageId !== each.passageId || now.quote !== each.quote;
    });
    const passagesGiven = new Set(given.map((each) => each.passageId)).size;
    if (lost.length > 0 && passagesGiven <= MAX_ENTRIES_PER_PAIRING) {
      problems.push(`${lost.length} of ${given.length} handles no longer quote their words`);
    }
    for (const document of held.values()) {
      if (document.excluded) continue;
      const got = words((collected.get(document.id) ?? []).join(""));
      const whole = words(document.lines.join("\n"));
      const before = counted.get(document.id) ?? "";
      if (!whole.startsWith(got) || !got.startsWith(before)) {
        const first = [...got].findIndex((each, at) => whole[at] !== each);
        problems.push(
          `${document.id} (${document.kind}, ${document.lines.length} lines) not read once: ${got.length} of ${whole.length} characters, differing at ${first}: “${got.slice(Math.max(0, first - 40), first + 60)}”`,
        );
      }
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  const made = changes.join(", ") || "none";
  const said = `${held.size} Documents, ${parts} parts, cited ${cited}, changes: ${made}`;
  return { problems, said };
}

describe("reading a Folder's Documents by parts while they change (#3970)", () => {
  // protects=whatever Documents a Folder holds and however they grow, are edited, leave or arrive between calls, an AI that reads every part, follows every next and reads again what a result names gets each Document there throughout and not edited exactly once, text written since the count never cuts what the plan counted, every result within the bound, every handle quoting the words after it, and the read ends; fails_when=a part or a follow repeats or drops a Passage without a word, a grown Document cuts the planned segment after it, a result passes the bound, a handle quotes other words, or reading never ends
  const firsts = Array.from(
    { length: Math.ceil(PARTS_RUNS / 100) },
    (_, at) => PARTS_SEED + at * 100,
  );
  it.each(firsts)("reads each Document once in 100 seeded runs from %i", async (first) => {
    const failures: string[] = [];
    for (let seed = first; seed < Math.min(first + 100, PARTS_SEED + PARTS_RUNS); seed += 1) {
      const { problems, said } = await run(seed);
      if (problems.length > 0) failures.push(`seed ${seed} (${said}): ${problems.join("; ")}`);
    }
    expect(failures).toEqual([]);
  });
});
