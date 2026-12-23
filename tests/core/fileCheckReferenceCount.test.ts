/**
 * The count of a reference list's entries a check left out is what is left out now (#4244): read
 * from the lines skipped by their Block as the Note stands, so an entry edited, removed, moved out
 * of the list or checked as a sentence stops counting at once, and a later check that rewrites the
 * record keeps the count. An entry the User edits while the model answers, or after, is left out
 * only with the words the model was shown, and the Check still ends: every line the page held is
 * given back with its answer, or when no answer comes. In a Note made from a handed-over file,
 * checked in its conversation on the User's own AI, through the core's public interface.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { UsageEventMessage } from "../../src/core/adapters";
import { buildAgentShim } from "../helpers/agents";
import { heading, note } from "../helpers/minds";
import {
  ALDRIDGE,
  type Answer,
  BHATIA,
  COLE,
  every,
  handedNote,
  PROSE,
  reader,
  type Seen,
  type Unanswered,
} from "../helpers/referenceLists";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const EDITED = "Dredging at Berth 2 finished in June.";
/** A sentence the User writes into an entry. */
const ADDED = "The harbour handled 511 vessels in 2025.";

/** Where the Block `id` sits in `blocks`. */
function placeOf(blocks: Y.XmlFragment, id: string): number {
  const at = blocks
    .toArray()
    .findIndex((each) => each instanceof Y.XmlElement && each.getAttribute("id") === id);
  if (at < 0) throw new Error(`No Block ${id}.`);
  return at;
}

/** A paragraph Block `id` saying `text`. */
function paragraph(id: string, text: string): Y.XmlElement {
  const element = new Y.XmlElement("paragraph");
  element.setAttribute("id", id);
  element.insert(0, [new Y.XmlText(text)]);
  return element;
}

/** Rewrites the Block `id` of `blocks` to say `text`, in place. */
function rewrite(blocks: Y.XmlFragment, id: string, text: string): void {
  const element = blocks.get(placeOf(blocks, id));
  if (!(element instanceof Y.XmlElement)) throw new Error(`No Block ${id}.`);
  element.delete(0, element.length);
  element.insert(0, [new Y.XmlText(text)]);
}

/** Of `lines`, those `entry` holds. */
const linesOf = (entry: string, lines: readonly string[]) =>
  lines.filter((line) => entry.includes(line));

/** The ids of the harbour report's entries, then of its list's heading. */
type EntryIds = [aldridge: string, bhatia: string, cole: string, references: string];
type WhileAnswering = (blocks: Y.XmlFragment, ids: EntryIds) => void;

/**
 * A Note of the harbour report with its three entries, for its conversation to check, the model
 * naming every Block it is asked about; with `whileAnswering`, the User makes that change to the
 * Note's Blocks while the model answers its first question about them. `options` are
 * `handedNote`'s.
 */
async function answeredWhile(
  whileAnswering: WhileAnswering,
  options: Parameters<typeof handedNote>[2] = {},
) {
  const entries = [ALDRIDGE, BHATIA, COLE].map((line) => note(line));
  const references = heading(1, "References");
  const ids = [...entries, references].map((each) => String(each.attrs?.id)) as EntryIds;
  let edit: (() => Promise<void>) | null = null;
  const handed = await handedNote(
    [heading(1, "Harbour report"), ...PROSE.map((line) => note(line)), references, ...entries],
    async (asked) => {
      const now = edit;
      edit = null;
      await now?.();
      return every(asked);
    },
    options,
  );
  edit = () => handed.change((blocks) => whileAnswering(blocks, ids));
  return { handed, ids };
}

/** What the last `report_check` of a check's runs gave. */
const lastReport = ({ steps }: Seen) =>
  (steps as { name: string; given: unknown }[]).filter(({ name }) => name === "report_check").at(-1)
    ?.given;

/** A report that ends a check gives the model the check's counts and what the User should look at. */
const CHECKED = expect.objectContaining({ counts: expect.anything(), toLook: expect.anything() });

/** The checks of the Note's conversation the usage data counted, and how each ended. */
const checkRuns = (usage: readonly UsageEventMessage[]) =>
  usage.filter(({ event }) => event === "check_run").map(({ properties }) => properties);

/**
 * A Note of the harbour report with its three entries, checked once in its conversation; with
 * `modelSetUp`, the User has a model of their own set up too.
 */
