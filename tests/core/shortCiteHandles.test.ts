/**
 * Short self-contained sentence Citation handles `[:P.Sxx]` (#4065): deterministic SHA-256 check
 * bigrams, monotonic non-reuse across eviction/forgetPairing/restart, legacy `[cite:xxxxxx.S]`
 * backward compatibility after migration 177, slip catching, and false-positive safety.
 */
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { CITATION_NODE, DATABASE_FILE } from "../../src/core";
import { isEditDistanceOne } from "../../src/core/agents/citations";
import { createGivenHandles, givenNear } from "../../src/core/agents/handleRepair";
import {
  findInlineQuoteTags,
  parseSentenceHandle,
  rewriteInlineQuoteTags,
} from "../../src/core/agents/inlineCitations";
import {
  createPassageCiteRegistry,
  formatCitedWindow,
  passageTextHash,
} from "../../src/core/agents/passageCites";
import { citeSpansOf } from "../../src/core/agents/passageSentences";
import { DEFAULT_RESULT_BOUND, resultFits } from "../../src/core/agents/resultBound";
import {
  MAX_SHORT_HANDLE_SENTENCES,
  passageCheckSeed,
  SHORT_CITE_BIGRAM_SET,
  SHORT_CITE_BIGRAMS,
  sha256,
  shortCiteCheck,
  shortSentenceTag,
} from "../../src/core/agents/shortCiteHandles";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { migrate, openDatabase } from "../../src/core/storage";
import { migrations } from "../../src/core/storage/migrations";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { changeProblem } from "../../src/shared/claimChange";
import { translate } from "../../src/shared/i18n";
import { withoutInertBrackets } from "../../src/shared/inertBrackets";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { agentAccessWith } from "../helpers/fakeAgentAccess";
import { handOver } from "../helpers/handedFiles";
import { connectToMind, removeCreatedTitle } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";
import { para, pptxOf, sp, txBody, xfrm } from "../helpers/pptx";

const TIDES = [
  "# Tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon. Their range is the largest of the month.",
  "",
  "Neap tides come at the first and third quarters of the moon. Their range is the smallest of the month.",
].join("\n");

const SPRING = "Spring tides happen twice a month, at new moon and full moon.";
const SPRING_RANGE = "Their range is the largest of the month.";
const NEAP = "Neap tides come at the first and third quarters of the moon.";

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

function refusal(result: unknown): string {
  const { isError, content } = result as { isError?: boolean; content?: { text?: string }[] };
  expect(isError).toBe(true);
  return content?.[0]?.text ?? "";
}

