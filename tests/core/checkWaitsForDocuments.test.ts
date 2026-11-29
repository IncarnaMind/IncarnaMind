/**
 * A Check pressed before its Documents are read (#3906): the Documents still being read hold it,
 * never "add Documents first", and it goes on once they are read, with every one added meanwhile.
 * One that can't be read holds nothing; with none read the Check says why. Two minutes is the
 * longest it waits: it goes on with what was read. Stop, its window going and IncarnaMind closing
 * end the wait, with nothing run, and the Note free.
 */
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, test } from "vitest";
import type { Core, Document, MindCheckPlan, SearchScope } from "../../src/core";
import { READ_WAIT_MS } from "../../src/core/answers/checks";
import { setMindScope } from "../../src/shared/mindScope";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, isCheckRun, type Plan } from "../helpers/checks";
import { shownPassages } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { heldClock } from "../helpers/heldClock";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModels } from "../helpers/models";

const LANGUAGES = {
  en: {
    tides: { name: "Tides", line: "Spring tides happen at new moon and at full moon." },
    harbour: {
      name: "Harbour times",
      line: "Harbours publish the times of high water every year.",
    },
    ferry: { name: "Ferry timetable", line: "The first ferry leaves the north quay at 07:40." },
    folder: "Coast",
    reading:
      "The Documents to check this note against are still being read. Try again in a minute.",
  },
  "zh-CN": {
    tides: { name: "潮汐", line: "大潮出现在新月和满月的时候。" },
    harbour: { name: "港口潮时", line: "港口每年公布高潮的时间。" },
    ferry: { name: "渡轮时刻表", line: "第一班渡轮七点四十分从北码头出发。" },
    folder: "海岸",
    reading: "用来核对这篇笔记的文档仍在读取中，请过一分钟再试。",
  },
} as const;
type Language = keyof typeof LANGUAGES;
type Words = (typeof LANGUAGES)[Language];
interface Source {
  name: string;
  line: string;
}

const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (id: string, line: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [text(line)],
});

const file = (source: Source) => `# ${source.name}\n\n${source.line}\n`;
const NOT_A_PDF = "This is not a PDF at all.";
const BEING_READ = new Set(["queued", "extracting"]);

/** Reading that waits until `release`, as it waits while a meeting is recorded. */
function readingHold() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { readingHeldUntil: promise, release: () => resolve() };
}

/**
 * A core that checks each line as supported by the Document that says it, on a clock that moves
 * only when the test moves it. `read`: Documents read before reading is held, as in an earlier
 * session; every Document added after waits until `release`.
 */
async function setUp(language: Language, read: (words: Words) => Source[] = () => []) {
  const words = LANGUAGES[language];
  const plans: Record<string, Plan> = Object.fromEntries(
    [words.tides, words.harbour, words.ferry].map((source) => [
      source.line,
      { verdict: "supported", quote: source.line },
    ]),
  );
  const calls: ModelCall[] = [];
  const { createChatModel } = scriptedModels(checkingModel(plans, calls));
  const dataDir = await createTempDataFolder();
  const sources = await createSourceFolder();
  const write = (source: Source) => writeSourceFile(sources, `${source.name}.md`, file(source));
  const earlier = read(words);
  const readBefore: Document[] = [];
  if (earlier.length > 0) {
    const first = startCore(dataDir, { createChatModel });
    readBefore.push(...(await addAndProcess(first, await Promise.all(earlier.map(write)))));
    first.close();
  }
  const hold = readingHold();
  const clock = heldClock();
  const core = startCore(dataDir, {
    createChatModel,
    readingHeldUntil: hold.readingHeldUntil,
    paceTimers: clock.timers,
  });
  await core.updateSettings({ user: { language } });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const add = async (source: Source, groupId?: string) => {
    const { documents } = await core.addDocuments([await write(source)], {
      ...(groupId && { groupId }),
    });
    const [added] = documents;
    if (!added) throw new Error(`${source.name} wasn't added.`);
    return added;
  };
  const addBroken = async (name: string) => {
    const { documents } = await core.addDocuments([
      await writeSourceFile(sources, `${name}.pdf`, NOT_A_PDF),
    ]);
    const [added] = documents;
    if (!added) throw new Error(`${name} wasn't added.`);
    return added;
  };
  /** The Documents the checks searched since the `from`th call to the model, by name. */
  const searched = (from = 0) =>
    new Set(
      calls
        .slice(from)
        .filter(isCheckRun)
        .flatMap((call) =>
          call.results
            .filter((result) => result.tool === "search_documents")
            .flatMap((result) => shownPassages(result.text).map((each) => each.document)),
        ),
    );
  return { core, words, calls, clock, release: hold.release, add, addBroken, readBefore, searched };
}

