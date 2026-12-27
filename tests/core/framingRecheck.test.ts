/**
 * A Note's check stands on what frames its sentence beyond its own words (#3986): the headings
 * it is under, the lines that lead into it, and a table's caption, header row, row and column.
 * Once that changes, its mark no longer shows Supported or flagged and the next check checks it
 * again; an edit that frames nothing keeps it. Read on both ways of checking a Note, the User's
 * own AI over the outside tools and IncarnaMind's Check this Note, as the User sees each mark
 * and the Check control.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";
import {
  BLOCK_ID_ATTRIBUTE,
  type CheckSentencesInput,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  type Core,
  DATABASE_FILE,
  type JudgedWith,
  MIND_CONTENT_FIELD,
} from "../../src/core";
import type { SentenceFrame } from "../../src/core/answers/checks/figureOccurrences";
import { TITLE_FRAMES } from "../../src/core/answers/checks/standing";
import { openDatabase } from "../../src/core/storage";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { cardStageOf, wholeCheckStands } from "../../src/renderer/src/editor/checkCardStage";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { createHomeNoteStateReader, framingKnown } from "../../src/renderer/src/homeNoteStates";
import {
  homeReading,
  type NoteReading,
  noteStateOf,
  noteStateParts,
} from "../../src/renderer/src/noteState";
import { citationState } from "../../src/shared/citations";
import { claimCheckShown, readClaimCheck } from "../../src/shared/claimChecks";
import { keepCheckAsView } from "../../src/shared/claimParts";
import { translate } from "../../src/shared/i18n";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { checkRows } from "../../src/shared/noteHealth";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, isCheckRun, type Plan, sentenceOf } from "../helpers/checks";
import { elementsOf, rewriteChecks } from "../helpers/claimMarks";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { recordRows } from "../helpers/csv";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { refuseWrites } from "../helpers/failingStorage";
import { fillDisk } from "../helpers/fullDisk";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";
import { called } from "../helpers/ownRunShared";

const SAID = "Every ferry, market and dock in the region opens at 6 each morning.";

/** What makes a claim in these Notes: a line that says what opens when. */
const claims = (text: string) => / opens /.test(text);

/** Check this Note's model: every claim Supported by the one line that says so. */
const PLANS = new Proxy({} as Record<string, Plan>, {
  get: (_, key) =>
    typeof key === "string" && claims(key) ? { verdict: "supported", quote: SAID } : undefined,
  has: (_, key) => typeof key === "string" && claims(key),
});

const structured = <T>(result: unknown): T =>
  (result as { structuredContent: T }).structuredContent;

/**
 * A later build's reading of what frames a sentence, standing in for its code: "otherwise" reads
 * every heading otherwise, "fails" fails on ALDER's line.
 */
const laterBuild = vi.hoisted(() => ({
  reading: "as-built" as "as-built" | "otherwise" | "fails",
}));

vi.mock("../../src/core/answers/checks/figureOccurrences", async (built) => {
  const real = await built<typeof import("../../src/core/answers/checks/figureOccurrences")>();
  return {
    ...real,
    sentenceContext: (...args: Parameters<typeof real.sentenceContext>) => {
      if (laterBuild.reading === "fails" && args[0].toString().includes(ALDER)) {
        throw new Error("This build can't read what frames ALDER's line.");
      }
      const context = real.sentenceContext(...args);
      return laterBuild.reading === "otherwise" && context.frame?.heading
        ? {
            ...context,
            frame: { ...context.frame, heading: `${context.frame.heading} (read again)` },
          }
        : context;
    },
  };
});

/** The reading of what frames a sentence is `reading` until the test ends. */
function readingIs(reading: typeof laterBuild.reading) {
  laterBuild.reading = reading;
  onTestFinished(() => {
    laterBuild.reading = "as-built";
  });
}

interface Drawn {
  task?: string;
  frames?: ({ id: number } & SentenceFrame)[];
  sentences?: { n: number; text: string; frame?: number }[];
}

/** A core whose Library has the one Document, in a Folder an outside agent is connected to. */
async function harbours() {
  const calls: ModelCall[] = [];
  const { core, dataDir } = await startAgentsCore(checkingModel(PLANS, calls));
  await core.setAgentsEnabled(true);
  const sources = await createSourceFolder();
  const [document] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbours.md", `# Harbours\n\n${SAID}\n`),
  ]);
  if (!document) throw new Error("The Document wasn't added.");
  const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
  await core.assignDocumentGroup(document.id, folder.id);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const { passages } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "opens each morning" } }),
  );
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: { citations: [{ passageId: passages[0]?.passageId ?? "", quote: SAID }] },
    }),
  );
  const cite = citations[0]?.cite;
  if (!cite) throw new Error("The agent's Citation wasn't made.");
  return { core, dataDir, agent, folderId: folder.id, calls, cite };
}

type Harbours = Awaited<ReturnType<typeof harbours>>;

/** One way of checking a Note: the next check, and the sentences it checks. */
interface Way {
  name: string;
  check(on: Harbours, mindId: string, first: boolean): Promise<string[]>;
}

/**
 * The User's own AI's check of the Note, over `check_mind_yourself` and `report_check`: each
 * claim Supported. The sentences it checks, and the frame each was handed out with.
 */
async function outsideCheck(
  { agent, cite }: Harbours,
  mindId: string,
  options?: { tieOpening?: boolean },
) {
  const checked: string[] = [];
  const frames = new Map<string, SentenceFrame | undefined>();
  for (;;) {
    const drawn = (await called(agent, "check_mind_yourself", { mindId })).given as Drawn;
    const sentences = drawn.sentences ?? [];
    if (!drawn.task || sentences.length === 0) return { checked, frames };
    for (const each of sentences) {
      checked.push(each.text);
      frames.set(
        each.text,
        drawn.frames?.find((frame) => frame.id === each.frame),
      );
    }
    const reported = await called(agent, "report_check", {
      mindId,
      task: drawn.task,
      results: sentences.map(({ n, text }) =>
        claims(text)
          ? {
              n,
              verdict: "supported",
              cites: [cite],
              explanation: "Stated in Harbours.",
              ...(options?.tieOpening && { opening: true }),
            }
          : { n, verdict: "nothing to check" },
      ),
    });
    expect(reported.refused).toBe(false);
  }
}

/** The User's own AI, as `outsideCheck`. */
const OUTSIDE: Way = {
  name: "the User's own AI",
  check: async (on, mindId) => (await outsideCheck(on, mindId)).checked,
};

/** IncarnaMind's Check this Note: the whole Note first, then what needs a check. */
const BUILT_IN: Way = {
  name: "Check this Note",
  async check({ core, calls }, mindId, first) {
    const before = calls.length;
    const result = await core.checkMind({
      requestId: randomUUID(),
      mindId,
      mode: first ? "all" : "changed",
    });
    expect(["checked", "nothing"]).toContain(result.kind);
    return calls
      .slice(before)
      .filter((call) => isCheckRun(call) && call.fresh)
      .map(sentenceOf);
  },
};

/** A Note of `markdown`, written by the agent, and checked whole. */
async function checkedNote(on: Harbours, way: Way, markdown: string, title = "Harbour notes") {
  const { mindId } = structured<{ mindId: string }>(
    await on.agent.callTool({
      name: "create_mind",
      arguments: { title, folderId: on.folderId, markdown },
    }),
  );
  const client = await connectToMind(on.core, mindId);
  await client.settled();
  const first = await way.check(on, mindId, true);
  await client.settled();
  return {
    on,
    mindId,
    client,
    first,
    /** The next check: the sentences it checks again. */
    again: async () => {
      const checked = await way.check(on, mindId, false);
      await client.settled();
      return checked.filter(claims).sort();
    },
    seen: (language: "en" | "zh-CN" = "en") => seenIn(on, mindId, client, language),
  };
}

const shownAs = (shown: { state: string; why?: string }) =>
  shown.state === "needs-recheck" ? `needs-recheck (${shown.why})` : shown.state;

