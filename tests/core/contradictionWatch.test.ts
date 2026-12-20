/**
 * Contradiction watch (#112): a Mind's cited claims, checked against the
 * other Documents in its Folder, on demand and when a new version of one of
 * them arrives. Only a contradiction is marked, and its marks go "needs
 * re-check" as #96's do.
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { type Core, createOllamaModels, type Document, type TextRecognizer } from "../../src/core";
import type { Logger } from "../../src/core/adapters";
import {
  type CalculatedFigure,
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_SETTINGS_FIELD,
} from "../../src/core/api";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { contradictionWatchOf } from "../../src/shared/contradictionWatch";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { setMindModel } from "../../src/shared/mindModel";
import {
  checkGenerate,
  checkingModel,
  checkReply,
  isCheckRun,
  type Plan,
  sentenceOf,
} from "../helpers/checks";
import { answerEnded, shownPassages } from "../helpers/citations";
import {
  createMemoryKeychain,
  createTempDataFolder,
  type MemoryKeychain,
  manualClock,
  NO_MODEL_FILES,
  startCore,
} from "../helpers/core";
import {
  addAndProcess,
  waitForDocuments,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { GIB } from "../helpers/localModels";
import { connectToMind, type MindClient, typeInto } from "../helpers/mindClient";
import { editMind, question, readMind, writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { startOllamaServer } from "../helpers/ollama";
import { buildPdf, type PdfPage } from "../helpers/pdf";
import { wordFile, paragraph as wordParagraph } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const TIDES = {
  name: "Tides.md",
  contents: "# Tides\n\nHarbours publish the times of high water every year.\n",
};
const OFFICE = {
  name: "Harbour office.md",
  contents:
    "# Harbour office\n\nThe harbour office publishes the times of high water every week.\n",
};
const SCANNED = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));
const QUIET_OFFICE = "# Harbour office\n\nThe harbour office opens at nine in the morning.\n";

const YEARLY = "Harbours publish the times of high water every year.";
const MOON = "Spring tides come at new and full moon.";
const UNCITED = "Penguins nest on the cliffs above the harbour.";

const PLANS: Record<string, Plan> = {
  [YEARLY]: {
    verdict: "contradicted",
    quote: "The harbour office publishes the times of high water every week.",
    says: "The harbour office says it publishes them every week, not every year.",
  },
  [MOON]: { verdict: "unsupported" },
  [UNCITED]: { verdict: "contradicted", quote: "opens at nine" },
};

const text = (value: string): JSONContent => ({ type: "text", text: value });

/** A Citation of a Document, as an Answer writes one. */
const citation = (document: Document, quote: string): JSONContent => ({
  type: "citation",
  attrs: {
    passageId: "passage-1",
    documentId: document.id,
    documentName: document.name,
    contentHash: document.contentHash,
    pageFrom: null,
    pageTo: null,
    location: null,
    quote,
    check: "found",
    checkReason: null,
  },
});

/** An Analysis's figure whose run the Note doesn't keep: its saved calculation is its working. */
const analysisFigure: CalculatedFigure = {
  label: "Tide tables printed",
  formula: "",
  inputs: [],
  value: 10,
  unit: { kind: "plain" },
  approximate: false,
  shown: "10",
  show: { language: "en", as: "number", decimals: 0, scale: null },
  literals: [],
  engine: FORMULA_VERSION,
  written: null,
  analysis: { analysis: 1, result: "tables" },
};

/** A figure an Answer worked out from a number it quoted from `document`. */
const formulaFigure = (document: Document): CalculatedFigure => ({
  label: "Charts printed",
  formula: "charts",
  inputs: [
    {
      name: "charts",
      label: "Charts printed",
      citation: {
        passageId: "passage-2",
        documentId: document.id,
        documentName: document.name,
        contentHash: document.contentHash,
        pageFrom: null,
        pageTo: null,
        location: null,
        quote: "The office prints 12 charts.",
        check: "found",
        checkReason: null,
      },
      number: {
        chars: "12",
        at: 18,
        value: 12,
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
  value: 12,
  unit: { kind: "plain" },
  approximate: false,
  shown: "12",
  show: { language: "en", as: "number", decimals: 0, scale: null },
  literals: [],
  engine: FORMULA_VERSION,
  written: null,
});

/**
 * A core with Tides and the harbour office's note in a Folder, and a model on
 * this computer: of a size its runtime doesn't say, unless `ollama` says it.
 */
async function setUp({
  office = OFFICE.contents,
  calls = [] as ModelCall[],
  delayMs = 0,
  ollama,
  model: given,
  log,
  keychain,
}: {
  office?: string;
  calls?: ModelCall[];
  delayMs?: number;
  ollama?: { baseUrl: string; modelId: string };
  model?: MockLanguageModelV4;
  log?: Logger;
  keychain?: MemoryKeychain;
} = {}) {
  const model = given ?? checkingModel(PLANS, calls);
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
    contradictionWatch: { delayMs },
    ...(keychain && { keychain }),
    ...(log && { log }),
    ...(ollama && { ollamaModels: createOllamaModels({ memoryBytes: () => 32 * GIB }) }),
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model", ...ollama });
  const sources = await createTempDataFolder();
  const [tides, harbourOffice] = (await addAndProcess(core, [
    await writeSourceFile(sources, TIDES.name, TIDES.contents),
    await writeSourceFile(sources, OFFICE.name, office),
  ])) as [Document, Document];
  const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
  await core.moveToFolder({ documentIds: [tides.id, harbourOffice.id], folderId: folder.id });
  return { core, tides, office: harbourOffice, folder, calls };
}

/** A Mind in the Folder whose first two sentences cite Tides, and a third cites nothing. */
async function mindCiting(core: Core, tides: Document, folderId: string | null) {
  const mind = await core.createMind({ title: "Harbour notes", folderId });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    {
      type: "paragraph",
      attrs: { id: "cited" },
      content: [
        text(`${YEARLY} `),
        citation(tides, "Harbours publish the times of high water every year."),
        text(` ${MOON} `),
        citation(tides, "Harbours publish the times of high water every year."),
      ],
    },
    { type: "paragraph", attrs: { id: "uncited" }, content: [text(UNCITED)] },
  ]);
  await client.settled();
  return { mind, client };
}

/** Each check's mark in the Mind, as the editor shows it now. */
async function shownChecks(core: Core, client: MindClient, folderId: string) {
  await client.settled();
  const versions = new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash]));
  return claimSpans(readMind(client), null).map((span) => ({
    sentence: span.sentence.text.replace(/￼/gu, "").trim(),
    check: span.check,
    shown: claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId,
      scope: null,
    }),
  }));
}

