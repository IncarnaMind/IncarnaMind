import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import type { MockLanguageModelV4 } from "ai/test";
import { beforeAll, describe, expect, onTestFinished, test } from "vitest";
import type { Core, Document, RecognizedLine, TextRecognizer } from "../../src/core";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { reasonText } from "../../src/shared/claimReason";
import { translate } from "../../src/shared/i18n";
import type { Translate } from "../../src/shared/locations";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan, sentenceOf } from "../helpers/checks";
import { createTempDataFolder, NO_MODEL_FILES, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";
import { scriptedModels } from "../helpers/models";
import { buildPdf, type PdfPage } from "../helpers/pdf";

/*
 * A sentence no Passage backs yet, while the scanned pages of a Document it rests on are still
 * read, is Not checked yet rather than one that needs a look (#3289). Nothing checks it again by
 * itself; the User's Check does, and leaves the sentences already settled as they are. Run on the
 * built-in check, whose results are written as the User's own AI's are.
 */

const picture = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));

const ON_TEXT = "The harbour plan names wombat berths.";
const ON_SCAN = "Quokkas live on the island.";
const NOWHERE = "Penguins nest on the cliffs.";
const CITED = "Spring tides come at new moon.";

const plans: Record<string, Plan> = {
  [ON_TEXT]: { verdict: "supported", quote: "the harbour plan names wombat berths" },
  [ON_SCAN]: { verdict: "unsupported" },
  [NOWHERE]: { verdict: "unsupported" },
  [CITED]: { verdict: "unsupported" },
};

const HARBOUR: PdfPage[] = [
  { lines: ["Slide 1: the harbour plan names wombat berths.", "Cranes are listed by cost."] },
  { scan: picture },
];
const TIDES = "# Tides\n\nNeap tides come between the spring tides.\n";

function heldRecognizer() {
  const fake = createFakeTextRecognizer({
    script: { pages: { 2: { lines: ["The scanned page says quokkas live on the island."] } } },
  });
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const recognizer: TextRecognizer = {
    load: (files) => fake.load(files),
    read: async (shown, page): Promise<RecognizedLine[]> => {
      await opened;
      return fake.read(shown, page);
    },
    readFile: (file, page) => fake.readFile(file, page),
    close: () => fake.close(),
  };
  return { recognizer, open };
}

function waitFor(core: Core, check: (documents: Document[]) => boolean): Promise<void> {
  return new Promise((resolve) => {
    const stop = core.on("document.status", attempt);
    function attempt() {
      void core.listDocuments().then((documents) => {
        if (!check(documents)) return;
        stop();
        resolve();
      });
    }
    attempt();
  });
}

/** The model, its answer on `sentence` once it has searched waiting for `until`, `asked` called first. */
function pausedAfterSearch(
  model: MockLanguageModelV4,
  sentence: string,
  asked: () => void,
  until: Promise<void>,
) {
  const searched = (options: { prompt: readonly { role: string }[] }) =>
    options.prompt.some((message) => message.role === "tool") &&
    JSON.stringify(options.prompt).includes(sentence);
  const wait = async <T>(answer: () => PromiseLike<T>) => {
    asked();
    await until;
    return answer();
  };
  const waiting: MockLanguageModelV4 = Object.create(model);
  waiting.doStream = (options) =>
    searched(options) ? wait(() => model.doStream(options)) : model.doStream(options);
  waiting.doGenerate = (options) =>
    searched(options) ? wait(() => model.doGenerate(options)) : model.doGenerate(options);
  return waiting;
}

