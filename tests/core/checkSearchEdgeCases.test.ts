/**
 * Regression, property, cap, and option-wiring tests for Check-scoped keyword ranking (#4346):
 * - N = 1 minimal-support line and N = 2..4 with other-subject Documents (Library-wide IDF + FTS5
 *   within-Document order).
 * - Chinese, Japanese, and Korean Document names matched by name alone.
 * - Line-end hyphenation ("inter-\nnational") and a seeded property test proving matching parity
 *   between `checkKeywordSearch` and `keywordSearch` across generated scripts and edge forms.
 * - Candidate caps: Document rank 30 kept vs rank 31 dropped; 6 Passages per candidate Document.
 * - Explicit `checkRank` option on `evidence.search` so passing `about` alone never switches to
 *   the Check ranker silently.
 */
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import {
  checkKeywordSearch,
  MAX_CANDIDATE_DOCUMENTS,
  PASSAGES_PER_CANDIDATE_DOCUMENT,
} from "../../src/core/documents/checkSearch";
import { createEvidence } from "../../src/core/documents/evidence";
import { keywordSearch } from "../../src/core/documents/search";
import type { EvidenceSearchToolOptions } from "../../src/core/documents/searchTool";
import { openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

interface CheckTaskPayload {
  sentences: { n: number; text: string; passages?: string[] }[];
  passages: { ref: string; document: string; documentId: string; text: string }[];
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

function makeInspectRunner(
  getMindId: () => string,
  onTask: (task: CheckTaskPayload) => void,
): OwnAiRunner {
  return {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => true,
    status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        onTask(
          structured<CheckTaskPayload>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: getMindId() },
            }),
          ),
        );
        return { kind: "finished", reply: "Done." };
      } finally {
        await agent.close();
      }
    },
  };
}

async function runOwnCheckPassages(
  docs: readonly { name: string; content: string }[],
  sentences: readonly string[],
): Promise<{
  bySentence: { text: string; passages: { document: string; text: string }[] }[];
  dataDir: string;
  docIds: string[];
}> {
  let mindId = "";
  let seen: CheckTaskPayload | null = null;
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: makeInspectRunner(
        () => mindId,
        (task) => {
          seen = task;
        },
      ),
    },
    { modelSetUp: false },
  );
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Check Scope", description: "" });
  const sources = await createSourceFolder();
  const paths: string[] = [];
  for (const doc of docs) paths.push(await writeSourceFile(sources, doc.name, doc.content));
  const added = await addAndProcess(core, paths, 120_000);
  for (const doc of added) await core.assignDocumentGroup(doc.id, folder.id);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: false,
  });
  const mind = await core.createMind({ title: "Check Note", folderId: folder.id });
  mindId = mind.id;
  const client = await connectToMind(core, mind.id);
  writeMind(
    client,
    sentences.map((s) => note(s)),
  );
  await client.settled();
  const ended = new Promise<void>((resolve) => {
    const off = core.on("agents.ownCheck", (event) => {
      if (event.mindId === mind.id) {
        off();
        resolve();
      }
    });
  });
  expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
  await ended;
  const payload = seen as CheckTaskPayload | null;
  const byRef = new Map((payload?.passages ?? []).map((p) => [p.ref, p]));
  const bySentence = sentences.map((text, index) => {
    const item = payload?.sentences[index];
    const passages = (item?.passages ?? []).flatMap((ref) => {
      const found = byRef.get(ref);
      return found ? [{ document: found.document, text: found.text }] : [];
    });
    return { text, passages };
  });
  return { bySentence, dataDir, docIds: added.map((d) => d.id) };
}

function makeHarbourFiller(count: number, seed: number): string[] {
  const words = [
    "anchorage",
    "fender",
    "reefer",
    "draft",
    "quay",
    "hatch",
    "manifest",
    "ballast",
    "bunkering",
    "bollard",
    "pilotage",
    "gantry",
    "tally",
    "lashing",
    "pontoon",
    "slipway",
    "customs",
    "dredging",
    "beacon",
    "channel",
    "crane",
    "stack",
    "vessel",
    "cargo",
  ];
  let state = seed * 7919 + 17;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return words[state % words.length] ?? "quay";
  };
  return Array.from({ length: count }, () => {
    const sents = Array.from({ length: 5 }, () => {
      const a = next(),
        b = next(),
        c = next(),
        d = next();
      return `During the quarter the ${a} and ${b} figures were reconciled against the ${c} register, with minor variances noted for ${d}.`;
    });
    return sents.join(" ");
  });
}

