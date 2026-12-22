/**
 * The smaller long-note follow-ups (#4936): what a kept-inside Document may show in a Note's name,
 * the line of a wide row, a quote that stands twice, a question late in a long request, and
 * taking back a request before its AI took it.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import {
  CLOSEST_PLACES_DATA_TAG,
  resolveClosestPlaces,
  searchClosestCandidates,
} from "../../src/core/agents/closestPlaces";
import { locatePassageInBlocks } from "../../src/core/agents/conversationFilesLocate";
import {
  copyTextOf,
  formatDocumentUnitBlocks,
} from "../../src/core/agents/conversationFilesPagedText";
import { planConversationFiles } from "../../src/core/agents/conversationFilesPlan";
import type { HeldLayout } from "../../src/core/agents/conversationFilesPublish";
import { NOTE_DATA_TAG } from "../../src/core/agents/preloadedRequest";
import { createSentHanding } from "../../src/core/agents/sentMeanwhile";
import { DOCUMENT_CHIP_NODE, FOOTNOTE_NODE } from "../../src/core/api";
import { createClosestPassages } from "../../src/core/documents/closestSearch";
import { type Cell, gridUnits, type Sheet } from "../../src/core/documents/formats/grid";
import { boundClosestQuery, keywordTerms, keywordText } from "../../src/core/documents/keywords";
import { buildPassages } from "../../src/core/documents/passages";
import { createVectorIndex } from "../../src/core/documents/vectors";
import { migrate, migrations, openDatabase } from "../../src/core/storage";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { setupCoreWithFiles, waitTurnEnded } from "../helpers/conversationFiles";
import { filesUnder } from "../helpers/conversationFilesWorld";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { recordingLog } from "../helpers/log";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

/** A core whose program only reads: each request as delivered, with the files it found. */
async function readingCore() {
  const asked: { prompt: string; files: ReadonlyMap<string, string> }[] = [];
  const started = await setupCoreWithFiles(async (_agent, request, folder) => {
    const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
    asked.push({ prompt, files: await filesUnder(folder, folder) });
    return { kind: "finished", reply: "Done." };
  });
  const { core, pairing, events } = started;
  const writeNote = async (title: string, content: JSONContent[]) => {
    const mind = await core.createMind({ title });
    const client = await connectToMind(core, mind.id);
    writeMind(client, content);
    await client.settled();
    return mind;
  };
  const ask = async (
    input: Omit<Parameters<typeof core.askInNote>[0], "pairingId">,
  ): Promise<{ prompt: string; files: ReadonlyMap<string, string> }> => {
    await waitTurnEnded(core, await core.askInNote({ ...input, pairingId: pairing.id }), events);
    const last = asked.at(-1);
    if (!last) throw new Error("The request never reached the program.");
    return last;
  };
  return { core, writeNote, ask };
}

const text = (words: string): JSONContent => ({ type: "text", text: words });
const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content,
});
const chip = (documentId: string, name: string): JSONContent => ({
  type: DOCUMENT_CHIP_NODE,
  attrs: { documentId, name },
});

