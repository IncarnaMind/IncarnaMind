/**
 * The count of a reference list's entries a check left out is what is left out now (#4244): read
 * from the lines skipped by their Block as the Note stands, so an entry edited, removed, moved out
 * of the list or checked as a sentence stops counting at once, and a later check that rewrites the
 * record keeps the count. In a Note made from a handed-over file, checked in its conversation on
 * the User's own AI, through the core's public interface.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { buildAgentShim } from "../helpers/agents";
import { heading, note } from "../helpers/minds";
import { ALDRIDGE, BHATIA, COLE, handedNote, PROSE, reader } from "../helpers/referenceLists";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const EDITED = "Dredging at Berth 2 finished in June.";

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