/** Each mark as the editor shows it, and the Check control, as the window reads them now. */
async function seenIn(on: Harbours, mindId: string, client: MindClient, language: "en" | "zh-CN") {
  await client.settled();
  const doc = readMind(client);
  const documents = await on.core.listDocuments();
  const { lines } = await on.core.judgedWithNow(mindId);
  const { claims: shown, kept } = claimsOf(doc, {
    footing: "not-yet-known",
    versions: new Map(documents.map((each) => [each.id, each.contentHash])),
    folderId: on.folderId,
    scope: null,
    judgedNow: new Map(Object.entries(lines)),
  });
  const run = mindCheckOf(client.doc);
  const health = noteHealth(doc, {
    claims: shown,
    kept,
    skipped: new Set(run?.skipped ?? []),
    unchecked: new Set(run?.unchecked ?? []),
    uncheckedBlocks: new Set(run?.uncheckedBlocks ?? []),
    citationCheck: (attributes) => citationState(attributes, documents, []).check,
  });
  const state = noteStateOf(health);
  const wholeCheck = wholeCheckStands(run, health);
  const button = checkButtonOf(
    { state, running: null, asked: null, waiting: false, justChecked: false, wholeCheck },
    (key, params) => translate(language, key, params),
    language,
  );
  const marks = shown.map((claim) => [claim.sentence.text.trim(), shownAs(claim.shown)] as const);
  return {
    marks: Object.fromEntries(marks),
    /** The sentences whose mark asks for a new check, as the editor shows them. */
    again: marks
      .flatMap(([text, state]) => (state.startsWith("needs-recheck") ? [text] : []))
      .sort(),
    kept: kept.map((each) => each.text.trim()),
    health,
    /** The Check control: its words, its tooltip, and its ✓ or not. */
    button: button && {
      words: button.words,
      title: button.title,
      tone: button.tone,
      mark: button.mark,
    },
    /** The check card's stage, and its count of sentences not checked yet. */
    card: cardStageOf({ progress: null, state, wholeCheck, health, problem: false })?.kind,
    notChecked: checkRows(health).find(({ row }) => row === "toCheck")?.places.length ?? 0,
  };
}

/** The Check control once a whole check stands and `count` sentences wait for a new one. */
const waiting = (count: number) => ({
  words: "Check again",
  title: count === 1 ? "1 not checked yet" : `${count} not checked yet`,
  tone: "neutral",
  mark: "check",
});

const CHECKED = { words: "Checked", title: "Checked", tone: "success", mark: "checked" };

// --- The Note, as the User edits it ---------------------------------------------------------

const wordsOf = (element: Y.XmlElement): string =>
  element
    .toArray()
    .map((child) =>
      child instanceof Y.XmlText
        ? (child.toDelta() as { insert: unknown }[])
            .map((run) => (typeof run.insert === "string" ? run.insert : ""))
            .join("")
        : child instanceof Y.XmlElement
          ? wordsOf(child)
          : "",
    )
    .join("");

/** The Block, heading or paragraph whose words are `words`. */
function blockOf(
  client: Pick<MindClient, "blocks">,
  nodeName: string,
  words: string,
): Y.XmlElement {
  for (const element of elementsOf(client.blocks))
    if (element.nodeName === nodeName && wordsOf(element) === words) return element;
  throw new Error(`No ${nodeName} reads "${words}".`);
}

const indexIn = (element: Y.XmlElement) => {
  const parent = element.parent as Y.XmlFragment | Y.XmlElement;
  return { parent, at: parent.toArray().indexOf(element) };
};

/** Types over a heading's or a line's words from where they differ, as the User does in the editor. */
function retype(
  client: Pick<MindClient, "doc" | "blocks">,
  nodeName: string,
  from: string,
  to: string,
) {
  client.doc.transact(() => {
    const text = blockOf(client, nodeName, from).get(0);
    if (!(text instanceof Y.XmlText)) throw new Error(`"${from}" holds no text.`);
    let at = 0;
    while (at < from.length && from[at] === to[at]) at++;
    text.delete(at, from.length - at);
    text.insert(at, to.slice(at));
  });
}

/** Moves a Block before `before` (null: to the end of the Note), as a drag in the editor does. */
function move(client: MindClient, block: Y.XmlElement, before: Y.XmlElement | null) {
  client.doc.transact(() => {
    const copy = block.clone();
    const from = indexIn(block);
    from.parent.delete(from.at, 1);
    if (before === null) client.blocks.push([copy]);
    else {
      const to = indexIn(before);
      to.parent.insert(to.at, [copy]);
    }
  });
}

function insertBefore(client: MindClient, before: Y.XmlElement, block: Y.XmlElement) {
  client.doc.transact(() => {
    const to = indexIn(before);
    to.parent.insert(to.at, [block]);
  });
}

function remove(client: MindClient, block: Y.XmlElement) {
  client.doc.transact(() => {
    const from = indexIn(block);
    from.parent.delete(from.at, 1);
  });
}

/** A new Block with its id, as the editor makes one. */
const block = (nodeName: string, words: string) => {
  const element = new Y.XmlElement(nodeName);
  element.setAttribute(BLOCK_ID_ATTRIBUTE, randomUUID());
  element.insert(0, [new Y.XmlText(words)]);
  return element;
};

const heading = (level: number, words: string) => {
  const element = block("heading", words);
  element.setAttribute("level", level as unknown as string);
  return element;
};

const paragraph = (words: string) => block("paragraph", words);

/** Turns a heading into a line of text with its words, as the editor's block menu does. */
function toParagraph(client: MindClient, words: string) {
  const block = blockOf(client, "heading", words);
  client.doc.transact(() => {
    const at = indexIn(block);
    at.parent.delete(at.at, 1);
    at.parent.insert(at.at, [paragraph(words)]);
  });
}

function setLevel(client: MindClient, words: string, level: number) {
  client.doc.transact(() => {
    blockOf(client, "heading", words).setAttribute("level", level as unknown as string);
  });
}

/** Each checked sentence's stored check, by its words. */
const storedChecks = (client: MindClient) =>
  new Map(
    claimSpans(readMind(client), null).map((span) => [span.sentence.text.trim(), span.check]),
  );

const withoutRecord = ({ judgedWith: _, ...check }: ClaimCheckAttributes) => check;

// --- The Notes ------------------------------------------------------------------------------

const ALDER = "The Alder ferry opens each morning.";
const BIRCH = "The Birch market opens each morning.";
const CEDAR = "The Cedar dock opens each morning.";
const DOGWOOD = "The Dogwood pier opens each morning.";

/** Two sections of lines, each sentence its own paragraph. */
const SECTIONS = ["## Larkmoor", ALDER, BIRCH, "## Pellin", CEDAR].join("\n\n");
const EVERY = [ALDER, BIRCH, CEDAR].sort();

/** A lead-in above a list, and a line after it in the same section. */
const LISTED = [
  "## Larkmoor",
  "Hours below are for the summer season.",
  `- ${ALDER}\n- ${BIRCH}`,
  CEDAR,
  "## Pellin",
  DOGWOOD,
].join("\n\n");

const LARKMOOR_FERRY = "The ferry opens each morning.";
const LARKMOOR_MARKET = "The market opens each morning.";
const PELLIN_FERRY = "The ferry opens each evening.";
const PELLIN_MARKET = "The market opens each evening.";

/** A table with its caption: a row for each harbour. */
const TABLED = [
  "## Timetable",
  "Opening times by harbour.",
  [
    "| Harbour | Ferry | Market |",
    "| --- | --- | --- |",
    `| Larkmoor | ${LARKMOOR_FERRY} | ${LARKMOOR_MARKET} |`,
    `| Pellin | ${PELLIN_FERRY} | ${PELLIN_MARKET} |`,
  ].join("\n"),
].join("\n\n");

const sorted = (...texts: string[]) => [...texts].sort();

const HARBOURS = ["Larkmoor", "Pellin", "Ostrey", "Dunmere", "Calloway", "Brisk"];
const BERTHS = ["Alder", "Birch", "Cedar", "Dogwood", "Elm", "Fir", "Gorse", "Hazel", "Ivy"].concat(
  ["Juniper", "Larch", "Maple", "Oak", "Pine", "Rowan"],
);
const berthsAt = (harbour: string) =>
  BERTHS.map((berth) => `The ${berth} berth at ${harbour} opens each morning.`);

/** Six harbours' headings, 15 sentences under each: 90 in all. */
const NINETY = HARBOURS.flatMap((harbour) => [`## ${harbour} harbour`, ...berthsAt(harbour)]).join(
  "\n\n",
);
const UNDER_OSTREY = sorted(...berthsAt("Ostrey"));