async function setUp(
  alsoReading: string[] = [],
  pause?: { asked: () => void; until: Promise<void> },
) {
  const dataDir = await createTempDataFolder();
  const calls: ModelCall[] = [];
  const held = heldRecognizer();
  const model = checkingModel(plans, calls);
  const core = startCore(dataDir, {
    textRecognizer: held.recognizer,
    textRecognitionModelSource: NO_MODEL_FILES,
    createChatModel: scriptedModels(
      pause ? pausedAfterSearch(model, NOWHERE, pause.asked, pause.until) : model,
    ).createChatModel,
  });
  onTestFinished(() => core.close());
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createSourceFolder();
  const [tides] = await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES)]);
  const { documents: added } = await core.addDocuments(
    await Promise.all(
      ["Harbour plan", ...alsoReading].map((name) =>
        writeSourceFile(sources, `${name}.pdf`, buildPdf(HARBOUR)),
      ),
    ),
  );
  const [harbour] = added;
  if (!tides || !harbour) throw new Error("Not added.");
  await waitFor(core, (documents) =>
    added.every((one) =>
      documents.some((each) => each.id === one.id && each.stillReading !== undefined),
    ),
  );
  const mind = await core.createMind({ title: "Harbour", folderId: null });
  const client = await connectToMind(core, mind.id);
  const block: JSONContent = {
    type: "paragraph",
    attrs: { id: randomUUID() },
    content: [
      { type: "text", text: `${ON_TEXT} ${ON_SCAN} ${NOWHERE} ${CITED}` },
      {
        type: "citation",
        attrs: {
          passageId: "passage-1",
          documentId: tides.id,
          documentName: tides.name,
          contentHash: tides.contentHash,
          pageFrom: 1,
          pageTo: 1,
          quote: "Neap tides come between the spring tides",
          check: "found",
          checkReason: null,
        },
      },
    ],
  };
  writeMind(client, [block]);
  await client.settled();
  // The Note's Check, as its button runs it: what changed, and what couldn't be checked.
  const check = () => core.checkMind({ requestId: randomUUID(), mindId: mind.id, mode: "changed" });
  const marks = async () => {
    await client.settled();
    return new Map(
      claimSpans(readMind(client), null).map((span) => [
        span.sentence.text,
        { state: span.check.state, reason: span.check.reason, detail: span.check.detail },
      ]),
    );
  };
  return { core, calls, held, harbour, check, marks };
}

const asked = (calls: readonly ModelCall[], sentence: string) =>
  calls.filter((call) => sentenceOf(call) === sentence).length;

describe("a Check while a Document's scanned pages are still read (#3289)", () => {
  // protects=an unsupported sentence is held Not checked yet while a Document in its scope is still read, a cited one only by its own Document, nothing checks it again by itself, and the User's Check checks only those held; fails_when=it is counted as needing a look, a Check runs by itself when the pages land, the press checks settled sentences again, or a cited sentence is held by another Document; no_claim=the own AI's path, which writes its results the same way.
  test("holds what the unread pages might back until the User checks again", async () => {
    const { core, calls, held, harbour, check, marks } = await setUp();

    expect(await check()).toMatchObject({ kind: "checked" });
    const first = await marks();
    expect(first.get(ON_TEXT)?.state).toBe("supported");
    const waiting = {
      state: "not-checked",
      reason: "pages-reading",
      detail: "Harbour plan",
    };
    expect(first.get(ON_SCAN)).toEqual(waiting);
    expect(first.get(NOWHERE)).toEqual(waiting);
    // Cited, it rests on Tides alone, which is read whole.
    expect(first.get(CITED)?.state).toBe("unsupported");

    const before = calls.length;
    held.open();
    await waitFor(core, (documents) =>
      documents.some((each) => each.id === harbour.id && each.stillReading === undefined),
    );
    expect(calls).toHaveLength(before);
    expect((await marks()).get(ON_SCAN)).toEqual(waiting);

    plans[ON_SCAN] = {
      verdict: "supported",
      quote: "The scanned page says quokkas live on the island",
    };
    const settled = asked(calls, ON_TEXT) + asked(calls, CITED);
    expect(await check()).toMatchObject({ kind: "checked" });
    const second = await marks();
    expect(second.get(ON_SCAN)?.state).toBe("supported");
    expect(second.get(NOWHERE)?.state).toBe("unsupported");
    expect(second.get(ON_TEXT)?.state).toBe("supported");
    expect(asked(calls, ON_TEXT) + asked(calls, CITED)).toBe(settled);
  });

  // protects=with more than one Document still read in its scope, an unsupported sentence without a Citation says how many; fails_when=it names only one of them, or a cited sentence is held by them; no_claim=the words, tested below.
  test("counts the Documents when more than one is still read", async () => {
    const { check, marks } = await setUp(["Reef survey"]);

    expect(await check()).toMatchObject({ kind: "checked" });
    const held = await marks();
    expect(held.get(NOWHERE)).toEqual({
      state: "not-checked",
      reason: "pages-reading-many",
      detail: "2",
    });
    expect(held.get(CITED)?.state).toBe("unsupported");
  });

  // protects=a sentence whose search ran before the scanned pages landed is held even when its verdict comes after; fails_when=the hold looks only at the Documents still read when the verdict is written; no_claim=none beyond protects.
  test("holds a verdict from a search made before the pages landed", async () => {
    let asked = () => {};
    const askedOnce = new Promise<void>((resolve) => {
      asked = resolve;
    });
    let release = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { core, held, harbour, check, marks } = await setUp([], { asked, until });

    const checked = check();
    await askedOnce;
    held.open();
    await waitFor(core, (documents) =>
      documents.some((each) => each.id === harbour.id && each.stillReading === undefined),
    );
    release();
    expect(await checked).toMatchObject({ kind: "checked" });
    expect((await marks()).get(NOWHERE)).toEqual({
      state: "not-checked",
      reason: "pages-reading",
      detail: "Harbour plan",
    });
  });
});