/** A Note of these lines, in `folderId` or in none. */
async function noteOf(core: Core, lines: readonly string[], folderId: string | null = null) {
  const mind = await core.createMind({ title: "Coast notes", folderId });
  const client = await connectToMind(core, mind.id);
  writeMind(
    client,
    lines.map((line, index) => paragraph(`line-${index}`, line)),
  );
  await client.settled();
  return { mindId: mind.id, client };
}

/** A press of the Note's Check, as the window makes it: the Note kept, then its wait. */
async function pressCheck(core: Core, mindId: string, requestId = `check-${mindId}`) {
  expect(await core.holdMindCheck({ requestId, mindId, clientId: "window" })).toBe(true);
  const waited = core.waitForCheckDocuments({ requestId, mindId });
  let settled: boolean | null = null;
  void waited.then((read) => {
    settled = read;
  });
  return { requestId, waited, settled: () => settled };
}

/** Lets every reaction to what just happened run, so a wait that would end has ended. */
const reactions = () => new Promise<void>((resolve) => setImmediate(resolve));

const statusOf = async (core: Core, documentId: string) =>
  (await core.listDocuments()).find((each) => each.id === documentId)?.status;

const plan = (core: Core, mindId: string): Promise<MindCheckPlan> =>
  core.planMindCheck(mindId, "changed", false);

const checkNow = (core: Core, mindId: string, requestId: string) =>
  core.checkMind({ requestId, mindId, mode: "changed" });