const USD = "Amounts in USD.";
const EUR = "Amounts in EUR.";

/** 2,153 characters of a harbour log, a paragraph a day, none of them a claim. */
const LOG = Array.from(
  { length: 23 },
  (_, day) =>
    `Day ${day + 1} of the harbour log records the tides, the weather, the wind and the boats that came in.`,
);

/** The Note's opening line, then a heading over the log, and a sentence after it. */
const OPENED_LONG = [USD, "## Larkmoor", ...LOG, ALDER].join("\n\n");

/** An H1's opening line, then an H2 over the log, and a sentence after it. */
const UNDER_LONG_H2 = ["# Harbours", USD, "## Larkmoor", ...LOG, ALDER].join("\n\n");

/** The Note's opening line, then a heading over the log, and a list after it. */
const LISTED_LONG = [USD, "## Larkmoor", ...LOG, `- ${ALDER}\n- ${BIRCH}`].join("\n\n");

/** The cells a table edit asks a new check of for what frames them, and the cell it edited itself. */
interface TableEdit {
  again: string[];
  edited?: string;
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe.each([OUTSIDE, BUILT_IN])("checked by $name", (way) => {
  const note = async (markdown: string, title?: string) =>
    checkedNote(await harbours(), way, markdown, title);

  // protects=a heading edited asks for a new check of the sentences under it only, the Check control counts them, and the next check checks exactly those (#3986); fails_when=a mark under the edited heading stays Supported, one under another heading is asked again, or the next check checks more or fewer
  test("a heading edited: its sentences need a new check, and the next check checks them", async () => {
    const it = await note(SECTIONS);
    expect(it.first.filter(claims).sort()).toEqual(sorted(ALDER, BIRCH, CEDAR));
    const before = await it.seen();
    expect(before.marks).toEqual({
      [ALDER]: "supported",
      [BIRCH]: "supported",
      [CEDAR]: "supported",
    });
    expect(before.button).toEqual(CHECKED);

    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    const seen = await it.seen();
    expect(seen.marks).toEqual({
      [ALDER]: "needs-recheck (context)",
      [BIRCH]: "needs-recheck (context)",
      [CEDAR]: "supported",
    });
    expect(seen.health.recheck).toHaveLength(2);
    expect(seen.notChecked).toBe(3);
    expect(seen.button).toEqual(waiting(3));
    expect(seen.card).toBe("done");

    expect(await it.again()).toEqual(sorted(ALDER, BIRCH));
    const after = await it.seen();
    expect(after.again).toEqual([]);
    expect(after.button).toEqual(CHECKED);
    expect(await it.again()).toEqual([]);
  });

  // protects=a heading moved between two sentences asks again only for the sentence it now frames (#3986); fails_when=a sentence whose headings stayed the same is asked again, or the one now under the moved heading stays Supported
  test("a heading moved: the sentence it now stands over needs a new check", async () => {
    const it = await note(SECTIONS);
    move(
      it.client,
      blockOf(it.client, "heading", "Pellin"),
      blockOf(it.client, "paragraph", BIRCH),
    );
    expect((await it.seen()).again).toEqual([BIRCH]);
    expect(await it.again()).toEqual([BIRCH]);
  });

  // protects=a heading deleted, turned into a line, or given another level asks again for the sentences whose headings that changed (#3986); fails_when=any of them leaves the sentence Supported, or asks again for a sentence whose headings didn't change
  test.each([
    ["deleted", (client: MindClient) => remove(client, blockOf(client, "heading", "Pellin"))],
    ["turned into a line", (client: MindClient) => toParagraph(client, "Pellin")],
    ["put under the heading above it", (client: MindClient) => setLevel(client, "Pellin", 3)],
  ])("a heading %s: the sentences under it need a new check", async (_, change) => {
    const it = await note(SECTIONS);
    change(it.client);
    expect((await it.seen()).again).toEqual([CEDAR]);
    expect(await it.again()).toEqual([CEDAR]);
  });

  // protects=a sentence moved under another heading needs a new check, and the sentences it left don't (#3986); fails_when=the moved sentence keeps its Supported, or a sentence it left is asked again
  test("a sentence moved under another heading needs a new check", async () => {
    const it = await note(SECTIONS);
    move(it.client, blockOf(it.client, "paragraph", ALDER), null);
    const seen = await it.seen();
    expect(seen.marks).toEqual({
      [ALDER]: "needs-recheck (context)",
      [BIRCH]: "supported",
      [CEDAR]: "supported",
    });
    expect(await it.again()).toEqual([ALDER]);
  });

  // protects=a sentence copied under another heading is checked on its own there, and the original keeps its verdict (#3986); fails_when=the copy shows the original's Supported, or the original is asked again
  test("a sentence copied under another heading: the copy is checked, the original stands", async () => {
    const it = await note(SECTIONS);
    it.client.doc.transact(() => {
      it.client.blocks.push([paragraph(ALDER)]);
    });
    const seen = await it.seen();
    expect(seen.marks).toEqual({
      [ALDER]: "supported",
      [BIRCH]: "supported",
      [CEDAR]: "supported",
    });
    expect(seen.health.toCheck).toHaveLength(1);
    expect(await it.again()).toEqual([ALDER]);
    const after = claimsOf(readMind(it.client), {
      footing: "not-yet-known",
      versions: null,
      folderId: it.on.folderId,
      scope: null,
      judgedNow: new Map(Object.entries((await it.on.core.judgedWithNow(it.mindId)).lines)),
    }).claims;
    expect(after.map((claim) => [claim.sentence.text.trim(), shownAs(claim.shown)])).toEqual([
      [ALDER, "supported"],
      [BIRCH, "supported"],
      [CEDAR, "supported"],
      [ALDER, "supported"],
    ]);
  });

  // protects=the title in the Note's text is a heading like any other: an edit of it asks a new check of the sentences under it, and an Undo brings them back (#3986); fails_when=a body title edit leaves its sentences Supported, or its Undo leaves them asked again
  test("the title in the Note's text frames its sentences as a heading does", async () => {
    const it = await note(["# Harbour notes", SECTIONS].join("\n\n"));
    const undo = new Y.UndoManager(it.client.blocks);
    retype(it.client, "heading", "Harbour notes", "Harbour notes, final");
    expect((await it.seen()).again).toEqual(EVERY);
    undo.undo();
    expect((await it.seen()).again).toEqual([]);
  });

  // protects=a rename in the sidebar or tab asks a new check of the Note's sentences only once the Note's title counts as what they were judged with (TITLE_FRAMES), and a rename back brings their verdicts back (#3986); fails_when=a rename flips the marks while the title counts for nothing, or doesn't once it counts, or a rename back leaves them asked again
  test("a rename of the Note, and a rename back", async () => {
    const it = await note(SECTIONS);
    await it.on.core.renameMind(it.mindId, "Harbour notes, final");
    expect((await it.seen()).again).toEqual(TITLE_FRAMES ? EVERY : []);
    await it.on.core.renameMind(it.mindId, "Harbour notes");
    expect((await it.seen()).again).toEqual([]);
    await it.on.core.renameMind(it.mindId, "Harbour notes, final");
    expect(await it.again()).toEqual(TITLE_FRAMES ? EVERY : []);
    expect((await it.seen()).again).toEqual([]);
  });

  // protects=naming a Note the User never named asks a new check of its sentences only once the title counts (TITLE_FRAMES), and naming it what it is already called asks none (#3986); fails_when=naming it flips the marks while the title counts for nothing, or doesn't once it counts, or the same name flips them
  test("naming a Note that had no name", async () => {
    const it = await note(SECTIONS);
    const named = async () => (await it.on.core.listMinds()).find((each) => each.id === it.mindId);
    expect(await named()).toMatchObject({ title: "", autoTitle: "Harbour notes" });
    await it.on.core.renameMind(it.mindId, "Harbour notes");
    expect((await it.seen()).again).toEqual([]);
    await it.on.core.renameMind(it.mindId, "Ferries and markets");
    expect((await it.seen()).again).toEqual(TITLE_FRAMES ? EVERY : []);
  });

  // protects=a lead-in edited, added or taken out asks again for the list it leads into, and not for a line beside the list or under another heading (#3986); fails_when=the list's sentences stay Supported, or a sentence the lead-in doesn't frame is asked again
  test.each([
    [
      "edited",
      (client: MindClient) =>
        retype(
          client,
          "paragraph",
          "Hours below are for the summer season.",
          "Hours below are for the winter season.",
        ),
    ],
    [
      "added",
      (client: MindClient) =>
        insertBefore(
          client,
          blockOf(client, "paragraph", "Hours below are for the summer season."),
          paragraph("Times below are local."),
        ),
    ],
    [
      "taken out",
      (client: MindClient) =>
        remove(client, blockOf(client, "paragraph", "Hours below are for the summer season.")),
    ],
  ])("a lead-in %s: the list it leads into needs a new check", async (_, change) => {
    const it = await note(LISTED);
    change(it.client);
    expect((await it.seen()).again).toEqual(sorted(ALDER, BIRCH));
    expect(await it.again()).toEqual(sorted(ALDER, BIRCH));
  });

  // protects=the lines before a Note's first heading frame every section when tied (or in Check this Note) and keep every result when untied (#3986, #4873); fails_when=a tied opening line edit leaves sentences Supported or an untied opening line edit asks for a new check
  test("an opening line before the first heading frames every section", async () => {
    if (way === OUTSIDE) {
      const untied = await note(["All harbours keep summer hours.", SECTIONS].join("\n\n"));
      retype(
        untied.client,
        "paragraph",
        "All harbours keep summer hours.",
        "All harbours keep winter hours.",
      );
      expect((await untied.seen()).again).toEqual([]);

      const tiedWay: Way = {
        name: "the User's own AI (tied opening)",
        check: async (h, mindId) => (await outsideCheck(h, mindId, { tieOpening: true })).checked,
      };
      const tied = await checkedNote(
        await harbours(),
        tiedWay,
        ["All harbours keep summer hours.", SECTIONS].join("\n\n"),
      );
      retype(
        tied.client,
        "paragraph",
        "All harbours keep summer hours.",
        "All harbours keep winter hours.",
      );
      expect((await tied.seen()).again).toEqual(sorted(ALDER, BIRCH, CEDAR));
      return;
    }
    const it = await note(["All harbours keep summer hours.", SECTIONS].join("\n\n"));
    retype(
      it.client,
      "paragraph",
      "All harbours keep summer hours.",
      "All harbours keep winter hours.",
    );
    expect((await it.seen()).again).toEqual(sorted(ALDER, BIRCH, CEDAR));
  });

  // protects=the Note's opening line and an enclosing section's opening line frame a sentence however much prose stands above it in its own section when tied (#3986, #4873); fails_when=the sentence's own section's prose uses up the room, the opening line is left out of what frames it, and its edit leaves a tied mark Supported
  test.each([
    ["the Note's opening line", OPENED_LONG],
    ["an H1's opening line", UNDER_LONG_H2],
  ])(
    "%s frames a sentence after 2,000 characters of its own section's prose",
    async (_, markdown) => {
      const activeWay: Way =
        way === OUTSIDE
          ? {
              name: "the User's own AI (tied opening)",
              check: async (h, mindId) =>
                (await outsideCheck(h, mindId, { tieOpening: true })).checked,
            }
          : way;
      const it = await checkedNote(await harbours(), activeWay, markdown);
      expect((await it.seen()).marks[ALDER]).toBe("supported");
      retype(it.client, "paragraph", USD, EUR);
      expect((await it.seen()).marks[ALDER]).toBe("needs-recheck (context)");
      expect(await it.again()).toEqual([ALDER]);
      expect((await it.seen()).marks[ALDER]).toBe("supported");
    },
  );

  // protects=a table's caption, header row, row label or another cell of the row edited asks again for the cells it frames, and a cell edited itself shows it was edited (#3986); fails_when=a cell framed by the edit stays Supported, a cell of another row is asked again, or the edited cell reads as anything but edited
  test.each<[string, (client: MindClient) => void, TableEdit]>([
    [
      "its caption",
      (client: MindClient) =>
        retype(client, "paragraph", "Opening times by harbour.", "Opening times by port."),
      { again: sorted(LARKMOOR_FERRY, LARKMOOR_MARKET, PELLIN_FERRY, PELLIN_MARKET) },
    ],
    [
      "a column heading",
      (client: MindClient) => retype(client, "paragraph", "Market", "Fish market"),
      { again: sorted(LARKMOOR_FERRY, LARKMOOR_MARKET, PELLIN_FERRY, PELLIN_MARKET) },
    ],
    [
      "a row label",
      (client: MindClient) => retype(client, "paragraph", "Larkmoor", "Larkmoor East"),
      { again: sorted(LARKMOOR_FERRY, LARKMOOR_MARKET) },
    ],
    [
      "another cell of the row",
      (client: MindClient) =>
        retype(client, "paragraph", LARKMOOR_MARKET, "The market opens each noon."),
      { again: [LARKMOOR_FERRY], edited: "The market opens each noon." },
    ],
  ])("a table's %s edited: the cells it frames need a new check", async (_, change, expected) => {
    const it = await note(TABLED);
    expect(it.first.filter(claims).sort()).toEqual(
      sorted(LARKMOOR_FERRY, LARKMOOR_MARKET, PELLIN_FERRY, PELLIN_MARKET),
    );
    change(it.client);
    const seen = await it.seen();
    expect(seen.again.filter((text) => seen.marks[text] === "needs-recheck (context)")).toEqual(
      expected.again,
    );
    if (expected.edited) expect(seen.marks[expected.edited]).toBe("needs-recheck (edited)");
    expect(await it.again()).toEqual(
      sorted(...expected.again, ...(expected.edited ? [expected.edited] : [])),
    );
  });

  // protects=a table row moved up or down with its cells as they were keeps its cells' marks (#3986); fails_when=moving a row asks for a new check of its cells or another row's
  test("a table row moved with its cells unchanged keeps its marks", async () => {
    const it = await note(TABLED);
    const pellin = blockOf(it.client, "tableRow", `Pellin${PELLIN_FERRY}${PELLIN_MARKET}`);
    const larkmoor = blockOf(it.client, "tableRow", `Larkmoor${LARKMOOR_FERRY}${LARKMOOR_MARKET}`);
    move(it.client, pellin, larkmoor);
    const seen = await it.seen();
    expect(seen.again).toEqual([]);
    expect(Object.values(seen.marks)).toEqual(Array(4).fill("supported"));
    expect(await it.again()).toEqual([]);
  });

  // protects=an Undo of the edit that framed a sentence otherwise brings its verdict back with nothing checked (#3986); fails_when=the mark stays asked again after the Undo, or the Undo loses the verdict
  test("an Undo brings the marks back as they were", async () => {
    const it = await note(SECTIONS);
    const undo = new Y.UndoManager(it.client.blocks);
    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    expect((await it.seen()).again).toEqual(sorted(ALDER, BIRCH));
    undo.undo();
    const seen = await it.seen();
    expect(seen.again).toEqual([]);
    expect(Object.values(seen.marks)).toEqual(Array(3).fill("supported"));
    expect(await it.again()).toEqual([]);
  });

  // protects=a sentence no heading framed needs a new check once a heading is put above it, and the Undo of that keeps it standing (#3986); fails_when=a heading put over a sentence that had none leaves it Supported
  test("a heading put above a sentence nothing framed: it needs a new check", async () => {
    const it = await note([ALDER, BIRCH].join("\n\n"));
    const undo = new Y.UndoManager(it.client.blocks);
    insertBefore(it.client, blockOf(it.client, "paragraph", BIRCH), heading(2, "Pellin"));
    expect((await it.seen()).again).toEqual([BIRCH]);
    undo.undo();
    expect((await it.seen()).again).toEqual([]);
  });

  // protects=an edit that frames nothing keeps every mark: another section's words, a sentence beside it, a heading added after it, words typed at the end (#3986); fails_when=any of these asks for a new check of a sentence it doesn't frame
  test("an edit that frames nothing keeps the marks", async () => {
    const it = await note(LISTED);
    retype(it.client, "paragraph", DOGWOOD, "The Dogwood pier opens each day.");
    retype(it.client, "paragraph", CEDAR, "The Cedar dock opens each day.");
    it.client.doc.transact(() => {
      it.client.blocks.push([heading(2, "Appendix"), paragraph("More to follow")]);
    });
    const seen = await it.seen();
    expect(seen.marks).toMatchObject({ [ALDER]: "supported", [BIRCH]: "supported" });
    expect(seen.again).toEqual(
      sorted("The Cedar dock opens each day.", "The Dogwood pier opens each day."),
    );
    expect(await it.again()).toEqual(
      sorted("The Cedar dock opens each day.", "The Dogwood pier opens each day."),
    );
  });

  // protects=a mark made before marks recorded what framed them is kept as it was, whatever the headings do, and takes the record at its next check (#3986); fails_when=a heading edit asks again for a mark with no record, or a check of it leaves it without one
  test("a mark from before the record stands, and its next check records it", async () => {
    const it = await note(SECTIONS);
    rewriteChecks(it.client, withoutRecord);
    await it.client.settled();
    expect([...storedChecks(it.client).values()].map((check) => check.judgedWith)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    expect((await it.seen()).again).toEqual([]);

    retype(it.client, "paragraph", ALDER, "The Alder ferry opens each day.");
    expect(await it.again()).toEqual(["The Alder ferry opens each day."]);
    const stored = storedChecks(it.client);
    expect(stored.get("The Alder ferry opens each day.")?.judgedWith).toEqual(
      way === OUTSIDE
        ? { frame: expect.any(String), links: "[]" }
        : { framing: expect.any(String) },
    );
    expect(stored.get(BIRCH)?.judgedWith).toBeUndefined();
  });

  // protects=a sentence the User keeps as their own view stays kept whatever frames it, as it is the User's judgement (#3986); fails_when=a heading edit turns a kept sentence back into one to check
  test("a sentence kept as the User's own view stays kept after its heading changes", async () => {
    const it = await note(SECTIONS);
    rewriteChecks(it.client, (check) =>
      check.text.includes("Alder") ? keepCheckAsView(check) : check,
    );
    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    const seen = await it.seen();
    expect(seen.kept).toEqual([ALDER]);
    expect(seen.again).toEqual([BIRCH]);
    expect(await it.again()).toEqual([BIRCH]);
  });

  // protects=every reader counts the same sentences as needing a new check after a heading edit: the editor's marks, the check card's count, the Check control in English and Chinese, the figure schedule, a Word export, the check record and the AI use statement (#3986); fails_when=any reader shows the edited section's sentence as standing, or counts another
  test("every reader counts the same sentences as needing a new check", async () => {
    const FIGURED = "The Cedar dock opens at 6 each morning.";
    const it = await note(["## Larkmoor", ALDER, BIRCH, "## Pellin", FIGURED].join("\n\n"));
    const { core } = it.on;
    const schedule = async () =>
      (await core.getFigureSchedule(it.mindId)).rows.map((row) => shownAs(row.shown));
    expect(await schedule()).toEqual(["supported"]);

    retype(it.client, "heading", "Pellin", "Pellin Harbour");
    await it.client.settled();
    const seen = await it.seen();
    expect(seen.again).toEqual([FIGURED]);
    expect(seen.notChecked).toBe(2);
    expect(seen.button).toEqual(waiting(2));
    expect((await it.seen("zh-CN")).button).toEqual({
      words: "重新核对",
      title: "2 句未核对",
      tone: "neutral",
      mark: "check",
    });

    expect(await schedule()).toEqual(["needs-recheck (context)"]);

    const exported = await core.exportMind(it.mindId, {
      format: "docx",
      commentFailedChecks: true,
    });
    expect(exported.sentenceChecks).toMatchObject({
      contradicted: 0,
      notFound: 0,
      unsupported: 0,
      needsRecheck: 1,
      commented: true,
      comments: 1,
    });
    // The export's Saved line says where the Note stands beside its comments, as they count it.
    const [stored] = await core.readMindContents([it.mindId]);
    if (!stored || !framingKnown(stored)) throw new Error("The Note's content wasn't read.");
    const line = homeReading(stored, {
      documents: await core.listDocuments(),
      keptCitationTexts: [],
      library: null,
      folderId: it.on.folderId,
    });
    expect(line.state?.kind).toBe("not-checked");
    expect(
      line.state && noteStateParts(line.state, (key, params) => translate("en", key, params), "en"),
    ).toContain("2 sentences not checked yet");

    const outDir = await createTempDataFolder();
    await core.setOutputLocation(outDir);
    const saved = await core.saveCheckRecord(it.mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const rows = recordRows(
      readFileSync(join(outDir, saved.file.name.replace(/\.(pdf|csv)$/, ".csv")), "utf8"),
    ).filter((row) => row.Kind === "Sentence");
    expect(rows.map((row) => [row.Sentence, row.Result])).toEqual([
      [ALDER, "Supported"],
      [BIRCH, "Supported"],
      [FIGURED, "Needs re-check"],
    ]);

    const statement = await core.createAiUseStatement(it.mindId);
    const statementClient = await connectToMind(core, statement.id);
    await statementClient.settled();
    const said = readMind(statementClient).textContent;
    expect(said).toContain("ResultSentencesSupported2Needs re-check1Each sentence");
    expect(said).toContain(`${FIGURED}Needs re-check`);

    expect(await it.again()).toEqual([FIGURED]);
    expect(await schedule()).toEqual(["supported"]);
    expect((await it.seen()).button).toEqual(CHECKED);
  });

  // protects=a one-word edit of one heading in a 90-sentence Note with 6 headings asks a new check of the 15 sentences under it and no other, and the next check checks only those (#3986); fails_when=more or fewer than 15 sentences need a new check, or the next check sends any other
  test("one heading of six edited by a word: its 15 sentences of 90 need a new check", async () => {
    const it = await note(NINETY);
    expect(it.first.filter(claims)).toHaveLength(90);
    retype(it.client, "heading", "Ostrey harbour", "Ostrey marina");
    const seen = await it.seen();
    expect(Object.keys(seen.marks)).toHaveLength(90);
    expect(seen.again).toEqual(UNDER_OSTREY);
    expect(seen.notChecked).toBe(16);
    expect(seen.button).toEqual(waiting(16));
    expect(await it.again()).toEqual(UNDER_OSTREY);
  });
});

/** A heading chain, a lead-in over a list, a table with its caption, and a Chinese heading. */
const PINNED = [
  "# Harbours of the north coast",
  "## Larkmoor",
  "### Summer season",
  ALDER,
  "Hours below are for the summer season.",
  `- ${BIRCH}\n- ${CEDAR}`,
  "Opening times by harbour.",
  ["| Harbour | Ferry |", "| --- | --- |", `| Pellin | ${PELLIN_FERRY} |`].join("\n"),
  "## 石屿港（冬季）",
  DOGWOOD,
].join("\n\n");

const PINNED_DIGESTS = [
  [ALDER, { framing: "PQLC4Our9OaZ1pim38Fbsk" }],
  [BIRCH, { framing: "CCtt_-XxLIDZe80YDH2JlI" }],
  [CEDAR, { framing: "CCtt_-XxLIDZe80YDH2JlI" }],
  [PELLIN_FERRY, { framing: "cfPZWmiyidbSC_2FKQkNex" }],
  [DOGWOOD, { framing: "_A-PylD1b9M1_oEdGa8poJ" }],
];

const PINNED_FRAME_DIGESTS = [
  [ALDER, { frame: "yWpPnyjMIDV_OpZR_d-JHx", links: "[]" }],
  [BIRCH, { frame: "QwUMVIqyoOVeaCaE_Cv1vZ", links: "[]" }],
  [CEDAR, { frame: "QwUMVIqyoOVeaCaE_Cv1vZ", links: "[]" }],
  [PELLIN_FERRY, { frame: "Hiv_QGkmA2dxMbS6JBEoaj", links: "[]" }],
  [DOGWOOD, { frame: "5qrVDL8_N_6KU_HnpHRoXx", links: "[]" }],
];

// protects=what a Note's results store as what framed each sentence stays compatible across upgrades: legacy `framing` digests stay untouched for old results and Check this Note, while outside checks store structural `frame` digests (#3986, #4873); fails_when=a change to the framing's rules, bounds, normalization or hashing changes a stored digest
test.each([OUTSIDE, BUILT_IN])(
  "a Note checked by $name stores the framing digests earlier builds stored",
  async (way) => {
    const it = await checkedNote(await harbours(), way, PINNED);
    expect([...storedChecks(it.client)].map(([text, check]) => [text, check.judgedWith])).toEqual(
      way === OUTSIDE ? PINNED_FRAME_DIGESTS : PINNED_DIGESTS,
    );
  },
);

// --- Home's row for a Note ------------------------------------------------------------------

/**
 * Home's Recent row for the Note, as Home reads it: what the core keeps of the Note, never the
 * Note open in an editor. `waited`: the row waited for the core to work out what frames the
 * Note's results, as a row waits for a Note still loading, rather than showing at once.
 */
async function homeRow(core: Core, mindId: string, folderId: string | null) {
  const reads: boolean[] = [];
  let rows: ReadonlyMap<string, NoteReading> = new Map();
  const reader = createHomeNoteStateReader({
    readMindContents: async (ids) => {
      const read = await core.readMindContents(ids);
      reads.push(read.some((each) => each.mindId === mindId && each.judged === null));
      return read;
    },
    onChange: (next) => {
      rows = next;
    },
    onError: (error) => {
      throw error;
    },
  });
  const stop = core.on("mind.reframed", (event) => reader.refresh([event.mindId]));
  try {
    reader.sync([{ id: mindId, folderId }], {
      documents: await core.listDocuments(),
      keptCitationTexts: [],
      library: null,
    });
    const state = await vi.waitFor(() => {
      const shown = rows.get(mindId)?.state;
      if (!shown) throw new Error("Home's row shows no state yet.");
      return shown;
    });
    return {
      kind: state.kind,
      tone: state.tone,
      line: noteStateParts(state, (key, params) => translate("en", key, params), "en").join(" · "),
      waited: reads[0] ?? false,
    };
  } finally {
    stop();
    reader.dispose();
  }
}

const ROW_CHECKED = { kind: "checked", tone: "success" };
const rowWaiting = (count: number) => ({
  kind: "not-checked",
  line: expect.stringMatching(new RegExp(`^${count} sentences not checked yet( · |$)`)),
});

/** The Note's content as stored, with `change` made to it in a copy: an edit stored as one row. */
function storedEdit(
  client: MindClient,
  change: (copy: Pick<MindClient, "doc" | "blocks">) => void,
): Uint8Array {
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(client.doc));
    const before = Y.encodeStateVector(copy);
    change({ doc: copy, blocks: copy.getXmlFragment(MIND_CONTENT_FIELD) });
    return Y.encodeStateAsUpdate(copy, before);
  } finally {
    copy.destroy();
  }
}

function inDatabase(dataDir: string, write: (db: ReturnType<typeof openDatabase>) => void) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    write(db);
  } finally {
    db.close();
  }
}