function makeBotanicalDoc(index: number): string {
  const words = [
    "greenhouse",
    "orchard",
    "irrigation",
    "compost",
    "pollen",
    "canopy",
    "seedling",
    "mulch",
    "meadow",
    "lichen",
    "willow",
    "clover",
    "soil",
    "hedgerow",
    "botanical",
    "frost",
  ];
  let state = (index + 1) * 3571 + 19;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return words[state % words.length] ?? "soil";
  };
  const paras = Array.from({ length: 14 }, () => {
    const sents = Array.from({ length: 5 }, () => {
      const a = next(),
        b = next(),
        c = next();
      return `Seasonal field records tracked ${a}, ${b}, and ${c} moisture across the reserve.`;
    });
    return sents.join(" ");
  });
  return `# Reserve Field Report\n\n${paras.join("\n\n")}\n`;
}

describe("Check search edge cases, parity, caps, and option wiring (#4346)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("keeps a minimal support line in a single-Document Folder (N = 1)", async () => {
    const sentence = "The Berth 3 shore-power upgrade cost £2.0 million.";
    const costNote = "Committee note: Berth 3 cost review remains open for the harbour audit.";
    const fillers = makeHarbourFiller(56, 3);
    const paras: string[] = ["# Harbour Programme Review - Berth 3 Final Account"];
    for (let i = 0; i < fillers.length; i += 1) {
      paras.push(fillers[i] ?? "");
      if (i === 4 || i === 10 || i === 16 || i === 32 || i === 38 || i === 44) paras.push(costNote);
      if (i === 24) paras.push("Total: £2.0 million.");
      if (i === 50) {
        paras.push(
          "The final account reconciliation for the shore-power upgrade was completed on schedule and the Berth 3 works were handed over.",
        );
      }
    }
    const body = paras.join("\n\n");
    const plans: Record<string, Plan> = {
      [sentence]: { verdict: "supported", quote: "Total: £2.0 million." },
    };
    const { core, dataDir } = await startAgentsCore(
      checkingModel(plans, []),
      {},
      { modelSetUp: true },
    );
    const sources = await createSourceFolder();
    const path = await writeSourceFile(
      sources,
      "Berth-3-shore-power-upgrade-final-account.md",
      body,
    );
    const [doc] = await addAndProcess(core, [path], 120_000);
    if (!doc) throw new Error("expected Berth-3 Document");
    expect(doc.status).toBe("ready");
    const folder = await core.createLibraryGroup({ name: "Single Doc", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    const mind = await core.createMind({ title: "N1 Note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(sentence)]);
    await client.settled();

    await core.checkMind({ mindId: mind.id, requestId: "n1-minimal", mode: "all" });
    await client.settled();
    const spans = claimSpans(readMind(client), null);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.check.state).toBe("supported");
    expect(spans[0]?.check.evidence?.documentId).toBe(doc.id);

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const mainTop = keywordSearch(db, sentence, 6, [doc.id]);
      const checkTop = checkKeywordSearch(db, sentence, 6, [doc.id]);
      expect(checkTop).toEqual(mainTop);
    } finally {
      db.close();
    }
  }, 120_000);

  it("keeps a minimal support line in an N = 4 Folder with other-subject Documents", async () => {
    const sentence = "The Berth 7 shore-power upgrade cost £2.8 million.";
    const topicalPara =
      "Committee review: the Berth 7 shore-power upgrade schedule was checked against the quay maintenance log and contractor tender register.";
    const fillers = makeHarbourFiller(56, 17);
    const targetParas: string[] = ["# Harbour Programme Review - Berth 7 Final Account"];
    for (let i = 0; i < fillers.length; i += 1) {
      targetParas.push(fillers[i] ?? "");
      if (i === 12) targetParas.push("Berth 7 works came in at £2.8 million.");
      if (i >= 20 && i < 44 && i % 2 === 0) targetParas.push(topicalPara);
    }
    const docs = [
      { name: "Berth-7-shore-power-upgrade-final-account.md", content: targetParas.join("\n\n") },
      {
        name: "Reserve-Report-1.md",
        content: `${makeBotanicalDoc(1)}\nAnnual botanical cost summary.\n`,
      },
      {
        name: "Reserve-Report-2.md",
        content: `${makeBotanicalDoc(2)}\nAnnual botanical cost summary.\n`,
      },
      {
        name: "Reserve-Report-3.md",
        content: `${makeBotanicalDoc(3)}\nAnnual botanical cost summary.\n`,
      },
    ];
    const { bySentence, dataDir, docIds } = await runOwnCheckPassages(docs, [sentence]);
    expect(bySentence[0]?.passages.some((p) => p.text.includes("£2.8 million"))).toBe(true);
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const mainTop = keywordSearch(db, sentence, 6, docIds);
      const checkTop = checkKeywordSearch(db, sentence, 6, docIds);
      expect(checkTop[0]).toBe(mainTop[0]);
    } finally {
      db.close();
    }

    const plans: Record<string, Plan> = {
      [sentence]: { verdict: "supported", quote: "Berth 7 works came in at £2.8 million." },
    };
    const { core } = await startAgentsCore(checkingModel(plans, []), {}, { modelSetUp: true });
    const sources = await createSourceFolder();
    const paths: string[] = [];
    for (const d of docs) paths.push(await writeSourceFile(sources, d.name, d.content));
    const added = await addAndProcess(core, paths, 120_000);
    const folder = await core.createLibraryGroup({ name: "Foreign N4", description: "" });
    for (const d of added) await core.assignDocumentGroup(d.id, folder.id);
    const mind = await core.createMind({ title: "N4 Note", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(sentence)]);
    await client.settled();

    await core.checkMind({ mindId: mind.id, requestId: "n4-foreign", mode: "all" });
    await client.settled();
    const spans = claimSpans(readMind(client), null);
    expect(spans[0]?.check.state).toBe("supported");
    expect(spans[0]?.check.evidence?.documentId).toBe(added[0]?.id);
  }, 120_000);

  it("keeps Documents matched only by Chinese, Japanese, or Korean names", async () => {
    const docs = [
      {
        name: "小区垃圾分类统计2026年9月.md",
        content: "# Table\n\nAlpha metric recorded.\nBeta metric recorded.\n",
      },
      {
        name: "東京都水道局決算報告2026.md",
        content: "# Summary\n\nSection alpha recorded.\n",
      },
      {
        name: "서울항만전력개선결산2026.md",
        content: "# Note\n\nItem beta recorded.\n",
      },
      {
        name: "Unrelated-Notes.md",
        content: "# Misc\n\nGeneral office notes without figures.\n",
      },
    ];
    const sentences = [
      "小区垃圾分类统计情况良好。",
      "東京都水道局決算報告を確認した。",
      "서울항만전력개선결산 검토 완료.",
    ];
    const { bySentence } = await runOwnCheckPassages(docs, sentences);
    expect(bySentence[0]?.passages.some((p) => p.document.includes("小区垃圾分类统计"))).toBe(true);
    expect(bySentence[1]?.passages.some((p) => p.document.includes("東京都水道局決算報告"))).toBe(
      true,
    );
    expect(bySentence[2]?.passages.some((p) => p.document.includes("서울항만전력개선결산"))).toBe(
      true,
    );
  }, 120_000);

  it("matches line-end hyphenated words as indexed (inter-\\nnational)", async () => {
    const docs = [
      {
        name: "Policy-Wrap.md",
        content: "# Policy\n\nThe committee ratified the inter-\nnational charter on Monday.\n",
      },
      {
        name: "Other-Minutes.md",
        content: "# Minutes\n\nRoutine dockside logistics were reviewed.\n",
      },
    ];
    const { bySentence } = await runOwnCheckPassages(docs, ["International."]);
    expect(bySentence[0]?.passages.some((p) => p.document.includes("Policy-Wrap"))).toBe(true);
  }, 120_000);

  it("matches keywordSearch Passage sets across 120 generated multi-script texts (property test)", async () => {
    let seed = 43462026;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed;
    };
    const pick = <T>(items: readonly T[]): T => items[next() % items.length] as T;

    const pieces = [
      "alpha",
      "bravo",
      "charlie",
      "delta",
      "inter-\nnational",
      "cross-\r\nborder",
      "multi- \n regional",
      "sub-\ncontract",
      "café",
      "naïve",
      "über",
      "Ørsted",
      "Łódź",
      "£2.4",
      "48,250",
      "2026-09",
      "岸电改造",
      "決策報告",
      "联合国大会",
      "小区垃圾分类",
      "東京都水道局",
      "カタカナ用語",
      "서울항만전력",
      "กรุงเทพมหานคร",
      "co-op",
    ];
    const queries = [
      "international",
      "crossborder",
      "multiregional",
      "subcontract",
      "cafe",
      "naive",
      "uber",
      "Ørsted",
      "Łódź",
      "2.4",
      "48,250",
      "岸电",
      "决策",
      "联合国",
      "小区",
      "東京都",
      "カタカナ",
      "서울항만전력",
      "co-op",
      "alpha charlie",
      "bravo 2026",
    ];

    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      {},
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const paths: string[] = [];
    for (let i = 0; i < 120; i += 1) {
      const tokens = Array.from({ length: 6 + (next() % 10) }, () => pick(pieces));
      const sep = pick([" ", "\n", " — ", "，", "；", "\t"]);
      const namePrefix = i % 5 === 0 ? `小区统计_${i}` : i % 5 === 1 ? `東京報告_${i}` : `doc_${i}`;
      const body = `# Heading ${i}\n\n${tokens.join(sep)}.\n`;
      paths.push(await writeSourceFile(sources, `${namePrefix}.md`, body));
    }
    const added = await addAndProcess(core, paths, 180_000);
    expect(added.every((d) => d.status === "ready")).toBe(true);

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      // Every single-Document scope: exact Passage set and order parity with keywordSearch.
      for (const [i, doc] of added.entries()) {
        const q1 = queries[i % queries.length] ?? "alpha";
        const q2 = queries[(i * 7 + 3) % queries.length] ?? "bravo";
        for (const q of [q1, q2]) {
          expect(checkKeywordSearch(db, q, 20, [doc.id]), `doc ${i} query "${q}"`).toEqual(
            keywordSearch(db, q, 20, [doc.id]),
          );
        }
      }
      // Small multi-Document scopes (<= MAX_CANDIDATE_DOCUMENTS, 1 Passage/Doc): exact set parity.
      for (let round = 0; round < 30; round += 1) {
        const scopeSize = 2 + (next() % 12);
        const scopeIds: string[] = [];
        for (let k = 0; k < scopeSize; k += 1) {
          const id = added[(round * 11 + k * 3) % added.length]?.id;
          if (id && !scopeIds.includes(id)) scopeIds.push(id);
        }
        const q = `${pick(queries)} ${pick(queries)}`;
        const mainSet = new Set(keywordSearch(db, q, 200, scopeIds));
        const checkSet = new Set(checkKeywordSearch(db, q, 200, scopeIds));
        expect(checkSet, `round ${round} query "${q}"`).toEqual(mainSet);
      }
    } finally {
      db.close();
    }
  }, 180_000);

  it("pins the candidate Document cap at rank 30 vs rank 31 and the 6-Passage cap", async () => {
    const query = "The Berth 4 shore-power upgrade cost £2.4 million.";
    const targetBody = [
      "# Final Account",
      ...makeHarbourFiller(20, 7),
      "The Berth 4 shore-power upgrade cost £2.4 million at final account.",
      ...makeHarbourFiller(20, 13),
    ].join("\n\n");
    // Short stubs in a Library with background Documents so common query words keep positive FTS5
    // IDF and b=0.75 ranks every stub ahead of the long target (putting target at FTS5 rank 30/31).
    const stubBody = (k: number) =>
      `Berth 4 shore-power upgrade cost million; Berth 4 shore-power upgrade cost million (ref ${k}).\n`;
    const background = Array.from({ length: 16 }, (_, k) => ({
      name: `Background-${String(k + 1).padStart(2, "0")}.md`,
      content: makeBotanicalDoc(100 + k),
    }));

    const docRankInMain = (
      dataDir: string,
      docIds: readonly string[],
      targetId: string,
    ): number => {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const seqs = keywordSearch(db, query, 200, docIds);
        const docOf = new Map(
          db
            .all<{ seq: number; documentId: string }>(
              "SELECT seq, document_id AS documentId FROM passages WHERE seq IN (SELECT value FROM json_each(?))",
              [JSON.stringify(seqs)],
            )
            .map((r) => [r.seq, r.documentId]),
        );
        const order: string[] = [];
        for (const seq of seqs) {
          const id = docOf.get(seq);
          if (id && !order.includes(id)) order.push(id);
        }
        return order.indexOf(targetId) + 1;
      } finally {
        db.close();
      }
    };

    // 29 stubs -> target sits at exact FTS5 Document rank 30 -> kept and promoted by Check search.
    const docs30 = [
      ...background,
      ...Array.from({ length: MAX_CANDIDATE_DOCUMENTS - 1 }, (_, k) => ({
        name: `Stub-${String(k + 1).padStart(2, "0")}.md`,
        content: stubBody(k + 1),
      })),
      { name: "Final-Account.md", content: targetBody },
    ];
    const at30 = await runOwnCheckPassages(docs30, [query]);
    const targetId30 = at30.docIds[at30.docIds.length - 1] ?? "";
    expect(docRankInMain(at30.dataDir, at30.docIds, targetId30)).toBe(MAX_CANDIDATE_DOCUMENTS);
    expect(at30.bySentence[0]?.passages.some((p) => p.text.includes("£2.4 million"))).toBe(true);

    // 30 stubs -> target sits at exact FTS5 Document rank 31 -> outside the 30-Document candidate cap.
    const docs31 = [
      ...background,
      ...Array.from({ length: MAX_CANDIDATE_DOCUMENTS }, (_, k) => ({
        name: `Stub-${String(k + 1).padStart(2, "0")}.md`,
        content: stubBody(k + 1),
      })),
      { name: "Final-Account.md", content: targetBody },
    ];
    const at31 = await runOwnCheckPassages(docs31, [query]);
    const targetId31 = at31.docIds[at31.docIds.length - 1] ?? "";
    expect(docRankInMain(at31.dataDir, at31.docIds, targetId31)).toBe(MAX_CANDIDATE_DOCUMENTS + 1);
    expect(at31.bySentence[0]?.passages.some((p) => p.text.includes("£2.4 million"))).toBe(false);

    // 6-Passage-per-Document cap: a Document with 12 matching Passages yields at most 6.
    const manyParas = Array.from(
      { length: 24 },
      (_, idx) =>
        `Section ${idx + 1}: ${makeHarbourFiller(1, 50 + idx)[0]} The Berth 4 shore-power upgrade log ${idx + 1}.`,
    ).join("\n\n");
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      {},
      { modelSetUp: false },
    );
    const sources = await createSourceFolder();
    const path = await writeSourceFile(sources, "Many-Hits.md", `# Many\n\n${manyParas}\n`);
    const [doc] = await addAndProcess(core, [path], 120_000);
    if (!doc) throw new Error("expected Many-Hits Document");
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const mainHits = keywordSearch(db, query, 50, [doc.id]);
      const checkHits = checkKeywordSearch(db, query, 50, [doc.id]);
      expect(mainHits.length).toBeGreaterThan(PASSAGES_PER_CANDIDATE_DOCUMENT);
      expect(checkHits).toHaveLength(PASSAGES_PER_CANDIDATE_DOCUMENT);
      expect(checkHits).toEqual(mainHits.slice(0, PASSAGES_PER_CANDIDATE_DOCUMENT));
    } finally {
      db.close();
    }
  }, 180_000);

  it("chooses the Check ranker only when checkRank is explicitly set, not when about is passed", async () => {
    const calls: { query: string; options: EvidenceSearchToolOptions }[] = [];
    const db = openDatabase(":memory:");
    try {
      const evidence = createEvidence({
        db,
        textCopies: {
          holding: () => [],
          importedRead: () => false,
          rememberImported: () => undefined,
        },
        checkedFiles: { sharing: () => [] },
        documentsCurrent: async () => {},
        textFingerprinted: async () => undefined,
        readImported: () => null,
        log: { info: () => undefined, warn: () => undefined, error: () => undefined },
        leaveOutOwnFiles: () => false,
        search: async (query, options) => {
          calls.push({ query, options });
          return [];
        },
        best: async () => [],
      });
      const scope = {
        documentIds: ["doc-1"],
        excluded: new Map<string, "own-file">([["doc-own", "own-file"]]),
      };
      const about = new Map<string, number>([["p-1", 0.9]]);

      // Passing `about` alone sets a reranker but must NOT set `checkRank`.
      await evidence.search("Berth 4 cost", scope, undefined, { about });
      expect(calls).toHaveLength(2);
      expect(calls[0]?.options.rerank).toBeDefined();
      expect(calls[0]?.options.checkRank).toBeUndefined();
      expect(calls[1]?.options.checkRank).toBeUndefined();

      calls.length = 0;
      await evidence.search("Berth 4 cost", scope, undefined, { about, checkRank: true });
      expect(calls).toHaveLength(2);
      expect(calls[0]?.options.checkRank).toBe(true);
      expect(calls[1]?.options.checkRank).toBe(true);

      calls.length = 0;
      await evidence.best("Berth 4 cost", scope, 8);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.options.checkRank).toBe(true);
    } finally {
      db.close();
    }
  });

  // protects=#4346: proper-subset scopes (including 25%, 35%, 50%, 75%) take the scoped SQL scan so SQLite filters before bm25(), while full-Library scopes skip the join; fails_when=a 25%-75% scope falls through to the unscoped scan or full-Library scope runs the scoped join
  it("uses the scoped SQL scan for every proper subset (25%-75%) and the direct FTS scan for full-Library calls", async () => {
    const docs = Array.from({ length: 20 }, (_, i) => ({
      name: `Harbour-Report-${String(i).padStart(2, "0")}.md`,
      content: `# Report ${i}\n\nHarbour berth maintenance schedule review item ${i} cost £${(2 + i * 0.1).toFixed(1)} million.\n`,
    }));
    const { dataDir, docIds } = await runOwnCheckPassages(docs, ["Harbour berth maintenance."]);
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      const seenSql: string[] = [];
      const origEachRow = db.eachRow?.bind(db);
      const origAll = db.all.bind(db);
      const spyDb: typeof db = {
        ...db,
        eachRow: origEachRow
          ? (sql, params, onRow) => {
              seenSql.push(sql);
              return origEachRow(sql, params, onRow);
            }
          : undefined,
        all: (sql, params) => {
          seenSql.push(sql);
          return origAll(sql, params);
        },
      };

      const passageSqlOf = () =>
        seenSql.find(
          (s) => s.includes("FROM passages_fts") && !s.includes("passages_fts_docsize"),
        ) ?? "";

      for (const count of [2, 5, 7, 10, 15]) {
        const scope = docIds.slice(0, count);
        seenSql.length = 0;
        const hits = checkKeywordSearch(spyDb, "harbour berth maintenance schedule", 50, scope);
        expect(passageSqlOf(), `scope ${count}/20 must use scoped SQL`).toContain(
          "passages_fts.rowid BETWEEN",
        );
        expect(new Set(hits)).toEqual(
          new Set(keywordSearch(db, "harbour berth maintenance schedule", 50, scope)),
        );
      }

      for (const fullScope of [docIds, undefined] as const) {
        seenSql.length = 0;
        const hits = checkKeywordSearch(spyDb, "harbour berth maintenance schedule", 50, fullScope);
        const sql = passageSqlOf();
        expect(sql, "full-Library scope should use direct FTS scan").not.toContain(
          "passages_fts.rowid BETWEEN",
        );
        expect(new Set(hits)).toEqual(
          new Set(keywordSearch(db, "harbour berth maintenance schedule", 50, fullScope)),
        );
      }
    } finally {
      db.close();
    }
  }, 120_000);
});