describe("a Note named by its first line (#4936)", { timeout: 60_000 }, () => {
  const priceFrom = (document: { id: string; name: string; contentHash: string }) =>
    calculatedFigureNode(
      {
        label: "Deal price",
        formula: "b",
        inputs: [
          {
            name: "b",
            label: "Agreed price",
            citation: {
              passageId: "p-secret",
              documentId: document.id,
              documentName: document.name,
              contentHash: document.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: null,
              quote: "Confidential price 987654.",
              check: "found",
              checkReason: null,
            },
            number: {
              chars: "987654",
              at: 19,
              value: 987654,
              scale: 1,
              scaleWord: null,
              unit: { kind: "plain" },
              decimals: 0,
              approximate: false,
              reading: null,
            },
            cell: null,
            unitStatement: null,
          },
        ],
        value: 987654,
        unit: { kind: "plain" },
        approximate: false,
        shown: "$987,654",
        show: { language: "en", as: "number", decimals: 0, scale: null },
        literals: [],
        engine: FORMULA_VERSION,
        written: null,
      },
      "fig-secret",
    );

  it.each([
    { language: "en" as const, kept: "Kept inside Vault", deleted: "Document deleted" },
    { language: "zh-CN" as const, kept: "仅在“Vault”内使用", deleted: "文档已删除" },
  ])(
    "never shows a kept-inside Document's name or figure in its copy, its file name or a request, and says when a Document was deleted ($language)",
    async ({ language, kept, deleted }) => {
      const { core, writeNote, ask } = await readingCore();
      try {
        await core.updateSettings({ user: { language } });
        const sources = await createSourceFolder();
        const [secret, gone, plan] = await addAndProcess(core, [
          await writeSourceFile(sources, "Secret Merger Ledger.md", "Confidential price 987654."),
          await writeSourceFile(sources, "Withdrawn Tariff.md", "The tariff was withdrawn."),
          await writeSourceFile(sources, "Berth Plan.md", "The berth plan stands."),
        ]);
        if (!secret || !gone || !plan) throw new Error("missing Documents");
        const own = await writeNote("", [
          paragraph(chip(secret.id, secret.name), text(" is agreed")),
        ]);
        await writeNote("", [paragraph(chip("", secret.name), text(" came by post"))]);
        await writeNote("", [paragraph(text("We pay "), priceFrom(secret), text(" in March"))]);
        await writeNote("", [
          paragraph(chip(gone.id, gone.name), text(" no longer applies"), {
            type: FOOTNOTE_NODE,
            content: [text("See "), chip(gone.id, gone.name)],
          }),
        ]);
        await writeNote("", [paragraph(chip(plan.id, plan.name), text(" is on the wall"))]);
        const questions = await writeNote("Questions", [paragraph(text("What is open."))]);

        // Before any Folder keeps its work inside, each name shows.
        const open = [
          ...(await ask({ mindId: questions.id, words: "List my notes" })).files.keys(),
        ];
        expect(open.join("\n")).toContain("Secret Merger Ledger is agreed");
        expect(open.join("\n")).toContain("987,654");

        const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
        await core.updateLibraryGroup(vault.id, {
          name: "Vault",
          description: "",
          keepInside: true,
        });
        await core.assignDocumentGroup(secret.id, vault.id);
        await core.deleteDocuments([gone.id]);

        const later = await writeNote("Later questions", [paragraph(text("What is still open."))]);
        const { files, prompt } = await ask({ mindId: later.id, words: "List my notes" });
        const paths = [...files.keys()];
        const all = [prompt, ...paths, ...files.values()].join("\n");
        expect(all).not.toContain("Secret Merger Ledger");
        expect(all).not.toContain("987,654");
        expect(all).not.toContain("Withdrawn Tariff");
        const copyOf = (words: string) => {
          const path = paths.find((each) => each.includes(words)) ?? "";
          return { path, body: files.get(path) ?? "" };
        };
        expect(copyOf("is agreed").body).toContain(kept);
        const withdrawn = copyOf("no longer applies");
        expect(withdrawn.path).toContain(deleted);
        expect(withdrawn.body).toContain(`[^1]: ${deleted}`);
        expect(copyOf("is on the wall").path).toContain("Berth Plan");

        const fromIt = await ask({ mindId: own.id, words: "Tidy this" });
        expect(fromIt.prompt).toContain(kept);
        expect(fromIt.prompt).not.toContain("Secret Merger Ledger");
        expect((await core.listMinds()).find((mind) => mind.id === own.id)?.autoTitle).toContain(
          "Secret Merger Ledger",
        );
      } finally {
        core.close();
      }
    },
  );
});

describe("a stored request about words in a long list (#4936)", { timeout: 60_000 }, () => {
  const REPEATED = "Read the tide table again before the crane moves.";
  const items = Array.from({ length: 200 }, (_, at) =>
    at === 19 || at === 149
      ? REPEATED
      : `Item ${at + 1}: Routine berth maintenance entry with inspection remarks and harbour tide observations.`,
  );
  const list: JSONContent[] = [
    {
      type: "bulletList",
      attrs: { id: "tides" },
      content: items.map((words) => ({ type: "listItem", content: [paragraph(text(words))] })),
    },
  ];
  const sentNote = (prompt: string): string => {
    const open = `<${NOTE_DATA_TAG}>\n`;
    const start = prompt.indexOf(open);
    return start < 0 ? "" : prompt.slice(start, prompt.indexOf(`</${NOTE_DATA_TAG}>`, start));
  };
  const around = (at: number, before = items) => ({
    before: before.slice(0, at).join(" "),
    after: items.slice(at + 1).join(" "),
  });
  const edited = items.with(4, "Item 5: This entry read otherwise when the request was written.");

  it("centres on the copy of a repeated quote that the words before and after it reach, and on the quote alone without them", async () => {
    const { core, writeNote, ask } = await readingCore();
    try {
      const mind = await writeNote("Tides", list);
      const sent = async (quote: string, context: { before: string; after: string }) =>
        sentNote(
          (
            await ask({
              mindId: mind.id,
              words: "Tighten this item",
              quote,
              selection: [{ blockId: "tides", ...context }],
            })
          ).prompt,
        );
      const later = await sent(REPEATED, around(149));
      expect(later).toContain("Item 151:");
      expect(later).not.toContain("Item 21:");
      const earlier = await sent(REPEATED, around(19));
      expect(earlier).toContain("Item 21:");
      expect(earlier).not.toContain("Item 151:");
      const afterAnEdit = await sent(REPEATED, around(149, edited));
      expect(afterAnEdit).toContain("Item 151:");
      expect(afterAnEdit).not.toContain("Item 21:");
      const quoteAlone = await sent("Item 180:", { before: "", after: "" });
      expect(quoteAlone).toContain("Item 180:");
      expect(quoteAlone).not.toContain("Item 21:");
    } finally {
      core.close();
    }
  });
});