describe("Home's row for a Note says what the Note says (#3986)", () => {
  // protects=Home's row for a Note whose heading was renamed after its check loses the green tick and Checked, read from what the core keeps without the Note open, on both ways of checking (#3986); fails_when=the row still shows Checked with its tick, or shows a count other than the Note's own
  test.each([OUTSIDE, BUILT_IN])(
    "a heading renamed in a Note checked by $name: the row says so without the Note open",
    async (way) => {
      const it = await checkedNote(await harbours(), way, SECTIONS);
      const { core, folderId } = it.on;
      expect(await homeRow(core, it.mindId, folderId)).toMatchObject(ROW_CHECKED);

      retype(it.client, "heading", "Larkmoor", "Larkmoor North");
      await it.client.settled();
      await core.closeMind(it.mindId);
      const row = await homeRow(core, it.mindId, folderId);
      expect(row).toMatchObject(rowWaiting(3));
      expect(row.tone).not.toBe("success");
      expect((await it.seen()).button).toEqual(waiting(3));

      expect(await it.again()).toEqual(sorted(ALDER, BIRCH));
      await core.closeMind(it.mindId);
      expect(await homeRow(core, it.mindId, folderId)).toMatchObject(ROW_CHECKED);
    },
  );

  // protects=what the core works out for Home's row beside the open Note is kept through the compaction of the Note's stored rows when it is closed, so Home's next read shows the row at once and the same (#3986); fails_when=the row read after the Note is closed waits for the Note to be read again, or says otherwise than before
  test("after the Note is closed and its stored rows compacted, the row shows at once", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const { core, dataDir, folderId } = it.on;
    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    await it.client.settled();
    const beside = await homeRow(core, it.mindId, folderId);
    expect(beside).toMatchObject({ ...rowWaiting(3), waited: false });

    await core.closeMind(it.mindId);
    expect(
      queryDatabase<{ rows: number }>(
        dataDir,
        "SELECT count(*) AS rows FROM mind_updates WHERE mind_id = ? AND deleted_at IS NULL",
        [it.mindId],
      ),
    ).toEqual([{ rows: 1 }]);
    expect(await homeRow(core, it.mindId, folderId)).toEqual(beside);
  });

  // protects=the core works out what frames a Note's results once its changes are stored and keeps it through a quit, so after a restart Home's row for the edited Note shows at once and without its tick (#3986); fails_when=the row after a restart waits for the Note to be read, or shows Checked
  test("after a restart, the row shows at once", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const { core, dataDir, folderId } = it.on;
    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    await it.client.settled();
    await core.close();

    const reopened = startCore(dataDir);
    onTestFinished(() => reopened.close());
    expect(await homeRow(reopened, it.mindId, folderId)).toMatchObject({
      ...rowWaiting(3),
      waited: false,
    });
  });

  // protects=an edit stored just before the app stopped, before the core worked out what frames the Note's results, never leaves Home's row showing Checked: the row waits until they are worked out, then says the Note needs a new check (#3986); fails_when=the row shows the green tick and Checked from what was kept before the edit, or never shows a state
  test("an edit stored just before the app stopped: the row waits, then says so", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const { core, dataDir, folderId } = it.on;
    const edit = storedEdit(it.client, (copy) =>
      retype(copy, "heading", "Larkmoor", "Larkmoor North"),
    );
    await core.close();
    inDatabase(dataDir, (db) => {
      const at = new Date().toISOString();
      db.run(
        "INSERT INTO mind_updates (id, mind_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        [randomUUID(), it.mindId, edit, at, at],
      );
    });

    const reopened = startCore(dataDir);
    onTestFinished(() => reopened.close());
    expect(await homeRow(reopened, it.mindId, folderId)).toMatchObject({
      ...rowWaiting(3),
      waited: true,
    });
    expect(await homeRow(reopened, it.mindId, folderId)).toMatchObject({ waited: false });
  });

  // protects=a Note checked and edited before this build kept anything for Home is worked out once, in the background, and its row waits rather than show Checked; a Note with no record of what framed its results shows at once (#3986); fails_when=the edited Note's row shows Checked, waits for ever, or a Note with nothing to work out waits
  test("a Note from before this build: its row waits once, then says so", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const { core, dataDir, folderId, agent } = it.on;
    const { mindId: plain } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Harbour plans", folderId, markdown: SECTIONS },
      }),
    );
    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    await it.client.settled();
    await core.close();
    inDatabase(dataDir, (db) => {
      db.exec("DROP TABLE mind_reframed_results");
      db.run("DELETE FROM schema_migrations WHERE version = ?", [173]);
    });

    const reopened = startCore(dataDir);
    onTestFinished(() => reopened.close());
    expect(await homeRow(reopened, it.mindId, folderId)).toMatchObject({
      ...rowWaiting(3),
      waited: true,
    });
    expect(await homeRow(reopened, it.mindId, folderId)).toMatchObject({ waited: false });
    expect((await homeRow(reopened, plain, folderId)).waited).toBe(false);
  });

  // protects=a Note deleted and restored comes back with what the core kept for its row, so Home shows its row at once and as before (#3986); fails_when=the restored Note's row waits, or shows Checked
  test("a Note deleted and restored: the row shows at once, as before", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const { core, folderId } = it.on;
    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    await it.client.settled();
    const before = await homeRow(core, it.mindId, folderId);
    expect(before).toMatchObject(rowWaiting(3));

    await core.deleteMind(it.mindId);
    await core.restore([{ kind: "mind", id: it.mindId }]);
    expect(await homeRow(core, it.mindId, folderId)).toEqual({ ...before, waited: false });
  });

  // protects=what the core kept for Home's row stands only for the build that worked it out: after an update whose code reads what frames a sentence otherwise, the row waits, then says what the Note says, closed or open (#3986); fails_when=the row shows the green tick and Checked from the earlier build's answer while the Note says its sentences need a new check
  test("after an update that reads what frames a sentence otherwise: the row waits, then says what the Note says", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const { core, dataDir, folderId } = it.on;
    await core.closeMind(it.mindId);
    expect(await homeRow(core, it.mindId, folderId)).toMatchObject(ROW_CHECKED);
    await core.close();

    readingIs("otherwise");
    const updated = startCore(dataDir, { build: "the next build" });
    onTestFinished(() => updated.close());
    expect(await homeRow(updated, it.mindId, folderId)).toMatchObject({
      ...rowWaiting(3),
      waited: true,
    });
    const client = await connectToMind(updated, it.mindId);
    const note = await seenIn({ ...it.on, core: updated }, it.mindId, client, "en");
    expect(note.button).toMatchObject({ words: "Check", title: "3 sentences not checked yet" });
    expect(await homeRow(updated, it.mindId, folderId)).toMatchObject({
      ...rowWaiting(3),
      waited: false,
    });
  });

  // protects=a new build with nothing else changed works each Note's row out once in the background and then shows it as before (#3986); fails_when=the row waits for ever, waits again on the next read, or says otherwise than before the update
  test("after an update that reads every Note the same: the row waits once, then shows as before", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const { core, dataDir, folderId } = it.on;
    await core.closeMind(it.mindId);
    expect(await homeRow(core, it.mindId, folderId)).toMatchObject(ROW_CHECKED);
    await core.close();

    const updated = startCore(dataDir, { build: "the next build" });
    onTestFinished(() => updated.close());
    expect(await homeRow(updated, it.mindId, folderId)).toMatchObject({
      ...ROW_CHECKED,
      waited: true,
    });
    expect(await homeRow(updated, it.mindId, folderId)).toMatchObject({
      ...ROW_CHECKED,
      waited: false,
    });
  });

  // protects=what frames a Note's results is worked out once and used while storage refuses to keep it, so Home's row says what the Note says (#5195); fails_when=the row waits for as long as the disk is full, or shows Checked
  test("storage refuses what was worked out for the row: it is used all the same", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const { core, dataDir, folderId } = it.on;
    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    await it.client.settled();
    await core.close();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());

    const reopened = startCore(dataDir, { build: "the next build" });
    onTestFinished(() => reopened.close());
    onTestFinished(fillDisk(dataDir, ["mind_reframed_results"]));
    expect(await homeRow(reopened, it.mindId, folderId)).toMatchObject({
      ...rowWaiting(3),
      waited: true,
    });
    expect(await homeRow(reopened, it.mindId, folderId)).toMatchObject({
      ...rowWaiting(3),
      waited: false,
    });
  });

  // protects=what was kept for a Note's row and can't be read is logged with the Note's id and worked out again, never read as nothing needing a new check (#3986); fails_when=the row shows Checked, waits for ever, or nothing is logged
  test("what was kept for the row can't be read: it is logged and worked out again", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const { core, dataDir, folderId } = it.on;
    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    await it.client.settled();
    await core.close();
    inDatabase(dataDir, (db) => {
      db.run("UPDATE mind_reframed_results SET results = ? WHERE mind_id = ?", ["{", it.mindId]);
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());

    const reopened = startCore(dataDir);
    onTestFinished(() => reopened.close());
    expect(await homeRow(reopened, it.mindId, folderId)).toMatchObject({
      ...rowWaiting(3),
      waited: true,
    });
    expect(logged.mock.calls.map(([error]) => String(error))).toContainEqual(
      expect.stringContaining(`Mind ${it.mindId}: what was kept`),
    );
    expect(await homeRow(reopened, it.mindId, folderId)).toMatchObject({ waited: false });
  });

  // protects=reading one open Note's frames failing costs only that Note's row, which waits and is tried again on a later read, while every other row keeps its state (#3986); fails_when=the whole batch of rows fails, the failing Note's row shows Checked, or it is never tried again
  test("one open Note's frames can't be read: only its row waits, and a later read tries again", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const other = await checkedNote(it.on, OUTSIDE, ["## Pellin", CEDAR].join("\n\n"), "Pellin");
    const { core } = it.on;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());

    readingIs("fails");
    retype(it.client, "heading", "Larkmoor", "Larkmoor North");
    await it.client.settled();
    const read = await core.readMindContents([it.mindId, other.mindId]);
    expect(read.map(({ mindId, judged }) => [mindId, judged === null])).toEqual([
      [it.mindId, true],
      [other.mindId, false],
    ]);
    expect(logged.mock.calls.map(([error]) => String(error))).toContainEqual(
      expect.stringContaining(`Mind ${it.mindId}:`),
    );

    laterBuild.reading = "as-built";
    expect(await homeRow(core, it.mindId, it.on.folderId)).toMatchObject(rowWaiting(3));
  });

  test("an open Note whose changes storage refuses and whose frames can't be read: three tries, then its row waits", async () => {
    const it = await checkedNote(await harbours(), OUTSIDE, SECTIONS);
    const { core, dataDir } = it.on;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    const failures = () =>
      logged.mock.calls.filter(([error]) => {
        const said = String(error);
        return said.startsWith(`Error: Mind ${it.mindId}:`) && said.includes("frames for Home");
      }).length;

    readingIs("fails");
    const mend = refuseWrites(dataDir);
    try {
      retype(it.client, "heading", "Larkmoor", "Larkmoor North");
      await it.client.settled();
      expect((await core.unsavedChanges())?.mindIds).toEqual([it.mindId]);
      for (let read = 0; read < 5; read++) {
        const [row] = await core.readMindContents([it.mindId]);
        expect(row?.judged).toBeNull();
      }
      expect(failures()).toBe(3);
    } finally {
      mend();
    }

    laterBuild.reading = "as-built";
    const window = await connectToMind(core, it.mindId);
    retype(window, "heading", "Pellin", "Pellin Bay");
    await window.settled();
    expect(await homeRow(core, it.mindId, it.on.folderId)).toMatchObject(rowWaiting(5));
  });
});

