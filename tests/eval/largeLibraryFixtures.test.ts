import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildSentenceBank,
  LARGE_LIBRARY_SUBJECTS,
  SENTENCES_PER_SUBJECT_BANK,
} from "../../eval/ownAiLive/largeLibraryBanks";
import {
  buildLargeLibrarySet,
  computeLargeLibraryHash,
  countEnglishWords,
  countNonWhitespaceChars,
  DEFAULT_LARGE_LIBRARY_SEED,
  LARGE_LIBRARY_DOC_COUNT,
  LARGE_LIBRARY_DOCS_PER_FOLDER,
  LARGE_LIBRARY_FOLDER_COUNT,
  LARGE_LIBRARY_REQUESTS,
} from "../../eval/ownAiLive/largeLibraryFixtures";
import { hasNumericFact } from "../../eval/ownAiLive/largeLibraryScoring";

const CJK_RE = /[\u4e00-\u9fff]/;
const LATIN_WORD_RE = /[A-Za-z]{2,}/;
const UNSAFE_FILENAME_RE = /[<>:"/\\|?*]/;
const NUMERIC_TITLE_RE = /^(?:doc|file)?[-_\s#]*\d+/i;

const PINNED_DEFAULT_LIBRARY_HASH =
  "8a959187f3f7d850ef9ee930590cbc4a48f716307191b5505618564429cdc7fe";

describe("largeLibrary 2,000-Document bilingual fixture set (#4392)", () => {
  const fixture = buildLargeLibrarySet(DEFAULT_LARGE_LIBRARY_SEED);

  it("has 200+ unique digit-free sentences per subject and language across all 20 subjects", () => {
    expect(LARGE_LIBRARY_SUBJECTS).toHaveLength(LARGE_LIBRARY_FOLDER_COUNT);
    const enSubjects = LARGE_LIBRARY_SUBJECTS.filter((s) => s.lang === "en");
    const zhSubjects = LARGE_LIBRARY_SUBJECTS.filter((s) => s.lang === "zh");
    expect(enSubjects).toHaveLength(10);
    expect(zhSubjects).toHaveLength(10);

    const globalSeen = new Set<string>();
    for (const spec of LARGE_LIBRARY_SUBJECTS) {
      if (spec.lang === "zh") {
        expect(CJK_RE.test(spec.folderName), spec.id).toBe(true);
        expect(LATIN_WORD_RE.test(spec.folderName), spec.id).toBe(false);
      }
      const bank = buildSentenceBank(spec);
      expect(bank.length, spec.id).toBeGreaterThanOrEqual(200);
      expect(bank.length, spec.id).toBe(SENTENCES_PER_SUBJECT_BANK);
      expect(new Set(bank).size, spec.id).toBe(bank.length);
      for (const sentence of bank) {
        expect(/\d/.test(sentence), `${spec.id} bank sentence held digit: ${sentence}`).toBe(false);
        expect(globalSeen.has(sentence), `duplicate sentence across subjects: ${sentence}`).toBe(
          false,
        );
        globalSeen.add(sentence);
      }
    }
  });

  it("builds 2,000 plain-text/Markdown Documents (1,000 EN, 1,000 ZH) in 20 Folders with human filenames", () => {
    expect(fixture.documents).toHaveLength(LARGE_LIBRARY_DOC_COUNT);
    expect(fixture.folders).toHaveLength(LARGE_LIBRARY_FOLDER_COUNT);

    const enDocs = fixture.documents.filter((d) => d.lang === "en");
    const zhDocs = fixture.documents.filter((d) => d.lang === "zh");
    expect(enDocs).toHaveLength(1000);
    expect(zhDocs).toHaveLength(1000);

    const byFolder = new Map<string, number>();
    const filenames = new Set<string>();
    const formats = new Set<string>();
    for (const doc of fixture.documents) {
      byFolder.set(doc.folderName, (byFolder.get(doc.folderName) ?? 0) + 1);
      expect(doc.format === "md" || doc.format === "txt", doc.filename).toBe(true);
      expect(doc.filename.endsWith(`.${doc.format}`), doc.filename).toBe(true);
      expect(UNSAFE_FILENAME_RE.test(doc.filename), doc.filename).toBe(false);
      expect(NUMERIC_TITLE_RE.test(doc.title), doc.title).toBe(false);
      expect(filenames.has(doc.filename), `duplicate filename: ${doc.filename}`).toBe(false);
      filenames.add(doc.filename);
      formats.add(doc.format);
      expect(doc.content.includes("\r"), `CRLF in ${doc.filename}`).toBe(false);
      expect(doc.content.endsWith("\n"), `missing trailing LF in ${doc.filename}`).toBe(true);
      expect(doc.content.includes(doc.facts.name), `missing name in ${doc.filename}`).toBe(true);
      expect(doc.content.includes(doc.facts.date), `missing date in ${doc.filename}`).toBe(true);
      expect(doc.content.includes(doc.facts.place), `missing place in ${doc.filename}`).toBe(true);
      expect(doc.content.includes(doc.facts.figure), `missing figure in ${doc.filename}`).toBe(
        true,
      );
    }
    expect(formats).toEqual(new Set(["md", "txt"]));
    expect(byFolder.size).toBe(20);
    for (const [folderName, count] of byFolder) {
      expect(count, folderName).toBe(LARGE_LIBRARY_DOCS_PER_FOLDER);
    }
  });

  it("keeps every English Document in 300..800 words and every Chinese Document in 500..1,300 chars", () => {
    for (const doc of fixture.documents) {
      if (doc.lang === "en") {
        const words = countEnglishWords(doc.content);
        expect(words, `${doc.filename} words=${words}`).toBeGreaterThanOrEqual(300);
        expect(words, `${doc.filename} words=${words}`).toBeLessThanOrEqual(800);
      } else {
        const nonWs = countNonWhitespaceChars(doc.content);
        const totalChars = doc.content.length;
        expect(nonWs, `${doc.filename} nonWs=${nonWs}`).toBeGreaterThanOrEqual(500);
        expect(totalChars, `${doc.filename} totalChars=${totalChars}`).toBeLessThanOrEqual(1300);
      }
    }
  });

  it("produces 2,000 distinct files with no shared long run of text", () => {
    const contentHashes = new Set<string>();
    const seenTwoSentenceRuns = new Map<string, string>();
    for (const doc of fixture.documents) {
      const digest = createHash("sha256").update(doc.content, "utf8").digest("hex");
      expect(contentHashes.has(digest), `identical content: ${doc.filename}`).toBe(false);
      contentHashes.add(digest);

      // Extract body sentences (skip title/headings) and assert no 2-sentence run repeats.
      const bodyText = doc.content
        .split("\n")
        .filter(
          (line) => line.trim().length > 0 && !line.startsWith("#") && line.trim() !== doc.title,
        )
        .join(" ");
      const sentences = bodyText
        .split(/(?<=[.。])\s*/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 20);
      for (let i = 0; i + 1 < sentences.length; i += 1) {
        const run = `${sentences[i]}||${sentences[i + 1]}`;
        const prevDoc = seenTwoSentenceRuns.get(run);
        expect(
          prevDoc,
          `shared 2-sentence run between ${prevDoc} and ${doc.filename}: ${run.slice(0, 120)}`,
        ).toBeUndefined();
        seenTwoSentenceRuns.set(run, doc.filename);
      }
    }
    expect(contentHashes.size).toBe(LARGE_LIBRARY_DOC_COUNT);
  });

  it("is deterministic across rebuilds and matches the pinned whole-set hash", () => {
    const rebuilt = buildLargeLibrarySet(DEFAULT_LARGE_LIBRARY_SEED);
    expect(rebuilt.hash).toBe(PINNED_DEFAULT_LIBRARY_HASH);
    expect(rebuilt.hash).toBe(fixture.hash);
    expect(computeLargeLibraryHash(rebuilt.documents)).toBe(PINNED_DEFAULT_LIBRARY_HASH);
    expect(rebuilt.hash).toMatch(/^[0-9a-f]{64}$/);
    for (let i = 0; i < fixture.documents.length; i += 1) {
      expect(rebuilt.documents[i]?.filename).toBe(fixture.documents[i]?.filename);
      expect(rebuilt.documents[i]?.content).toBe(fixture.documents[i]?.content);
    }

    const otherSeed = buildLargeLibrarySet(DEFAULT_LARGE_LIBRARY_SEED + 1);
    expect(otherSeed.hash).not.toBe(fixture.hash);
  });

  it("plants all 6 requests cleanly with 5 near-wrong distractors for request 1 and zero background collisions", () => {
    expect(LARGE_LIBRARY_REQUESTS).toHaveLength(6);

    const byKey = new Map(fixture.documents.map((d) => [`${d.folderName}/${d.filename}`, d]));
    for (const req of LARGE_LIBRARY_REQUESTS) {
      expect(req.prompt).not.toMatch(
        /propose_changes|read_mind|read_passages|library\/|\.md|\.txt/i,
      );
      for (const expectedDoc of req.expectedDocuments) {
        const doc = byKey.get(`${expectedDoc.folderName}/${expectedDoc.filename}`);
        expect(doc, `missing target doc ${expectedDoc.filename}`).toBeDefined();
        expect(doc?.role).toBe("target");
      }

      if (req.kind === "single") {
        expect(req.expectedDocuments).toHaveLength(1);
        expect(req.nearWrongFigures).toHaveLength(5);
        const distractors = fixture.documents.filter(
          (d) => d.requestId === req.id && d.role === "near-wrong",
        );
        expect(distractors).toHaveLength(5);
      } else if (req.kind === "three-docs") {
        expect(req.expectedDocuments).toHaveLength(3);
        const folders = new Set(req.expectedDocuments.map((d) => d.folderName));
        expect(folders.size).toBe(3);
      } else if (req.kind === "cross-lang") {
        expect(req.expectedDocuments).toHaveLength(1);
        const target = byKey.get(
          `${req.expectedDocuments[0]?.folderName}/${req.expectedDocuments[0]?.filename}`,
        );
        expect(target).toBeDefined();
        if (req.lang === "en") {
          expect(CJK_RE.test(req.prompt)).toBe(false);
          expect(target?.lang).toBe("zh");
          expect(LATIN_WORD_RE.test(target?.content ?? "")).toBe(false);
        } else {
          expect(LATIN_WORD_RE.test(req.prompt)).toBe(false);
          expect(target?.lang).toBe("en");
          expect(CJK_RE.test(target?.content ?? "")).toBe(false);
        }
      }
    }

    // Verify every target fact appears in its target Document(s) and NEVER in any background doc.
    const allTargetFacts = LARGE_LIBRARY_REQUESTS.flatMap((r) => r.expectedFacts);
    const allNearWrongAsFacts = LARGE_LIBRARY_REQUESTS.flatMap((r) =>
      r.nearWrongFigures.map((w) => ({
        id: `wrong-${w.year}-${w.value}`,
        label: w.display,
        value: w.value,
        display: w.display,
      })),
    );
    const backgroundDocs = fixture.documents.filter((d) => d.role === "background");
    expect(backgroundDocs.length).toBe(LARGE_LIBRARY_DOC_COUNT - 20);

    for (const doc of backgroundDocs) {
      for (const fact of allTargetFacts) {
        expect(
          hasNumericFact(doc.content, fact),
          `background doc ${doc.filename} collided with target fact ${fact.id} (${fact.display})`,
        ).toBe(false);
      }
      for (const wrong of allNearWrongAsFacts) {
        expect(
          hasNumericFact(doc.content, wrong),
          `background doc ${doc.filename} collided with near-wrong figure ${wrong.display}`,
        ).toBe(false);
      }
    }
  });

  it("supports a test-only docsPerFolder size option keeping all 20 Folders, both languages, and all 6 requests", () => {
    const smallA = buildLargeLibrarySet(DEFAULT_LARGE_LIBRARY_SEED, { docsPerFolder: 1 });
    const smallB = buildLargeLibrarySet(DEFAULT_LARGE_LIBRARY_SEED, { docsPerFolder: 1 });
    expect(smallA.hash).toBe(smallB.hash);
    expect(smallA.folders).toHaveLength(LARGE_LIBRARY_FOLDER_COUNT);
    expect(smallA.documents).toHaveLength(30);
    expect(smallA.documents.filter((d) => d.lang === "en")).toHaveLength(15);
    expect(smallA.documents.filter((d) => d.lang === "zh")).toHaveLength(15);
    expect(smallA.documents.filter((d) => d.role === "target")).toHaveLength(10);
    expect(smallA.documents.filter((d) => d.role === "near-wrong")).toHaveLength(10);
    for (const folder of smallA.folders) {
      const count = smallA.documents.filter((d) => d.folderName === folder.name).length;
      expect(count, folder.name).toBeGreaterThanOrEqual(1);
    }
    const twoPerFolder = buildLargeLibrarySet(DEFAULT_LARGE_LIBRARY_SEED, { docsPerFolder: 2 });
    expect(twoPerFolder.documents).toHaveLength(48);
    expect(() => buildLargeLibrarySet(DEFAULT_LARGE_LIBRARY_SEED, { docsPerFolder: 0 })).toThrow();
  });
});