describe("a question late in a long request (#4936)", { timeout: 60_000 }, () => {
  const english = Array.from(
    { length: 90 },
    (_, at) => `background${String.fromCharCode(97 + (at % 26))}${at}`,
  ).join(" ");
  const chinese = Array.from({ length: 90 }, (_, at) => `编号${1000 + at}`).join("，");
  const cases = [
    {
      title: "last, in English",
      words: `${english}. When does the Osprey dredging permit expire?`,
    },
    {
      title: "in the middle, in English",
      words: `${english}. When does the Osprey dredging permit expire? Thanks. ${english.replaceAll("background", "closing")}.`,
    },
    {
      title: "last with no question mark",
      words: `${english}. Tell me the date the Osprey dredging permit expires. Thanks.`,
    },
    { title: "last, in Chinese", words: `${chinese}。红隼湾航道疏浚许可证什么时候到期？` },
  ];

  it("finds the closest places, wherever in the request it is asked", async () => {
    const { core, writeNote, ask } = await readingCore();
    try {
      const sources = await createSourceFolder();
      const memos = Array.from({ length: 8 }, (_, at) =>
        writeSourceFile(sources, `Memo ${at}.md`, `Canteen menu ${at} and parking passes.`),
      );
      await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Osprey permit.md",
          "The Osprey dredging permit expires on 18 October 2027.",
        ),
        await writeSourceFile(sources, "疏浚许可.md", "红隼湾航道疏浚许可证将于十月十八日到期。"),
        ...(await Promise.all(memos)),
      ]);
      const mind = await writeNote("Harbour", [paragraph(text("Open points."))]);
      for (const { title, words } of cases) {
        const { prompt } = await ask({ mindId: mind.id, words });
        const start = prompt.indexOf(`<${CLOSEST_PLACES_DATA_TAG}>`);
        const places = start < 0 ? "" : prompt.slice(start);
        expect(places, title).toContain(title.includes("Chinese") ? "疏浚许可" : "Osprey permit");
      }
    } finally {
      core.close();
    }
  });

  it("keeps the start of the request beside its late question, and every word of a short one", () => {
    const words = cases[0]?.words ?? "";
    const terms = keywordTerms(boundClosestQuery(words));
    expect(terms).toEqual(expect.arrayContaining(["osprey", "dredging", "permit", "expire"]));
    expect(terms.slice(0, 32)).toEqual(keywordTerms(words).slice(0, 32));
    expect(terms.length).toBe(64);
    const early = `When does the Osprey permit expire? ${english}.`;
    expect(keywordTerms(boundClosestQuery(early))).toEqual(keywordTerms(early));
    const short = "When does the Osprey permit expire?";
    expect(boundClosestQuery(short)).toBe(short);
  });

  it("stays within 2,000 characters, however long the words are, and keeps emoji whole", () => {
    const long = Array.from({ length: 80 }, (_, at) => `${"harbour".repeat(6)}${at}`).join(" 🚢 ");
    const repeated = `${"The harbour office is open today. ".repeat(100)}Is the Osprey in?`;
    const blob = `${"a".repeat(5_000)} Osprey permit`;
    for (const query of [long, `${long}. Is the Osprey in?`, repeated, blob]) {
      const bounded = boundClosestQuery(query);
      expect(bounded.length).toBeLessThanOrEqual(2_000);
      expect(bounded.isWellFormed()).toBe(true);
      expect(keywordTerms(bounded).length).toBeGreaterThan(0);
    }
    expect(keywordTerms(boundClosestQuery(repeated))).toEqual(keywordTerms(repeated));
    expect(keywordTerms(boundClosestQuery(blob))).toEqual(["osprey", "permit"]);
  });
});

