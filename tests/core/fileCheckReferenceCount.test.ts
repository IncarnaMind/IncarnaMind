/**
 * The count of a reference list's entries a check left out is what is left out now (#4244): read
 * from the lines skipped by their Block as the Note stands, so an entry edited, removed, moved out
 * of the list or checked as a sentence stops counting at once, and a later check that rewrites the
 * record keeps the count. An entry the User edits while the model answers, or after, is left out
 * only with the words the model was shown. In a Note made from a handed-over file, checked in its
 * conversation on the User's own AI, through the core's public interface.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { buildAgentShim } from "../helpers/agents";
import { heading, note } from "../helpers/minds";
import {
  ALDRIDGE,
  BHATIA,
  COLE,
  every,
  handedNote,
  PROSE,
  reader,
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

/**
 * A Note of the harbour report with its three entries, for its conversation to check, the model
 * naming every Block it is asked about; with `whileAnswering`, the User makes that change to the
 * Note's Blocks, by the entries' ids, while the model answers its first question about them.
 */
async function answeredWhile(whileAnswering: (blocks: Y.XmlFragment, ids: string[]) => void) {
  const entries = [ALDRIDGE, BHATIA, COLE].map((line) => note(line));
  const ids = entries.map((each) => String(each.attrs?.id));
  let edit: (() => Promise<void>) | null = null;
  const handed = await handedNote(
    [
      heading(1, "Harbour report"),
      ...PROSE.map((line) => note(line)),
      heading(1, "References"),
      ...entries,
    ],
    async (asked) => {
      const now = edit;
      edit = null;
      await now?.();
      return every(asked);
    },
  );
  edit = () => handed.change((blocks) => whileAnswering(blocks, ids));
  return { handed, ids };
}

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
      rewrite(blocks, aldridge ?? "", `${ALDRIDGE} ${ADDED}`),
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
      blocks.delete(placeOf(blocks, bhatia ?? ""), 1),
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
