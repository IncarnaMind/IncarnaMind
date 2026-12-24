/**
 * Which of many Documents share a text with which of many others, by one rule of ./textCopies: for
 * the Documents added since a Note's checks (#993), where asking about each pair on its own read
 * the same texts thousands of times. One index tells how much of a text each of the others holds:
 * of their samples, or, where a text is too short for its sample to rule any out, of their whole
 * texts. A pair's answer is kept while both texts stay, so asking again compares only what is new.
 */
import { createSliceYielder } from "../sliceYielder";
import type { Database } from "../storage";
import type { Fingerprint, HoldingRule, TextVersion } from "./textCopies";
import { heldShare } from "./textShingles";

/** The shingles of the others compared in one go, whose texts are held meanwhile: about 8 MB. */
const GROUP_SHINGLES = 2_000_000;

export interface SharedTextsOptions {
  db: Database;
  rule: HoldingRule;
  keyOf(version: TextVersion): string;
  fingerprintOf(version: TextVersion): Fingerprint;
  /** The shingles of a stored text. */
  read(version: TextVersion): Uint32Array;
}

/** By a Document's id, the others that share its text, by theirs. */
export type SharedTexts = ReadonlyMap<string, ReadonlySet<string>>;

/** The others a text was compared with, and those of them that share it, each by its bit. */
interface Answers {
  compared: bigint;
  sharing: bigint;
}

interface Asked {
  version: TextVersion;
  key: string;
  print: Fingerprint;
  answers: Answers;
}

interface Other {
  key: string;
  bit: bigint;
  print: Fingerprint;
  text(): Uint32Array;
}

function* groupsOf(others: readonly Other[]): Generator<Other[]> {
  let group: Other[] = [];
  let shingles = 0;
  for (const other of others) {
    if (group.length > 0 && shingles + other.print.shingles > GROUP_SHINGLES) {
      yield group;
      group = [];
      shingles = 0;
    }
    group.push(other);
    shingles += other.print.shingles;
  }
  if (group.length > 0) yield group;
}

/** Which of a group's texts hold each hash, by their place in it. */
type HashIndex = Map<number, number[]>;

function addTo(index: HashIndex, hashes: Uint32Array, place: number): void {
  for (const hash of hashes) {
    const places = index.get(hash);
    if (places) places.push(place);
    else index.set(hash, [place]);
  }
}

/** How many of a text's hashes each of the group's texts holds. */
function heldBy(hashes: Uint32Array, index: HashIndex, size: number): Uint32Array {
  const held = new Uint32Array(size);
  for (const hash of hashes) {
    for (const place of index.get(hash) ?? []) held[place] = (held[place] as number) + 1;
  }
  return held;
}