/** The Documents the check Runs' searches showed the model, by name. */
const searched = (calls: readonly ModelCall[]) =>
  new Set(
    calls.flatMap((call) =>
      call.results
        .filter((result) => result.tool === "search_documents")
        .flatMap((result) => shownPassages(result.text).map((passage) => passage.document)),
    ),
  );

describe("Check for contradictions", () => {
  test("each cited claim is checked against the Folder's other Documents: only a contradiction is marked, naming the other Document", async () => {
    const { core, tides, office, folder, calls } = await setUp();
    const { mind, client } = await mindCiting(core, tides, folder.id);

    expect(await core.planContradictionCheck(mind.id)).toEqual({
      kind: "ready",
      claims: 2,
      model: (await core.getSettings()).user.chatModel,
    });
    const result = await core.checkContradictions({ requestId: "r1", mindId: mind.id });
    expect(result).toMatchObject({
      kind: "checked",
      claims: 2,
      checked: 2,
      contradicted: 1,
      stop: null,
      smallModel: false,
    });

    const checks = await shownChecks(core, client, folder.id);
    expect(checks.map((each) => [each.sentence, each.shown])).toEqual([
      [YEARLY, { state: "contradicted" }],
    ]);
    expect(checks[0]?.check).toMatchObject({
      action: "contradiction-watch",
      says: "The harbour office says it publishes them every week, not every year.",
      evidence: { documentId: office.id, documentName: office.name, check: "found" },
      scope: { folderId: folder.id, widened: false },
    });
    // The Document the claims cite is never searched, nor is the uncited sentence checked.
    expect(searched(calls)).toEqual(new Set([office.name]));
  });

  // protects=a contradiction the watch marks records what frames its sentence, so an edit of the heading it is under asks a new check of it (#3986); fails_when=the watch's mark lands with no record, or the heading edited leaves it Contradicted
  test("its mark records the heading its sentence is under, and the heading edited asks for a new check", async () => {
    const { core, tides, folder } = await setUp();
    const mind = await core.createMind({ title: "Harbour notes", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      { type: "heading", attrs: { id: "tides", level: 2 }, content: [text("Tide tables")] },
      {
        type: "paragraph",
        attrs: { id: "cited" },
        content: [text(`${YEARLY} `), citation(tides, YEARLY)],
      },
    ]);
    await client.settled();
    await core.checkContradictions({ requestId: "r1", mindId: mind.id });
    const shownNow = async () => {
      await client.settled();
      const { lines } = await core.judgedWithNow(mind.id);
      return (await shownChecks(core, client, folder.id)).map(({ check, sentence }) =>
        claimCheckShown(check, {
          footing: "not-yet-known",
          text: sentence,
          versions: null,
          folderId: folder.id,
          scope: null,
          judgedWith: () => lines[check.id] ?? null,
        }),
      );
    };
    const [marked] = await shownChecks(core, client, folder.id);
    expect(marked?.check).toMatchObject({
      action: "contradiction-watch",
      judgedWith: { framing: expect.any(String) },
    });
    expect(await shownNow()).toEqual([{ state: "contradicted" }]);

    const heading = client.blocks.get(0);
    const words = heading instanceof Y.XmlElement ? heading.get(0) : null;
    if (!(words instanceof Y.XmlText)) throw new Error("The Note has no heading.");
    client.doc.transact(() => words.insert(words.length, " for 2026"));
    expect(await shownNow()).toEqual([{ state: "needs-recheck", why: "context" }]);
  });

  test("Check again on its mark checks that sentence again, after a new version of its evidence", async () => {
    // The new version's own check waits long enough to stay out of the way.
    const { core, tides, office, folder } = await setUp({ delayMs: 60_000 });
    const { mind, client } = await mindCiting(core, tides, folder.id);
    await core.checkContradictions({ requestId: "r1", mindId: mind.id });
    const [marked] = await shownChecks(core, client, folder.id);
    expect(marked?.check.action).toBe("contradiction-watch");

    await writeFile(office.path, QUIET_OFFICE);
    await core.reconcileDocuments();
    await waitForProcessing(core, [office.id]);
    expect((await shownChecks(core, client, folder.id))[0]?.shown).toEqual({
      state: "needs-recheck",
      why: "new-version",
    });

    expect(
      await core.checkSentences({
        requestId: "again",
        mindId: mind.id,
        action: "contradiction-watch",
        from: { blockId: "cited", offset: 0 },
        to: { blockId: "cited", offset: 1 },
      }),
    ).toEqual({ kind: "checked", sentences: 1, checked: 0, smallModel: false });
    // The new version says nothing of the times, so the quote isn't there to rest a contradiction on.
    expect((await shownChecks(core, client, folder.id)).map((each) => each.shown)).toEqual([
      { state: "not-checked", reason: "no-evidence" },
    ]);
  });

  test("one Check may hand it several sentences: each is checked, and only the contradictions are marked", async () => {
    const { core, tides, folder } = await setUp();
    const { mind, client } = await mindCiting(core, tides, folder.id);
    // The Mind's first paragraph holds both cited sentences: the first at its start, the second after its Citation.
    const moonAt = YEARLY.length + 3;
    expect(
      await core.checkSentences({
        requestId: "one-check",
        mindId: mind.id,
        action: "contradiction-watch",
        from: { blockId: "cited", offset: 0 },
        to: { blockId: "cited", offset: 1 },
        more: [
          {
            from: { blockId: "cited", offset: moonAt },
            to: { blockId: "cited", offset: moonAt + 1 },
          },
        ],
      }),
    ).toEqual({ kind: "checked", sentences: 2, checked: 2, smallModel: false });
    expect((await shownChecks(core, client, folder.id)).map((each) => each.sentence)).toEqual([
      YEARLY,
    ]);
  });

  test("an edited claim goes “needs re-check”, as #96's checks do", async () => {
    const { core, tides, folder } = await setUp();
    const { mind, client } = await mindCiting(core, tides, folder.id);
    await core.checkContradictions({ requestId: "r1", mindId: mind.id });

    typeInto(client, 0, 0, "Not all ");

    expect((await shownChecks(core, client, folder.id))[0]?.shown).toEqual({
      state: "needs-recheck",
      why: "edited",
    });
  });

  test("says why there is nothing to check: no Folder, an empty Folder, only the cited Documents, no cited claims", async () => {
    const { core, tides, folder } = await setUp();
    const outside = await mindCiting(core, tides, null);
    expect(await core.planContradictionCheck(outside.mind.id)).toEqual({ kind: "no-folder" });

    const empty = await core.createLibraryGroup({ name: "Empty", description: "" });
    const inEmpty = await mindCiting(core, tides, empty.id);
    expect(await core.planContradictionCheck(inEmpty.mind.id)).toEqual({
      kind: "no-documents",
      folderId: empty.id,
    });

    const onlyTides = await core.createLibraryGroup({ name: "Only Tides", description: "" });
    await core.moveToFolder({ documentIds: [tides.id], folderId: onlyTides.id });
    const withTides = await mindCiting(core, tides, onlyTides.id);
    expect(await core.checkContradictions({ requestId: "r2", mindId: withTides.mind.id })).toEqual({
      kind: "only-cited",
      folderId: onlyTides.id,
    });

    const plain = await core.createMind({ title: "Plain", folderId: folder.id });
    const plainClient = await connectToMind(core, plain.id);
    writeMind(plainClient, [{ type: "paragraph", content: [text(UNCITED)] }]);
    await plainClient.settled();
    expect(await core.planContradictionCheck(plain.id)).toEqual({ kind: "nothing" });
  });

  // protects=#972; fails_when=a Mind imported from Word has its claims checked against its own original, which can clear a real contradiction; no_claim=Check this note, which tests/core/mindCheck.test.ts covers.
  test("never checks a Mind's claims against the file it was imported from", async () => {
    const calls: ModelCall[] = [];
    const { core, tides, office, folder } = await setUp({ calls });
    const sources = await createTempDataFolder();
    const { mindId, client } = await importWordBytes(
      core,
      sources,
      wordFile({ body: wordParagraph(YEARLY) }),
      { name: "Harbour draft.docx", origin: "own", folderId: folder.id, addOriginal: true },
    );
    await waitForDocuments(core, (listed) =>
      expect(listed.filter((each) => each.status === "ready")).toHaveLength(3),
    );
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "imported" },
        content: [text(`${YEARLY} `), citation(tides, YEARLY)],
      },
    ]);
    await client.settled();

    await core.checkContradictions({ requestId: "imported", mindId });

    expect(searched(calls)).toEqual(new Set([office.name]));
  });
});

