/**
 * Which of the Documents added since a Note's checks share a text with those its results rest on
 * (#993), asked of all of them at once. Asking of one pair after another (`sharing`) says what is
 * right: the same answers, for far less reading and comparing.
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createTextCopies, type TextVersion } from "../../src/core/documents/textCopies";
import * as shingling from "../../src/core/documents/textShingles";
import { migrate, openDatabase } from "../../src/core/storage";

vi.mock(import("../../src/core/documents/textShingles"), async (original) => {
  const real = await original();
  return { ...real, heldShare: vi.fn(real.heldShare), shinglesOf: vi.fn(real.shinglesOf) };
});
const textsRead = vi.mocked(shingling.shinglesOf);
const pairsCompared = vi.mocked(shingling.heldShare);

type Language = "en" | "zh";

/** Numbers from 0 to 1, the same for a seed on every run (mulberry32). */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

function writer(random: () => number, language: Language) {
  const token = () =>
    language === "zh"
      ? String.fromCharCode(0x4e00 + Math.floor(random() * 20_000))
      : Array.from({ length: 7 }, () => LETTERS[Math.floor(random() * 26)]).join("");
  return (count: number) => Array.from({ length: count }, token);
}

const textOf = (tokens: readonly string[], language: Language) =>
  tokens.join(language === "zh" ? "" : " ");