describe("a mark's record of what it was judged with, as builds read and write it", () => {
  const RAW = {
    id: "check-1",
    request: "request-1",
    action: "check-against-documents",
    state: "supported",
    reason: null,
    detail: null,
    text: ALDER,
    evidence: null,
    says: null,
    unsupported: null,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-11-30T10:00:00.000Z",
  };
  const shownWith = (check: ClaimCheckAttributes, now: JudgedWith | null) =>
    shownAs(
      claimCheckShown(check, {
        footing: "not-yet-known",
        text: ALDER,
        versions: new Map(),
        folderId: null,
        scope: null,
        judgedWith: () => now,
      }),
    );
  const read = (judgedWith: unknown) => {
    const check = readClaimCheck({ ...RAW, judgedWith });
    if (!check) throw new Error("The mark wasn't read.");
    return check;
  };

  // protects=a file check's record from before #3986, a plain fingerprint, still reads as the file it was judged on, so verified files keep their re-check (#3986); fails_when=an older mark's fingerprint is lost or read as something else
  test("a record from before, a plain fingerprint, reads as the file it was judged on", () => {
    const check = read("a-fingerprint");
    expect(check.judgedWith).toEqual({ file: "a-fingerprint" });
    expect(shownWith(check, { file: "a-fingerprint" })).toBe("supported");
    expect(shownWith(check, { file: "another" })).toBe("needs-recheck (context)");
  });

  // protects=a kind of record this build doesn't work out, as a later build may add, survives a read and a write-back and asks for no new check here, while the kinds it knows still do (#3986); fails_when=a write-back drops a kind it doesn't know, or that kind flips the mark
  test("a kind this build doesn't know survives a read and a write-back, and flips nothing", () => {
    const check = read({ framing: "judged-framing", workbookRows: "judged-rows" });
    const written = readClaimCheck(JSON.parse(JSON.stringify(keepCheckAsView(check))));
    expect(written?.judgedWith).toEqual({
      framing: "judged-framing",
      workbookRows: "judged-rows",
    });
    expect(shownWith(check, { framing: "judged-framing" })).toBe("supported");
    expect(shownWith(check, { framing: "framed-otherwise" })).toBe("needs-recheck (context)");
  });

  // protects=a record no build could have written leaves the mark and its verdict as a mark with no record: kept (#3986); fails_when=a malformed record drops the mark, or flips it
  test.each([[3], [""], [null], [{ framing: 3 }], [{}]])(
    "a record that reads as nothing, %j, leaves the mark standing",
    (judgedWith) => {
      const check = read(judgedWith);
      expect(check.judgedWith).toBeUndefined();
      expect(shownWith(check, { framing: "anything" })).toBe("supported");
    },
  );
});