async function inspectCitations(core: ReturnType<typeof startCore>, mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const doc = readMind(client);
  const citations: Record<string, unknown>[] = [];
  doc.descendants((node) => {
    if (node.type.name === CITATION_NODE) citations.push({ ...node.attrs });
  });
  const text = doc.textBetween(0, doc.content.size, "\n");
  client.doc.destroy();
  return { citations, text };
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("short Citation handles (#4065)", () => {
  // protects=portable SHA-256 matches FIPS 180-4, the 422-bigram check set excludes ordinals/units/2-letter words/exponents, and 8,000-sentence slip rates stay far below legacy handles; fails_when=hash diverges, ambiguous bigrams enter the set, or slip false-accept rates regress
  it("matches FIPS 180-4 SHA-256, keeps 422 safe bigrams, and catches slips across 8,000 sentences", () => {
    const encoder = new TextEncoder();
    const samples = [
      "",
      "a",
      "abc",
      "x".repeat(55),
      "x".repeat(56),
      "x".repeat(63),
      "x".repeat(64),
      "x".repeat(65),
      "x".repeat(128),
      "华东团队第三季度营收达到 420 万元。".repeat(30),
    ];
    for (const sample of samples) {
      const got = Buffer.from(sha256(encoder.encode(sample))).toString("hex");
      const expected = createHash("sha256").update(sample, "utf8").digest("hex");
      expect(got).toBe(expected);
    }

    expect(SHORT_CITE_BIGRAMS).toHaveLength(422);
    expect(SHORT_CITE_BIGRAM_SET.size).toBe(422);
    for (const bigram of SHORT_CITE_BIGRAMS) {
      expect(bigram).toMatch(/^[a-z]{2}$/);
      expect(bigram.startsWith("e")).toBe(false);
    }
    for (const forbidden of [
      "st",
      "nd",
      "rd",
      "th",
      "ms",
      "km",
      "kg",
      "cm",
      "mm",
      "gb",
      "mb",
      "kb",
      "hz",
      "am",
      "an",
      "as",
      "at",
      "by",
      "do",
      "go",
      "he",
      "hi",
      "if",
      "in",
      "is",
      "it",
      "me",
      "my",
      "no",
      "of",
      "ok",
      "on",
      "or",
      "so",
      "to",
      "up",
      "us",
      "we",
    ]) {
      expect(SHORT_CITE_BIGRAM_SET.has(forbidden)).toBe(false);
    }

    // Determinism, domain isolation, and exact-by-construction within-Passage guarantee (#4065).
    const c1 = shortCiteCheck("pair-1", "pass-1", "ch-1", 1);
    expect(shortCiteCheck("pair-1", "pass-1", "ch-1", 1)).toBe(c1);
    expect(SHORT_CITE_BIGRAM_SET.has(c1)).toBe(true);

    // Exhaustive S = 1..421 guarantee: every sentence index in 1..421 gets a distinct check bigram,
    // so every change to S (off-by-1, wrong digit, swapped digits) and every change to xx is caught.
    for (let trial = 1; trial <= 5; trial++) {
      const seen = new Set<string>();
      for (let s = 1; s <= 421; s++) {
        seen.add(shortCiteCheck("pair-exact", `pass-${trial}`, `ch-${trial}`, s));
      }
      expect(seen.size).toBe(421);
    }

    // Reviewer's 22 -> 23 case: zero collisions across 1,000 Passages.
    let collide22to23 = 0;
    for (let p = 1; p <= 1_000; p++) {
      const c22 = shortCiteCheck("pair-22-23", `pass-${p}`, `ch-${p}`, 22);
      const c23 = shortCiteCheck("pair-22-23", `pass-${p}`, `ch-${p}`, 23);
      if (c22 === c23) collide22to23++;
    }
    expect(collide22to23).toBe(0);

    // 8,000-sentence slip simulation (200 Passages x 40 sentences).
    const passages = 200;
    const sentencesPerPassage = 40;
    const valid = new Set<string>();
    const handles: { p: number; s: number; xx: string; inner: string }[] = [];
    for (let p = 1; p <= passages; p++) {
      for (let s = 1; s <= sentencesPerPassage; s++) {
        const xx = shortCiteCheck("pair-sim", `pass-${p}`, `ch-${p}`, s);
        const inner = `${p}.${s}${xx}`;
        valid.add(inner);
        handles.push({ p, s, xx, inner });
      }
    }

    const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
    let subTotal = 0;
    let subAccept = 0;
    let transTotal = 0;
    let transAccept = 0;
    let offTotal = 0;
    let offAccept = 0;
    let samePassageSubAccept = 0;
    let samePassageTransAccept = 0;
    for (const { p, s, xx, inner } of handles) {
      const dot = inner.indexOf(".");
      for (let i = 0; i < inner.length; i++) {
        if (inner[i] === ".") continue;
        for (const ch of alphabet) {
          if (ch === inner[i]) continue;
          const mutated = inner.slice(0, i) + ch + inner.slice(i + 1);
          subTotal++;
          if (valid.has(mutated)) {
            subAccept++;
            if (i > dot) samePassageSubAccept++;
          }
        }
      }
      for (let i = 0; i < inner.length - 1; i++) {
        if (inner[i] === inner[i + 1]) continue;
        const mutated = inner.slice(0, i) + inner[i + 1] + inner[i] + inner.slice(i + 2);
        transTotal++;
        if (valid.has(mutated)) {
          transAccept++;
          if (i > dot) samePassageTransAccept++;
        }
      }
      for (const delta of [-1, 1]) {
        offTotal++;
        if (valid.has(`${p}.${s + delta}${xx}`)) offAccept++;
      }
    }

    expect(offTotal).toBe(16_000);
    expect(offAccept).toBe(0);
    expect(samePassageSubAccept).toBe(0);
    expect(samePassageTransAccept).toBe(0);
    expect(subAccept / subTotal).toBeLessThan(0.003);
    expect(transAccept / transTotal).toBeLessThan(0.003);
  });

  // protects=monotonic Passage numbers P are never reused for another Passage after LRU eviction, tombstone pruning, forgetPairing (flushed or unflushed), or restart (#4065); fails_when=any previously allocated P is ever assigned again
  it("never reuses a Passage number after eviction, tombstone pruning, forgetPairing, or restart", async () => {
    // 1. In-memory registry: eviction + forgetPairing never recycle a Passage number.
    const mem = createPassageCiteRegistry({ maxPerPairing: 3, runPrefix: "aa" });
    const memSeen = new Set<number>();
    const expectFreshNumber = (n: number | null): number => {
      expect(n).not.toBeNull();
      if (n === null) throw new Error("Expected Passage number.");
      expect(memSeen.has(n)).toBe(false);
      memSeen.add(n);
      return n;
    };
    const m1 = mem.indexPassage("pair-mem", "p-1", "h-1", "First sentence.");
    const m2 = mem.indexPassage("pair-mem", "p-2", "h-2", "Second sentence.");
    const m3 = mem.indexPassage("pair-mem", "p-3", "h-3", "Third sentence.");
    const m4 = mem.indexPassage("pair-mem", "p-4", "h-4", "Fourth sentence.");
    expect([m1.number, m2.number, m3.number, m4.number]).toEqual([1, 2, 3, 4]);
    const n1 = expectFreshNumber(m1.number);
    expectFreshNumber(m2.number);
    expectFreshNumber(m3.number);
    expectFreshNumber(m4.number);

    // Re-indexing evicted p-1 gets a brand-new higher number; old number 1 stays dead.
    expect(mem.resolveShort("pair-mem", n1, 1, m1.checkOf(1))).toEqual({
      status: "unknown",
    });
    const m1Again = mem.indexPassage("pair-mem", "p-1", "h-1", "First sentence.");
    expect(m1Again.number).toBe(5);
    const n1Again = expectFreshNumber(m1Again.number);

    // forgetPairing in memory keeps the high-water mark so numbers 1..5 never return.
    mem.forgetPairing("pair-mem");
    expect(mem.resolveShort("pair-mem", n1Again, 1, m1Again.checkOf(1))).toEqual({
      status: "unknown",
    });
    const afterForgetMem = mem.indexPassage("pair-mem", "p-10", "h-10", "After forget.");
    expect(afterForgetMem.number).toBe(6);
    expectFreshNumber(afterForgetMem.number);

    // 2. SQLite-backed registry: eviction + tombstone pruning + forgetPairing (flushed & unflushed) + restarts.
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      migrate(db);
      let tick = 50_000;
      let idSeq = 1;
      const now = () => new Date(tick++).toISOString();
      const newId = () => `00000000-0000-4000-8000-${String(idSeq++).padStart(12, "0")}`;
      const allocated = new Set<number>();
      let highest = 0;
      const record = (n: number | null) => {
        expect(n).not.toBeNull();
        if (n === null) throw new Error("Expected Passage number.");
        expect(allocated.has(n)).toBe(false);
        expect(n).toBeGreaterThan(highest);
        allocated.add(n);
        highest = n;
      };

      const reg1 = createPassageCiteRegistry({
        maxPerPairing: 3,
        runPrefix: "bb",
        storage: { db, now, newId },
      });
      for (let cycle = 0; cycle < 4; cycle++) {
        for (let i = 0; i < 5; i++) {
          const id = cycle * 5 + i + 1;
          const entry = reg1.indexPassage("pair-sql", `p-${id}`, `h-${id}`, `Sentence ${id}.`, {
            documentId: `d-${id}`,
            position: 0,
          });
          record(entry.number);
        }
        reg1.flush();
      }
      expect(highest).toBe(20);

      // Index 3 MORE unflushed Passages (21, 22, 23) and immediately forgetPairing before flush.
      for (let i = 21; i <= 23; i++) {
        const entry = reg1.indexPassage("pair-sql", `p-${i}`, `h-${i}`, `Unflushed ${i}.`, {
          documentId: `d-${i}`,
          position: 0,
        });
        record(entry.number);
      }
      reg1.forgetPairing("pair-sql");

      // Tombstones remain bounded at maxPerPairing while retaining MAX(number) = 23.
      const countsAfterForget = db.get<{ live: number; tombstones: number; maxNumber: number }>(
        `SELECT
           SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS live,
           SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS tombstones,
           MAX(number) AS maxNumber
         FROM agent_passage_handles
         WHERE pairing_id = ?`,
        ["pair-sql"],
      );
      expect(countsAfterForget?.live).toBe(0);
      expect(countsAfterForget?.tombstones).toBeLessThanOrEqual(3);
      expect(countsAfterForget?.maxNumber).toBe(23);

      // Restart #1: numbers 1..23 must stay dead and the next allocated number must be 24.
      const reg2 = createPassageCiteRegistry({
        maxPerPairing: 3,
        runPrefix: "cc",
        storage: { db, now, newId },
      });
      const e24 = reg2.indexPassage("pair-sql", "p-1", "h-1", "Sentence 1.", {
        documentId: "d-1",
        position: 0,
      });
      record(e24.number);
      expect(e24.number).toBe(24);
      reg2.flush();

      // Restart #2: forgetPairing BEFORE hydrating the pairing still preserves MAX(number) = 24.
      const reg3 = createPassageCiteRegistry({
        maxPerPairing: 3,
        runPrefix: "dd",
        storage: { db, now, newId },
      });
      reg3.forgetPairing("pair-sql");

      // Restart #3: next allocated number must be 25 (none of 1..24 ever come back).
      const reg4 = createPassageCiteRegistry({
        maxPerPairing: 3,
        runPrefix: "ee",
        storage: { db, now, newId },
      });
      const e25 = reg4.indexPassage("pair-sql", "p-25", "h-25", "After cold forget.", {
        documentId: "d-25",
        position: 0,
      });
      record(e25.number);
      expect(e25.number).toBe(25);
    } finally {
      db.close();
    }
  });

  // protects=legacy `[cite:xxxxxx.S]` handles persisted before migration 177 keep resolving across every write, check, deck, Word, show, and reply surface, can be mixed with new `[:P.Sxx]` handles, and upgrade in place when re-read (#4065); fails_when=legacy handles break after upgrading or re-indexing overwrites their legacy handle
  it("keeps legacy [cite:xxxxxx.S] handles working after migration 177 across all surfaces and mixes cleanly with [:P.Sxx]", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const canvasFiles = createCanvasFiles(join(dataDir, "Canvases"));
    const openCore = async () =>
      startCore(dataDir, {
        keychain,
        canvasFiles,
        agents: await agentsAdapter(dataDir),
      });

    // Migrate a fresh DB to version 176 (the schema right before migration 177).
    const preDb = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const upTo176 = migrations.filter((m) => m.version <= 176);
      migrate(preDb, upTo176);
    } finally {
      preDb.close();
    }

    // Boot core so migration 177 runs, add Tides, and pair an agent.
    const core1 = await openCore();
    const coast = await core1.createLibraryGroup({ name: "Coast", description: "The sea." });
    const tidesPath = await writeSourceFile(sources, "Tides.md", TIDES);
    const [tides] = await addAndProcess(core1, [tidesPath]);
    if (!tides) throw new Error("Tides wasn't added.");
    await core1.assignDocumentGroup(tides.id, coast.id);
    await core1.setAgentsEnabled(true);
    const { pairing, launch } = await core1.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [coast.id],
      propose: true,
    });
    await core1.close();

    // Seed a legacy pre-177 row (number = NULL) for Tides' Passage directly in SQLite.
    const rawDb = openDatabase(join(dataDir, DATABASE_FILE));
    const legacyHandle = "ab23cd";
    let tidesPassageId = "";
    try {
      const row = rawDb.get<{ id: string; text: string }>(
        "SELECT id, text FROM passages WHERE document_id = ? ORDER BY position ASC LIMIT 1",
        [tides.id],
      );
      if (!row) throw new Error("Missing Tides passage.");
      tidesPassageId = row.id;
      const spans = citeSpansOf(row.text);
      const tHash = passageTextHash(row.text, spans);
      const ts = "2026-04-15T10:00:00.000Z";
      rawDb.run(
        `INSERT INTO agent_passage_handles (
           id, pairing_id, handle, number, passage_id, content_hash, text_hash,
           document_id, position, transcript_before, last_used, created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, 0, NULL, 1, ?, ?, NULL)`,
        [
          "legacy-row-1",
          pairing.id,
          legacyHandle,
          tidesPassageId,
          tides.contentHash,
          tHash,
          tides.id,
          ts,
          ts,
        ],
      );
    } finally {
      rawDb.close();
    }

    // Span 1 is `# Tides`, span 2 is SPRING, span 3 is SPRING_RANGE.
    const legacySpring = `[cite:${legacyHandle}.2]`;
    const legacyRange = `[cite:${legacyHandle}.3]`;

    const core2 = await openCore();
    const agent = await connectLegacyAgent(launch);
    try {
      // 1. Legacy handle works before any re-read in create_mind, check_citations, show_citation, report_check, save_as_word, propose_deck_changes.
      const created = structured<{ mindId: string; found: number; citations: unknown[] }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Legacy Note",
            folderId: coast.id,
            markdown: `Spring tides occur twice a month ${legacySpring}.`,
          },
        }),
      );
      expect(created).toMatchObject({ found: 1, citations: [] });
      expect((await inspectCitations(core2, created.mindId)).citations).toEqual([
        expect.objectContaining({ quote: SPRING, check: "found" }),
      ]);

      const checkedLegacy = structured<{ citations: { cite: string; check: string }[] }>(
        await agent.callTool({
          name: "check_citations",
          arguments: { text: `Spring tides ${legacySpring}.` },
        }),
      );
      expect(checkedLegacy.citations[0]).toMatchObject({ cite: legacySpring, check: "found" });

      const shownLegacy = structured<{ shown: boolean; document: string }>(
        await agent.callTool({ name: "show_citation", arguments: { cite: legacySpring } }),
      );
      expect(shownLegacy).toMatchObject({ shown: true, document: "Tides" });

      // 2. Re-reading the same Passage assigns a monotonic short number IN PLACE while keeping the legacy handle working.
      const read = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: tides.id, cited: true },
        }),
      );
      const readText = read.passages.map((each) => each.text).join("\n");
      const shortNeap = readText.match(/(\[:\d+\.\d+[a-z]{2}\]) Neap tides come/)?.[1] ?? "";
      expect(shortNeap).toMatch(/^\[:1\.\d+[a-z]{2}\]$/);

      // Both legacy and new short handle work together in one propose_changes call and one report_check call!
      const readNote = structured<{ version: string }>(
        await agent.callTool({
          name: "read_mind",
          arguments: { mindId: created.mindId, named: true },
        }),
      );
      const proposed = structured<{ found: number; citations: unknown[] }>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: created.mindId,
            version: readNote.version,
            changes: [
              {
                paragraph: "¶1+",
                text: `Range is largest ${legacyRange} and neap tides come at quarters ${shortNeap}.`,
              },
            ],
          },
        }),
      );
      expect(proposed).toMatchObject({ found: 2, citations: [] });
      expect((await inspectCitations(core2, created.mindId)).citations.map((c) => c.quote)).toEqual(
        [SPRING, SPRING_RANGE, NEAP],
      );

      const kept = structured<{ citations: { cite: string }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: { citations: [{ passageId: tidesPassageId, quote: NEAP }] },
        }),
      );
      await core2.renameDocument(tides.id, "Sea tides");

      // report_check accepts both legacy and short handles (in cites and otherwise).
      await removeCreatedTitle(core2, created.mindId, "Legacy Note");
      const checkTask = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: created.mindId },
        }),
      );
      const rep = structured<{ marked: number; unreported: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: created.mindId,
            task: checkTask.task,
            results: [
              { n: 1, verdict: "supported", cites: [legacySpring] },
              {
                n: 2,
                verdict: "overstated",
                cites: [legacyRange, shortNeap],
                otherwise: [shortNeap],
                explanation: `The range is given by ${legacyRange}, ${shortNeap}, ${kept.citations[0]?.cite}.`,
              },
            ],
          },
        }),
      );
      expect(rep).toMatchObject({ marked: 2, unreported: [] });
      const { blocks } = await connectToMind(core2, created.mindId);
      const reasons = markedSentences(blocks).at(-1)?.check.parts ?? [];
      expect(reasons.map(({ unsupported }) => unsupported?.reason)).toEqual([
        "The range is given by (“Sea tides”).",
      ]);
      await core2.renameDocument(tides.id, "Tides");

      // save_as_word and propose_deck_changes accept both legacy and short handles.
      const savedWord = structured<{ found: number; citations: unknown[] }>(
        await agent.callTool({
          name: "save_as_word",
          arguments: {
            title: "Mixed Word",
            folderId: coast.id,
            markdown: `Spring ${legacySpring} and neap ${shortNeap}.`,
          },
        }),
      );
      expect(savedWord).toMatchObject({ found: 2, citations: [] });

      const deckPath = join(sources, "Tides.pptx");
      const slideXml = sp({
        id: 2,
        name: "Box",
        spPr: xfrm(457_200, 914_400, 5_000_000, 914_400),
        body: txBody(para("Initial text.")),
      });
      await writeFile(deckPath, new Uint8Array(pptxOf({ slides: [{ shapes: slideXml }] })));
      const handed = structured<{ fileId: string }>(
        await handOver(agent, { path: deckPath, folderId: coast.id }),
      );
      const readDeck = structured<{ version: string }>(
        await agent.callTool({ name: "read_deck", arguments: { documentId: handed.fileId } }),
      );
      const deckProp = structured<{ status: string; unfoundCitations?: string[] }>(
        await agent.callTool({
          name: "propose_deck_changes",
          arguments: {
            documentId: handed.fileId,
            version: readDeck.version,
            summary: "Cite with legacy and short",
            changes: [
              {
                kind: "text",
                slide: 1,
                shape: "2",
                paragraphs: [`Spring ${legacySpring} and neap ${shortNeap}.`],
              },
            ],
          },
        }),
      );
      expect(deckProp.status).toBe("waiting");
      expect(deckProp.unfoundCitations ?? []).toEqual([]);

      await agent.close();
    } finally {
      await core2.close();
    }

    // Verify upgraded row in SQLite kept its legacy handle and persisted number = 1.
    const checkDb = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const upgraded = checkDb.get<{ handle: string; number: number | null }>(
        "SELECT handle, number FROM agent_passage_handles WHERE id = ?",
        ["legacy-row-1"],
      );
      expect(upgraded).toEqual({ handle: legacyHandle, number: 1 });
    } finally {
      checkDb.close();
    }
  });

  // protects=benign bracket prose (`[:alpha:]`, `[:)]`, `[:30]`, `[3.14a]`, code spans/fences, escaped `\[:1.1aa]`) is untouched while slipped or forged short handles are caught and stripped across Notes, check_citations, report_check, claimChange, and withoutCitations (#4065); fails_when=benign prose is eaten or slipped/forged handles silently attach or leak raw text
  it("leaves benign bracket prose untouched and catches slipped or forged short handles everywhere", async () => {
    // 1. Parser false-positive safety & slip detection.
    const benign =
      "POSIX [:alpha:] and [:digit:], emoticon [:)], ratio [:30], ref [3.14a], escaped \\[:1.1aa], code `[:1.1aa]`.\n```txt\n[:1.1aa]\n```";
    expect(findInlineQuoteTags([benign])).toEqual([]);
    expect(rewriteInlineQuoteTags([benign], () => null)).toEqual([benign]);

    const slipped = [
      "Missing check [:7.12].",
      "One letter [:7.12k].",
      "Three letters [:7.12kab].",
      "Range [:7.12-13].",
      "Zero sentence [:7.0ka].",
      "Unclosed [:7.12ka",
    ];
    for (const line of slipped) {
      const tags = findInlineQuoteTags([line]);
      expect(tags, line).toHaveLength(1);
      expect(tags[0]?.kind, line).toBe("malformed");
    }

    // Comma list & shorthand parsing.
    const listTags = findInlineQuoteTags(["Claims [:7.1ka, .2bd] and [:7.3ce, 8.1df]."]);
    expect(listTags).toEqual([
      {
        kind: "sentence-list",
        raw: "[:7.1ka, .2bd]",
        refs: [
          { handle: "7", index: 1, passageNumber: 7, check: "ka" },
          { handle: "7", index: 2, passageNumber: 7, check: "bd" },
        ],
      },
      {
        kind: "sentence-list",
        raw: "[:7.3ce, 8.1df]",
        refs: [
          { handle: "7", index: 3, passageNumber: 7, check: "ce" },
          { handle: "8", index: 1, passageNumber: 8, check: "df" },
        ],
      },
    ]);
    expect(parseSentenceHandle("[:12.3ka]")).toEqual({
      handle: "12",
      index: 3,
      passageNumber: 12,
      check: "ka",
    });
    expect(parseSentenceHandle("12.3ka")).toEqual({
      handle: "12",
      index: 3,
      passageNumber: 12,
      check: "ka",
    });
    expect(parseSentenceHandle("[:alpha:]")).toBeNull();
    expect(parseSentenceHandle("[:12.3]")).toBeNull();

    // 2. claimChange rejects short handles and allows benign brackets.
    expect(changeProblem({ replace: "old", with: "new [:7.12ka]" })).toBe("citation");
    expect(changeProblem({ replace: "old [:7.12]", with: "new" })).toBe("citation");
    expect(changeProblem({ replace: "old", with: "POSIX [:alpha:] and [:)]" })).toBeNull();

    // 3. End-to-end MCP: adversarial Document text, wrong check bigram, truncated handle, and working inputs.
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Adversarial.md",
        [
          "# Adversarial",
          "",
          "Harbour revenue reached 420 million in 2025. POSIX [:alpha:] and ratio [:30] appear verbatim, plus decoy [:1.1aa].",
        ].join("\n"),
      ),
    ]);
    if (!doc) throw new Error("Adversarial doc wasn't added.");
    await core.assignDocumentGroup(doc.id, coast.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [coast.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const read = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: doc.id, cited: true },
        }),
      );
      const passageText = read.passages[0]?.text ?? "";
      const good = passageText.match(/(\[:(\d+)\.(\d+)[a-z]{2}\]) Harbour revenue/) ?? [];
      const goodTag = good[1] ?? "";
      const pNum = Number(good[2] ?? "0");
      const sNum = Number(good[3] ?? "0");
      expect(goodTag).toMatch(/^\[:\d+\.\d+[a-z]{2}\]$/);

      const issuedHandles = [...passageText.matchAll(/\[:(\d+\.\d+[a-z]{2})\]/g)].map(
        (m) => m[1] ?? "",
      );
      // At edit distance > 1 from every handle in the Passage so no sentence gets "Did you mean" advice.
      const badCheck = SHORT_CITE_BIGRAMS.find((bg) => {
        const candidate = `${pNum}.${sNum}${bg}`;
        return issuedHandles.every(
          (handle) => handle !== candidate && !isEditDistanceOne(handle, candidate),
        );
      });
      if (!badCheck) throw new Error("Expected a check bigram far from all issued handles.");
      const wrongCheckTag = shortSentenceTag(pNum, sNum, badCheck);
      const truncatedTag = `[:${pNum}.${sNum}]`;

      const created = structured<{
        mindId: string;
        found: number;
        citations: { cite: string; check: string; text?: string }[];
      }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Slip & Benign Check",
            folderId: coast.id,
            markdown: [
              `Harbour revenue reached 420 million ${goodTag}.`,
              `Wrong check bigram ${wrongCheckTag} and truncated ${truncatedTag}.`,
              "Benign POSIX [:alpha:] and [:)] and [:30] stay in the Note.",
            ].join("\n\n"),
          },
        }),
      );
      expect(created.found).toBe(1);
      // Two edits from the handle given for that sentence: not read, but named (#4131).
      for (const slip of [wrongCheckTag, truncatedTag]) {
        const report = created.citations.find((each) => each.cite === slip);
        expect(report?.check, slip).toBe("unknown");
        expect(report?.text, slip).toContain("Closest given:");
        expect(report?.text, slip).toContain(goodTag);
      }
      const inspected = await inspectCitations(core, created.mindId);
      const visible = withoutInertBrackets(inspected.text);
      expect(inspected.citations).toHaveLength(1);
      expect(visible).toContain("[:alpha:]");
      expect(visible).toContain("[:)]");
      expect(visible).toContain("[:30]");
      expect(visible).not.toContain(wrongCheckTag);
      expect(visible).not.toContain(truncatedTag);

      // check_citations reports both wrong-check and truncated short handles as unknown and flags their sentences uncited.
      const checked = structured<{
        citations: { cite: string; check: string }[];
        uncited: string[];
      }>(
        await agent.callTool({
          name: "check_citations",
          arguments: {
            text: [
              `Harbour revenue reached 420 million ${goodTag}.`,
              `Harbour boats double every winter ${wrongCheckTag}.`,
              `Harbour tonnage rose fifty percent ${truncatedTag}.`,
            ].join("\n\n"),
          },
        }),
      );
      expect(checked.citations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ cite: goodTag, check: "found" }),
          expect.objectContaining({ cite: wrongCheckTag, check: "unknown" }),
          expect.objectContaining({ cite: truncatedTag, check: "unknown" }),
        ]),
      );
      expect(checked.uncited).toEqual([
        "Harbour boats double every winter.",
        "Harbour tonnage rose fifty percent.",
      ]);

      // show_citation refuses wrong-check and truncated short handles without leaking the Document name.
      expect(
        refusal(
          await agent.callTool({ name: "show_citation", arguments: { cite: wrongCheckTag } }),
        ),
      ).not.toContain("Adversarial");
      expect(
        refusal(await agent.callTool({ name: "show_citation", arguments: { cite: truncatedTag } })),
      ).not.toContain("Adversarial");

      // report_check refuses wrong-check handle in cites and accepts good short handle in working.inputs.
      const task = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: created.mindId },
        }),
      );
      const badReport = structured<{ marked: number; unreported: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: created.mindId,
            task: task.task,
            results: [{ n: 1, verdict: "supported", cites: [wrongCheckTag] }],
          },
        }),
      );
      expect(badReport.marked).toBe(0);
      expect(badReport.unreported).toContain(1);

      const goodWork = structured<{ marked: number; unconfirmed: number[] }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: created.mindId,
            task: task.task,
            results: [
              {
                n: 1,
                verdict: "supported",
                cites: [goodTag],
                working: {
                  inputs: [{ name: "rev", value: 420, cite: goodTag }],
                  expression: "rev * 1",
                  figure: "420",
                },
              },
            ],
          },
        }),
      );
      expect(goodWork.marked).toBe(1);
      expect(goodWork.unconfirmed).toEqual([]);
    } finally {
      await agent.close();
      await core.close();
    }
  });

  // protects=slipped short handles in deck edits are stripped and reported, handle-shaped prose outside code spans is always reported while code spans/fences stay literal, and revoked/not-cited handles are answered identically to unknown handles (#4065); fails_when=deck edits keep [:1.1a] raw, prose handles disappear silently, or unshared/not-cited handles reveal existence
  it("strips slipped handles in deck edits, keeps prose handle lookalikes reported, and answers unshared or not-cited handles identically to unknown handles", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const shared = await core.createLibraryGroup({ name: "Shared", description: "Shared docs." });
    const privateFolder = await core.createLibraryGroup({
      name: "Private",
      description: "Not shared.",
    });
    const [docRevoke, docNotCited] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Harbour.md",
        "Harbour fees rose twelve percent in spring. Freight volume stayed steady.",
      ),
      await writeSourceFile(
        sources,
        "Workings.md",
        "Internal working sheet estimates margin at forty percent.",
      ),
    ]);
    if (!docRevoke || !docNotCited) throw new Error("Documents were not added.");
    await core.assignDocumentGroup(docRevoke.id, shared.id);
    await core.assignDocumentGroup(docNotCited.id, shared.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [shared.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const read1 = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: docRevoke.id, cited: true },
        }),
      );
      const read2 = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: docNotCited.id, cited: true },
        }),
      );
      const revokeHandle = read1.passages[0]?.text.match(/\[:\d+\.\d+[a-z]{2}\]/)?.[0] ?? "";
      const notCitedHandle = read2.passages[0]?.text.match(/\[:\d+\.\d+[a-z]{2}\]/)?.[0] ?? "";
      const unknownHandle = "[:9999.99aa]";
      expect(revokeHandle).toMatch(/^\[:\d+\.\d+[a-z]{2}\]$/);
      expect(notCitedHandle).toMatch(/^\[:\d+\.\d+[a-z]{2}\]$/);

      // 1. Deck edits strip slipped handles like [:1.1a] and report them in unfoundCitations,
      // while inline code spans stay literal.
      const deckPath = join(sources, "Deck.pptx");
      const slideXml = sp({
        id: 2,
        name: "Box",
        spPr: xfrm(457_200, 914_400, 5_000_000, 914_400),
        body: txBody(para("Initial.")),
      });
      await writeFile(deckPath, new Uint8Array(pptxOf({ slides: [{ shapes: slideXml }] })));
      const [deckDoc] = await addAndProcess(core, [deckPath]);
      if (!deckDoc) throw new Error("Deck was not added.");
      await core.assignDocumentGroup(deckDoc.id, shared.id);
      const deckInfo = structured<{ version: string }>(
        await agent.callTool({ name: "read_deck", arguments: { documentId: deckDoc.id } }),
      );
      const slippedDeck = structured<{ status: string; unfoundCitations?: string[] }>(
        await agent.callTool({
          name: "propose_deck_changes",
          arguments: {
            documentId: deckDoc.id,
            version: deckInfo.version,
            summary: "Slipped deck handle check",
            changes: [
              {
                kind: "text",
                slide: 1,
                shape: "2",
                paragraphs: [
                  `Harbour fees rose [:1.1a] with valid ${revokeHandle} and literal \`[:1.1a]\`.`,
                ],
              },
              {
                kind: "notes",
                slide: 1,
                paragraphs: ["Speaker note slipped [:2.3b]."],
              },
            ],
          },
        }),
      );
      expect(slippedDeck.status).toBe("waiting");
      expect(slippedDeck.unfoundCitations).toEqual(["[:1.1a]", "[:2.3b]"]);
      const waitingDeck = (await core.deckProposals(deckDoc.id))[0];
      const textItem = waitingDeck?.items.find((item) => item.change.kind === "text");
      const notesItem = waitingDeck?.items.find((item) => item.change.kind === "notes");
      expect(textItem?.after).toContain("`[:1.1a]`");
      expect(textItem?.after.replace("`[:1.1a]`", "")).not.toContain("[:1.1a]");
      expect(notesItem?.after).not.toContain("[:2.3b]");

      // 2. Prose looking like a handle outside code spans is always reported, while code spans and fences stay literal.
      const proseCreated = structured<{
        mindId: string;
        citations: { cite: string; check: string; text?: string }[];
      }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Prose Handle Limit",
            folderId: shared.id,
            markdown: [
              "Prose token [:4200.77ka] and lookalike [:4200.77] outside code.",
              "Inline code `[:4200.77ka]` and `[:4200.77]` stay literal.",
              "```txt\n[:4200.77ka]\n[:4200.77]\n```",
            ].join("\n\n"),
          },
        }),
      );
      expect(proseCreated.citations).toEqual([
        expect.objectContaining({
          cite: "[:4200.77ka]",
          check: "unknown",
          text: translate("en", "agents.propose.citationUnknownHandle"),
        }),
        expect.objectContaining({
          cite: "[:4200.77]",
          check: "unknown",
          text: translate("en", "agents.propose.citationMalformed"),
        }),
      ]);
      const proseBody = withoutInertBrackets(
        (await inspectCitations(core, proseCreated.mindId)).text,
      );
      expect(proseBody).toContain("Prose token and lookalike outside code.");
      expect(proseBody).toContain("Inline code [:4200.77ka] and [:4200.77] stay literal.");
      expect(proseBody).toContain("[:4200.77ka]\n[:4200.77]");

      // 3. Revoke docRevoke and mark docNotCited as not-cited; both must answer identically to unknownHandle.
      await core.assignDocumentGroup(docRevoke.id, privateFolder.id);
      await core.setNotCited(docNotCited.id, true);

      const normalizeCite = (
        entry: { cite: string; [key: string]: unknown } | undefined,
      ): Record<string, unknown> => {
        const { cite: _cite, ...rest } = entry ?? { cite: "" };
        return rest;
      };

      const noteResults = await Promise.all(
        [revokeHandle, notCitedHandle, unknownHandle].map((handle, i) =>
          agent
            .callTool({
              name: "create_mind",
              arguments: {
                title: `Uniform ${i}`,
                folderId: shared.id,
                markdown: `Claim ${i} ${handle}.`,
              },
            })
            .then((res) =>
              structured<{
                mindId: string;
                found: number;
                citations: { cite: string; [key: string]: unknown }[];
              }>(res),
            ),
        ),
      );
      expect(noteResults.map((r) => r.found)).toEqual([0, 0, 0]);
      const expectedUnknownNoteReport = normalizeCite(noteResults[2]?.citations[0]);
      expect(expectedUnknownNoteReport).toEqual({
        check: "unknown",
        document: null,
        location: null,
        quote: null,
        changed: false,
        text: translate("en", "agents.propose.citationUnknownHandle"),
      });
      expect(normalizeCite(noteResults[0]?.citations[0])).toEqual(expectedUnknownNoteReport);
      expect(normalizeCite(noteResults[1]?.citations[0])).toEqual(expectedUnknownNoteReport);

      const checkResults = await Promise.all(
        [revokeHandle, notCitedHandle, unknownHandle].map((handle) =>
          agent
            .callTool({
              name: "check_citations",
              arguments: { text: `Claim ${handle}.` },
            })
            .then((res) =>
              structured<{ citations: { cite: string; [key: string]: unknown }[] }>(res),
            ),
        ),
      );
      const expectedUnknownCheck = normalizeCite(checkResults[2]?.citations[0]);
      expect(expectedUnknownCheck).toEqual({
        check: "unknown",
        document: null,
        location: null,
        quote: null,
        changed: false,
        text: translate("en", "agents.propose.citationUnknownHandle"),
      });
      expect(normalizeCite(checkResults[0]?.citations[0])).toEqual(expectedUnknownCheck);
      expect(normalizeCite(checkResults[1]?.citations[0])).toEqual(expectedUnknownCheck);

      const showRefusals = await Promise.all(
        [revokeHandle, notCitedHandle, unknownHandle].map((handle) =>
          agent.callTool({ name: "show_citation", arguments: { cite: handle } }).then(refusal),
        ),
      );
      expect(showRefusals[0]).toBe(showRefusals[2]);
      expect(showRefusals[1]).toBe(showRefusals[2]);

      const mindForCheck = noteResults[0]?.mindId;
      if (!mindForCheck) throw new Error("Missing mindId.");
      const checkTask = structured<{ task: string }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mindForCheck } }),
      );
      const reportResults = await Promise.all(
        [revokeHandle, notCitedHandle, unknownHandle].map((handle) =>
          agent
            .callTool({
              name: "report_check",
              arguments: {
                mindId: mindForCheck,
                task: checkTask.task,
                results: [{ n: 1, verdict: "supported", cites: [handle] }],
              },
            })
            .then((res) => structured<{ marked: number; unreported: number[] }>(res)),
        ),
      );
      expect(reportResults[0]).toEqual(reportResults[2]);
      expect(reportResults[1]).toEqual(reportResults[2]);

      const deckHidden = await Promise.all(
        [revokeHandle, notCitedHandle, unknownHandle].map((handle) =>
          agent
            .callTool({
              name: "propose_deck_changes",
              arguments: {
                documentId: deckDoc.id,
                version: deckInfo.version,
                summary: "Hidden handle check",
                changes: [
                  {
                    kind: "text",
                    slide: 1,
                    shape: "2",
                    paragraphs: [`Claim ${handle}.`],
                  },
                ],
              },
            })
            .then((res) => structured<{ status: string; unfoundCitations?: string[] }>(res)),
        ),
      );
      expect(deckHidden.map((r) => r.unfoundCitations?.length ?? 0)).toEqual([1, 1, 1]);
    } finally {
      await agent.close();
      await core.close();
    }
  });

  // protects=read-bound stand-in widens from the pairing's largest issued Passage number past 99,999 so parted reads and phrase search stay inside resultBound (#4065); fails_when=a pairing past 99,999 overflows resultBound because measurement still uses 5-digit 99_999
  it("widens the read-bound stand-in past 99,999 so parted reads and phrase search stay within resultBound", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const canvasFiles = createCanvasFiles(join(dataDir, "Canvases"));
    const openCore = async () =>
      startCore(dataDir, {
        keychain,
        canvasFiles,
        agents: await agentsAdapter(dataDir),
      });

    // 1. Unit verification of standInNumber across the 99,999 -> 100,000 width boundary.
    const unitDb = openDatabase(join(dataDir, "standin-unit.sqlite"));
    try {
      migrate(unitDb);
      const reg = createPassageCiteRegistry({
        storage: {
          db: unitDb,
          now: () => "2026-04-15T10:00:00.000Z",
          newId: () => "00000000-0000-4000-8000-000000000001",
        },
      });
      expect(reg.standInNumber("pair-fresh", 1)).toBe(99_999);
      unitDb.run(
        `INSERT INTO agent_passage_handles (
           id, pairing_id, handle, number, passage_id, content_hash, text_hash,
           document_id, position, transcript_before, last_used, created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 1, ?, ?, NULL)`,
        [
          "seed-edge",
          "pair-edge",
          "aa2345",
          BigInt(99_998),
          "p-edge",
          "ch-edge",
          "th-edge",
          "2026-04-15T10:00:00.000Z",
          "2026-04-15T10:00:00.000Z",
        ],
      );
      expect(reg.standInNumber("pair-edge", 1)).toBe(99_999);
      expect(reg.standInNumber("pair-edge", 2)).toBe(999_999);
      expect(reg.standInNumber("pair-edge", 1_000_000)).toBe(9_999_999);
    } finally {
      unitDb.close();
    }

    // 2. End-to-end parted read_passages and phrase search seeded past 99,999.
    const core1 = await openCore();
    const coast = await core1.createLibraryGroup({ name: "Coast", description: "Long docs." });
    const denseSection = (n: number) =>
      `## Section ${n}\n\n` +
      Array.from(
        { length: 40 },
        (_, i) =>
          `Beacon signal ${n}.${i + 1} recorded steady tidal pressure across berth ${(i % 9) + 1}.`,
      ).join(" ");
    const longDoc = Array.from({ length: 20 }, (_, idx) => denseSection(idx + 1)).join("\n\n");
    const [doc] = await addAndProcess(core1, [
      await writeSourceFile(sources, "LongLog.md", longDoc),
    ]);
    if (!doc) throw new Error("LongLog wasn't added.");
    await core1.assignDocumentGroup(doc.id, coast.id);
    await core1.setAgentsEnabled(true);
    const { pairing, launch } = await core1.connectAgent({
      name: "Agent",
      folderIds: [coast.id],
      propose: true,
    });
    await core1.close();

    // Seed the pairing's handle table at number = 100,000 so every newly issued handle has >= 6 digits.
    const rawDb = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      rawDb.run(
        `INSERT INTO agent_passage_handles (
           id, pairing_id, handle, number, passage_id, content_hash, text_hash,
           document_id, position, transcript_before, last_used, created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 1, ?, ?, NULL)`,
        [
          "seed-100k",
          pairing.id,
          "bb2345",
          BigInt(100_000),
          "p-seed-100k",
          "ch-seed-100k",
          "th-seed-100k",
          "2026-04-15T10:00:00.000Z",
          "2026-04-15T10:00:00.000Z",
        ],
      );
    } finally {
      rawDb.close();
    }

    const core2 = await openCore();
    const agent = await connectLegacyAgent(launch);
    try {
      const part1 = structured<{
        part: number;
        parts: number;
        plan: string;
        documents: { text?: string }[];
      }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { folderId: coast.id, part: 1, cited: true },
        }),
      );
      expect(part1.parts).toBeGreaterThanOrEqual(2);
      expect(resultFits(part1, DEFAULT_RESULT_BOUND)).toBe(true);
      const part1Text = part1.documents.map((each) => each.text ?? "").join("\n");
      expect(part1Text).toMatch(/\[:10000\d\.\d+[a-z]{2}\]/);

      const part2 = structured<{ documents: { text?: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { folderId: coast.id, part: 2, plan: part1.plan, cited: true },
        }),
      );
      expect(resultFits(part2, DEFAULT_RESULT_BOUND)).toBe(true);

      const phraseRes = structured<{ documents: { sentences?: { cite?: string }[] }[] }>(
        await agent.callTool({
          name: "search",
          arguments: {
            phrases: ["Beacon signal"],
            cited: true,
          },
        }),
      );
      expect(resultFits(phraseRes, DEFAULT_RESULT_BOUND)).toBe(true);
      const phraseCites = phraseRes.documents.flatMap((d) =>
        (d.sentences ?? []).map((s) => s.cite ?? ""),
      );
      expect(phraseCites.some((c) => /^\[:1000\d{2}\.\d+[a-z]{2}\]$/.test(c))).toBe(true);
    } finally {
      await agent.close();
      await core2.close();
    }
  });

  // protects=Passages up to 421 sentences use `[:P.Sxx]` handles while Passages with 422 or 423+ sentences do not use the short form at all and keep legacy `[cite:xxxxxx.S]` handles on every sentence (#4065); fails_when=a >421-sentence Passage emits `[:P.Sxx]` handles (allowing S=1 and S=423 to share a check bigram) or fails to resolve its legacy handles
  it("uses [:P.Sxx] at 421 sentences and keeps legacy [cite:xxxxxx.S] for all sentences at 422 and 423 sentences", async () => {
    expect(MAX_SHORT_HANDLE_SENTENCES).toBe(421);
    const makePassage = (count: number) =>
      Array.from({ length: count }, (_, i) => `Row ${i + 1} holds.`).join(" ");
    const text421 = makePassage(421);
    const text422 = makePassage(422);
    const text423 = makePassage(423);
    expect(citeSpansOf(text421)).toHaveLength(421);
    expect(citeSpansOf(text422)).toHaveLength(422);
    expect(citeSpansOf(text423)).toHaveLength(423);

    const reg = createPassageCiteRegistry({ runPrefix: "lg" });

    // 421 sentences: uses short handles [:1.Sxx] with 421 distinct check bigrams.
    const e421 = reg.indexPassage("pair-long", "p-421", "h-421", text421);
    expect(e421.number).toBe(1);
    const checks421 = new Set<string>();
    for (let s = 1; s <= 421; s++) {
      const tag = e421.shortTag(s);
      expect(tag).toMatch(new RegExp(`^\\[:1\\.${s}[a-z]{2}\\]$`));
      checks421.add(e421.checkOf(s));
    }
    expect(checks421.size).toBe(421);
    const rendered421 = formatCitedWindow(text421, 0, text421.length, e421);
    expect(rendered421).toContain(e421.shortTag(1));
    expect(rendered421).toContain(e421.shortTag(421));
    expect(rendered421).not.toContain("[cite:");
    expect(reg.resolveShort("pair-long", 1, 1, e421.checkOf(1))).toMatchObject({
      status: "ok",
      quote: "Row 1 holds.",
    });
    expect(reg.resolveShort("pair-long", 1, 421, e421.checkOf(421))).toMatchObject({
      status: "ok",
      quote: "Row 421 holds.",
    });
    expect(reg.resolveShort("pair-long", 1, 422, e421.checkOf(422))).toEqual({
      status: "unknown",
    });

    // 422 sentences: no short number allocated; every sentence keeps [cite:xxxxxx.S].
    const e422 = reg.indexPassage("pair-long", "p-422", "h-422", text422);
    expect(e422.number).toBeNull();
    const rendered422 = formatCitedWindow(text422, 0, text422.length, e422);
    expect(rendered422).not.toMatch(/\[:\d+\.\d+[a-z]{2}\]/);
    expect(e422.shortTag(1)).toBe(`[cite:${e422.handle}.1]`);
    expect(e422.shortTag(422)).toBe(`[cite:${e422.handle}.422]`);
    expect(rendered422).toContain(`[cite:${e422.handle}.1] Row 1 holds.`);
    expect(rendered422).toContain(`[cite:${e422.handle}.422] Row 422 holds.`);
    expect(reg.resolve("pair-long", e422.handle, 1)).toMatchObject({
      status: "ok",
      quote: "Row 1 holds.",
    });
    expect(reg.resolve("pair-long", e422.handle, 422)).toMatchObject({
      status: "ok",
      quote: "Row 422 holds.",
    });
    expect(reg.resolveShort("pair-long", 2, 1, e422.checkOf(1))).toEqual({ status: "unknown" });

    // 423 sentences: no short number allocated; sentence 1 and sentence 423 both keep legacy handles
    // and never collide or resolve via [:P.Sxx].
    const e423 = reg.indexPassage("pair-long", "p-423", "h-423", text423);
    expect(e423.number).toBeNull();
    const rendered423 = formatCitedWindow(text423, 0, text423.length, e423);
    expect(rendered423).not.toMatch(/\[:\d+\.\d+[a-z]{2}\]/);
    expect(e423.shortTag(1)).toBe(`[cite:${e423.handle}.1]`);
    expect(e423.shortTag(423)).toBe(`[cite:${e423.handle}.423]`);
    expect(rendered423).toContain(`[cite:${e423.handle}.1] Row 1 holds.`);
    expect(rendered423).toContain(`[cite:${e423.handle}.423] Row 423 holds.`);
    expect(reg.resolve("pair-long", e423.handle, 1)).toMatchObject({
      status: "ok",
      quote: "Row 1 holds.",
    });
    expect(reg.resolve("pair-long", e423.handle, 423)).toMatchObject({
      status: "ok",
      quote: "Row 423 holds.",
    });
    expect(reg.resolveShort("pair-long", 2, 423, e423.checkOf(423))).toEqual({
      status: "unknown",
    });

    // Next normal Passage takes monotonic number 2 (the 422- and 423-sentence Passages took none).
    const afterLong = reg.indexPassage("pair-long", "p-next", "h-next", "Short passage.");
    expect(afterLong.number).toBe(2);

    // End-to-end through core + MCP: a single-Passage Document with 423 sentences emits legacy
    // `[cite:xxxxxx.S]` handles on read_passages and resolves them cleanly in create_mind.
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const core = await startCore(dataDir, {
      keychain,
      agents: await agentsAdapter(dataDir),
    });
    try {
      const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
      // Short sentences fit inside a single Passage while exceeding 421 sentences.
      const dense423 = ["First!", ...Array.from({ length: 421 }, () => "A!"), "Last!"].join(" ");
      expect(citeSpansOf(dense423)).toHaveLength(423);
      const docPath = await writeSourceFile(sources, "LongPassage.md", dense423);
      const [doc] = await addAndProcess(core, [docPath]);
      if (!doc) throw new Error("LongPassage wasn't added.");
      await core.assignDocumentGroup(doc.id, coast.id);
      await core.setAgentsEnabled(true);
      const conn = await core.connectAgent({
        name: "Long Reader",
        folderIds: [coast.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(conn.launch);
      try {
        const read = structured<{ passages: { text: string }[] }>(
          await agent.callTool({
            name: "read_passages",
            arguments: { documentId: doc.id, cited: true },
          }),
        );
        expect(read.passages).toHaveLength(1);
        const textOut = read.passages[0]?.text ?? "";
        expect(textOut).not.toMatch(/\[:\d+\.\d+[a-z]{2}\]/);
        const h1 = textOut.match(/(\[cite:[a-z2-9]{6}\.1\]) First!/)?.[1] ?? "";
        const h423 = textOut.match(/(\[cite:[a-z2-9]{6}\.423\]) Last!/)?.[1] ?? "";
        expect(h1).toMatch(/^\[cite:[a-z2-9]{6}\.1\]$/);
        expect(h423).toMatch(/^\[cite:[a-z2-9]{6}\.423\]$/);

        const created = structured<{ mindId: string; found: number; citations: unknown[] }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Long Passage Citations",
              folderId: coast.id,
              markdown: `First fact ${h1}. Last fact ${h423}.`,
            },
          }),
        );
        expect(created).toMatchObject({ found: 2, citations: [] });
        const quotes = (await inspectCitations(core, created.mindId)).citations.map((c) => c.quote);
        expect(quotes).toEqual(["First!", "Last!"]);
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=when a live Transcript read at 421 sentences grows to 422 sentences, already-issued `[:P.Sxx]` handles behave identically to the corresponding legacy `[cite:xxxxxx.S]` handles in every state (at 421, grown to 422 same session, after fresh legacy read at 422, on mid-transcript edit, and after restart), while `S > 421` in short form stays unknown (#4065, R1); fails_when=a short handle issued before growth is refused or diverges from legacy `[cite:xxxxxx.S]`
  it("keeps issued short handles identical to legacy handles when a live Transcript grows past 421 sentences (R1)", async () => {
    const dataDir = await createTempDataFolder();
    const dbPath = join(dataDir, DATABASE_FILE);
    const db = openDatabase(dbPath);
    migrate(db, migrations);

    const makeTranscript = (count: number, first = "Start1!") =>
      [first, ...Array.from({ length: count - 2 }, (_, i) => `M${i + 2}!`), `End${count}!`].join(
        " ",
      );
    const text421 = makeTranscript(421);
    const text422 = `${text421} End422!`;
    const text422Edited = `${makeTranscript(421, "Changed1!")} End422!`;
    expect(citeSpansOf(text421)).toHaveLength(421);
    expect(citeSpansOf(text422)).toHaveLength(422);
    expect(citeSpansOf(text422Edited)).toHaveLength(422);

    const docId = "doc-transcript";
    const docName = "Live Hearing";
    let current = {
      passageId: "p-tr-421",
      documentId: docId,
      documentName: docName,
      documentKind: "transcript" as const,
      contentHash: "ch-tr-421",
      position: 0,
      seq: 0,
      text: text421,
      windowFrom: 0,
      windowTo: text421.length,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page" as const, from: 1, to: 1 },
    };

    let idSeq = 0;
    const makeSession = () => {
      const registry = createPassageCiteRegistry({
        runPrefix: "tr",
        storage: {
          db,
          now: () => "2026-11-01T09:00:00.000Z",
          newId: () => `row-${++idSeq}`,
        },
      });
      const access = agentAccessWith({
        documentsIn: () => [docId],
        documentsNamed: (ids) =>
          ids.includes(docId) ? [{ id: docId, name: docName, kind: "transcript" }] : [],
        liveDocuments: () => [{ id: docId, name: docName, contentHash: current.contentHash }],
        passage: (id) => (id === current.passageId ? current : null),
        passagesBetween: (id, from, to) => (id === docId && from <= 0 && to >= 0 ? [current] : []),
        citing: {
          citeQuote: (passageId, quote) => {
            if (passageId !== current.passageId || !current.text.includes(quote)) return null;
            return {
              passageId: current.passageId,
              documentId: docId,
              documentName: docName,
              contentHash: current.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: current.location,
              quote,
              check: "found",
              checkReason: null,
            };
          },
          locate: () => null,
        },
        passageCites: registry,
      });
      return { registry, access };
    };

    const normalizeCheck = (
      res: {
        citations: {
          cite: string;
          check: string;
          document: string | null;
          quote: string | null;
          changed: boolean;
          text?: string;
        }[];
      },
      tag: string,
    ) => {
      const hit = res.citations.find((c) => c.cite === tag);
      if (!hit) throw new Error(`Missing citation result for ${tag}`);
      return {
        check: hit.check,
        document: hit.document,
        quote: hit.quote,
        changed: hit.changed,
        text: hit.text,
      };
    };

    try {
      // State 1: Read at 421 sentences -> emits short handles [:1.Sxx]; grab both short and legacy forms.
      const s1 = makeSession();
      const read1 = await s1.access.readPassages({ documentId: docId, cited: true });
      const text1 = read1.passages.map((p) => p.text).join("\n");
      const short1 = text1.match(/(\[:1\.1[a-z]{2}\]) Start1!/)?.[1] ?? "";
      const short421 = text1.match(/(\[:1\.421[a-z]{2}\]) End421!/)?.[1] ?? "";
      expect(short1).toMatch(/^\[:1\.1[a-z]{2}\]$/);
      expect(short421).toMatch(/^\[:1\.421[a-z]{2}\]$/);
      expect(text1).not.toContain("[cite:");
      s1.registry.flush();

      const row1 = db.get<{ handle: string; number: number | bigint | null }>(
        "SELECT handle, number FROM agent_passage_handles WHERE pairing_id = ? AND passage_id = ?",
        ["pairing", "p-tr-421"],
      );
      expect(row1).toBeTruthy();
      const legacyHandle1 = row1?.handle ?? "";
      expect(Number(row1?.number)).toBe(1);
      const legacy1 = `[cite:${legacyHandle1}.1]`;
      const legacy421 = `[cite:${legacyHandle1}.421]`;
      const short422 = shortSentenceTag(
        1,
        422,
        shortCiteCheck("pairing", "p-tr-421", "ch-tr-421", 422),
      );
      const legacy422Old = `[cite:${legacyHandle1}.422]`;

      const state1Check = await s1.access.checkCitations({
        text: `${short1} ${legacy1} ${short421} ${legacy421}`,
      });
      expect(normalizeCheck(state1Check, short1)).toEqual(normalizeCheck(state1Check, legacy1));
      expect(normalizeCheck(state1Check, short1)).toMatchObject({
        check: "found",
        quote: "Start1!",
        changed: false,
      });
      expect(normalizeCheck(state1Check, short421)).toEqual(normalizeCheck(state1Check, legacy421));
      expect(normalizeCheck(state1Check, short421)).toMatchObject({
        check: "found",
        quote: "End421!",
        changed: false,
      });

      // State 2: Grow live Transcript to 422 sentences in the same session (no fresh read yet).
      current = {
        ...current,
        passageId: "p-tr-422",
        contentHash: "ch-tr-422",
        text: text422,
        windowTo: text422.length,
      };
      const state2Check = await s1.access.checkCitations({
        text: `${short1} ${legacy1} ${short421} ${legacy421} ${short422} ${legacy422Old}`,
      });
      expect(normalizeCheck(state2Check, short1)).toEqual(normalizeCheck(state2Check, legacy1));
      expect(normalizeCheck(state2Check, short1)).toMatchObject({
        check: "found",
        quote: "Start1!",
        changed: true,
      });
      expect(normalizeCheck(state2Check, short421)).toEqual(normalizeCheck(state2Check, legacy421));
      expect(normalizeCheck(state2Check, short421)).toMatchObject({
        check: "found",
        quote: "End421!",
        changed: true,
      });
      expect(normalizeCheck(state2Check, short422)).toMatchObject({ check: "unknown" });
      expect(normalizeCheck(state2Check, legacy422Old)).toMatchObject({ check: "unknown" });

      // State 3: Fresh read after growth to 422 -> emits legacy handles; earlier short & legacy stay identical.
      const read2 = await s1.access.readPassages({ documentId: docId, cited: true });
      const text2 = read2.passages.map((p) => p.text).join("\n");
      expect(text2).not.toMatch(/\[:\d+\.\d+[a-z]{2}\]/);
      const freshLegacy1 = text2.match(/(\[cite:[a-z2-9]{6}\.1\]) Start1!/)?.[1] ?? "";
      const freshLegacy422 = text2.match(/(\[cite:[a-z2-9]{6}\.422\]) End422!/)?.[1] ?? "";
      expect(freshLegacy1).toMatch(/^\[cite:[a-z2-9]{6}\.1\]$/);
      expect(freshLegacy422).toMatch(/^\[cite:[a-z2-9]{6}\.422\]$/);
      s1.registry.flush();

      const state3Check = await s1.access.checkCitations({
        text: `${short1} ${legacy1} ${short421} ${legacy421} ${freshLegacy422} ${short422}`,
      });
      expect(normalizeCheck(state3Check, short1)).toEqual(normalizeCheck(state3Check, legacy1));
      expect(normalizeCheck(state3Check, short1)).toMatchObject({
        check: "found",
        quote: "Start1!",
        changed: true,
      });
      expect(normalizeCheck(state3Check, short421)).toEqual(normalizeCheck(state3Check, legacy421));
      expect(normalizeCheck(state3Check, short421)).toMatchObject({
        check: "found",
        quote: "End421!",
        changed: true,
      });
      expect(normalizeCheck(state3Check, freshLegacy422)).toMatchObject({
        check: "found",
        quote: "End422!",
        changed: false,
      });
      expect(normalizeCheck(state3Check, short422)).toMatchObject({ check: "unknown" });

      // Same-session destructive edit above sentence 421: both earlier short & legacy refuse identically ("changed").
      const saved422 = current;
      current = {
        ...current,
        passageId: "p-tr-422-edit",
        contentHash: "ch-tr-422-edit",
        text: text422Edited,
        windowTo: text422Edited.length,
      };
      const editedCheck = await s1.access.checkCitations({ text: `${short421} ${legacy421}` });
      expect(normalizeCheck(editedCheck, short421)).toEqual(normalizeCheck(editedCheck, legacy421));
      expect(normalizeCheck(editedCheck, short421)).toMatchObject({
        check: "not-found",
        document: docName,
        changed: true,
      });
      current = saved422;

      // State 4: Restart (fresh registry hydrated from SQLite) while Transcript stands at 422.
      const s2 = makeSession();
      const state4Check = await s2.access.checkCitations({
        text: `${short1} ${legacy1} ${short421} ${legacy421} ${freshLegacy1} ${freshLegacy422} ${short422}`,
      });
      expect(normalizeCheck(state4Check, short1)).toEqual(normalizeCheck(state4Check, legacy1));
      expect(normalizeCheck(state4Check, short1)).toMatchObject({
        check: "not-found",
        document: docName,
        changed: true,
      });
      expect(normalizeCheck(state4Check, short421)).toEqual(normalizeCheck(state4Check, legacy421));
      expect(normalizeCheck(state4Check, short421)).toMatchObject({
        check: "not-found",
        document: docName,
        changed: true,
      });
      expect(normalizeCheck(state4Check, freshLegacy1)).toMatchObject({
        check: "found",
        quote: "Start1!",
        changed: false,
      });
      expect(normalizeCheck(state4Check, freshLegacy422)).toMatchObject({
        check: "found",
        quote: "End422!",
        changed: false,
      });
      expect(normalizeCheck(state4Check, short422)).toMatchObject({ check: "unknown" });
    } finally {
      db.close();
    }
  });

  // protects=a 1-sentence in-scope Passage given unissued sentence 2 with a mathematically valid check receives out-of-range advice rather than generic unknown, while revoked-scope handles (exact, unissued, or typo) always get generic unknown with zero scope disclosure (#4065, R2); fails_when=valid check on unissued S=2 suppresses out-of-range advice or revoked-scope handles leak document names
  it("gives out-of-range advice for unissued sentence 2 with valid check on a 1-sentence in-scope Passage while keeping revoked scope silent (R2)", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const keychain = createMemoryKeychain();
    const core = await startCore(dataDir, {
      keychain,
      agents: await agentsAdapter(dataDir),
    });
    try {
      const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
      const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
      const briefPath = await writeSourceFile(
        sources,
        "Brief.md",
        "Only one sentence in this document.",
      );
      const secretPath = await writeSourceFile(sources, "Secret.md", "Private one-sentence file.");
      const [briefDoc, secretDoc] = await addAndProcess(core, [briefPath, secretPath]);
      if (!briefDoc || !secretDoc) throw new Error("Documents weren't added.");
      await core.assignDocumentGroup(briefDoc.id, coast.id);
      await core.assignDocumentGroup(secretDoc.id, vault.id);
      await core.setAgentsEnabled(true);
      const conn = await core.connectAgent({
        name: "Advisor",
        folderIds: [coast.id, vault.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(conn.launch);
      try {
        const readBrief = structured<{ passages: { text: string }[] }>(
          await agent.callTool({
            name: "read_passages",
            arguments: { documentId: briefDoc.id, cited: true },
          }),
        );
        const readSecret = structured<{ passages: { text: string }[] }>(
          await agent.callTool({
            name: "read_passages",
            arguments: { documentId: secretDoc.id, cited: true },
          }),
        );
        const briefTag1 = readBrief.passages[0]?.text.match(/\[:1\.1([a-z]{2})\]/)?.[0] ?? "";
        const briefCheck1 = readBrief.passages[0]?.text.match(/\[:1\.1([a-z]{2})\]/)?.[1] ?? "";
        const secretTag1 = readSecret.passages[0]?.text.match(/\[:2\.1([a-z]{2})\]/)?.[0] ?? "";
        expect(briefTag1).toMatch(/^\[:1\.1[a-z]{2}\]$/);
        expect(secretTag1).toMatch(/^\[:2\.1[a-z]{2}\]$/);

        // Read the stored Passage rows from SQLite to compute exact valid check bigrams for unissued S=2.
        const rawDb = openDatabase(join(dataDir, DATABASE_FILE));
        let briefS2Valid: string;
        let secretS2Valid: string;
        try {
          const rows = rawDb.all<{
            number: number | bigint;
            passage_id: string;
            content_hash: string;
          }>(
            "SELECT number, passage_id, content_hash FROM agent_passage_handles WHERE pairing_id = ? AND number IN (1, 2) ORDER BY number ASC",
            [conn.pairing.id],
          );
          const r1 = rows.find((r) => Number(r.number) === 1);
          const r2 = rows.find((r) => Number(r.number) === 2);
          if (!r1 || !r2) throw new Error("Expected persisted short handle rows.");
          briefS2Valid = shortSentenceTag(
            1,
            2,
            shortCiteCheck(conn.pairing.id, r1.passage_id, r1.content_hash, 2),
          );
          secretS2Valid = shortSentenceTag(
            2,
            2,
            shortCiteCheck(conn.pairing.id, r2.passage_id, r2.content_hash, 2),
          );
        } finally {
          rawDb.close();
        }
        const briefS2Typo = shortSentenceTag(1, 2, briefCheck1);

        // 1. In-scope 1-sentence Passage given unissued S=2 with valid check -> out-of-range advice (NOT generic unknown).
        const checkedInScope = structured<{
          citations: { cite: string; check: string; text?: string }[];
        }>(
          await agent.callTool({
            name: "check_citations",
            arguments: { text: `Valid check ${briefS2Valid}. Off-by-one ${briefS2Typo}.` },
          }),
        );
        const byCiteIn = new Map(checkedInScope.citations.map((c) => [c.cite, c]));
        const validS2Report = byCiteIn.get(briefS2Valid);
        expect(validS2Report?.check).toBe("unknown");
        expect(validS2Report?.text).toContain("Brief");
        expect(validS2Report?.text).toContain("1 sentence");
        expect(validS2Report?.text).not.toBe(
          translate("en", "agents.propose.citationUnknownHandle"),
        );
        const typoS2Report = byCiteIn.get(briefS2Typo);
        expect(typoS2Report?.check).toBe("unknown");
        expect(typoS2Report?.text).toContain(briefTag1);

        // Also verify propose_changes returns out-of-range advice for briefS2Valid.
        const mind = await core.createMind({ folderId: coast.id });
        const listed = structured<{ version: string }>(
          await agent.callTool({
            name: "read_mind",
            arguments: { mindId: mind.id, named: true },
          }),
        );
        const proposed = structured<{
          citations: { cite: string; check: string; text?: string }[];
        }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: listed.version,
              changes: [{ paragraph: "¶0+", text: `Claim ${briefS2Valid}.` }],
            },
          }),
        );
        const proposedHit = proposed.citations.find((c) => c.cite === briefS2Valid);
        expect(proposedHit?.check).toBe("unknown");
        expect(proposedHit?.text).toContain("Brief");
        expect(proposedHit?.text).toContain("1 sentence");
        expect(proposedHit?.text).not.toBe(translate("en", "agents.propose.citationUnknownHandle"));

        // 2. Revoke Vault: exact handle, valid-check unissued S=2, and distance-1 typo all get generic unknown with ZERO leak.
        await core.updateAgent(conn.pairing.id, { folderIds: [coast.id] });
        const secretCheck1 = secretTag1.slice(-3, -1);
        const secretTypoLast = ["z", "a", "b"].find(
          (ch) => ch !== secretCheck1[1] && `${secretCheck1[0] ?? ""}${ch}` !== briefCheck1,
        );
        if (!secretTypoLast) throw new Error("Expected a non-colliding typo character.");
        const secretTypo = `${secretTag1.slice(0, -2)}${secretTypoLast}]`;
        const checkedRevoked = structured<{
          citations: { cite: string; check: string; text?: string }[];
        }>(
          await agent.callTool({
            name: "check_citations",
            arguments: {
              text: `Exact ${secretTag1}. Unissued ${secretS2Valid}. Typo ${secretTypo}.`,
            },
          }),
        );
        const generic = translate("en", "agents.propose.citationUnknownHandle");
        for (const tag of [secretTag1, secretS2Valid, secretTypo]) {
          const hit = checkedRevoked.citations.find((c) => c.cite === tag);
          expect(hit?.check, tag).toBe("unknown");
          // A typo may sit two edits from Brief's handle, which is still in reach, and name it (#4131).
          if (tag !== secretTypo || hit?.text === generic) expect(hit?.text, tag).toBe(generic);
          else expect(hit?.text, tag).toContain(`Closest given: ${briefTag1}`);
          expect(hit?.text, tag).not.toContain(secretTag1);
          expect(hit?.text, tag).not.toContain("Secret");
          expect(hit?.text, tag).not.toContain("Private one-sentence");
        }
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  // protects=when a 1-sentence live Transcript grows without a fresh read, an unissued S=2 with the valid original check and an off-by-1 typo keep the exact same out-of-range/near advice as before growth, revoked and not-cited guards stay silent, and S=423 stays unknown even when the check collides with S=1 (#4065, R2); fails_when=growth causes inspectNumber to return null and ownsExactShortHandle suppresses advice to generic unknown, or revoked scope leaks document name, or S=423 resolves
  it("keeps out-of-range and near advice when a 1-sentence live Transcript grows without a fresh read while guarding revoked scope and S=423 (R2 grown)", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    migrate(db, migrations);

    const docId = "doc-live-call";
    const docName = "Live Call";
    const text1 = "Opening line.";
    const text2 = "Opening line. Second line.";
    const text423 = [
      "Opening line.",
      ...Array.from({ length: 422 }, (_, i) => `Turn ${i + 2}.`),
    ].join(" ");
    const textEdited = "Edited opening. Second line.";
    expect(citeSpansOf(text1)).toHaveLength(1);
    expect(citeSpansOf(text2)).toHaveLength(2);
    expect(citeSpansOf(text423)).toHaveLength(423);

    let inScopeIds: string[] = [docId];
    let markedNotCited = false;
    let current = {
      passageId: "p-call-1",
      documentId: docId,
      documentName: docName,
      documentKind: "transcript" as const,
      contentHash: "ch-call-1",
      position: 0,
      seq: 0,
      text: text1,
      windowFrom: 0,
      windowTo: text1.length,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page" as const, from: 1, to: 1 },
    };

    let idSeq = 0;
    const registry = createPassageCiteRegistry({
      runPrefix: "lc",
      storage: {
        db,
        now: () => "2026-11-01T09:00:00.000Z",
        newId: () => `row-${++idSeq}`,
      },
    });
    const access = agentAccessWith({
      documentsIn: () => inScopeIds,
      documentsNamed: (ids) =>
        ids.includes(docId) ? [{ id: docId, name: docName, kind: "transcript" }] : [],
      liveDocuments: () => [{ id: docId, name: docName, contentHash: current.contentHash }],
      notCited: () => markedNotCited,
      passage: (id) => (id === current.passageId ? current : null),
      passagesBetween: (id, from, to) => (id === docId && from <= 0 && to >= 0 ? [current] : []),
      citing: {
        citeQuote: (passageId, quote) => {
          if (passageId !== current.passageId || !current.text.includes(quote)) return null;
          return {
            passageId: current.passageId,
            documentId: docId,
            documentName: docName,
            contentHash: current.contentHash,
            pageFrom: 1,
            pageTo: 1,
            location: current.location,
            quote,
            check: "found",
            checkReason: null,
          };
        },
        locate: () => null,
      },
      passageCites: registry,
    });

    const generic = translate("en", "agents.propose.citationUnknownHandle");
    const hitOf = (
      res: {
        citations: {
          cite: string;
          check: string;
          quote: string | null;
          changed: boolean;
          text?: string;
        }[];
      },
      tag: string,
    ) => {
      const hit = res.citations.find((c) => c.cite === tag);
      if (!hit) throw new Error(`Missing citation result for ${tag}`);
      return hit;
    };

    try {
      // Read the 1-sentence live Transcript.
      const read1 = await access.readPassages({ documentId: docId, cited: true });
      const textRead = read1.passages.map((p) => p.text).join("\n");
      // As the Tool server does with every result it sends (#4131).
      access.shown?.(textRead);
      const match1 = textRead.match(/(\[:1\.1([a-z]{2})\]) Opening line\./);
      const tag1 = match1?.[1] ?? "";
      const check1 = match1?.[2] ?? "";
      expect(tag1).toMatch(/^\[:1\.1[a-z]{2}\]$/);
      registry.flush();

      const row = db.get<{ handle: string }>(
        "SELECT handle FROM agent_passage_handles WHERE pairing_id = ? AND number = 1",
        ["pairing"],
      );
      const legacyHandle = row?.handle ?? "";
      expect(legacyHandle).toBeTruthy();

      const check2 = shortCiteCheck("pairing", "p-call-1", "ch-call-1", 2);
      const check423 = shortCiteCheck("pairing", "p-call-1", "ch-call-1", 423);
      expect(check423).toBe(check1);
      const s2Valid = shortSentenceTag(1, 2, check2);
      const s2Typo = shortSentenceTag(1, 2, check1);
      const s423 = shortSentenceTag(1, 423, check423);
      const legacy2 = `[cite:${legacyHandle}.2]`;

      // Baseline before growth: S=1 found, valid-check S=2 gets out-of-range advice, S=2 typo gets near advice, S=423 stays unknown.
      const before = await access.checkCitations({
        text: `${tag1} ${s2Valid} ${s2Typo} ${s423} ${legacy2}`,
      });
      expect(hitOf(before, tag1)).toMatchObject({
        check: "found",
        quote: "Opening line.",
        changed: false,
      });
      const beforeS2Valid = hitOf(before, s2Valid);
      const beforeS2Typo = hitOf(before, s2Typo);
      const beforeS423 = hitOf(before, s423);
      const beforeLegacy2 = hitOf(before, legacy2);
      expect(beforeS2Valid.check).toBe("unknown");
      expect(beforeS2Valid.text).toContain(docName);
      expect(beforeS2Valid.text).toContain("1 sentence");
      expect(beforeS2Valid.text).not.toBe(generic);
      expect(beforeS2Typo.check).toBe("unknown");
      expect(beforeS2Typo.text).toContain(tag1);
      expect(beforeS423.check).toBe("unknown");
      expect(beforeLegacy2.check).toBe("unknown");
      expect(beforeLegacy2.text).toContain(docName);

      // Append a second sentence without a fresh read.
      current = {
        ...current,
        passageId: "p-call-2",
        contentHash: "ch-call-2",
        text: text2,
        windowTo: text2.length,
      };
      const afterGrow2 = await access.checkCitations({
        text: `${tag1} ${s2Valid} ${s2Typo} ${s423} ${legacy2}`,
      });
      expect(hitOf(afterGrow2, tag1)).toMatchObject({
        check: "found",
        quote: "Opening line.",
        changed: true,
      });
      expect(hitOf(afterGrow2, s2Valid).check).toBe("unknown");
      expect(hitOf(afterGrow2, s2Valid).text).toBe(beforeS2Valid.text);
      expect(hitOf(afterGrow2, s2Typo).check).toBe("unknown");
      expect(hitOf(afterGrow2, s2Typo).text).toBe(beforeS2Typo.text);
      expect(hitOf(afterGrow2, s423).check).toBe("unknown");
      expect(hitOf(afterGrow2, s423).quote).toBeNull();
      expect(hitOf(afterGrow2, legacy2).check).toBe("unknown");
      expect(hitOf(afterGrow2, legacy2).text).toBe(beforeLegacy2.text);

      // Even if the live Transcript grows to 423 sentences, S=423 stays unknown despite check423 === check1.
      current = {
        ...current,
        passageId: "p-call-423",
        contentHash: "ch-call-423",
        text: text423,
        windowTo: text423.length,
      };
      const afterGrow423 = await access.checkCitations({
        text: `${tag1} ${s2Valid} ${s423}`,
      });
      expect(hitOf(afterGrow423, tag1)).toMatchObject({
        check: "found",
        quote: "Opening line.",
        changed: true,
      });
      expect(hitOf(afterGrow423, s2Valid).check).toBe("unknown");
      expect(hitOf(afterGrow423, s2Valid).text).toBe(beforeS2Valid.text);
      expect(hitOf(afterGrow423, s423).check).toBe("unknown");
      expect(hitOf(afterGrow423, s423).quote).toBeNull();

      // Revoke scope after growth: every handle gets generic unknown with ZERO Document or quote disclosure.
      inScopeIds = [];
      const afterRevoke = await access.checkCitations({
        text: `${tag1} ${s2Valid} ${s2Typo} ${s423} ${legacy2}`,
      });
      for (const tag of [tag1, s2Valid, s2Typo, s423, legacy2]) {
        const hit = hitOf(afterRevoke, tag);
        expect(hit.check, tag).toBe("unknown");
        expect(hit.text, tag).toBe(generic);
        expect(hit.text, tag).not.toContain(docName);
        expect(hit.text, tag).not.toContain("Opening line");
      }

      // Restore scope, mark notCited after growth: every handle stays generic unknown with ZERO disclosure.
      inScopeIds = [docId];
      markedNotCited = true;
      const afterNotCited = await access.checkCitations({
        text: `${tag1} ${s2Valid} ${s2Typo} ${s423} ${legacy2}`,
      });
      for (const tag of [tag1, s2Valid, s2Typo, s423, legacy2]) {
        const hit = hitOf(afterNotCited, tag);
        expect(hit.check, tag).toBe("unknown");
        expect(hit.text, tag).toBe(generic);
        expect(hit.text, tag).not.toContain(docName);
      }

      // Destructive edit to sentence 1 (in scope, citable): S=1 reports changed/not-found, unissued S=2 stays generic unknown.
      markedNotCited = false;
      current = {
        ...current,
        passageId: "p-call-edit",
        contentHash: "ch-call-edit",
        text: textEdited,
        windowTo: textEdited.length,
      };
      const afterEdit = await access.checkCitations({ text: `${tag1} ${s2Valid}` });
      expect(hitOf(afterEdit, tag1)).toMatchObject({ check: "not-found", changed: true });
      expect(hitOf(afterEdit, s2Valid)).toMatchObject({ check: "unknown", text: generic });
    } finally {
      db.close();
    }
  });

  // protects=across all 422 possible check bigrams, a wrong-check handle is never accepted, a handle at edit distance 1 from a sibling sentence suggests that sibling, and a handle beyond edit distance 1 from every issued handle gets no near-match advice; fails_when=check verification accepts a wrong bigram or near-match lookup misses/over-triggers across seeds
  it("keeps wrong-check rejection and near-match boundaries exact across all 422 check bigrams", () => {
    const text = [
      "# Adversarial",
      "",
      "Harbour revenue reached 420 million in 2025. POSIX [:alpha:] and ratio [:30] appear verbatim, plus decoy [:1.1aa].",
    ].join("\n");
    const spans = citeSpansOf(text);
    expect(spans).toHaveLength(3);
    const sNum = 2;
    const pairingId = "pairing-all-422";
    const contentHash = "hash-all-422";
    const idForSeed = new Map<number, string>();
    for (let i = 0; idForSeed.size < SHORT_CITE_BIGRAMS.length; i += 1) {
      const pid = `passage-${i}`;
      const seed = passageCheckSeed(pairingId, pid, contentHash);
      if (!idForSeed.has(seed)) idForSeed.set(seed, pid);
    }

    const seenGoodChecks = new Set<string>();
    const siblingNearHits: Array<{ goodCheck: string; wrongTag: string; near: string[] }> = [];

    for (let seed = 0; seed < SHORT_CITE_BIGRAMS.length; seed += 1) {
      const pid = idForSeed.get(seed);
      if (!pid) throw new Error(`Missing passageId for seed ${seed}`);
      const registry = createPassageCiteRegistry();
      const entry = registry.indexPassage(pairingId, pid, contentHash, text);
      const pNum = entry.number;
      if (pNum === null) throw new Error("Expected short Passage number.");
      const goodCheck = entry.checkOf(sNum);
      seenGoodChecks.add(goodCheck);

      const issuedInners = spans.map((sp) => `${pNum}.${sp.index}${entry.checkOf(sp.index)}`);

      const naiveBad =
        SHORT_CITE_BIGRAMS.find(
          (bg) =>
            bg[0] !== goodCheck[0] &&
            bg[1] !== goodCheck[1] &&
            !(bg[0] === goodCheck[1] && bg[1] === goodCheck[0]),
        ) ?? "zz";
      expect(
        registry.resolveShort(pairingId, pNum, sNum, naiveBad, () => ({ text, contentHash })),
      ).toEqual({ status: "unknown" });
      const given = createGivenHandles();
      given.add(entry);
      given.show(issuedInners.map((inner) => `[:${inner}]`).join(" "));
      const oneEditFrom = (typed: string) =>
        givenNear(typed, given, 1)
          .filter((near) => near.distance === 1)
          .map((near) => near.cite);
      const naiveNear = oneEditFrom(shortSentenceTag(pNum, sNum, naiveBad));
      if (naiveNear.length > 0) {
        siblingNearHits.push({
          goodCheck,
          wrongTag: shortSentenceTag(pNum, sNum, naiveBad),
          near: naiveNear,
        });
      }

      const farBad = SHORT_CITE_BIGRAMS.find((bg) => {
        const candidate = `${pNum}.${sNum}${bg}`;
        return issuedInners.every(
          (handle) => handle !== candidate && !isEditDistanceOne(handle, candidate),
        );
      });
      expect(farBad).toBeDefined();
      if (!farBad) continue;
      expect(
        registry.resolveShort(pairingId, pNum, sNum, farBad, () => ({ text, contentHash })),
      ).toEqual({ status: "unknown" });
      expect(oneEditFrom(shortSentenceTag(pNum, sNum, farBad))).toEqual([]);
    }

    expect(seenGoodChecks.size).toBe(SHORT_CITE_BIGRAMS.length);
    expect(siblingNearHits).toEqual([
      { goodCheck: "av", wrongTag: "[:1.2ba]", near: ["[:1.3ba]"] },
      { goodCheck: "zt", wrongTag: "[:1.2aa]", near: ["[:1.3aa]"] },
    ]);
  });
});
