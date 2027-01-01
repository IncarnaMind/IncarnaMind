/**
 * Copies of a checked file by their text (#2216): a Document is one when it
 * holds nearly all of the checked file's text, whatever its format or bytes,
 * so a resaved Word file, a PDF printed from it or a bundle holding it isn't
 * read as evidence for the file's own claims.
 *
 * The measure is containment (Broder, "On the resemblance and containment of
 * documents", 1997): the share of the checked text's shingles, runs of five
 * tokens, that the other Document's text holds too. It is worked out on this
 * computer from the text processing stores, with no model, and the same two
 * texts always give the same share. A token is a word, or one Chinese or
 * Japanese character, so nothing depends on spaces between words or on the
 * platform's word segmenter.
 *
 * Each version's fingerprint is stored with its text: how many distinct
 * shingles it has, and the one in eight whose hash ends in three zero bits (a
 * fixed-rate sample, as FracMinHash takes, so samples of texts of any length
 * compare). A check compares samples to find the few Documents that may hold
 * the checked text, then decides each by the exact share, from both stored texts.
 */
import { ownPart } from "../../shared/pictureText";
import type { UnitText } from "../../shared/units";
import type { Database } from "../storage";
import { earliestReadAlike } from "./readAlike";
import { createSharedTexts } from "./sharedTexts";
import { heldShare, sampleBytes, sampleFrom, sampleOf, shinglesOf } from "./textShingles";

/** #2216's measured pairs: copies hold 94.7% of the checked text and more, other Documents 84.7% and less. */
export const SAME_TEXT_SHARE = 0.9;

/**
 * In shingles, about as many words or Chinese characters. A shorter text is matched by its bytes
 * only: below it, #2216's reply quoting two paragraphs held up to 83% of the file, and one
 * rewritten sentence took a copy under the bar.
 */
export const SAME_TEXT_SHORTEST = 200;

/** How one Document's text counts as holding the checked text. */
export interface HoldingRule {
  /** The least share of the checked text's shingles the Document holds. */
  share: number;
  /** The fewest shingles of a checked text the rule applies to. */
  shortest: number;
  /** The most times as long as the checked text the Document may be. */
  longest: number;
  /** The least share of the sample, of `sampled` hashes, that has the exact share worked out. */
  sampleShare(sampled: number): number;
}

const COPIES: HoldingRule = {
  share: SAME_TEXT_SHARE,
  shortest: SAME_TEXT_SHORTEST,
  longest: Number.POSITIVE_INFINITY,
  sampleShare: () => SAMPLE_SHARE,
};

/**
 * A file the User checked before that holds this share of the text being checked is left out
 * (#5011). In 138 Word files unrelated ones share 22% at most. Of drafts with half of their text
 * rewritten, this leaves out 76 of 102; a line at half, 32.
 */
export const SHARED_TEXT_SHARE = 1 / 3;

export const SHARED_TEXT_SHORTEST = 50;

/** A file longer than this many times the checked text is what it quotes from: the contract of a short email. */
const SHARED_TEXT_LONGEST = 4;

const SHARED: HoldingRule = {
  share: SHARED_TEXT_SHARE,
  shortest: SHARED_TEXT_SHORTEST,
  longest: SHARED_TEXT_LONGEST,
  // Five standard deviations of a sample that size under the bar: it never passes one over.
  sampleShare: (sampled) =>
    SHARED_TEXT_SHARE -
    5 * Math.sqrt((SHARED_TEXT_SHARE * (1 - SHARED_TEXT_SHARE)) / Math.max(1, sampled)),
};

/** Far enough under the bar that the sample of a text at the shortest length, about 25 hashes, doesn't miss a copy. */
const SAMPLE_SHARE = 0.6;

/** Whole shingle sets kept between checks: a check's searches and the watch ask about the same few many times. */
const KEPT_TEXTS = 8;

/** Whether `other`, a whole text's shingles, holds the checked text's by the rule. */
function holdsText(checked: Uint32Array, other: Uint32Array, rule: HoldingRule): boolean {
  return checked.length >= rule.shortest && heldShare(checked, other) >= rule.share;
}