describe("The watch's checks beside a reply on their key (#2944)", { timeout: 30_000 }, () => {
  /** A promise the test settles by hand. */
  const gate = () => {
    let open = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  };

  /**
   * A model whose first check request waits for `first` and whose Answers wait for `replyHeld`:
   * each check request is noted, and a reply says when it began.
   */
  function watchedAndAsked() {
    const first = gate();
    const replyHeld = gate();
    const replyBegan = gate();
    const checks: ModelCall[] = [];
    const model = scriptedModel(
      (call) => {
        if (!isCheckRun(call)) {
          return {
            text: "High water comes twice a day.",
            pause: { after: 0, until: replyHeld.opened, reached: replyBegan.open },
          };
        }
        checks.push(call);
        const planned = checkReply(call, PLANS);
        return checks.length === 1
          ? { ...planned, pause: { after: 0, until: first.opened } }
          : planned;
      },
      { generate: checkGenerate(PLANS) },
    );
    return { first, replyHeld, replyBegan, checks, model };
  }

  // protects=a check the background queue runs for a new version, with a request out on a cloud model when a reply begins on its key, sends no new request until the reply's stream ends, and then lands its marks (#2944: the same holds for the background queue); fails_when=its next request goes out beside the reply; no_claim=how the queue orders its jobs.
  test("a background check in flight waits for a reply that begins on its key, then lands its marks", async () => {
    const { first, replyHeld, replyBegan, checks, model } = watchedAndAsked();
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
      contradictionWatch: { delayMs: 0 },
    });
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    const saved = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    if (saved.service) {
      for (const flow of ["chat", "checks"] as const) {
        await core.allowDataFlow(flow, saved.service.id);
      }
    }
    const sources = await createTempDataFolder();
    const [tides, office] = (await addAndProcess(core, [
      await writeSourceFile(sources, TIDES.name, TIDES.contents),
      await writeSourceFile(sources, OFFICE.name, QUIET_OFFICE),
    ])) as [Document, Document];
    const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
    await core.moveToFolder({ documentIds: [tides.id, office.id], folderId: folder.id });
    const { mind, client } = await mindCiting(core, tides, folder.id);
    const asked = question("When is high water?");
    editMind(client, (blocks) => [...blocks, asked]);
    await client.settled();

    await writeFile(office.path, OFFICE.contents);
    await core.reconcileDocuments();
    await waitForProcessing(core, [office.id]);
    await vi.waitFor(() => expect(checks).toHaveLength(1), { timeout: 10_000 });
    const answer = await core.askQuestion({ mindId: mind.id, questionId: asked.attrs.id });
    if (!answer.asked) throw new Error("The Question wasn't asked.");
    await replyBegan.opened;

    first.open();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(checks).toHaveLength(1);

    replyHeld.open();
    await vi.waitFor(
      async () =>
        expect((await shownChecks(core, client, folder.id)).map((each) => each.shown)).toEqual([
          { state: "contradicted" },
        ]),
      { timeout: 10_000 },
    );
  });
});