function library() {
  const db = openDatabase(":memory:");
  migrate(db);
  const now = () => "2026-12-24T09:00:00.000Z";
  const copies = createTextCopies(db, now);
  let count = 0;
  const store = (id: string, contentHash: string, text: string): TextVersion => {
    db.run(
      `INSERT INTO document_pages (id, document_id, content_hash, page, text, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?, ?)`,
      [crypto.randomUUID(), id, contentHash, text, now(), now()],
    );
    copies.record({ documentId: id, contentHash }, [{ text }]);
    return { documentId: id, contentHash };
  };
  return {
    db,
    copies,
    add(text: string): TextVersion {
      const id = `document-${String(++count).padStart(5, "0")}`;
      db.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, status, processing_version, created_at, updated_at)
         VALUES (?, 'first', ?, 'text', 1, 'ready', 1, ?, ?)`,
        [id, id, now(), now()],
      );
      return store(id, "first", text);
    },
    save(documentId: string, contentHash: string, text: string): TextVersion {
      db.run("UPDATE documents SET content_hash = ? WHERE id = ?", [contentHash, documentId]);
      return store(documentId, contentHash, text);
    },
  };
}

type Library = ReturnType<typeof library>;

/** One pair after another, each as if never asked. */
function byPairs({ db }: Library, added: readonly TextVersion[], others: readonly string[]) {
  const alone = createTextCopies(db, () => "");
  return added.map((version) => [
    version.documentId,
    alone
      .sharing(
        [version],
        others.filter((id) => id !== version.documentId),
        new Set(),
      )
      .sort(),
  ]);
}

const sorted = (shared: ReadonlyMap<string, ReadonlySet<string>>, added: readonly TextVersion[]) =>
  added.map(({ documentId }) => [documentId, [...(shared.get(documentId) ?? [])].sort()]);

const idsOf = (versions: readonly TextVersion[]) => versions.map((each) => each.documentId);

/**
 * Lengths, in shingles, each side of every limit: the shortest text compared (50), where a sample
 * begins to rule texts out (about 400), and a third of and four times each other's.
 */
const LENGTHS = [
  12, 16, 17, 49, 50, 51, 66, 67, 149, 150, 151, 199, 200, 201, 380, 400, 420, 600, 603, 1200, 1600,
  1604, 2400,
];

/** How much of an added text a source holds: about the bar of a third, and well off it. */
const SHARES = [0, 0.1, 0.31, 0.325, 1 / 3, 0.34, 0.36, 0.5, 0.9, 1];

function madeUp(made: Library, seed: number, language: Language) {
  const random = randomFrom(seed);
  const words = writer(random, language);
  const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)] as T;
  const added: TextVersion[] = [];
  const sources: TextVersion[] = [];
  for (let n = 0; n < 9; n++) {
    const length = pick(LENGTHS);
    const text = words(length + 4);
    added.push(made.add(textOf(text, language)));
    for (let each = 0; each < 3; each++) {
      const held = text.slice(0, Math.round(length * pick(SHARES)) + 4);
      const long = Math.round(length * pick([0.33, 1 / 3, 0.34, 1, 2, 3.99, 4, 4.01])) + 4;
      const rest = words(Math.max(0, long - held.length));
      sources.push(made.add(textOf([...held, ...rest], language)));
    }
  }
  sources.push(added[0] as TextVersion);
  return { added, sources };
}

describe("Documents that share a text, all asked at once", () => {
  beforeEach(() => {
    textsRead.mockClear();
    pairsCompared.mockClear();
  });

  // protects=#993's answers stay what comparing each pair said, in every made-up Library, with texts just under and over each limit; fails_when=a text at a limit, or a share at the bar, is told otherwise than by its pair
  test.each(["en", "zh"] as const)("the answers are each pair's own, in %s", async (language) => {
    const made = library();
    const told = { shares: 0, not: 0 };
    for (let seed = 1; seed <= 60; seed++) {
      const { added, sources } = madeUp(made, seed, language);
      const right = byPairs(made, added, idsOf(sources));
      const asked = [idsOf(added), idsOf(sources)] as const;
      expect(sorted(made.copies.sharingAmong(...asked), added), `seed ${seed}`).toEqual(right);
      const again = createTextCopies(made.db, () => "");
      expect(sorted(await again.sharingAmongInSlices(...asked), added)).toEqual(right);
      const shares = right.flatMap(([, others]) => others).length;
      told.shares += shares;
      told.not += added.length * 3 - shares;
    }
    expect(told.shares).toBeGreaterThan(300);
    expect(told.not).toBeGreaterThan(300);
  });

  // protects=an answer goes with the text it was about: a Document added, saved again, read again under the same version or deleted is told as its pair says now; fails_when=an earlier text's answer is given for a later one
  test("a text that changed is compared again", () => {
    const made = library();
    const words = writer(randomFrom(7), "en");
    const base = words(204);
    const [draft, other] = [made.add(textOf(base, "en")), made.add(textOf(words(204), "en"))];
    const source = made.add(textOf([...base.slice(0, 120), ...words(84)], "en"));
    const ask = (added: readonly TextVersion[], sources: readonly TextVersion[]) => {
      const told = sorted(made.copies.sharingAmong(idsOf(added), idsOf(sources)), added);
      expect(told).toEqual(byPairs(made, added, idsOf(sources)));
      return told.map(([, near]) => near);
    };
    expect(ask([draft, other], [source])).toEqual([[source.documentId], []]);

    const second = made.add(textOf([...base.slice(60), ...words(60)], "en"));
    expect(ask([draft, other], [source, second])).toEqual([
      [source.documentId, second.documentId],
      [],
    ]);

    const saved = made.save(source.documentId, "second", textOf(words(204), "en"));
    expect(ask([draft, other], [saved, second])).toEqual([[second.documentId], []]);

    const pages = "UPDATE document_pages SET text = ? WHERE document_id = ?";
    const read = (version: TextVersion, text: string) => {
      made.db.run(pages, [text, version.documentId]);
      made.copies.record(version, [{ text }]);
    };
    read(second, textOf(words(204), "en"));
    read(other, textOf([...base.slice(0, 30), ...words(174)], "en"));
    expect(ask([draft, other], [saved, second])).toEqual([[], []]);
    read(second, textOf(base, "en"));
    expect(ask([draft, other], [saved, second])).toEqual([[second.documentId], []]);

    made.db.run("UPDATE documents SET deleted_at = 'now' WHERE id = ?", [second.documentId]);
    expect(ask([draft, other], [saved, second])).toEqual([[], []]);
  });

  // protects=a Document read again while its text is being compared is still told as the pair says now; fails_when=the answer found before is lost and it says that nothing is shared
  test.each(["the Document added", "the source"] as const)(
    "%s read again meanwhile is compared again",
    async (again) => {
      const made = library();
      const words = writer(randomFrom(5), "en");
      const base = words(204);
      const added = made.add(textOf(base, "en"));
      const source = made.add(textOf([...base.slice(0, 150), ...words(54)], "en"));
      const copies = createTextCopies(made.db, () => "");
      const reading = again === "the source" ? source : added;
      const text = textOf([...base.slice(0, 180), ...words(24)], "en");
      const real = textsRead.getMockImplementation();
      if (!real) throw new Error("Nothing reads a text.");
      textsRead.mockImplementationOnce((units) => {
        const before = real(units);
        made.db.run("UPDATE document_pages SET text = ? WHERE document_id = ?", [
          text,
          reading.documentId,
        ]);
        copies.record(reading, [{ text }]);
        return before;
      });
      const told = await copies.sharingAmongInSlices([added.documentId], [source.documentId]);
      expect(sorted(told, [added])).toEqual([[added.documentId, [source.documentId]]]);
      expect(sorted(told, [added])).toEqual(byPairs(made, [added], [source.documentId]));
    },
  );

  /** What asking cost: how often a text was read, and how often two were compared in full. */
  const workOf = (ask: () => unknown) => {
    textsRead.mockClear();
    pairsCompared.mockClear();
    ask();
    return { read: textsRead.mock.calls.length, compared: pairsCompared.mock.calls.length };
  };

  // protects=opening or typing in a checked Note doesn't hold the core: 200 short Documents added since checks that rest on 50 are 10,000 pairs, whose texts were read once a pair; fails_when=a text is read more than once, or an unchanged Library is compared again
  test("many short Documents take one reading of each text, and none when asked again", () => {
    const made = library();
    const words = writer(randomFrom(11), "en");
    const make = (count: number, length: number) =>
      Array.from({ length: count }, () => made.add(textOf(words(length), "en")));
    const [added, sources] = [make(200, 160), make(50, 160)];
    const copies = createTextCopies(made.db, () => "");
    const ask = (documents: readonly TextVersion[], others: readonly TextVersion[]) => () =>
      copies.sharingAmong(idsOf(documents), idsOf(others));

    expect(workOf(ask(added, sources))).toEqual({ read: 250, compared: 0 });
    expect(workOf(ask(added, sources))).toEqual({ read: 0, compared: 0 });
    expect(workOf(ask(added, sources.slice(1)))).toEqual({ read: 0, compared: 0 });
    const [newest] = make(1, 160);
    if (!newest) throw new Error("No Document.");
    expect(workOf(ask([...added, newest], sources))).toEqual({ read: 51, compared: 0 });
  });

  // protects=long texts are told apart by their samples, and only those alike are read; fails_when=every pair of long texts is read and compared in full
  test("only long texts whose samples are alike are read and compared", () => {
    const made = library();
    const words = writer(randomFrom(13), "en");
    const base = words(1_200);
    const sources = Array.from({ length: 12 }, () => made.add(textOf(words(1_200), "en")));
    sources.push(made.add(textOf(base, "en")));
    const added = Array.from({ length: 30 }, () => made.add(textOf(words(1_200), "en")));
    added.push(made.add(textOf([...base.slice(0, 900), ...words(300)], "en")));
    const copies = createTextCopies(made.db, () => "");
    expect(workOf(() => copies.sharingAmong(idsOf(added), idsOf(sources)))).toEqual({
      read: 2,
      compared: 1,
    });
  });
});