/** What one turn of the fill did: one Document fingerprinted, one passed over and why, or none left. */
export type FillTurn = "filled" | "done" | { passedOver: unknown };

export interface TextVersion {
  documentId: string;
  contentHash: string;
}

export interface Fingerprint {
  shingles: number;
  sample: Uint32Array;
}

const inList = (column: string) => `${column} IN (SELECT value FROM json_each(?))`;

export type TextCopies = ReturnType<typeof createTextCopies>;

export function createTextCopies(db: Database, now: () => string) {
  const kept = new Map<string, Uint32Array>();
  const keyOf = (version: TextVersion) => `${version.documentId}\n${version.contentHash}`;
  const keep = (version: TextVersion, shingles: Uint32Array) => {
    kept.delete(keyOf(version));
    kept.set(keyOf(version), shingles);
    for (const oldest of kept.keys()) {
      if (kept.size <= KEPT_TEXTS) break;
      kept.delete(oldest);
    }
    return shingles;
  };

  const unitsOf = (version: TextVersion) =>
    db
      .all<{ text: string; own: number | null }>(
        `SELECT p.text, json_extract(p.label, '$.picturesFrom') AS own
         FROM document_pages p JOIN documents d ON d.id = p.document_id
         WHERE p.document_id = ? AND p.content_hash = ? AND p.deleted_at IS NULL AND d.processing_version != 0
         ORDER BY p.page`,
        [version.documentId, version.contentHash],
      )
      .map(({ text, own }) => ({ text: own === null ? text : text.slice(0, own) }));
  const isStaged = (id: string) =>
    db.get("SELECT 1 FROM documents WHERE id = ? AND processing_version = 0", [id]) !== undefined;
  const wholeText = (v: TextVersion) =>
    isStaged(v.documentId)
      ? new Uint32Array(0)
      : (kept.get(keyOf(v)) ?? keep(v, shinglesOf(unitsOf(v))));

  // A Verify asks the same of every claim. A Document deleted or restored changes the answer
  // without a fingerprint being recorded or forgotten, so the Library's state is part of the key.
  const answers = new Map<string, string[]>();
  const libraryState = () =>
    db.get<{ state: string }>(
      `SELECT COUNT(*) || ' ' || SUM(deleted_at IS NULL) || ' ' || SUM(processing_version = 0) || ' ' || COALESCE(MAX(updated_at), '') AS state FROM documents`,
    )?.state ?? "";
  const remember = (asked: string, found: string[]) => {
    answers.set(asked, found);
    for (const oldest of answers.keys()) {
      if (answers.size <= KEPT_TEXTS) break;
      answers.delete(oldest);
    }
    return found;
  };

  function record(
    version: TextVersion,
    units: readonly Pick<UnitText, "text" | "label">[],
    precomputed?: Uint32Array,
    digest: string | null = null,
  ): Fingerprint {
    answers.clear();
    shared.forget(version);
    const shingles = keep(version, precomputed ?? shinglesOf(units.map(ownPart)));
    const sample = sampleOf(shingles);
    const at = now();
    db.run(
      `INSERT INTO text_fingerprints (id, document_id, content_hash, shingles, sample,
         read_digest, read_as, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (document_id, content_hash) WHERE deleted_at IS NULL
       DO UPDATE SET shingles = excluded.shingles, sample = excluded.sample,
         read_digest = excluded.read_digest, read_as = COALESCE(read_as, excluded.read_as),
         updated_at = excluded.updated_at`,
      [
        crypto.randomUUID(),
        version.documentId,
        version.contentHash,
        BigInt(shingles.length),
        sampleBytes(sample),
        digest,
        digest === null ? null : earliestReadAlike(db, version, digest),
        at,
        at,
      ],
    );
    return { shingles: shingles.length, sample };
  }

  /**
   * The shingles of files Notes were imported from, read for this session by their SHA-256, or
   * null for one that couldn't be read. Derived from the kept file, so never stored (#2216).
   */
  const imported = new Map<string, Uint32Array | null>();

  /** Documents `fillNext` failed on: not tried again before the next start, so one costs only itself. */
  const unfingerprinted = new Set<string>();

  /** A live Document's current version whose text is stored but not fingerprinted. */
  function nextMissing(): TextVersion | null {
    const row = db.get<{ id: string; content_hash: string }>(
      `SELECT d.id, d.content_hash FROM documents d
       WHERE d.deleted_at IS NULL AND d.processing_version != 0
         AND d.id NOT IN (SELECT value FROM json_each(?))
         AND EXISTS (SELECT 1 FROM document_pages p
                     WHERE p.document_id = d.id AND p.content_hash = d.content_hash
                       AND p.deleted_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM text_fingerprints f
                         WHERE f.document_id = d.id AND f.content_hash = d.content_hash
                           AND f.deleted_at IS NULL)
       ORDER BY d.created_at, d.rowid LIMIT 1`,
      [JSON.stringify([...unfingerprinted])],
    );
    return row ? { documentId: row.id, contentHash: row.content_hash } : null;
  }

  function fingerprintOf(version: TextVersion): Fingerprint {
    if (isStaged(version.documentId)) return { shingles: 0, sample: new Uint32Array(0) };
    const row = db.get<{ shingles: number; sample: Uint8Array }>(
      `SELECT f.shingles, f.sample FROM text_fingerprints f JOIN documents d ON d.id = f.document_id
       WHERE f.document_id = ? AND f.content_hash = ? AND f.deleted_at IS NULL AND d.processing_version != 0`,
      [version.documentId, version.contentHash],
    );
    return row
      ? { shingles: Number(row.shingles), sample: sampleFrom(row.sample) }
      : record(version, unitsOf(version));
  }

  const shared = createSharedTexts({
    db,
    rule: SHARED,
    keyOf,
    fingerprintOf,
    read: (version) => kept.get(keyOf(version)) ?? shinglesOf(unitsOf(version)),
  });

  function holdingBy(
    rule: HoldingRule,
    checked: readonly TextVersion[],
    candidates: readonly string[] | null,
    skip: ReadonlySet<string>,
    importedFiles: readonly string[],
  ): string[] {
    const read = importedFiles.flatMap((sha256) => {
      const shingles = imported.get(sha256);
      return shingles ? [{ sha256, shingles }] : [];
    });
    const asked = JSON.stringify([
      rule.share,
      libraryState(),
      checked.map(keyOf),
      read.map((each) => each.sha256),
      candidates,
      [...skip].sort(),
    ]);
    const known = answers.get(asked);
    if (known) return [...known];
    const sources = [
      ...checked.map((version) => ({
        key: keyOf(version),
        fingerprint: fingerprintOf(version),
        whole: () => wholeText(version),
      })),
      ...read.map(({ sha256, shingles }) => ({
        key: `imported\n${sha256}`,
        fingerprint: { shingles: shingles.length, sample: sampleOf(shingles) },
        whole: () => shingles,
      })),
    ].filter(({ fingerprint }) => fingerprint.shingles >= rule.shortest);
    if (sources.length === 0) return [...remember(asked, [])];
    // A text with fewer shingles than the bar's share of the checked text's can't hold it.
    const enough = (fingerprint: Fingerprint) => Math.ceil(fingerprint.shingles * rule.share);
    const rows = db.all<{
      id: string;
      content_hash: string;
      shingles: number;
      sample: Uint8Array;
    }>(
      `SELECT d.id, d.content_hash, f.shingles, f.sample FROM documents d
       JOIN text_fingerprints f ON f.document_id = d.id AND f.content_hash = d.content_hash
         AND f.deleted_at IS NULL
       WHERE d.deleted_at IS NULL AND d.processing_version != 0 AND f.shingles >= ?
         ${candidates === null ? "" : `AND ${inList("d.id")}`}
       ORDER BY d.created_at, d.rowid`,
      [
        BigInt(Math.min(...sources.map(({ fingerprint }) => enough(fingerprint)))),
        ...(candidates === null ? [] : [JSON.stringify(candidates)]),
      ],
    );
    const found = rows.flatMap((row) => {
      if (skip.has(row.id)) return [];
      const other: TextVersion = { documentId: row.id, contentHash: row.content_hash };
      const sample = sampleFrom(row.sample);
      const holds = sources.some(
        ({ key, fingerprint, whole }) =>
          key !== keyOf(other) &&
          Number(row.shingles) >= enough(fingerprint) &&
          Number(row.shingles) <= fingerprint.shingles * rule.longest &&
          heldShare(fingerprint.sample, sample) >= rule.sampleShare(fingerprint.sample.length) &&
          holdsText(whole(), wholeText(other), rule),
      );
      return holds ? [row.id] : [];
    });
    return [...remember(asked, found)];
  }

  return {
    record,

    forget(version: TextVersion): void {
      answers.clear();
      kept.delete(keyOf(version));
      shared.forget(version);
      db.run("DELETE FROM text_fingerprints WHERE document_id = ? AND content_hash = ?", [
        version.documentId,
        version.contentHash,
      ]);
    },

    /** For a Document deleted for good. */
    forgetDocument(documentId: string): void {
      answers.clear();
      for (const key of [...kept.keys()]) {
        if (key.startsWith(`${documentId}\n`)) kept.delete(key);
      }
      db.run("DELETE FROM text_fingerprints WHERE document_id = ?", [documentId]);
    },

    /** Whether the file a Note was imported from has been read this session (`holding`'s `importedFiles`). */
    importedRead: (sha256: string): boolean => imported.has(sha256),

    /** Keeps an imported file's shingles for the session, from its Units as processing reads them; null: unreadable. */
    rememberImported(sha256: string, units: readonly { text: string }[] | null): void {
      answers.clear();
      imported.set(sha256, units === null ? null : shinglesOf(units));
    },

    /** Whether a live Document's text still has no fingerprint (one passed over this session aside). */
    anyMissing: (): boolean => nextMissing() !== null,

    /**
     * Fingerprints the next live Document whose stored text has no fingerprint yet. A Document it
     * can't fingerprint is passed over, with why, until the next start. Throws only when it can't
     * tell which Document is next.
     */
    fillNext(): FillTurn {
      const next = nextMissing();
      if (!next) return "done";
      try {
        record(next, unitsOf(next));
      } catch (error) {
        unfingerprinted.add(next.documentId);
        return { passedOver: error };
      }
      return "filled";
    },

    /**
     * The Documents among `candidates` (null: every live one), but not in
     * `skip`, whose current version holds nearly all of the text of one of the
     * checked versions, or of one of the imported files read for this session
     * (`rememberImported`, by their SHA-256). A checked text shorter than
     * `SAME_TEXT_SHORTEST`, or with no text, matches nothing. Only fingerprinted
     * Documents are compared: a check waits for `fillNext` to reach every one first.
     */
    holding: (
      checked: readonly TextVersion[],
      candidates: readonly string[] | null,
      skip: ReadonlySet<string>,
      importedFiles: readonly string[] = [],
    ): string[] => holdingBy(COPIES, checked, candidates, skip, importedFiles),

    /** As `holding`, those that hold at least `SHARED_TEXT_SHARE` of it: for files the User checked. */
    sharing: (
      checked: readonly TextVersion[],
      candidates: readonly string[],
      skip: ReadonlySet<string>,
      importedFiles: readonly string[] = [],
    ): string[] => holdingBy(SHARED, checked, candidates, skip, importedFiles),

    /** As `sharing`, for many Documents at once (./sharedTexts). */
    sharingAmong: shared.among,
    sharingAmongInSlices: shared.amongInSlices,

    /** Those of `candidates` that share a text as `sharing` says, the one that holds the most of it first, then the newest. */
    closest(checked: TextVersion, candidates: readonly string[]): string[] {
      const sharing = holdingBy(SHARED, [checked], candidates, new Set(), []);
      if (sharing.length < 2) return sharing;
      const text = wholeText(checked);
      return db
        .all<{ id: string; content_hash: string }>(
          `SELECT d.id, d.content_hash FROM documents d WHERE ${inList("d.id")}
           ORDER BY d.created_at DESC, d.rowid DESC`,
          [JSON.stringify(sharing)],
        )
        .map(({ id, content_hash }) => ({
          id,
          share: heldShare(text, wholeText({ documentId: id, contentHash: content_hash })),
        }))
        .sort((a, b) => b.share - a.share)
        .map(({ id }) => id);
    },
  };
}