describe("A new version of a Document in the Folder", { timeout: 30_000 }, () => {
  test("has the Folder's Minds with cited claims checked in the background, and records what it found", async () => {
    const calls: ModelCall[] = [];
    const { core, tides, office, folder } = await setUp({ office: QUIET_OFFICE, calls });
    const { client } = await mindCiting(core, tides, folder.id);
    const elsewhere = await core.createLibraryGroup({ name: "Elsewhere", description: "" });
    const other = await mindCiting(core, tides, elsewhere.id);
    expect(calls).toEqual([]);

    await writeFile(office.path, OFFICE.contents);
    await core.reconcileDocuments();
    await waitForProcessing(core, [office.id]);

    await vi.waitFor(
      async () =>
        expect((await shownChecks(core, client, folder.id)).map((each) => each.shown)).toEqual([
          { state: "contradicted" },
        ]),
      { timeout: 10_000 },
    );
    await vi.waitFor(() =>
      expect(contradictionWatchOf(client.doc)).toMatchObject({
        documentName: "Harbour office",
        claims: 2,
        checked: 2,
        contradicted: 1,
        cost: null,
        stop: null,
        smallModel: false,
      }),
    );
    // A Mind in another Folder isn't checked.
    expect(await shownChecks(core, other.client, elsewhere.id)).toEqual([]);
  });

  // protects=a background watch on a Note a newer version wrote hears each cited sentence once and logs the first mark it couldn't write once with the Note's id, instead of failing each claim's job into the queue (#2543); fails_when=the mark's throw ends its job, so the queue reports it once per claim with no Note named; no_claim=the watch record's counts, which this Note can't record, and how the window shows a watch that couldn't record itself.
  test("a Note a newer version writes mid-run has each cited sentence checked once, and says once when a mark can't be written", async () => {
    const calls: ModelCall[] = [];
    const logged: { event: string; fields: Parameters<Logger["error"]>[1] }[] = [];
    const log: Logger = {
      info: () => undefined,
      warn: () => undefined,
      error: (event, fields) => logged.push({ event, fields }),
    };
    let page: MindClient | null = null;
    let newer: Promise<void> | null = null;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const model = scriptedModel(
        (call) => {
          calls.push(call);
          if (!isCheckRun(call) || !call.fresh || !page) return checkReply(call, PLANS);
          // A newer version writes the Note while the first claim's check is under way.
          if (!newer) {
            page.doc
              .getMap(MIND_SETTINGS_FIELD)
              .set(CONTENT_SCHEMA_VERSION_KEY, CONTENT_SCHEMA_VERSION + 1);
            newer = page.settled();
            return { ...checkReply(call, PLANS), pause: { after: 0, until: newer } };
          }
          return checkReply(call, PLANS);
        },
        { generate: checkGenerate(PLANS) },
      );
      const { core, tides, office, folder } = await setUp({
        office: QUIET_OFFICE,
        calls,
        model,
        log,
      });
      const { mind, client } = await mindCiting(core, tides, folder.id);
      page = client;

      await writeFile(office.path, OFFICE.contents);
      await core.reconcileDocuments();
      await waitForProcessing(core, [office.id]);
      await vi.waitFor(
        () => expect(logged.some(({ event }) => event === "contradictions.markFailed")).toBe(true),
        { timeout: 10_000 },
      );
      await vi.waitFor(
        () =>
          expect(logged.some(({ event }) => event === "contradictions.recordFailed")).toBe(true),
        { timeout: 10_000 },
      );

      // Both cited sentences were checked, the one after the first refused mark among them.
      expect(calls.filter((call) => isCheckRun(call) && call.fresh).map(sentenceOf)).toEqual([
        YEARLY,
        MOON,
      ]);
      // One line, with the Note it happened in; its job never throws into the queue.
      const failed = logged.filter(({ event }) => event === "contradictions.markFailed");
      expect(failed.map(({ fields }) => [fields?.mindId, fields?.error])).toEqual([
        [mind.id, "MindReadOnlyError"],
      ]);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  test("on a small model on this computer, what it found says so, on demand and in the record, for #680's notice", async () => {
    const ollama = await startOllamaServer({
      models: [
        {
          name: "small-model",
          capabilities: ["completion", "tools"],
          // Under #680's 20 billion, and big enough to search with Tools.
          modelInfo: { "general.parameter_count": 9_000_000_000 },
        },
      ],
      reply: () => ({}),
    });
    const { core, tides, office, folder } = await setUp({
      office: QUIET_OFFICE,
      ollama: { baseUrl: ollama.baseUrl, modelId: "small-model" },
    });
    const { mind, client } = await mindCiting(core, tides, folder.id);
    expect(await core.checkContradictions({ requestId: "r1", mindId: mind.id })).toMatchObject({
      kind: "checked",
      contradicted: 0,
      smallModel: true,
    });

    await writeFile(office.path, OFFICE.contents);
    await core.reconcileDocuments();
    await waitForProcessing(core, [office.id]);
    await vi.waitFor(
      () =>
        expect(contradictionWatchOf(client.doc)).toMatchObject({
          checked: 2,
          contradicted: 1,
          smallModel: true,
        }),
      { timeout: 10_000 },
    );
  });

  test("waits, at low priority, while an Answer is being written", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const checks: ModelCall[] = [];
    const model = scriptedModel(
      (call) => {
        if (!isCheckRun(call))
          return { text: "High water comes twice a day.", pause: { after: 0, until: held } };
        checks.push(call);
        return checkReply(call, PLANS);
      },
      { generate: checkGenerate(PLANS) },
    );
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
      contradictionWatch: { delayMs: 0 },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const [tides, office] = (await addAndProcess(core, [
      await writeSourceFile(sources, TIDES.name, TIDES.contents),
      await writeSourceFile(sources, OFFICE.name, QUIET_OFFICE),
    ])) as [Document, Document];
    const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
    await core.moveToFolder({ documentIds: [tides.id, office.id], folderId: folder.id });
    const { mind, client } = await mindCiting(core, tides, folder.id);
    const asked = question("When is high water?");
    editMind(client, (blocks) => [...blocks, asked]);
    await client.settled();
    const answer = await core.askQuestion({ mindId: mind.id, questionId: asked.attrs.id });
    if (!answer.asked) throw new Error("The Question wasn't asked.");

    await writeFile(office.path, OFFICE.contents);
    await core.reconcileDocuments();
    await waitForProcessing(core, [office.id]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(checks).toEqual([]);

    release();
    await answerEnded(core, answer.answerId);
    await vi.waitFor(
      async () =>
        expect((await shownChecks(core, client, folder.id)).map((each) => each.shown)).toEqual([
          { state: "contradicted" },
        ]),
      { timeout: 10_000 },
    );
  });

  test("a claim whose reply never comes is given up after its time limit, and the run still records what it found", async () => {
    const never = new Promise<void>(() => undefined);
    const model = scriptedModel(
      (call) =>
        sentenceOf(call) === MOON
          ? { text: "Verdict: unsupported", pause: { after: 0, until: never } }
          : checkReply(call, PLANS),
      { generate: checkGenerate(PLANS) },
    );
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
      contradictionWatch: { delayMs: 0, claimTimeLimitMs: 300 },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const [tides, office] = (await addAndProcess(core, [
      await writeSourceFile(sources, TIDES.name, TIDES.contents),
      await writeSourceFile(sources, OFFICE.name, QUIET_OFFICE),
    ])) as [Document, Document];
    const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
    await core.moveToFolder({ documentIds: [tides.id, office.id], folderId: folder.id });
    const { client } = await mindCiting(core, tides, folder.id);

    await writeFile(office.path, OFFICE.contents);
    await core.reconcileDocuments();
    await waitForProcessing(core, [office.id]);

    await vi.waitFor(
      () =>
        expect(contradictionWatchOf(client.doc)).toMatchObject({
          claims: 2,
          checked: 1,
          contradicted: 1,
        }),
      { timeout: 10_000 },
    );
  });

  test("sends nothing, and asks nothing, while the checks flow isn't allowed for the model's service: choosing the provider allowed it, and the User revoked it", async () => {
    const calls: ModelCall[] = [];
    const model = checkingModel(PLANS, calls);
    const core = startCore(await createTempDataFolder(), {
      createChatModel: () => model,
      contradictionWatch: { delayMs: 0 },
      now: manualClock("2026-10-13T09:00:00.000Z").now,
    });
    const asked = vi.fn();
    core.on("consent.requested", (request) => {
      if (request.flow.id === "checks") asked(request);
    });
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      modelId: "claude-haiku-5-5",
      apiKey: "sk-test",
    });
    if (!provider.service) throw new Error("Anthropic is a service.");
    await core.revokeConsent("checks", provider.service.id);
    const sources = await createTempDataFolder();
    const [tides, office] = (await addAndProcess(core, [
      await writeSourceFile(sources, TIDES.name, TIDES.contents),
      await writeSourceFile(sources, OFFICE.name, QUIET_OFFICE),
    ])) as [Document, Document];
    const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
    await core.moveToFolder({ documentIds: [tides.id, office.id], folderId: folder.id });
    const { client } = await mindCiting(core, tides, folder.id);

    await writeFile(office.path, OFFICE.contents);
    await core.reconcileDocuments();
    await waitForProcessing(core, [office.id]);
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(asked).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(contradictionWatchOf(client.doc)).toBeNull();
  });

  // protects=a new version usable while its scanned pages are still read is watched once, when they land, so the run reads what they say (#3289); fails_when=the watch runs on the text pages alone and misses what a scanned page contradicts, or runs again on the same version; no_claim=a version filed into the Folder while it is read, which the User's move watches at once.
  test("still being read, is watched once its scanned pages are read", async () => {
    const calls: ModelCall[] = [];
    let open = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const fake = createFakeTextRecognizer({
      script: { pages: { 2: { lines: [OFFICE.contents.split("\n\n")[1]?.trim() ?? ""] } } },
    });
    const recognizer: TextRecognizer = {
      load: (files) => fake.load(files),
      read: async (picture, page) => {
        await opened;
        return fake.read(picture, page);
      },
      readFile: (file, page) => fake.readFile(file, page),
      close: () => fake.close(),
    };
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(checkingModel(PLANS, calls)).createChatModel,
      contradictionWatch: { delayMs: 0 },
      textRecognizer: recognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const cover: PdfPage = {
      lines: ["Harbour office", "The harbour office opens at nine in the morning."],
    };
    const [tides, office] = (await addAndProcess(core, [
      await writeSourceFile(sources, TIDES.name, TIDES.contents),
      await writeSourceFile(sources, "Harbour office.pdf", buildPdf([cover])),
    ])) as [Document, Document];
    const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
    await core.moveToFolder({ documentIds: [tides.id, office.id], folderId: folder.id });
    const { client } = await mindCiting(core, tides, folder.id);

    await writeFile(office.path, buildPdf([cover, { scan: SCANNED }]));
    await core.reconcileDocuments();
    await vi.waitFor(
      async () =>
        expect(
          (await core.listDocuments()).find((each) => each.id === office.id)?.stillReading,
        ).toBeDefined(),
      { timeout: 10_000 },
    );
    open();

    await vi.waitFor(
      () =>
        expect(contradictionWatchOf(client.doc)).toMatchObject({
          documentName: "Harbour office",
          checked: 2,
          contradicted: 1,
        }),
      { timeout: 10_000 },
    );
    expect((await shownChecks(core, client, folder.id)).map((each) => each.shown)).toEqual([
      { state: "contradicted" },
    ]);
    // One run of the sentence: its first request holds only the search it was handed.
    const runs = calls.filter((call) => sentenceOf(call) === YEARLY && call.results.length === 1);
    expect(runs).toHaveLength(1);
  });

  // protects=quit while a new version's scanned pages are read, the next start still watches it once they land (#3289); fails_when=the start counts the version as seen and its landing starts nothing; no_claim=the Document's name in the run, which the quit forgets.
  test("still being read at a quit, is watched once its scanned pages are read after the start", async () => {
    const dataDir = await createTempDataFolder();
    const calls: ModelCall[] = [];
    const fake = createFakeTextRecognizer({
      script: { pages: { 2: { lines: [OFFICE.contents.split("\n\n")[1]?.trim() ?? ""] } } },
    });
    const holding: TextRecognizer = {
      load: (files) => fake.load(files),
      read: () => new Promise(() => {}),
      readFile: (file, page) => fake.readFile(file, page),
      close: () => fake.close(),
    };
    const adapters = (textRecognizer: TextRecognizer) => ({
      createChatModel: scriptedModels(checkingModel(PLANS, calls)).createChatModel,
      contradictionWatch: { delayMs: 0 },
      textRecognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    const core = startCore(dataDir, adapters(holding));
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const cover: PdfPage = {
      lines: ["Harbour office", "The harbour office opens at nine in the morning."],
    };
    const [tides, office] = (await addAndProcess(core, [
      await writeSourceFile(sources, TIDES.name, TIDES.contents),
      await writeSourceFile(sources, "Harbour office.pdf", buildPdf([cover])),
    ])) as [Document, Document];
    const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
    await core.moveToFolder({ documentIds: [tides.id, office.id], folderId: folder.id });
    const { mind } = await mindCiting(core, tides, folder.id);
    await writeFile(office.path, buildPdf([cover, { scan: SCANNED }]));
    await core.reconcileDocuments();
    await vi.waitFor(
      async () =>
        expect(
          (await core.listDocuments()).find((each) => each.id === office.id)?.stillReading,
        ).toBeDefined(),
      { timeout: 10_000 },
    );
    core.close();

    const again = startCore(dataDir, adapters(fake));
    const client = await connectToMind(again, mind.id);
    await vi.waitFor(
      () => expect(contradictionWatchOf(client.doc)).toMatchObject({ contradicted: 1 }),
      { timeout: 10_000 },
    );
    again.close();
  });
});

describe("A User who allowed checks before they sent more", { timeout: 30_000 }, () => {
  const MORE = ["watched-sentences"];

  /** A cloud model whose checks flow the User allowed before it sent `more`, and a note citing Tides in the Folder. */
  async function allowedBefore(more: readonly string[]) {
    const calls: ModelCall[] = [];
    const model = checkingModel(PLANS, calls);
    const core = startCore(await createTempDataFolder(), {
      createChatModel: () => model,
      contradictionWatch: { delayMs: 0 },
    });
    const asked: string[][] = [];
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      modelId: "claude-haiku-5-5",
      apiKey: "sk-ant-test",
    });
    const checks = core.dataFlows.get("checks");
    if (!provider.service || !checks) throw new Error("The checks flow to Anthropic isn't set up.");
    await core.revokeConsent("checks", provider.service.id);
    core.dataFlows.register({
      ...checks,
      sends: checks.sends.filter((kind) => !more.includes(kind)),
    });
    await core.allowDataFlow("checks", provider.service.id);
    core.dataFlows.register(checks);
    core.on("consent.requested", (request) => {
      asked.push([...request.newKinds]);
      void core.respondToConsent(request.requestId, true);
    });
    const sources = await createTempDataFolder();
    const [tides, office] = (await addAndProcess(core, [
      await writeSourceFile(sources, TIDES.name, TIDES.contents),
      await writeSourceFile(sources, OFFICE.name, QUIET_OFFICE),
    ])) as [Document, Document];
    const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
    await core.moveToFolder({ documentIds: [tides.id, office.id], folderId: folder.id });
    const { mind, client } = await mindCiting(core, tides, folder.id);
    const newVersion = async () => {
      await writeFile(office.path, OFFICE.contents);
      await core.reconcileDocuments();
      await waitForProcessing(core, [office.id]);
    };
    return { core, calls, asked, tides, folder, mind, client, newVersion };
  }

  // protects=the watch never stops without a word: allowed before the checks flow named its sentences, a new version records that it waits, sends nothing and asks nothing; Review…'s check asks once, for what is new, then checks (#2525); fails_when=it sends on the earlier consent, asks in the background, or records nothing.
  test("a new version records that the watch waits for their OK, and the check that asks runs it", async () => {
    const { core, calls, asked, folder, mind, client, newVersion } = await allowedBefore(MORE);
    await newVersion();

    await vi.waitFor(() =>
      expect(contradictionWatchOf(client.doc)).toMatchObject({
        documentName: "Harbour office",
        claims: 2,
        checked: 0,
        stop: { reason: "consent-widened" },
      }),
    );
    expect(asked).toEqual([]);
    expect(calls).toEqual([]);

    await core.checkContradictions({ requestId: "review", mindId: mind.id });
    expect(asked).toEqual([MORE]);
    expect(calls.length).toBeGreaterThan(0);
    expect((await shownChecks(core, client, folder.id)).map((each) => each.shown)).toEqual([
      { state: "contradicted" },
    ]);
  });

  // protects=the watch never sends how an Answer's figure was worked out, which its consent doesn't cover: allowed before the checks flow sent it, the watch still runs without asking and judges the figure's sentence from the Passages alone, beside the cited sentence; the Check the User runs asks for the working, then sends it; fails_when=a background request carries a figure's saved calculation or Analysis record, the watch asks in the background or stops, or the User's Check doesn't send the working.
  test("the watch sends no figure's working: only a Check does", async () => {
    const { core, calls, asked, tides, mind, client, newVersion } = await allowedBefore([
      "worked-figures",
    ]);
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "cited" },
        content: [text(`${YEARLY} `), citation(tides, YEARLY)],
      },
      {
        type: "paragraph",
        attrs: { id: "worked" },
        content: [
          text("The harbour office prints "),
          calculatedFigureNode(analysisFigure, "tables", "run"),
          text(" tide tables and "),
          calculatedFigureNode(formulaFigure(tides), "charts", null),
          text(" charts a year. "),
          citation(tides, YEARLY),
        ],
      },
    ]);
    await client.settled();

    await newVersion();
    const worked = () => calls.filter((call) => sentenceOf(call).includes("tide tables"));
    await vi.waitFor(() =>
      expect(contradictionWatchOf(client.doc)).toMatchObject({ claims: 2, checked: 2 }),
    );
    expect(asked).toEqual([]);
    expect(worked().length).toBeGreaterThan(0);
    for (const call of worked()) {
      expect(call.prompt).not.toContain('"saved"');
      expect(call.prompt).not.toContain('"analysis"');
      expect(call.prompt).not.toContain("Tide tables printed");
    }

    const before = worked().length;
    await core.checkContradictions({ requestId: "review", mindId: mind.id });
    expect(asked).toEqual([["worked-figures"]]);
    expect(
      worked()
        .slice(before)
        .some((call) => call.prompt.includes("Tide tables printed")),
    ).toBe(true);
  });
});