describe("a request taken back before its AI took it (#4936)", () => {
  function queued(taken: () => boolean) {
    const events: string[] = [];
    const entries = ["t1", "t2"].map((turnId) => ({
      turnId,
      words: `Words of ${turnId}`,
      closestTurn: {
        peekIfReady: () => null,
        takeIfReady: () => null,
        cancel: () => void events.push(`search ${turnId}`),
      } as never,
    }));
    const handing = createSentHanding({
      client: "claude-code",
      sent: entries,
      prepare: (entry) => () => entry.words,
      deliverCheck: () => undefined,
      cancelNote: (turnId) => void events.push(`note ${turnId}`),
      drawsChecks: () => false,
      drawCheck: async () => null,
      goesHere: () => true,
      log: recordingLog().log,
    });
    const handed: string[] = [];
    const begin = () =>
      handing.begin(
        (id) => void handed.push(id),
        () => !taken(),
      );
    begin();
    return { begin, entries, events, handed, handing };
  }

  it("is gone with its search and the Note's text recorded for it, and isn't sent again", () => {
    const { begin, entries, events, handed, handing } = queued(() => false);
    expect(handed).toEqual(["t1", "t2"]);
    expect(
      handing.takeBack(
        "t1",
        () => void events.push("told"),
        () => true,
      ),
    ).toBe(true);
    expect(events).toEqual(["search t1", "note t1", "told"]);
    expect(entries.map((entry) => entry.turnId)).toEqual(["t2"]);
    begin();
    expect(handed).toEqual(["t1", "t2", "t2"]);
  });

  it("stays when its AI already took it, or when its removal can't be written", () => {
    const taken = queued(() => true);
    expect(
      taken.handing.takeBack(
        "t1",
        () => undefined,
        () => true,
      ),
    ).toBeNull();
    expect(taken.events).toEqual([]);

    const unwritten = queued(() => false);
    expect(() =>
      unwritten.handing.takeBack(
        "t1",
        () => undefined,
        () => {
          throw new Error("disk full");
        },
      ),
    ).toThrow("disk full");
    expect(unwritten.events).toEqual([]);
    expect(unwritten.handed).toEqual(["t1", "t2", "t1"]);
  });
});