async function checked({ modelSetUp = false } = {}) {
  const references = heading(1, "References");
  const prose = PROSE.map((line) => note(line));
  const entries = [ALDRIDGE, BHATIA, COLE].map((line) => note(line));
  const handed = await handedNote(
    [heading(1, "Harbour report"), ...prose, references, ...entries],
    undefined,
    { modelSetUp },
  );
  expect(await handed.ask()).toMatchObject({ state: "landed" });
  expect(handed.seen.asked).toEqual([ALDRIDGE, BHATIA, COLE]);
  expect(handed.counts().leftOut).toBe(3);
  const [aldridge, bhatia, cole] = entries.map((each) => String(each.attrs?.id));
  const dredging = String(prose[1]?.attrs?.id);
  if (!aldridge || !bhatia || !cole) throw new Error("The entries weren't made.");
  handed.seen.asked.length = 0;
  handed.seen.drawn.length = 0;
  const ids = { references: String(references.attrs?.id), dredging, aldridge, bhatia, cole };
  return { handed, ids };
}

describe("the entries left out are counted as the Note stands (#4244)", () => {
  // protects=an entry edited into prose or removed stops counting at once, and an entry left alone, with no other beside it, is to check again; fails_when=the card keeps the count of the last check, or a lone entry stays skipped
  test("an entry edited into prose or removed stops counting at once", async () => {
    const { handed, ids } = await checked();
    try {
      const prose = "The harbour kept this record. Journal of Maritime Studies, 3(2), 5-9.";
      await handed.change((blocks) => rewrite(blocks, ids.cole, prose));
      expect(handed.counts().leftOut).toBe(2);

      await handed.change((blocks) => blocks.delete(placeOf(blocks, ids.bhatia), 1));
      const { leftOut, counted } = handed.counts();
      expect(leftOut).toBe(0);
      expect(linesOf(ALDRIDGE, counted).length).toBeGreaterThan(0);
    } finally {
      handed.close();
    }
  }, 60_000);

  // protects=an entry edited into prose between two others is read as going on from the entry before it, which is counted while its own Block is still left out, and the edited Block is checked; fails_when=the card drops an entry whose Block is still left out
  test("an entry edited into prose between two others keeps the one before it counted", async () => {
    const entries = [ALDRIDGE, BHATIA, COLE].map((line) => note(line));
    const handed = await handedNote(
      [
        heading(1, "Harbour report"),
        ...PROSE.map((line) => note(line)),
        heading(1, "References"),
        ...entries,
      ],
      reader,
    );
    try {
      expect(await handed.ask()).toMatchObject({ state: "landed" });
      expect(handed.counts().leftOut).toBe(3);
      await handed.change((blocks) => rewrite(blocks, String(entries[1]?.attrs?.id), EDITED));
      expect(handed.counts().leftOut).toBe(2);

      handed.seen.drawn.length = 0;
      expect(await handed.ask()).toMatchObject({ state: "landed" });
      expect(handed.seen.drawn).toEqual([EDITED]);
      const { leftOut, counted, marked } = handed.counts();
      expect(marked).toContain(EDITED);
      expect(linesOf(ALDRIDGE, counted)).toEqual([]);
      expect(leftOut).toBe(2);
    } finally {
      handed.close();
    }
  }, 60_000);

  // protects=in a Note's conversation too, an entry an earlier check judged as a sentence loses its mark when a check of every sentence again leaves it out; fails_when=its lines stay marked "not found" and are counted as left out
  test("checking again leaves out entries an earlier check judged, their old marks gone", async () => {
    let named: Answer = () => undefined;
    const handed = await handedNote(
      [
        heading(1, "Harbour report"),
        ...PROSE.map((line) => note(line)),
        heading(1, "References"),
        ...[ALDRIDGE, BHATIA, COLE].map((line) => note(line)),
      ],
      (asked) => named(asked),
    );
    try {
      expect(await handed.ask()).toMatchObject({ state: "landed" });
      expect(linesOf(ALDRIDGE, handed.counts().marked).length).toBeGreaterThan(0);
      expect(handed.counts().leftOut).toBe(0);

      named = every;
      handed.seen.again = true;
      expect(await handed.ask()).toMatchObject({ state: "landed" });
      const { leftOut, marked, counted } = handed.counts();
      expect(leftOut).toBe(3);
      expect(linesOf([ALDRIDGE, BHATIA, COLE].join(" "), marked)).toEqual([]);
      expect(marked).toEqual(expect.arrayContaining(PROSE));
      expect(counted).toEqual(PROSE);
    } finally {
      handed.close();
    }
  }, 60_000);

  // protects=an entry moved out of the list with its id kept is no longer left out: counted, and checked by the next check; fails_when=a Block moved above the heading stays skipped by its id
  test("an entry moved above the list's heading is counted and checked again", async () => {
    const { handed, ids } = await checked();
    try {
      expect(linesOf(BHATIA, handed.counts().counted)).toEqual([]);
      await handed.change((blocks) => {
        blocks.delete(placeOf(blocks, ids.bhatia), 1);
        blocks.insert(placeOf(blocks, ids.references), [paragraph(ids.bhatia, BHATIA)]);
      });
      const { leftOut, counted } = handed.counts();
      expect(leftOut).toBe(2);
      expect(linesOf(BHATIA, counted).length).toBeGreaterThan(0);

      expect(await handed.ask()).toMatchObject({ state: "landed" });
      expect(handed.seen.asked).toEqual([]);
      expect(linesOf(BHATIA, handed.seen.drawn).length).toBeGreaterThan(0);
      expect(linesOf(BHATIA, handed.counts().marked).length).toBeGreaterThan(0);
      expect(handed.counts().leftOut).toBe(2);
    } finally {
      handed.close();
    }
  }, 60_000);

  // protects=a later check that rewrites the record, here the User's own model checking the whole Note, keeps the count of what is still left out; fails_when=the card drops to 0 though the entries are still left out
  test("a later check by the User's own model keeps the count", async () => {
    const { handed, ids } = await checked({ modelSetUp: true });
    try {
      await handed.change((blocks) => rewrite(blocks, ids.dredging, EDITED));
      const result = await handed.core.checkMind({
        requestId: randomUUID(),
        mindId: handed.mindId,
        mode: "all",
      });
      expect(result).toMatchObject({ kind: "checked" });
      await handed.client.settled();
      const { leftOut, counted } = handed.counts();
      expect(linesOf(ALDRIDGE, counted)).toEqual([]);
      expect(leftOut).toBe(3);
    } finally {
      handed.close();
    }
  }, 60_000);

  // protects=a sentence the User writes into an entry while the model answers about it is checked with its entry on that run, as before #4244, and the entries the User left alone are still left out; fails_when=the sentence, never shown to the model, is left out with the entry the model named
  test("a sentence written into an entry while the model answers is checked with its entry", async () => {
    const { handed } = await answeredWhile((blocks, [aldridge]) =>
      rewrite(blocks, aldridge, `${ALDRIDGE} ${ADDED}`),
    );
    try {
      expect(await handed.ask()).toMatchObject({ state: "landed" });
      expect(handed.seen.asked).toEqual([ALDRIDGE, BHATIA, COLE]);
      expect(handed.seen.drawn).toContain(ADDED);
      expect(linesOf(ALDRIDGE, handed.seen.drawn).length).toBeGreaterThan(0);
      const { leftOut, counted, marked } = handed.counts();
      expect(marked).toContain(ADDED);
      expect(leftOut).toBe(2);
      expect(linesOf(`${BHATIA} ${COLE}`, counted)).toEqual([]);
    } finally {
      handed.close();
    }
  }, 60_000);

  // protects=an entry the User deletes while the model answers about it is passed over, and the entries left are left out; fails_when=the report is refused or throws, or the entries left are checked
  test("an entry deleted while the model answers is passed over", async () => {
    const { handed } = await answeredWhile((blocks, [, bhatia]) =>
      blocks.delete(placeOf(blocks, bhatia), 1),
    );
    try {
      expect(await handed.ask()).toMatchObject({ state: "landed" });
      expect(handed.seen.drawn).toEqual(["Harbour report", ...PROSE, "References"]);
      const { leftOut, counted } = handed.counts();
      expect(leftOut).toBe(2);
      expect(counted).toEqual(PROSE);
    } finally {
      handed.close();
    }
  }, 60_000);

  // protects=an entry the User edits after its check stays left out no longer than it says what the model was shown: counted at once and checked whole by the next check, though most of its sentences are unchanged; fails_when=its unchanged sentences stay left out while the sentence added is checked alone
  test("an entry edited after its check is checked again whole", async () => {
    const { handed, ids } = await checked();
    try {
      await handed.change((blocks) => rewrite(blocks, ids.aldridge, `${ALDRIDGE} ${ADDED}`));
      const edited = handed.counts();
      expect(edited.leftOut).toBe(2);
      expect(edited.counted).toContain(ADDED);
      expect(linesOf(ALDRIDGE, edited.counted).length).toBeGreaterThan(0);

      expect(await handed.ask()).toMatchObject({ state: "landed" });
      const { drawn } = handed.seen;
      expect(drawn).toEqual([...linesOf(ALDRIDGE, drawn), ADDED]);
      expect(drawn).toContain("Coastal Sediment Record.");
      const { leftOut, marked } = handed.counts();
      expect(marked).toEqual(expect.arrayContaining(drawn));
      expect(leftOut).toBe(2);
    } finally {
      handed.close();
    }
  }, 60_000);

  // protects=an entry the User checks as a sentence on its own is checked, marked and counted like any sentence with a result, no longer as left out; fails_when=the one-sentence check leaves its lines skipped by their Block, or the card keeps counting it as left out
  test("an entry checked on its own is marked and stops counting", async () => {
    const { handed, ids } = await checked();
    try {
      const result = await handed.core.checkSentences({
        requestId: "req-entry",
        mindId: handed.mindId,
        from: { blockId: ids.aldridge, offset: 0 },
        to: { blockId: ids.aldridge, offset: ALDRIDGE.length },
        action: "check-against-documents",
      });
      expect(result).toMatchObject({ kind: "checked" });
      await handed.client.settled();
      const { leftOut, marked, counted } = handed.counts();
      expect(linesOf(ALDRIDGE, handed.seen.drawn).length).toBeGreaterThan(0);
      expect(linesOf(ALDRIDGE, marked)).toEqual(linesOf(ALDRIDGE, handed.seen.drawn));
      expect(linesOf(ALDRIDGE, counted).length).toBeGreaterThan(0);
      expect(leftOut).toBe(2);
    } finally {
      handed.close();
    }
  }, 60_000);
});