describe("a sentence checked on its own", () => {
  /** The sections' Note, with the Alder line checked on its own, as the User selects it and presses Check. */
  async function alderChecked() {
    const on = await harbours();
    const { mindId } = structured<{ mindId: string }>(
      await on.agent.callTool({
        name: "create_mind",
        arguments: { title: "Harbour notes", folderId: on.folderId, markdown: SECTIONS },
      }),
    );
    const client = await connectToMind(on.core, mindId);
    await client.settled();
    const blockId = String(blockOf(client, "paragraph", ALDER).getAttribute(BLOCK_ID_ATTRIBUTE));
    const check = async (part?: CheckSentencesInput["part"]) => {
      const before = on.calls.length;
      const result = await on.core.checkSentences({
        requestId: randomUUID(),
        mindId,
        action: "check-against-documents",
        from: { blockId, offset: 0 },
        to: { blockId, offset: ALDER.length },
        ...(part && { part }),
      });
      expect(result.kind).toBe("checked");
      await client.settled();
      return on.calls
        .slice(before)
        .filter((call) => isCheckRun(call) && call.fresh)
        .map(sentenceOf);
    };
    expect(await check()).toEqual([ALDER]);
    return { on, mindId, client, check };
  }

  // protects=a sentence checked on its own records what frames it, so its heading edited asks a new check of it and another section's doesn't (#3986); fails_when=its mark lands with no record, a heading edit leaves it Supported, or another heading's edit flips it
  test("records what frames it, and its heading edited asks for a new check", async () => {
    const { on, mindId, client } = await alderChecked();
    expect([...storedChecks(client)].map(([text, check]) => [text, check.judgedWith])).toEqual([
      [ALDER, { framing: expect.any(String) }],
    ]);

    retype(client, "heading", "Pellin", "Pellin Harbour");
    expect((await seenIn(on, mindId, client, "en")).marks).toEqual({ [ALDER]: "supported" });
    retype(client, "heading", "Larkmoor", "Larkmoor North");
    expect((await seenIn(on, mindId, client, "en")).marks).toEqual({
      [ALDER]: "needs-recheck (context)",
    });
  });

  // protects=Check anyway on the part of a sentence its check left out, after its heading changed, judges the whole sentence again under the new heading and records that, so the sentence no longer asks a new check (#3986); fails_when=the part's check keeps the record from before the heading edit and the sentence still shows Needs re-check, or only the part is judged
  test("its left-out part checked after its heading changed: the whole sentence is judged under the new heading", async () => {
    const { on, mindId, client, check } = await alderChecked();
    const view = ALDER.indexOf("each");
    rewriteChecks(client, (each) => {
      const [whole] = each.parts ?? [];
      if (!whole) throw new Error("The check has no part.");
      return {
        ...each,
        parts: [
          { ...whole, span: { start: 0, end: view } },
          {
            span: { start: view, end: ALDER.length },
            kind: "opinion",
            verdict: null,
            evidence: [],
            says: null,
            unsupported: null,
            calculation: null,
            reason: null,
            detail: null,
            versions: [],
            excluded: [],
            citedCaseUnchecked: false,
            citedCaseFound: false,
          },
        ],
      };
    });
    retype(client, "heading", "Larkmoor", "Larkmoor North");
    expect((await seenIn(on, mindId, client, "en")).marks).toEqual({
      [ALDER]: "needs-recheck (context)",
    });
    const before = storedChecks(client).get(ALDER);
    if (!before) throw new Error("The Alder line has no check.");

    expect(await check({ id: before.id, span: { start: view, end: ALDER.length } })).toEqual([
      ALDER,
    ]);
    expect((await seenIn(on, mindId, client, "en")).marks).toEqual({ [ALDER]: "supported" });
    expect(storedChecks(client).get(ALDER)?.judgedWith).not.toEqual(before.judgedWith);
  });
});