describe("A Folder's contents changed", { timeout: 30_000 }, () => {
  test("a Note that joins the Folder is watched, and its record names no Document", async () => {
    const { core, tides, folder } = await setUp();
    const { mind, client } = await mindCiting(core, tides, null);
    expect(contradictionWatchOf(client.doc)).toBeNull();

    await core.moveToFolder({ mindIds: [mind.id], folderId: folder.id });

    await vi.waitFor(
      () =>
        expect(contradictionWatchOf(client.doc)).toMatchObject({
          documentName: null,
          claims: 2,
          checked: 2,
          contradicted: 1,
          stop: null,
        }),
      { timeout: 10_000 },
    );
    expect((await shownChecks(core, client, folder.id)).map((each) => each.shown)).toEqual([
      { state: "contradicted" },
    ]);
  });

  test("a Document filed into the Folder has its Notes watched", async () => {
    const { core, tides, folder } = await setUp({ office: QUIET_OFFICE });
    const { mind, client } = await mindCiting(core, tides, folder.id);
    // A full watch the User asked for writes the record too, with no Document to name.
    expect(await core.checkContradictions({ requestId: "asked", mindId: mind.id })).toMatchObject({
      kind: "checked",
      contradicted: 0,
    });
    expect(contradictionWatchOf(client.doc)).toMatchObject({
      documentName: null,
      claims: 2,
      contradicted: 0,
    });

    const sources = await createTempDataFolder();
    const [filed] = (await addAndProcess(core, [
      await writeSourceFile(sources, OFFICE.name, OFFICE.contents),
    ])) as [Document];
    await core.moveToFolder({ documentIds: [filed.id], folderId: folder.id });

    await vi.waitFor(
      () =>
        expect(contradictionWatchOf(client.doc)).toMatchObject({
          documentName: null,
          checked: 2,
          contradicted: 1,
        }),
      { timeout: 10_000 },
    );
    expect((await shownChecks(core, client, folder.id)).map((each) => each.shown)).toEqual([
      { state: "contradicted" },
    ]);
  });

  test("a background watch stopped by the spending cap records the stop", async () => {
    const calls: ModelCall[] = [];
    const core = startCore(await createTempDataFolder(), {
      createChatModel: () => checkingModel(PLANS, calls),
      contradictionWatch: { delayMs: 0 },
    });
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      modelId: "claude-haiku-5-5",
      apiKey: "sk-test",
    });
    if (!provider.service) throw new Error("Anthropic is a service.");
    await core.allowDataFlow("checks", provider.service.id);
    await core.updateSettings({ user: { monthlyCap: { amount: 0.000001, currency: "USD" } } });
    const sources = await createTempDataFolder();
    const [tides, office] = (await addAndProcess(core, [
      await writeSourceFile(sources, TIDES.name, TIDES.contents),
      await writeSourceFile(sources, OFFICE.name, QUIET_OFFICE),
    ])) as [Document, Document];
    const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
    await core.moveToFolder({ documentIds: [tides.id, office.id], folderId: folder.id });
    const { client } = await mindCiting(core, tides, folder.id);

    await writeFile(office.path, OFFICE.contents);
    await core.reconcileDocuments();
    await waitForProcessing(core, [office.id]);

    await vi.waitFor(
      () =>
        expect(contradictionWatchOf(client.doc)).toMatchObject({
          documentName: "Harbour office",
          claims: 2,
          checked: 0,
          stop: { reason: "cost-cap" },
        }),
      { timeout: 10_000 },
    );
  });

  // protects=the line a background watch leaves says what its requests cost on a model billed per token; fails_when=a priced watch records no cost, or one of zero; no_claim=the amount itself, which the cost tests hold to the prices.
  test("a background watch on a model billed per token records what its requests cost", async () => {
    const calls: ModelCall[] = [];
    const core = startCore(await createTempDataFolder(), {
      createChatModel: () => checkingModel(PLANS, calls),
      contradictionWatch: { delayMs: 0 },
    });
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      modelId: "claude-haiku-5-5",
      apiKey: "sk-test",
    });
    if (!provider.service) throw new Error("Anthropic is a service.");
    await core.allowDataFlow("checks", provider.service.id);
    const sources = await createTempDataFolder();
    const [tides, office] = (await addAndProcess(core, [
      await writeSourceFile(sources, TIDES.name, TIDES.contents),
      await writeSourceFile(sources, OFFICE.name, QUIET_OFFICE),
    ])) as [Document, Document];
    const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
    await core.moveToFolder({ documentIds: [tides.id, office.id], folderId: folder.id });
    const { client } = await mindCiting(core, tides, folder.id);

    await writeFile(office.path, OFFICE.contents);
    await core.reconcileDocuments();
    await waitForProcessing(core, [office.id]);

    await vi.waitFor(
      () => expect(contradictionWatchOf(client.doc)).toMatchObject({ checked: 2, stop: null }),
      { timeout: 10_000 },
    );
    const cost = contradictionWatchOf(client.doc)?.cost;
    expect(cost?.currency).toBe("USD");
    expect(cost?.amount).toBeGreaterThan(0);
  });

  test("a full watch the User stops records that it ended early, never the complete record before it", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hold = false;
    let checking = 0;
    const model = scriptedModel(
      (call) => {
        const reply = checkReply(call, PLANS);
        if (!hold || !isCheckRun(call) || !("calls" in reply)) return reply;
        checking++;
        return { ...reply, pause: { after: 0, until: held } };
      },
      { generate: checkGenerate(PLANS) },
    );
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
      contradictionWatch: { delayMs: 0 },
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const [tides, office] = (await addAndProcess(core, [
      await writeSourceFile(sources, TIDES.name, TIDES.contents),
      await writeSourceFile(sources, OFFICE.name, OFFICE.contents),
    ])) as [Document, Document];
    const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
    await core.moveToFolder({ documentIds: [tides.id, office.id], folderId: folder.id });
    const { mind, client } = await mindCiting(core, tides, folder.id);

    // A complete full watch leaves a complete record.
    expect(await core.checkContradictions({ requestId: "r1", mindId: mind.id })).toMatchObject({
      kind: "checked",
    });
    expect(contradictionWatchOf(client.doc)?.stop).toBeNull();

    // A second, stopped while it checks, leaves a record that says it stopped: the next Check
    // takes the full watch, not a scoped one (#1941).
    hold = true;
    const stopped = core.checkContradictions({ requestId: "r2", mindId: mind.id });
    await vi.waitFor(() => expect(checking).toBeGreaterThan(0));
    await core.cancelCheck("r2");
    // The paused reply comes back at once, as a provider's does on a stopped request.
    release();
    expect(await stopped).toEqual({ kind: "cancelled" });
    expect(contradictionWatchOf(client.doc)?.stop).toEqual({ reason: "cancelled" });
  });

  test("a Document leaving the Folder starts no watch, and a mark that rests on it needs a re-check", async () => {
    const { core, tides, office, folder } = await setUp();
    const { mind, client } = await mindCiting(core, tides, folder.id);
    expect(await core.checkContradictions({ requestId: "asked", mindId: mind.id })).toMatchObject({
      kind: "checked",
      contradicted: 1,
    });
    const before = contradictionWatchOf(client.doc)?.at;
    expect(before).toBeTruthy();

    // Out of the Folder: it can add no contradiction there, so nothing is watched.
    await core.moveToFolder({ documentIds: [office.id], folderId: null });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(contradictionWatchOf(client.doc)?.at).toBe(before);

    // Deleted: #96's rule, a mark whose evidence is gone needs a re-check.
    await core.deleteDocument(office.id);
    expect((await shownChecks(core, client, folder.id))[0]?.shown).toEqual({
      state: "needs-recheck",
      why: "document-removed",
    });
  });
});