describe("wide-row sheet closest-place line accuracy (#4936)", () => {
  it("points at the exact line of a wide row when a Passage spans the header unit into a wide row or spans two wide rows", async () => {
    const dir = await createTempDataFolder();
    const db = openDatabase(join(dir, "db.sqlite"));
    migrate(db, migrations);
    try {
      // Build a wide sheet where header is ~260 chars and each data row is ~1,380 chars:
      // 260 + 1,380 = 1,640 > BLOCK_CHARACTERS (1,600), so gridUnits emits row 1 as a standalone
      // header Unit and rows 2..4 as wide single-row Units (header: true), while buildPassages
      // packs row 1 + row 2 into one Passage (and overlaps wide rows across Passages).
      const colCount = 65;
      const cells: Cell[] = [];
      for (let c = 0; c < colCount; c += 1) {
        cells.push({
          row: 1,
          column: c,
          value: c === 0 ? "Ship" : `C${String(c).padStart(2, "0")}`,
          numeric: false,
        });
      }
      const rowData: { row: number; vessel: string; note: string }[] = [
        { row: 2, vessel: "Osprey", note: "AnchorWindlassInspectionPass" },
        { row: 3, vessel: "Kestrel", note: "CorhavenDrydockOverloadValve310Bar" },
        { row: 4, vessel: "Fulmar", note: "SternThrusterGearboxRefitComplete" },
      ];
      for (const { row, vessel, note } of rowData) {
        for (let c = 0; c < colCount; c += 1) {
          const value =
            c === 0
              ? vessel
              : c === 40
                ? note
                : `${row}00000000000000.${String(c).padStart(4, "0")}`;
          cells.push({
            row,
            column: c,
            value,
            numeric: c !== 0 && c !== 40,
          });
        }
      }
      const sheet: Sheet = {
        name: "Fleet",
        cells,
        merges: [],
        rowCount: 4,
        columnCount: colCount,
        columnWidths: [],
      };
      const units = gridUnits([sheet], true);
      expect(units.length).toBeGreaterThanOrEqual(4);

      const copyText = copyTextOf({}, "doc-wide", units);
      const copyLines = copyText.split("\n");
      const blocks = formatDocumentUnitBlocks(units);
      const passages = buildPassages(units);

      // Verify every passage spanning into a wide row locates the exact line containing the matched term.
      const targetPassage = passages.find((p) => p.text.includes("AnchorWindlassInspectionPass"));
      expect(targetPassage).toBeDefined();
      const locatedRow2 = locatePassageInBlocks(
        blocks,
        {
          text: targetPassage?.text ?? "",
          pageFrom: targetPassage?.pageFrom ?? null,
          pageTo: targetPassage?.pageTo ?? null,
          position: targetPassage?.position,
        },
        ["anchorwindlassinspectionpass"],
      );
      expect(locatedRow2).not.toBeNull();
      expect(copyLines[(locatedRow2?.line ?? 1) - 1]).toContain("AnchorWindlassInspectionPass");

      // Also test end-to-end through searchClosestCandidates + resolveClosestPlaces.
      const docId = "doc-wide";
      const hash = "hash-wide";
      const at = "2026-05-01T00:00:00.000Z";
      db.run(
        `INSERT INTO documents (
           id, content_hash, name, kind, path, size, status, file_status, processing_version,
           embedding_model, created_at, updated_at
         ) VALUES (?, ?, ?, 'xlsx', ?, 5000, 'ready', 'available', 7, NULL, ?, ?)`,
        [docId, hash, "Fleet Wide.xlsx", "/tmp/fleet.xlsx", at, at],
      );
      db.run("INSERT INTO document_names_fts (document_id, text) VALUES (?, ?)", [
        docId,
        keywordText("Fleet Wide.xlsx"),
      ]);
      for (const passage of passages) {
        const inserted = db.get<{ seq: number }>(
          `INSERT INTO passages (
             id, document_id, content_hash, position, page_from, page_to,
             window_from, window_to, text, embedding, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?) RETURNING seq`,
          [
            randomUUID(),
            docId,
            hash,
            passage.position,
            passage.pageFrom,
            passage.pageTo,
            passage.windowFrom,
            passage.windowTo,
            passage.text,
            at,
            at,
          ],
        );
        if (inserted) {
          db.run("INSERT INTO passages_fts (rowid, text) VALUES (?, ?)", [
            BigInt(inserted.seq),
            keywordText(passage.text),
          ]);
        }
      }
      const vectors = createVectorIndex(db, { id: "none" });
      const searchDocs = createClosestPassages({
        db,
        searchScope: (ids) => (ids ? [...ids] : undefined),
        vectors,
        queryVector: async () => null,
        state: () => ({ model: { id: "none", isLocal: () => false }, closed: false }),
      });
      const reach = {
        documentIds: new Set([docId]),
        mindIds: new Set<string>(),
        folderIds: new Set<string>(),
        nothingShared: false,
        notSharedCount: 0,
      };
      const plan = planConversationFiles({
        documents: [
          {
            id: docId,
            name: "Fleet Wide.xlsx",
            folderId: null,
            kind: "xlsx",
            size: 5000,
            contentHash: hash,
            contentKey: `${hash}:v1`,
          },
        ],
        unreadyDocuments: [],
        notes: [],
        folders: [],
        notSharedCount: 0,
        nothingShared: false,
      });
      const layout: HeldLayout = {
        plan,
        libraryDir: "library",
        roots: [],
        pairingId: "p1",
        mindId: "ask-note",
        scope: undefined,
        usedAt: undefined,
        bindings: new Map(),
        earlier: new Set(),
      };

      for (const { vessel, note } of rowData) {
        const snap = await searchClosestCandidates(
          { query: `What is the status for ${vessel} ${note}?`, mindId: "ask-note", reach },
          { searchDocuments: searchDocs },
        );
        const resolved = resolveClosestPlaces(snap, layout, reach, {
          readUnits: () => units,
          currentDocumentHash: () => hash,
          readNoteCopy: () => ({ text: "", blockRanges: new Map() }),
        });
        expect(resolved.places.length).toBeGreaterThan(0);
        const top = resolved.places[0];
        expect(top).toBeDefined();
        expect(copyLines[(top?.line ?? 1) - 1]).toContain(note);
      }
    } finally {
      db.close();
    }
  });
});