describe.each(["en", "zh-CN"] as const)(
  "A Check pressed while its Documents are read (%s)",
  (language) => {
    // protects=#3906 a Check pressed while every Document of the Note's Folder is still queued says they are being read, never that there are none, waits, and once they are read checks against both; fails_when=it says no-documents with no reason, ends its wait before they are read, or checks without them
    test("waits for the Folder's queued Documents, then checks against them", async () => {
      const { core, words, release, add, searched } = await setUp(language);
      const folder = await core.createLibraryGroup({ name: words.folder, description: "" });
      const tides = await add(words.tides, folder.id);
      const harbour = await add(words.harbour, folder.id);
      const { mindId } = await noteOf(core, [words.tides.line, words.harbour.line], folder.id);

      expect(await plan(core, mindId)).toEqual({
        kind: "no-documents",
        folderId: folder.id,
        unsearchable: "reading",
      });
      const press = await pressCheck(core, mindId);
      await reactions();
      expect(press.settled()).toBeNull();
      expect(await statusOf(core, tides.id)).toBe("queued");

      release();
      expect(await press.waited).toBe(true);
      for (const each of [tides, harbour]) {
        expect(BEING_READ.has((await statusOf(core, each.id)) ?? "")).toBe(false);
      }
      expect(await plan(core, mindId)).toMatchObject({ kind: "ready", sentences: 2 });
      expect(await plan(core, mindId)).not.toHaveProperty("reading");
      expect(await checkNow(core, mindId, press.requestId)).toMatchObject({
        kind: "checked",
        checked: 2,
      });
      expect(searched()).toEqual(new Set([words.tides.name, words.harbour.name]));
    });

    // protects=#3906 with one Document read and one still being read, the Check waits for the one being read, and for one added while it waits, then checks against all three; fails_when=it checks before the last one is read, or forgets the one added while it waits
    test("waits for the rest, and for a Document added while it waits", async () => {
      const { core, words, release, add, searched } = await setUp(language, (w) => [w.tides]);
      const harbour = await add(words.harbour);
      const { mindId } = await noteOf(core, [
        words.tides.line,
        words.harbour.line,
        words.ferry.line,
      ]);
      expect(await plan(core, mindId)).toMatchObject({ kind: "ready", sentences: 3, reading: 1 });

      const press = await pressCheck(core, mindId);
      const ferry = await add(words.ferry);
      await reactions();
      expect(press.settled()).toBeNull();
      expect(await plan(core, mindId)).toMatchObject({ kind: "ready", reading: 2 });

      // Read one at a time in the order added: a wait that forgot the ferry ends while it is read.
      release();
      expect(await press.waited).toBe(true);
      for (const each of [harbour, ferry]) {
        expect(BEING_READ.has((await statusOf(core, each.id)) ?? "")).toBe(false);
      }
      expect(await checkNow(core, mindId, press.requestId)).toMatchObject({
        kind: "checked",
        checked: 3,
      });
      expect(searched()).toEqual(new Set([words.tides.name, words.harbour.name, words.ferry.name]));
    });

    // protects=#3906 a Document that can't be read doesn't hold the Check: with another read, it checks against that one at once; with none read, the plan and the run say the Documents couldn't be read; fails_when=a failed Document keeps the wait to its two minutes, or the Check says to add Documents
    test("a Document that can't be read holds nothing, and none read says so", async () => {
      const one = await setUp(language, (w) => [w.tides]);
      const broken = await one.addBroken("Survey");
      const { mindId } = await noteOf(one.core, [one.words.tides.line]);
      expect(await plan(one.core, mindId)).toMatchObject({ kind: "ready", reading: 1 });
      const press = await pressCheck(one.core, mindId);
      one.release();
      // Ended by the failure itself: the clock that ends a wait at two minutes hasn't moved.
      expect(await press.waited).toBe(true);
      expect(await statusOf(one.core, broken.id)).toBe("failed");
      expect(await checkNow(one.core, mindId, press.requestId)).toMatchObject({ kind: "checked" });
      expect(one.searched()).toEqual(new Set([one.words.tides.name]));

      const none = await setUp(language);
      await none.addBroken("Survey");
      await none.addBroken("Soundings");
      const empty = await noteOf(none.core, [none.words.tides.line]);
      expect(await plan(none.core, empty.mindId)).toEqual({
        kind: "no-documents",
        folderId: null,
        unsearchable: "reading",
      });
      const pressed = await pressCheck(none.core, empty.mindId);
      none.release();
      expect(await pressed.waited).toBe(true);
      const unreadable = { kind: "no-documents", folderId: null, unsearchable: "unreadable" };
      expect(await plan(none.core, empty.mindId)).toEqual(unreadable);
      expect(await checkNow(none.core, empty.mindId, pressed.requestId)).toEqual(unreadable);
      expect(none.calls).toEqual([]);
    });

    // protects=#3906 the wait covers only the Documents the Note's check takes: a Note in a Folder, or with a Search scope, whose Documents are read waits for none outside them, while a Note in no Folder waits for every Document being read; fails_when=a Folder's or a scope's Note waits for a Document it isn't checked against, or a Note in no Folder skips one
    test("waits only for the Documents the Note is checked against", async () => {
      const { core, words, release, add, readBefore } = await setUp(language, (w) => [w.tides]);
      const [tides] = readBefore;
      if (!tides) throw new Error("Tides wasn't read.");
      const folder = await core.createLibraryGroup({ name: words.folder, description: "" });
      await core.assignDocumentGroup(tides.id, folder.id);
      const harbour = await add(words.harbour);

      const filed = await noteOf(core, [words.tides.line], folder.id);
      expect(await plan(core, filed.mindId)).not.toHaveProperty("reading");
      const scoped = await noteOf(core, [words.tides.line]);
      const only = (...documentIds: string[]): SearchScope => ({
        folderIds: [],
        tagIds: [],
        documentIds,
      });
      setMindScope(scoped.client.doc, only(tides.id));
      await scoped.client.settled();
      expect(await plan(core, scoped.mindId)).not.toHaveProperty("reading");
      // Nothing to wait for: the wait ends at once, with the harbour times still queued.
      expect(await (await pressCheck(core, filed.mindId)).waited).toBe(true);
      expect(await (await pressCheck(core, scoped.mindId)).waited).toBe(true);
      expect(await statusOf(core, harbour.id)).toBe("queued");

      const unfiled = await noteOf(core, [words.tides.line]);
      expect(await plan(core, unfiled.mindId)).toMatchObject({ kind: "ready", reading: 1 });
      const harbourOnly = await noteOf(core, [words.harbour.line]);
      setMindScope(harbourOnly.client.doc, only(harbour.id));
      await harbourOnly.client.settled();
      expect(await plan(core, harbourOnly.mindId)).toMatchObject({
        kind: "no-documents",
        unsearchable: "reading",
      });
      const waiting = await pressCheck(core, unfiled.mindId);
      const scopedWaiting = await pressCheck(core, harbourOnly.mindId);
      await reactions();
      expect(waiting.settled()).toBeNull();
      expect(scopedWaiting.settled()).toBeNull();
      release();
      expect(await waiting.waited).toBe(true);
      expect(await scopedWaiting.waited).toBe(true);
      expect(await plan(core, harbourOnly.mindId)).toMatchObject({ kind: "ready" });
    });

    // protects=#3906 one press is one wait: a second press while it waits is refused, as one while a Check runs is; Stop ends the wait with nothing run and the Note free for the next Check; fails_when=a second press starts a second wait or run, Stop leaves the wait or the Note kept, or anything is sent
    test("a second press is refused, and Stop ends the wait with the Note free", async () => {
      const { core, words, calls, add } = await setUp(language);
      await add(words.tides);
      const { mindId } = await noteOf(core, [words.tides.line]);
      const press = await pressCheck(core, mindId);

      expect(
        await core.holdMindCheck({ requestId: "second", mindId, clientId: "other-window" }),
      ).toBe(false);
      await expect(
        core.waitForCheckDocuments({ requestId: press.requestId, mindId }),
      ).rejects.toThrow();
      expect(await checkNow(core, mindId, "second")).toEqual({ kind: "running" });

      await core.cancelCheck(press.requestId);
      expect(await press.waited).toBe(false);
      expect(
        await core.holdMindCheck({ requestId: "after", mindId, clientId: "other-window" }),
      ).toBe(true);
      expect(calls).toEqual([]);
    });

    // protects=#3906 the window going while its Check waits ends the wait and frees the Note, and IncarnaMind closing ends it, with nothing run; fails_when=the wait outlives its window or the app, or a run starts after
    test("its window going, or IncarnaMind closing, ends the wait", async () => {
      const { core, words, calls, add } = await setUp(language);
      await add(words.tides);
      const { mindId } = await noteOf(core, [words.tides.line]);
      const input = { requestId: "from-window", mindId, clientId: "window" };
      core.windowCalled(1, "holdMindCheck", input);
      expect(await core.holdMindCheck(input)).toBe(true);
      const waited = core.waitForCheckDocuments({ requestId: input.requestId, mindId });
      core.windowGone(1);
      expect(await waited).toBe(false);
      expect(
        await core.holdMindCheck({ requestId: "next", mindId, clientId: "other-window" }),
      ).toBe(true);

      const waiting = core.waitForCheckDocuments({ requestId: "next", mindId });
      core.close();
      expect(await waiting).toBe(false);
      expect(calls).toEqual([]);
    });

    // protects=#3906 a Library with no Documents at all still says there are none, with no reason the Documents give; fails_when=an empty Library is said to be still reading, or the Check waits
    test("an empty Library still says there are no Documents", async () => {
      const { core, words, calls } = await setUp(language);
      const { mindId } = await noteOf(core, [words.tides.line]);
      const none = { kind: "no-documents", folderId: null };
      expect(await plan(core, mindId)).toEqual(none);
      expect(await (await pressCheck(core, mindId)).waited).toBe(true);
      expect(await checkNow(core, mindId, `check-${mindId}`)).toEqual(none);
      expect(calls).toEqual([]);
    });

    // protects=#3906 reading that never ends holds the Check for two minutes at most: it then checks against what was read, and with none read it says the Documents are still being read; fails_when=the wait never ends, ends before two minutes, or checks against a Document not read
    test("waits two minutes at most, then goes on with what was read", async () => {
      const some = await setUp(language, (w) => [w.tides]);
      await some.add(some.words.harbour);
      const { mindId } = await noteOf(some.core, [some.words.tides.line, some.words.harbour.line]);
      const press = await pressCheck(some.core, mindId);
      some.clock.advance(READ_WAIT_MS - 1);
      await reactions();
      expect(press.settled()).toBeNull();
      some.clock.advance(1);
      expect(await press.waited).toBe(true);
      expect(await checkNow(some.core, mindId, press.requestId)).toMatchObject({
        kind: "checked",
        sentences: 2,
      });
      expect(some.searched()).toEqual(new Set([some.words.tides.name]));

      const none = await setUp(language);
      await none.add(none.words.harbour);
      const empty = await noteOf(none.core, [none.words.harbour.line]);
      const pressed = await pressCheck(none.core, empty.mindId);
      none.clock.advance(READ_WAIT_MS);
      expect(await pressed.waited).toBe(true);
      expect(await plan(none.core, empty.mindId)).toEqual({
        kind: "no-documents",
        folderId: null,
        unsearchable: "reading",
      });
      expect(none.calls).toEqual([]);
    });
  },
);