describe("A Note whose own model was removed", { timeout: 30_000 }, () => {
  const MORE_TIDES = "\nIt also publishes a guide to the tide tables.\n";

  /**
   * A Note citing Tides in a Folder, which the test gives a pick of its own, and the Answers
   * default: on this computer, else a cloud model when `cloud` is true. With `control`, a second
   * Note that follows the default and is watched on the same run: its record says the first one's
   * watch has had its turn.
   */
  async function setUpNote({ cloud, control = false }: { cloud: boolean; control?: boolean }) {
    const calls: ModelCall[] = [];
    const events: string[] = [];
    const log: Logger = {
      info: (event) => events.push(event),
      warn: (event) => events.push(event),
      error: (event) => events.push(event),
    };
    const keychain = createMemoryKeychain();
    const { core, tides, office, folder } = await setUp({
      office: QUIET_OFFICE,
      calls,
      log,
      keychain,
    });
    const local = (await core.getSettings()).user.chatModel;
    if (!local) throw new Error("The model on this computer isn't set up.");
    const own = await mindCiting(core, tides, folder.id);
    const followed = control ? await mindCiting(core, tides, folder.id) : null;
    if (cloud) {
      await core.saveChatProvider({
        kind: "anthropic",
        apiKey: "sk-ant-test",
        modelId: "claude-haiku-5-5",
      });
    }
    let version = OFFICE.contents;
    const newVersion = async () => {
      await writeFile(office.path, version);
      version += MORE_TIDES;
      await core.reconcileDocuments();
      await waitForProcessing(core, [office.id]);
    };
    const followedWatched = () =>
      vi.waitFor(
        () =>
          expect(followed && contradictionWatchOf(followed.client.doc)).toMatchObject({
            checked: 2,
          }),
        { timeout: 10_000 },
      );
    const ownWatched = () =>
      vi.waitFor(
        () => expect(contradictionWatchOf(own.client.doc)).toMatchObject({ claims: 2, checked: 2 }),
        { timeout: 10_000 },
      );
    return { core, local, own, calls, events, keychain, newVersion, followedWatched, ownWatched };
  }

  // protects=a Note whose own model on this computer was removed has no background request go to a cloud default the User never chose for it: it waits, and sends nothing, until a model is picked in the Note or the composer's line is closed; fails_when=the watch falls back to the cloud default at once, or still waits after the close.
  test("from this computer to a cloud default, the watch sends nothing until the User closes the line", async () => {
    const { core, local, own, calls, events, newVersion, ownWatched } = await setUpNote({
      cloud: true,
    });
    setMindModel(own.client.doc, local);
    await own.client.settled();
    await core.deleteChatProvider(local.providerId);

    await newVersion();
    await vi.waitFor(() => expect(events).toContain("contradictions.waitingForModel"));

    expect(calls).toEqual([]);
    expect(contradictionWatchOf(own.client.doc)).toBeNull();

    setMindModel(own.client.doc, null);
    await own.client.settled();
    await newVersion();

    await ownWatched();
    expect(calls.length).toBeGreaterThan(0);
  });

  test("a model picked in the Note ends the wait: the watch checks on that model", async () => {
    const { core, local, own, calls, events, newVersion, ownWatched } = await setUpNote({
      cloud: true,
    });
    setMindModel(own.client.doc, local);
    await own.client.settled();
    await core.deleteChatProvider(local.providerId);
    await newVersion();
    await vi.waitFor(() => expect(events).toContain("contradictions.waitingForModel"));
    expect(calls).toEqual([]);

    setMindModel(own.client.doc, (await core.getSettings()).user.chatModel);
    await own.client.settled();
    await newVersion();

    await ownWatched();
    expect(calls.length).toBeGreaterThan(0);
  });

  test("to a default on this computer, nothing waits: the data stays here", async () => {
    const { core, local, own, calls, events, newVersion, ownWatched } = await setUpNote({
      cloud: false,
    });
    const other = await core.saveChatProvider({
      kind: "ollama",
      baseUrl: "http://127.0.0.1:11435",
      modelId: "second-local-model",
    });
    expect((await core.getSettings()).user.chatModel?.providerId).toBe(other.id);
    setMindModel(own.client.doc, local);
    await own.client.settled();
    await core.deleteChatProvider(local.providerId);

    await newVersion();

    await ownWatched();
    expect(calls.length).toBeGreaterThan(0);
    expect(events).not.toContain("contradictions.waitingForModel");
  });

  test("from a cloud service, nothing waits: the Note's text had already left this computer", async () => {
    const { core, own, calls, events, newVersion, ownWatched } = await setUpNote({ cloud: true });
    const openai = await core.saveChatProvider({
      kind: "openai",
      apiKey: "sk-test",
      modelId: "gpt-6-luna",
      keepDefault: true,
    });
    setMindModel(own.client.doc, { providerId: openai.id, modelId: "gpt-6-luna" });
    await own.client.settled();
    await core.deleteChatProvider(openai.id);

    await newVersion();

    await ownWatched();
    expect(calls.length).toBeGreaterThan(0);
    expect(events).not.toContain("contradictions.waitingForModel");
  });

  // protects=a provider that is still saved but has lost its key keeps today's behaviour for its Note, with no fallback: the watch sends nothing, to the cloud default or anywhere, and does not say the model was removed; fails_when=the Note's checks go to the Answers default, or the watch claims the model was removed.
  test("a provider still saved with its key missing is not a removed one: no fallback, nothing waits", async () => {
    const { core, own, calls, events, keychain, newVersion, followedWatched, ownWatched } =
      await setUpNote({ cloud: true, control: true });
    const openai = await core.saveChatProvider({
      kind: "openai",
      apiKey: "sk-test",
      modelId: "gpt-6-luna",
      keepDefault: true,
    });
    setMindModel(own.client.doc, { providerId: openai.id, modelId: "gpt-6-luna" });
    await own.client.settled();
    await keychain.delete(`chat-provider:${openai.id}:api-key`);

    await newVersion();
    await followedWatched();

    expect(contradictionWatchOf(own.client.doc)).toBeNull();
    expect(events).not.toContain("contradictions.waitingForModel");
    const sentForControl = calls.length;

    await core.saveChatProvider({
      kind: "openai",
      apiKey: "sk-test",
      modelId: "gpt-6-luna",
      keepDefault: true,
    });
    await newVersion();

    await ownWatched();
    expect(calls.length).toBeGreaterThan(sentForControl);
  });
});