/** A Note of `markdown` checked by the User's own AI: the frame each sentence was handed with. */
async function handedOut(markdown: string) {
  const on = await harbours();
  const { mindId } = structured<{ mindId: string }>(
    await on.agent.callTool({
      name: "create_mind",
      arguments: { title: "Harbour notes", folderId: on.folderId, markdown },
    }),
  );
  const client = await connectToMind(on.core, mindId);
  await client.settled();
  const { frames } = await outsideCheck(on, mindId);
  await client.settled();
  return { frames, client };
}

describe("the frame the User's own AI is handed with a sentence", () => {
  // protects=the lines above a sentence that its frame holds take the room of 2,000 characters, and its own section's prose, which an ordinary paragraph's frame doesn't hold, takes none: the Note's and an enclosing section's opening lines reach it past a long section (#3986); fails_when=the sentence's own section's prose uses up the room and its frame lacks the opening line
  test.each([
    ["the Note's opening line", OPENED_LONG],
    ["an H1's opening line", UNDER_LONG_H2],
  ])("%s, past 2,000 characters of the sentence's own section's prose", async (_, markdown) => {
    const { frames } = await handedOut(markdown);
    expect(frames.get(ALDER)?.opening).toContain(USD);
  });

  // protects=a list's own section's lines lead into it, so they take the room first, nearest first, and a list after 2,000 characters of them is framed and recorded in `frame` (#3986, #4873); fails_when=a list's frame or stored digest changes, or its own lines give way to the Note's opening line
  test("a list after 2,000 characters of its own section's prose is framed by them, as before", async () => {
    const { frames, client } = await handedOut(LISTED_LONG);
    expect(frames.get(ALDER)?.above).not.toContain(USD);
    expect(frames.get(ALDER)?.above).toContain(LOG.at(-1));
    expect([...storedChecks(client)].map(([text, check]) => [text, check.judgedWith])).toEqual([
      [ALDER, { frame: "05kT7_rRjl051n7hh19E6T", links: "[]" }],
      [BIRCH, { frame: "05kT7_rRjl051n7hh19E6T", links: "[]" }],
    ]);
  });
});