export function createSharedTexts({ db, rule, keyOf, fingerprintOf, read }: SharedTextsOptions) {
  const known = new Map<string, Answers>();
  const bits = new Map<string, bigint>();
  let nextBit = 1n;

  const bitOf = (key: string): bigint => {
    const has = bits.get(key);
    if (has !== undefined) return has;
    const bit = nextBit;
    nextBit <<= 1n;
    bits.set(key, bit);
    return bit;
  };

  const answersOf = (key: string): Answers => {
    const has = known.get(key);
    if (has) return has;
    const answers = { compared: 0n, sharing: 0n };
    known.set(key, answers);
    return answers;
  };

  /** Too short for its sample to rule a text out: the bar for it is at nothing. */
  const comparedWhole = ({ sample }: Fingerprint) => rule.sampleShare(sample.length) <= 0;

  /** Whether the other's length lets it share the text at all. */
  const comparable = (asked: Fingerprint, other: Fingerprint) =>
    asked.shingles >= rule.shortest &&
    other.shingles >= Math.ceil(asked.shingles * rule.share) &&
    other.shingles <= asked.shingles * rule.longest;

  function* compareWith(asked: readonly Asked[], group: readonly Other[]): Generator<void> {
    const samples: HashIndex = new Map();
    for (const [place, { print }] of group.entries()) addTo(samples, print.sample, place);
    const short = asked.filter(({ print }) => comparedWhole(print)).map(({ print }) => print);
    const texts: HashIndex = new Map();
    for (const [place, other] of group.entries()) {
      yield;
      if (short.some((print) => comparable(print, other.print))) addTo(texts, other.text(), place);
    }
    for (const { version, key, print, answers } of asked) {
      yield;
      const near = group.map((other) => other.key !== key && comparable(print, other.print));
      if (!near.includes(true)) continue;
      const whole = comparedWhole(print);
      let text: Uint32Array | undefined;
      const wholeText = () => (text ??= read(version));
      const hashes = whole ? wholeText() : print.sample;
      const held = heldBy(hashes, whole ? texts : samples, group.length);
      for (const [place, other] of group.entries()) {
        if (!near[place]) continue;
        const share = (held[place] as number) / Math.max(1, hashes.length);
        const shares = whole
          ? hashes.length >= rule.shortest && share >= rule.share
          : share >= rule.sampleShare(hashes.length) &&
            heldShare(wholeText(), other.text()) >= rule.share;
        if (shares) answers.sharing |= other.bit;
      }
    }
  }

  const versionsOf = (ids: readonly string[]) =>
    db
      .all<{ id: string; content_hash: string }>(
        `SELECT id, content_hash FROM documents
         WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
           AND content_hash IS NOT NULL`,
        [JSON.stringify(ids)],
      )
      .map((row) => ({ documentId: row.id, contentHash: row.content_hash }));

  /** Those of the others whose text now is there to compare. */
  const othersOf = (ids: readonly string[]) =>
    db
      .all<{ id: string; content_hash: string }>(
        `SELECT d.id, d.content_hash FROM documents d
         JOIN text_fingerprints f ON f.document_id = d.id AND f.content_hash = d.content_hash
           AND f.deleted_at IS NULL
         WHERE d.id IN (SELECT value FROM json_each(?)) AND d.deleted_at IS NULL
           AND d.processing_version != 0`,
        [JSON.stringify(ids)],
      )
      .map((row): TextVersion => ({ documentId: row.id, contentHash: row.content_hash }))
      .map((version) => ({ version, bit: bitOf(keyOf(version)) }));

  const otherText = ({ version, bit }: { version: TextVersion; bit: bigint }): Other => {
    let text: Uint32Array | undefined;
    return {
      key: keyOf(version),
      bit,
      print: fingerprintOf(version),
      text: () => (text ??= read(version)),
    };
  };

  type Compared = ReturnType<typeof othersOf>;

  const missingFor = (version: TextVersion, others: Compared): bigint => {
    const compared = known.get(keyOf(version))?.compared ?? 0n;
    return others.reduce((all, { bit }) => all | bit, 0n) & ~compared;
  };

  function* compareMissing(versions: readonly TextVersion[], others: Compared): Generator<void> {
    const byMissing = new Map<bigint, Asked[]>();
    for (const version of versions) {
      const missing = missingFor(version, others);
      if (missing === 0n) continue;
      yield;
      const key = keyOf(version);
      // A text with no fingerprint yet gets one here, which forgets its answers: they come after.
      const print = fingerprintOf(version);
      const asked = { version, key, print, answers: answersOf(key) };
      const alike = byMissing.get(missing);
      if (alike) alike.push(asked);
      else byMissing.set(missing, [asked]);
    }
    for (const [missing, asked] of byMissing) {
      const left = others.filter(({ bit }) => (bit & missing) !== 0n).map(otherText);
      for (const group of groupsOf(left)) yield* compareWith(asked, group);
      for (const { answers } of asked) answers.compared |= missing;
    }
  }

  /** Each step is little enough to do at once. */
  function* answer(
    documentIds: readonly string[],
    otherIds: readonly string[],
  ): Generator<void, SharedTexts> {
    for (;;) {
      const others = othersOf(otherIds);
      const versions = versionsOf(documentIds);
      yield* compareMissing(versions, others);
      // A text read again between two steps is forgotten, with what was just found of it.
      const forgotten =
        others.some(({ version, bit }) => bits.get(keyOf(version)) !== bit) ||
        versions.some((version) => missingFor(version, others) !== 0n);
      if (forgotten) continue;
      return new Map(
        versions.map((version) => {
          const sharing = known.get(keyOf(version))?.sharing ?? 0n;
          const near = others.filter(({ bit }) => (bit & sharing) !== 0n);
          return [version.documentId, new Set(near.map((other) => other.version.documentId))];
        }),
      );
    }
  }

  let last: Promise<unknown> = Promise.resolve();

  return {
    /** For each of the Documents, those of `others` that share its text, itself aside. */
    among(documentIds: readonly string[], others: readonly string[]): SharedTexts {
      const steps = answer(documentIds, others);
      for (;;) {
        const step = steps.next();
        if (step.done) return step.value;
      }
    },

    /** The same, giving way to other work between slices, one asker after another. */
    amongInSlices(documentIds: readonly string[], others: readonly string[]): Promise<SharedTexts> {
      const asked = last.then(async () => {
        const steps = answer(documentIds, others);
        const giveWay = createSliceYielder();
        for (;;) {
          const step = steps.next();
          if (step.done) return step.value;
          await giveWay();
        }
      });
      last = asked.catch(() => undefined);
      return asked;
    },

    /** For a version whose text was read again or is gone. */
    forget(version: TextVersion): void {
      known.delete(keyOf(version));
      bits.delete(keyOf(version));
    },
  };
}