const WORD = ALDRIDGE.replace("Coastal Sediment Record", "Harbour Dredge Log");

/** The User's edits while the model answers, and lines of the edited entries checked on that run. */
const EDITS: { name: string; edit: WhileAnswering; checked: string[] }[] = [
  {
    name: "a word changed",
    edit: (blocks, [aldridge]) => rewrite(blocks, aldridge, WORD),
    checked: ["Harbour Dredge Log."],
  },
  {
    name: "an entry deleted",
    edit: (blocks, [, bhatia]) => blocks.delete(placeOf(blocks, bhatia), 1),
    checked: [],
  },
  {
    name: "two entries merged",
    edit: (blocks, [aldridge, bhatia]) => {
      blocks.delete(placeOf(blocks, bhatia), 1);
      rewrite(blocks, aldridge, `${ALDRIDGE} ${BHATIA}`);
    },
    checked: ["Coastal Sediment Record.", "Harbour Dredging Survey."],
  },
  {
    name: "an entry moved out of the list",
    edit: (blocks, [, bhatia, , references]) => {
      blocks.delete(placeOf(blocks, bhatia), 1);
      blocks.insert(placeOf(blocks, references), [paragraph(bhatia, BHATIA)]);
    },
    checked: ["Harbour Dredging Survey."],
  },
  {
    name: "a sentence added",
    edit: (blocks, [aldridge]) => rewrite(blocks, aldridge, `${ALDRIDGE} ${ADDED}`),
    checked: ["Coastal Sediment Record.", ADDED],
  },
];