/** A sentence of a long Note, marked Supported with a record of what framed it. */
function markedLine(text: string): JSONContent {
  const check: ClaimCheckAttributes = {
    id: randomUUID(),
    request: "request-1",
    action: "check-against-documents",
    state: "supported",
    reason: null,
    detail: null,
    providerId: null,
    modelId: "Claude Code",
    text,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-11-30T10:00:00.000Z",
    judgedWith: { framing: "judged-framing" },
  };
  return {
    type: "paragraph",
    attrs: { id: randomUUID() },
    content: [{ type: "text", text, marks: [{ type: CLAIM_CHECK_MARK, attrs: check }] }],
  };
}

describe("a long Note", () => {
  // protects=working out what frames each sentence of a Note reads each of its Blocks once, not the whole Note above each sentence, so a long checked Note's marks keep up with typing (#3986); fails_when=what stands above each sentence is walked to the top of the Note for each one
  test("3,000 checked sentences under 60 headings: each Block is read once to frame them", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Harbour notes" });
    const client = await connectToMind(core, mind.id);
    const blocks = Array.from({ length: 3000 }, (_, n) => [
      ...(n % 50 === 0
        ? [
            {
              type: "heading",
              attrs: { id: randomUUID(), level: 2 },
              content: [{ type: "text", text: `Berths ${n + 1} to ${n + 50}` }],
            },
          ]
        : []),
      markedLine(`The berth numbered ${n + 1} opens each morning at six.`),
    ]).flat();
    writeMind(client, blocks);
    await client.settled();
    const steps = vi.spyOn(Y.XmlElement.prototype, "prevSibling", "get");
    onTestFinished(() => steps.mockRestore());
    const { lines } = await core.judgedWithNow(mind.id);
    expect(Object.keys(lines)).toHaveLength(3000);
    expect(steps.mock.calls.length).toBeLessThanOrEqual(2 * blocks.length);
  });
});