describe("the own AI's Check while a Document's scanned pages are still read (#3289)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a sentence the own AI took while the pages were read, and reports not found once they land, is held; fails_when=the hold looks only at the Documents still read when its report comes; no_claim=the built-in check, tested above.
  test("holds what it reports not found from a search made before the pages landed", async () => {
    const held = heldRecognizer();
    const { core } = await startAgentsCore(checkingModel({}), {
      textRecognizer: held.recognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    onTestFinished(() => core.close());
    const sources = await createSourceFolder();
    const {
      documents: [harbour],
    } = await core.addDocuments([
      await writeSourceFile(sources, "Harbour plan.pdf", buildPdf(HARBOUR)),
    ]);
    if (!harbour) throw new Error("Not added.");
    await waitFor(core, (documents) =>
      documents.some((each) => each.id === harbour.id && each.stillReading !== undefined),
    );
    const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
    await core.assignDocumentGroup(harbour.id, coast.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [coast.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const tool = async <T>(name: string, args: Record<string, unknown>) => {
      const result = (await agent.callTool({ name, arguments: args })) as {
        isError?: boolean;
        structuredContent?: unknown;
      };
      expect(result.isError ?? false).toBe(false);
      return result.structuredContent as T;
    };
    const { mindId } = await tool<{ mindId: string }>("create_mind", {
      title: "Harbour",
      markdown: NOWHERE,
    });
    const given = await tool<{ task: string }>("check_mind_yourself", { mindId });

    held.open();
    await waitFor(core, (documents) =>
      documents.some((each) => each.id === harbour.id && each.stillReading === undefined),
    );
    await tool("report_check", {
      mindId,
      task: given.task,
      results: [{ n: 1, verdict: "not found", cites: [] }],
    });
    const client = await connectToMind(core, mindId);
    await client.settled();
    const [span] = claimSpans(readMind(client), null);
    expect(span?.check).toMatchObject({
      state: "not-checked",
      reason: "pages-reading",
      detail: "Harbour plan",
    });
  });
});

describe("the held sentence's words", () => {
  test.each(["en", "zh-CN"] as const)("name one Document, or count them (%s)", (language) => {
    const t: Translate = (key, values) => translate(language, key, values);
    expect(reasonText(t, language, "pages-reading", "Harbour plan")).toBe(
      language === "en"
        ? "Not checked yet: pages of “Harbour plan” are still being read."
        : "尚未核对：“Harbour plan”还有页面在识别。",
    );
    expect(reasonText(t, language, "pages-reading-many", "3")).toBe(
      language === "en"
        ? "Not checked yet: pages of 3 Documents are still being read."
        : "尚未核对：3 个文档还有页面在识别。",
    );
  });
});