describe.each(["en", "zh-CN"] as const)(
  "An agent asked to check a Note while its Documents are read (%s)",
  (language) => {
    beforeAll(async () => {
      await buildAgentShim();
    }, 60_000);

    // protects=#3906 the User's own AI asked to check a Note whose Folder's Documents are still being read is told they are being read and to try again, never that the Folder has none; fails_when=check_mind_yourself says the Folder has no Documents, or hands sentences to judge with nothing to check them against
    test("is told the Documents are still being read", async () => {
      const words = LANGUAGES[language];
      const { readingHeldUntil, release } = readingHold();
      const { core } = await startAgentsCore(checkingModel({}), { readingHeldUntil });
      await core.updateSettings({ user: { language } });
      const folder = await core.createLibraryGroup({ name: words.folder, description: "" });
      const sources = await createSourceFolder();
      await core.addDocuments([await writeSourceFile(sources, "Tides.md", file(words.tides))], {
        groupId: folder.id,
      });
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const written = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Coast notes", markdown: words.tides.line, folderId: folder.id },
      })) as { structuredContent?: { mindId?: string } };
      const mindId = written.structuredContent?.mindId;
      if (!mindId) throw new Error("The agent's Note wasn't written.");

      const refused = (await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId },
      })) as { isError?: boolean; content?: { text?: string }[] };
      expect(refused.isError).toBe(true);
      expect(refused.content?.[0]?.text).toBe(words.reading);
      release();
    });
  },
);