/** How a run leaves a question unanswered, as the test's name says it. */
const UNANSWERED: Record<Unanswered, string> = {
  leave: "walks away",
  fail: "fails",
  stop: "is stopped",
};

describe("a Check whose entries the User edits while the model answers ends finished (#4244)", () => {
  for (const { name, edit, checked } of EDITS) {
    // protects=every line a page asked about holds is given back with its answer, the edited entry's old lines too, so the entry is checked on that run and the Check ends: the last report gives its counts, and it is counted as done; fails_when=the old lines stay held, the last report gives no counts and the Check is never finished
    test(`in the Note's conversation, ${name}`, async () => {
      const usage: UsageEventMessage[] = [];
      const { handed } = await answeredWhile(edit, { usage });
      try {
        expect(await handed.ask()).toMatchObject({ state: "landed" });
        expect(handed.seen.asked).toEqual([ALDRIDGE, BHATIA, COLE]);
        expect(handed.seen.drawn).toEqual(expect.arrayContaining(checked));
        expect(lastReport(handed.seen)).toEqual(CHECKED);
        expect(checkRuns(usage)).toEqual([
          expect.objectContaining({ started_by: "conversation", outcome: "done" }),
        ]);
      } finally {
        handed.close();
      }
    }, 60_000);
  }

  for (const [unanswered, how] of Object.entries(UNANSWERED) as [Unanswered, string][]) {
    // protects=a question the run never answers, its entry edited meanwhile, holds none of its lines after the run: the next check asks about the list again and ends; fails_when=a line stays held, so the next check never asks about its entry or never ends
    test(`a question never answered holds nothing after it: the run ${how}`, async () => {
      const usage: UsageEventMessage[] = [];
      const { handed } = await answeredWhile(
        (blocks, [aldridge]) => rewrite(blocks, aldridge, WORD),
        {
          unanswered,
          usage,
        },
      );
      try {
        await handed.ask();
        expect(handed.seen.asked).toEqual([ALDRIDGE, BHATIA, COLE]);
        expect(handed.counts().leftOut).toBe(0);
        handed.seen.asked.length = 0;
        handed.seen.steps.length = 0;

        expect(await handed.ask()).toMatchObject({ state: "landed" });
        expect(handed.seen.asked).toEqual([WORD, BHATIA, COLE]);
        expect(lastReport(handed.seen)).toEqual(CHECKED);
        expect(handed.counts().leftOut).toBe(3);
        expect(checkRuns(usage).at(-1)).toMatchObject({ outcome: "done" });
      } finally {
        handed.close();
      }
    }, 60_000);
  }
});
