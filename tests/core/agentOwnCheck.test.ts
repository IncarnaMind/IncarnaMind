/**
 * An outside agent checks the Note it wrote with its own model (#3342): through the shim the app
 * ships, it takes the Note's sentences with `check_mind_yourself`, and hands its results back with
 * `report_check`. IncarnaMind sends nothing to a model, confirms each Citation in its Document and
 * marks the Note, where the User sees the marks.
 */

import { writeFile } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, type ClaimCheckAttributes, MIND_SETTINGS_FIELD } from "../../src/core";
import { fitsSheetResultBound } from "../../src/core/agents/sheetParts";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import {
  createWorkbookSnapshotPool,
  WORKBOOK_SNAPSHOTS_KEPT,
} from "../../src/core/answers/checks/judgedOutside";
import * as checkSentences from "../../src/core/answers/checks/sentences";
import {
  everySentence,
  markedSentences,
  markSentence,
} from "../../src/core/answers/checks/sentences";
import { standsOn } from "../../src/core/answers/checks/standing";
import { fingerprintOf } from "../../src/core/answers/checks/standingDigest";
import { readRecord } from "../../src/core/checkRecord/read";
import { placeChange } from "../../src/renderer/src/editor/changePlacement";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { readNoteState } from "../../src/renderer/src/noteState";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { changeView } from "../../src/shared/checkChange";
import { citationState } from "../../src/shared/citations";
import { checkedWith, claimCheckShown } from "../../src/shared/claimChecks";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { translate } from "../../src/shared/i18n";
import { versionsWithLibrary } from "../../src/shared/libraryFacts";
import { mindCheckOf, sentenceKey, writeMindCheck } from "../../src/shared/mindCheck";
import { checkRows } from "../../src/shared/noteHealth";
import { INLINE_NODE } from "../../src/shared/sentences";
import { verificationOf, writeVerification } from "../../src/shared/verification";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind } from "../helpers/mindClient";
import { editMind, readMind, writeMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";
import { xlsxPackage } from "../helpers/office";

const COUNTED = translate("en", "agents.check.counted");
/** The done line of a check that gave its sentences under more than one task. */
const COUNTED_PAGES = `${COUNTED}\n${translate("en", "agents.check.countedStands")}`;
const TIDES = [
  "# Tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon.",
  "",
  "The range of a spring tide is the largest of the month.",
].join("\n");

const SPRING = "Spring tides come twice in every month.";
const NEAP = "Neap tides have the largest range of the month.";
const PENGUINS = "Penguins nest on the cliffs above the harbour.";
const SOURCES = "These notes were drawn from the files in the Coast folder.";
const SPRING_RANGE = "Spring tides have the largest range of the month.";
const NOTE = [SPRING, NEAP, PENGUINS, SOURCES].join("\n\n");

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface Task {
  mindId: string;
  title: string;
  task: string;
  how: string;
  sentences: {
    n: number;
    text: string;
    grouped?: string;
    cell?: string;
    row?: string;
    column?: string;
  }[];
  more?: string;
}

interface Reported {
  marked: number;
  unconfirmed: number[];
  unreported: number[];
  next: string | null;
}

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

/** A core with agents on, Tides in "Coast" and an agent that may write there. */
async function paired() {
  const calls: ModelCall[] = [];
  const started = await startAgentsCore(checkingModel({}, calls));
  const { core } = started;
  const sources = await createSourceFolder();
  const [tides] = await addAndProcess(core, [await writeSourceFile(sources, "Tides.md", TIDES)]);
  if (!tides) throw new Error("Tides wasn't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(tides.id, coast.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [coast.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const { mindId } = structured<{ mindId: string }>(
    await agent.callTool({
      name: "create_mind",
      arguments: { title: "Tide notes", markdown: NOTE },
    }),
  );
  const first = structured<Task>(
    await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
  );
  const title = first.sentences.find((sentence) => sentence.text === "Tide notes");
  if (!title) throw new Error("Missing Note heading");
  await agent.callTool({
    name: "report_check",
    arguments: { mindId, task: first.task, results: [{ n: title.n, verdict: "nothing to check" }] },
  });
  return { ...started, core, coast, agent, mindId, calls, tides };
}

const task = async (agent: Agent, mindId: string): Promise<Task> => {
  const drawn = structured<Task>(
    await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
  );
  const labels: Record<string, string[]> = {
    "Spring tides": ["Spring tides"],
    "Credit memo": ["Credit memo", "Findings"],
    Pasted: ["Pasted"],
    Terminals: ["Terminals"],
    "Long sentences": ["Long sentences"],
    "Library summary": ["Library summary"],
  };
  const plain = drawn.sentences.filter((sentence) => labels[drawn.title]?.includes(sentence.text));
  if (plain.length === 0) return drawn;
  await agent.callTool({
    name: "report_check",
    arguments: {
      mindId,
      task: drawn.task,
      results: plain.map(({ n }) => ({ n, verdict: "nothing to check" })),
    },
  });
  return task(agent, mindId);
};

const report = (agent: Agent, mindId: string, given: string, results: unknown[]) =>
  agent.callTool({ name: "report_check", arguments: { mindId, task: given, results } });

/** A Citation of `quote`, which Tides holds word for word. */
async function cited(agent: Agent, quote: string): Promise<string> {
  const { passages: results } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "spring tides range" } }),
  );
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: {
        citations: results.map(({ passageId }) => ({ passageId, quote })),
      },
    }),
  );
  const found = citations.find((each) => each.cite !== null)?.cite;
  if (!found) throw new Error(`No Passage holds “${quote}”.`);
  return found;
}

/** Reads Tides whole: a sentence of "every month" is judged on all of its source (#5036). */
const readWhole = (agent: Agent, { id }: { id: string }) =>
  agent.callTool({ name: "read_passages", arguments: { documentId: id } });

async function marks(
  core: Awaited<ReturnType<typeof paired>>["core"],
  mindId: string,
  folderId: string,
) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const versions = new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash]));
  return claimSpans(readMind(client), null).map((span) => ({
    text: span.sentence.text,
    state: claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId,
      scope: null,
    }).state,
    by: checkedWith(span.check)?.models.map((model) => model.modelId ?? model.agent ?? null) ?? [],
    quote: span.check.parts?.[0]?.evidence[0]?.quote ?? null,
  }));
}

describe("an outside agent checks its Note with its own model (#3342)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a User whose agent wrote a Note sees which of its sentences their Documents back, without setting up a model in IncarnaMind; fails_when=the Tools don't mark the Note, or a verdict stands on a quote IncarnaMind didn't find
  it("marks the Note with the agent's results, each on a Citation IncarnaMind found, and sends nothing to a model", async () => {
    const { core, agent, mindId, coast, calls } = await paired();

    const given = await task(agent, mindId);
    expect(given.title).toBe("Tide notes");
    expect(given.sentences).toEqual([
      { n: 1, text: SPRING },
      { n: 2, text: NEAP },
      { n: 3, text: PENGUINS },
      { n: 4, text: SOURCES },
    ]);
    expect(given.how).toContain("report_check");
    expect(given.how).toContain(coast.id);

    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    const reported = structured<Reported>(
      await report(agent, mindId, given.task, [
        { n: 1, verdict: "supported", cites: [twice], explanation: "Tides says twice a month." },
        {
          n: 2,
          verdict: "contradicted",
          cites: [largest],
          explanation: "Tides says the spring tide's range is the largest.",
        },
        { n: 3, verdict: "not found", cites: [], explanation: "Tides says nothing of penguins." },
        { n: 4, verdict: "nothing to check" },
      ]),
    );
    expect(reported).toMatchObject({
      marked: 3,
      unconfirmed: [],
      unreported: [],
      next: COUNTED_PAGES,
    });

    expect(await marks(core, mindId, coast.id)).toEqual([
      {
        text: SPRING,
        state: "supported",
        by: ["Claude Code"],
        quote: "Spring tides happen twice a month",
      },
      {
        text: NEAP,
        state: "contradicted",
        by: ["Claude Code"],
        quote: "The range of a spring tide is the largest of the month.",
      },
      { text: PENGUINS, state: "unsupported", by: ["Claude Code"], quote: null },
    ]);
    expect(calls).toEqual([]);
    // Every sentence has its result: there is nothing left to judge.
    expect((await task(agent, mindId)).sentences).toEqual([]);
  });

  // protects=asked to check a Note it checked before, the agent's new verdict lands in the Note's marks rather than staying in its reply (#3541); fails_when=check_mind_yourself gives nothing to judge again, or a result handed back for a sentence that held one leaves the earlier mark
  it("gives every sentence again when asked, and the new results replace the Note's marks", async () => {
    const { core, agent, mindId, coast } = await paired();
    const given = await task(agent, mindId);
    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    structured<Reported>(
      await report(agent, mindId, given.task, [
        { n: 1, verdict: "supported", cites: [twice] },
        { n: 2, verdict: "supported", cites: [largest] },
        { n: 3, verdict: "not found" },
        { n: 4, verdict: "nothing to check" },
      ]),
    );
    const done = await task(agent, mindId);
    expect(done.sentences).toEqual([]);
    expect(done.how).toContain("again: true");

    const again = structured<Task>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId, again: true } }),
    );
    expect(again.sentences.map((each) => each.text)).toEqual([SPRING, NEAP, PENGUINS]);
    expect(again.how).toContain("report_check");
    const neap = again.sentences.find((each) => each.text === NEAP)?.n;
    const penguins = again.sentences.find((each) => each.text === PENGUINS)?.n;
    const rechecked = structured<Reported & { how?: string; sentences?: Task["sentences"] }>(
      await report(agent, mindId, again.task, [
        { n: neap, verdict: "contradicted", cites: [largest] },
        { n: penguins, verdict: "supported", cites: ["[cite:made-up]"] },
      ]),
    );
    expect(rechecked).toMatchObject({ marked: 1, unconfirmed: [] });
    expect(rechecked.unreported).toContain(penguins);
    // The page its result hands on gives that sentence first, and says why by its number there.
    const handedPenguins = rechecked.sentences?.find((each) => each.text === PENGUINS)?.n;
    expect(rechecked.how).toContain(
      translate("en", "agents.check.unknownCites.one", { sentences: String(handedPenguins) }),
    );
    expect((await marks(core, mindId, coast.id)).map((each) => [each.text, each.state])).toEqual([
      [SPRING, "supported"],
      [NEAP, "contradicted"],
      [PENGUINS, "unsupported"],
    ]);
  });

  // protects=a ✓ in the User's Note always rests on words that are in their Document, and the report's result gives those sentences out again first, saying why; fails_when=an agent's supported with no Citation, or with one it made up, is marked Supported, or the report's result doesn't give it out again first with #4040's line for the unknown cite
  it("marks Not checked a supported result with no cite, leaves unknown cites unmarked, and gives both out again first", async () => {
    const { core, agent, mindId, coast } = await paired();
    const given = await task(agent, mindId);

    const reported = structured<Reported & { sentences?: { text: string }[]; how?: string }>(
      await report(agent, mindId, given.task, [
        { n: 1, verdict: "supported", cites: [], explanation: "It is well known." },
        { n: 2, verdict: "contradicted", cites: ["[cite:made-up]"], explanation: "Not so." },
      ]),
    );
    expect(reported).toMatchObject({ marked: 1, unconfirmed: [1], unreported: [2, 3, 4] });
    expect(reported.sentences?.map((each) => each.text)).toEqual([SPRING, NEAP, PENGUINS, SOURCES]);
    expect(reported.how).toContain(
      translate("en", "agents.check.redoUnconfirmed.other", { sentences: "1, 2" }),
    );
    expect(reported.how).toContain(
      translate("en", "agents.check.unknownCites.one", { sentences: "2" }),
    );
    expect(reported.next).not.toContain("wasn’t marked");
    expect((await marks(core, mindId, coast.id)).map((each) => [each.text, each.state])).toEqual([
      [SPRING, "not-checked"],
    ]);

    const again = await task(agent, mindId);
    expect(again.sentences.map((each) => each.text)).toEqual([SPRING, NEAP, PENGUINS, SOURCES]);
    expect(again.task).toBe(given.task);
  });

  // protects=the sentences a check's end lists for a look carry the verdict the User's page and check_mind_yourself show (#4013); fails_when=an overstated or partly supported sentence is listed as unsupported when the check ends
  it("lists an overstated or partly supported sentence by that verdict when the check ends, as check_mind_yourself does", async () => {
    const { agent, mindId, tides } = await paired();
    await readWhole(agent, tides);
    const given = await task(agent, mindId);
    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    const ended = structured<Reported & { toLook?: { n: number; result: string }[] }>(
      await report(agent, mindId, given.task, [
        { n: 1, verdict: "overstated", cites: [twice], explanation: "Twice a month in all." },
        {
          n: 2,
          verdict: "partly supported",
          cites: [largest],
          explanation: "Spring tides have it.",
        },
        { n: 3, verdict: "not found" },
        { n: 4, verdict: "nothing to check" },
      ]),
    );
    const claims =
      structured<{ checked?: { claims: { sentence: string; result: string }[] } }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      ).checked?.claims ?? [];
    expect(claims.map(({ sentence, result }) => [sentence, result])).toEqual(
      expect.arrayContaining([
        [SPRING, "overstated"],
        [NEAP, "partly-supported"],
        [PENGUINS, "not-found"],
      ]),
    );
    expect(ended.toLook?.map(({ n, result }) => [n, result])).toEqual([
      [1, "overstated"],
      [2, "partly-supported"],
      [3, "not-found"],
    ]);
  });

  // protects=a figure in a table is judged as what its row and column say it is; fails_when=a cell reaches the agent as a bare number
  it("gives a table's cell with its row and column headings, and marks the cell", async () => {
    const { core, agent, coast } = await paired();
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Tide table",
          markdown: ["| Tide | Times a month |", "| --- | --- |", "| Spring | 2 |"].join("\n"),
        },
      }),
    );

    const given = await task(agent, mindId);
    const cell = given.sentences.find((each) => each.text === "2");
    expect(cell).toMatchObject({ row: "Spring", column: "Times a month" });

    const twice = await cited(agent, "Spring tides happen twice a month");
    const reported = structured<Reported>(
      await report(agent, mindId, given.task, [
        { n: cell?.n, verdict: "supported", cites: [twice], explanation: "Twice a month." },
      ]),
    );
    expect(reported).toMatchObject({ marked: 1, unconfirmed: [] });
    expect((await marks(core, mindId, coast.id)).map((each) => [each.text, each.state])).toEqual([
      ["2", "supported"],
    ]);
  });

  // protects=a Note the agent changes after its check is checked again before the User reads it, and nothing checked is judged twice; fails_when=the change doesn't say what is left to check, or the task gives back sentences that hold a result
  it("after the agent changes the Note it checked, says what is left and gives only that", async () => {
    const { core, agent, mindId, coast } = await paired();
    // Checking as it lands on: off, what is left waits for the User (agentCheckWaits, #3576).
    await core.updateSettings({ user: { checkAssistantWrites: true } });
    const given = await task(agent, mindId);
    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    structured<Reported>(
      await report(agent, mindId, given.task, [
        { n: 1, verdict: "supported", cites: [twice] },
        { n: 2, verdict: "contradicted", cites: [largest] },
        { n: 3, verdict: "not found" },
        { n: 4, verdict: "nothing to check" },
      ]),
    );

    const { version } = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
    );
    const changed = structured<{ status: string; next: string | null }>(
      await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version, changes: [{ paragraph: "¶2", text: SPRING_RANGE }] },
      }),
    );
    expect(changed).toMatchObject({
      status: "applied",
      next: "1 sentence of the note holds no check result now: check it before you finish, with check_mind_yourself, which gives only that one.",
    });

    const again = await task(agent, mindId);
    expect(again.sentences).toEqual([{ n: 1, text: SPRING_RANGE }]);
    structured<Reported>(
      await report(agent, mindId, again.task, [{ n: 1, verdict: "supported", cites: [largest] }]),
    );
    expect((await marks(core, mindId, coast.id)).map((each) => [each.text, each.state])).toEqual([
      [SPRING, "supported"],
      [SPRING_RANGE, "supported"],
      [PENGUINS, "unsupported"],
    ]);
    expect((await task(agent, mindId)).sentences).toEqual([]);
  });

  // protects=a result stands for the agent's own check only while its Documents are at the versions it read: once one changed, the sentences resting on it are given out again (#3412 review); fails_when=check_mind_yourself counts a result whose Document changed since as settled and never gives the sentence again
  it("gives a sentence out again once the Document its result rests on changed", async () => {
    const { core, agent, mindId, tides } = await paired();
    const given = await task(agent, mindId);
    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    structured<Reported>(
      await report(agent, mindId, given.task, [
        { n: 1, verdict: "supported", cites: [twice] },
        { n: 2, verdict: "contradicted", cites: [largest] },
        { n: 3, verdict: "not found" },
        { n: 4, verdict: "nothing to check" },
      ]),
    );
    expect((await task(agent, mindId)).sentences).toEqual([]);

    await writeFile(tides.path, `${TIDES}\n\nNeap tides come in between.\n`);
    await core.reconcileDocuments();
    await waitForProcessing(core, [tides.id]);
    // The two that rest on Tides; the agent's "not found" rests on no Document.
    expect((await task(agent, mindId)).sentences.map((each) => each.text)).toEqual([SPRING, NEAP]);
  });

  // protects=an agent that hands back its results in parts, or again, has each part marked on the sentences it was given (#3432); fails_when=its own first report counts as the Note changing, and the rest is refused
  it("takes a report on the same sentences after the first one landed, by the numbers it gave", async () => {
    const { core, agent, mindId, coast } = await paired();
    const given = await task(agent, mindId);
    const twice = await cited(agent, "Spring tides happen twice a month");
    structured<Reported>(
      await report(agent, mindId, given.task, [{ n: 1, verdict: "supported", cites: [twice] }]),
    );

    const rest = structured<Reported>(
      await report(agent, mindId, given.task, [
        { n: 3, verdict: "not found", explanation: "Tides says nothing of penguins." },
      ]),
    );
    expect(rest).toMatchObject({ marked: 1, unconfirmed: [], unreported: [2, 4] });
    expect((await marks(core, mindId, coast.id)).map((each) => [each.text, each.state])).toEqual([
      [SPRING, "supported"],
      [PENGUINS, "unsupported"],
    ]);
  });

  // protects=a result is never laid on words the agent didn't judge; fails_when=results for an earlier state of the Note mark it as it is now
  it("refuses results for a Note whose words changed since its sentences were given", async () => {
    const { agent, mindId } = await paired();
    const given = await task(agent, mindId);
    const { version } = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
    );
    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version, changes: [{ paragraph: "¶2", text: SPRING_RANGE }] },
      }),
    );

    expect(refusal(await report(agent, mindId, given.task, [{ n: 2, verdict: "not found" }]))).toBe(
      "The note changed after check_mind_yourself gave its sentences. Call check_mind_yourself again, then report.",
    );
  });

  // protects=a result lands only on the claim the agent judged, a figure IncarnaMind worked out as it was shown included (#3432); fails_when=a report from before the figure's value changed marks the sentence as it reads now
  it("refuses results for a sentence whose figure changed since it was given", async () => {
    const { core, agent, mindId } = await paired();
    const client = await connectToMind(core, mindId);
    await client.settled();
    const growth = (value: number, shown: string) => ({
      type: "paragraph",
      attrs: { id: "line-growth" },
      content: [
        { type: "text", text: "Spring tides rose " },
        calculatedFigureNode(
          {
            label: "Growth",
            formula: "",
            inputs: [],
            value,
            unit: { kind: "percent" },
            approximate: false,
            shown,
            show: { language: "en", as: "percent", decimals: 1, scale: null },
            literals: [],
            engine: FORMULA_VERSION,
            written: null,
            analysis: { analysis: 1, result: "growth" },
          },
          "figure-growth",
          "analysis-run",
        ),
        { type: "text", text: " over the year." },
      ],
    });
    writeMind(client, [growth(0.25, "25.0%")]);
    await client.settled();
    const given = await task(agent, mindId);
    expect(given.sentences).toEqual([{ n: 1, text: "Spring tides rose 25.0% over the year." }]);

    editMind(client, () => [growth(0.3, "30.0%")]);
    await client.settled();
    expect(refusal(await report(agent, mindId, given.task, [{ n: 1, verdict: "not found" }]))).toBe(
      "The note changed after check_mind_yourself gave its sentences. Call check_mind_yourself again, then report.",
    );
    expect((await task(agent, mindId)).sentences).toEqual([
      { n: 1, text: "Spring tides rose 30.0% over the year." },
    ]);
  });

  // protects=an agent that reads its Note in a later chat learns that its sentences aren't checked, where it decides how to answer whether the Note is right (#3432); fails_when=read_mind says nothing of it, says it of a Note the User wrote, or still says it once every sentence holds a result
  it("read_mind says how many sentences of a Note the agent wrote hold no check result yet", async () => {
    const { core, agent, mindId, coast } = await paired();
    const read = async (id: string, named?: boolean) =>
      structured<{ next: string | null }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId: id, named } }),
      ).next;
    const unchecked =
      "4 sentences of this note hold no check result yet: to tell the User whether they are right, check them with check_mind_yourself, which gives them.";
    expect(await read(mindId)).toBe(unchecked);
    expect(await read(mindId, true)).toBe(unchecked);

    const given = await task(agent, mindId);
    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    structured<Reported>(
      await report(agent, mindId, given.task, [
        { n: 1, verdict: "supported", cites: [twice] },
        { n: 2, verdict: "contradicted", cites: [largest] },
        { n: 4, verdict: "nothing to check" },
      ]),
    );
    expect(await read(mindId)).toBe(
      "1 sentence of this note holds no check result yet: to tell the User whether it is right, check it with check_mind_yourself, which gives it.",
    );
    structured<Reported>(await report(agent, mindId, given.task, [{ n: 3, verdict: "not found" }]));
    expect(await read(mindId)).toBeNull();

    const theirs = await core.createMind({ title: "My own", folderId: coast.id });
    expect(await read(theirs.id)).toBeNull();
  });

  // protects=an agent marks only the Notes it wrote; fails_when=it can lay results on a Note of the User's
  it("refuses a Note the agent didn't write", async () => {
    const { core, agent, coast } = await paired();
    const own = await core.createMind({ title: "My own", folderId: coast.id });

    for (const call of [
      agent.callTool({ name: "check_mind_yourself", arguments: { mindId: own.id } }),
      agent.callTool({ name: "check_mind_yourself", arguments: { mindId: own.id, again: true } }),
      report(agent, own.id, "any", []),
    ]) {
      expect(refusal(await call)).toBe(
        "Only a note this agent wrote with create_mind can be checked. It didn’t write this one.",
      );
    }
  });

  // protects=a mark's card shows every quote the agent's verdict rests on, in the order it gave them, never only the first, whichever place each is from, and an overstated one on a single quote keeps it for its card (#3587); fails_when=a verdict on two quotes keeps only the first, an overstated one loses its quote, a sentence takes more than one mark, or a Supported or Contradicted result on one quote is stored differently from before (which would read as changed)
  it("keeps every quote a verdict rests on, in the order given, on the sentence's one mark", async () => {
    const { core, agent, mindId, coast, tides } = await paired();
    const given = await task(agent, mindId);
    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    const quoted = async () => {
      const client = await connectToMind(core, mindId);
      await client.settled();
      return claimSpans(readMind(client), null).map(({ sentence, check }) => ({
        text: sentence.text,
        quotes: check.parts?.flatMap((part) => [
          ...(part.unsupported?.word === "own-view" && part.unsupported.quoted
            ? [part.unsupported.quoted.quote]
            : []),
          ...part.evidence.map((citation) => citation.quote),
        ]),
        everyQuote: check.parts?.map((part) => part.restsOnEveryQuote === true),
      }));
    };
    /** The rows the Note's page counts, and what the agent is told of them once nothing is left. */
    const counted = async () => {
      const client = await connectToMind(core, mindId);
      await client.settled();
      const { health } = readNoteState({
        doc: client.doc,
        cellFigures: [],
        footing: [],
        documents: await core.listDocuments(),
        keptCitationTexts: [],
        folderId: coast.id,
      });
      const done = structured<
        Task & { checked: { supported?: number; canBeCited?: number; needLook?: number } }
      >(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      return {
        page: Object.fromEntries(checkRows(health).map(({ row, places }) => [row, places.length])),
        left: done.sentences,
        told: {
          supported: done.checked.supported,
          canBeCited: done.checked.canBeCited,
          needLook: done.checked.needLook,
        },
      };
    };

    structured<Reported>(
      await report(agent, mindId, given.task, [
        { n: 1, verdict: "supported", cites: [twice] },
        { n: 2, verdict: "contradicted", cites: [largest, twice], explanation: "Not neap." },
        { n: 3, verdict: "overstated", cites: [twice], explanation: "No penguins." },
        { n: 4, verdict: "own view", cites: [largest, twice] },
      ]),
    );
    const SPRING_QUOTE = "Spring tides happen twice a month";
    const RANGE_QUOTE = "The range of a spring tide is the largest of the month.";
    expect(await quoted()).toEqual([
      // One quote is kept as it always was: no result stored before this reads as changed.
      { text: SPRING, quotes: [SPRING_QUOTE], everyQuote: [false] },
      { text: NEAP, quotes: [RANGE_QUOTE, SPRING_QUOTE], everyQuote: [true] },
      { text: PENGUINS, quotes: [SPRING_QUOTE], everyQuote: [true] },
      { text: SOURCES, quotes: [RANGE_QUOTE, SPRING_QUOTE], everyQuote: [true] },
    ]);
    const onOneQuote = await counted();
    expect(onOneQuote).toMatchObject({
      page: { look: 2, notYetCited: 1, ownViews: 1 },
      left: [],
      // A Supported sentence that cites nothing yet is "can be cited", for the agent too.
      told: { needLook: 2, canBeCited: 1 },
    });
    expect(onOneQuote.told.supported).toBeUndefined();

    const again = structured<Task>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId, again: true } }),
    );
    const numbered = (text: string) => again.sentences.find((each) => each.text === text)?.n;
    structured<Reported>(
      await report(agent, mindId, again.task, [
        { n: numbered(SPRING), verdict: "supported", cites: [twice, largest] },
        {
          n: numbered(NEAP),
          verdict: "contradicted",
          cites: [largest, twice],
          explanation: "Not neap.",
        },
        { n: numbered(PENGUINS), verdict: "partly supported", cites: [largest, twice] },
        { n: numbered(SOURCES), verdict: "own view", cites: [largest, twice] },
      ]),
    );
    expect(
      (await quoted()).filter((each) => each.text === SPRING || each.text === PENGUINS),
    ).toEqual([
      { text: SPRING, quotes: [SPRING_QUOTE, RANGE_QUOTE], everyQuote: [true] },
      { text: PENGUINS, quotes: [RANGE_QUOTE, SPRING_QUOTE], everyQuote: [true] },
    ]);
    // A verdict on several quotes reads as itself wherever it is read: its mark, the Note's page,
    // what the agent is told, and Check again, which gives it no more.
    expect((await marks(core, mindId, coast.id)).map((each) => [each.text, each.state])).toEqual([
      [SPRING, "supported"],
      [NEAP, "contradicted"],
      [PENGUINS, "unsupported"],
      [SOURCES, "own-view"],
    ]);
    expect(await counted()).toEqual(onOneQuote);

    // What they rest on is each quote's Document: changed, every one that quotes it is given again.
    await writeFile(tides.path, `${TIDES}\n\nNeap tides come in between.\n`);
    await core.reconcileDocuments();
    await waitForProcessing(core, [tides.id]);
    expect((await task(agent, mindId)).sentences.map((each) => each.text)).toEqual([
      SPRING,
      NEAP,
      PENGUINS,
      SOURCES,
    ]);
  });
});

describe("a cell an agent corrects in a Note it wrote (#3466)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  const HARVEST = "# Harvest\n\nPears came to 610 tonnes in 2026.";

  // protects=once the agent corrects a cell its check found contradicted and checks it again, the cell shows that result alone; fails_when=a mark of the earlier check stays beside the new one, shown as Needs re-check, because the agent's rewrite carried it onto the space before the cell's Citation
  it("shows the new result alone once the agent corrects the cell and checks it again", async () => {
    const started = await startAgentsCore(checkingModel({}));
    const { core } = started;
    const sources = await createSourceFolder();
    const [harvest] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harvest.md", HARVEST),
    ]);
    const orchard = await core.createLibraryGroup({ name: "Orchard", description: "Fruit." });
    await core.assignDocumentGroup(harvest?.id ?? "", orchard.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [orchard.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const call = async <T>(name: string, args: Record<string, unknown>) =>
      structured<T>(await agent.callTool({ name, arguments: args }));
    const { passages } = await call<{ passages: { passageId: string }[] }>("search", {
      query: "pears tonnes 2026",
    });
    const { citations } = await call<{ citations: { cite: string }[] }>("cite", {
      citations: [{ passageId: passages[0]?.passageId, quote: "Pears came to 610 tonnes in 2026" }],
    });
    const pears = citations[0]?.cite ?? "";
    const { mindId } = await call<{ mindId: string }>("create_mind", {
      title: "Harvest report",
      markdown: ["| Fruit | Tonnes |", "|---|---|", `| Pears | 610 ${pears} |`].join("\n"),
    });
    const check = async (verdict: string) => {
      const given = await call<Task>("check_mind_yourself", { mindId });
      const results = given.sentences.map(({ n, text }) =>
        /^\d/.test(text) ? { n, verdict, cites: [pears] } : { n, verdict: "nothing to check" },
      );
      return call<Reported>("report_check", { mindId, task: given.task, results });
    };
    await check("supported");

    // The User types 710 over 610: the agent's check finds it contradicted.
    const client = await connectToMind(core, mindId);
    await client.settled();
    const typed = (node: JSONContent): JSONContent => ({
      ...node,
      ...(node.text === "610" && { text: "710" }),
      ...(node.content && { content: node.content.map(typed) }),
    });
    editMind(client, (blocks) => blocks.map(typed));
    await client.settled();
    expect(await check("contradicted")).toMatchObject({ marked: 1 });

    // The agent puts 610 back and checks the cell again.
    const named = await call<{ markdown: string; version: string }>("read_mind", {
      mindId,
      named: true,
    });
    const cell = /(¶\d+) 710 /.exec(named.markdown)?.[1];
    await call("propose_changes", {
      mindId,
      version: named.version,
      changes: [{ paragraph: cell, text: `610 ${pears}` }],
    });
    expect(await check("supported")).toMatchObject({ marked: 1, unreported: [] });
    await client.settled();
    expect(
      claimSpans(readMind(client), null).map((span) => [
        span.sentence.text.trim(),
        claimCheckShown(span.check, {
          footing: "not-yet-known",
          text: span.sentence.text,
          versions: null,
          folderId: null,
          scope: null,
        }).state,
      ]),
    ).toEqual([["610", "supported"]]);
  });

  // protects=a Note the agent rewrote a paragraph of after its check counts as not checked yet only what its check is given again, so asked later whether the Note is right the agent has no unchecked sentence it can't report on (#3541); fails_when=a space the rewrite kept carries an earlier result past the next sentence, and the Note counts that result as changed while check_mind_yourself says nothing is left
  it("after the agent rewrites a paragraph it checked, counts as not checked just what it gives again", async () => {
    const { core, agent, coast } = await paired();
    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    const lead = "**Spring tides matter most.**";
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Spring tides",
          markdown: `${lead} Spring tides come twice a month ${twice}, so we plan around them. Their range is the largest of the month ${largest}, the biggest of all (twice that of neaps) ${largest}. They come at new moon and full moon ${twice}. Fishing boats wait for them ${twice}, so the harbour is busy.`,
          folderId: coast.id,
        },
      }),
    );
    const first = await task(agent, mindId);
    structured<Reported>(
      await report(
        agent,
        mindId,
        first.task,
        first.sentences.map(({ n }) =>
          n === 1 ? { n, verdict: "own view" } : { n, verdict: "supported", cites: [twice] },
        ),
      ),
    );

    const { version } = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
    );
    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version,
          changes: [
            {
              paragraph: "¶1",
              text: `${lead} Spring tides come twice a month ${twice}, so we plan around them. Their range of the month is the largest of all ${largest}, and they come at new and full moon ${twice}.`,
            },
          ],
        },
      }),
    );
    const again = await task(agent, mindId);
    structured<Reported>(
      await report(
        agent,
        mindId,
        again.task,
        again.sentences.map(({ n }) => ({ n, verdict: "supported", cites: [largest, twice] })),
      ),
    );

    const done = structured<Task & { checked?: { notChecked: number } }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
    expect(done.sentences).toEqual([]);
    expect(done.checked).toBeDefined();
    expect(done.checked?.notChecked).toBeUndefined();
    // The Note's page reads its marks the same way: none of them reads as changed.
    const shown = await marks(core, mindId, coast.id);
    expect(shown.find((each) => each.state === "own-view")?.text).toBe("Spring tides matter most.");
    expect(shown.map((each) => each.state)).not.toContain("needs-recheck");
  });

  // protects=after an agent rewrites a list item with a new cite token on an unchanged first sentence and replaces the marked second sentence, check_mind_yourself and the Note's marks agree so one round of re-check leaves nothing "not checked" (#3542); fails_when=a trailing space or stale mark left by the rewrite shows needs-recheck in the Note while check_mind_yourself omits that sentence
  it("after rewriting a list item with a new cite token on an unchanged sentence, Note marks and check_mind_yourself agree (#3542)", async () => {
    const { core, agent, coast } = await paired();
    const twice1 = await cited(agent, "Spring tides happen twice a month");
    const largest1 = await cited(agent, "The range of a spring tide is the largest of the month.");
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Credit memo",
          markdown: [
            "## Findings",
            "",
            `- **Tides:** Spring tides happen twice a month. ${twice1} Their range is tiny, barely noticeable, and has zero effect on the inner harbour channel during winter storms. ${largest1}`,
            `- **Channel work:** Spring tides come at new moon and full moon. ${twice1}`,
          ].join("\n"),
          folderId: coast.id,
        },
      }),
    );

    const first = await task(agent, mindId);
    expect(first.sentences).toHaveLength(3);
    structured<Reported>(
      await report(agent, mindId, first.task, [
        { n: 1, verdict: "supported", cites: [twice1] },
        { n: 2, verdict: "partly supported", cites: [largest1] },
        { n: 3, verdict: "supported", cites: [twice1] },
      ]),
    );

    // Mint fresh tokens (as Claude Code does after searching again) and rewrite the whole list item
    // (>40% changed): first sentence identical words + new cite token, second sentence replaced.
    const twice2 = await cited(
      agent,
      "Spring tides happen twice a month, at new moon and full moon.",
    );
    const largest2 = await cited(agent, "The range of a spring tide is the largest of the month.");
    const named = structured<{ markdown: string; version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
    );
    const listPara = named.markdown
      .split("\n")
      .find((line) => line.includes("Tides:"))
      ?.match(/^(¶\d+)/)?.[1];
    expect(listPara).toBeTruthy();

    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: named.version,
          changes: [
            {
              paragraph: listPara,
              text: `- **Tides:** Spring tides happen twice a month. ${twice2} The range of a spring tide is the largest of the month. ${largest2}`,
            },
          ],
        },
      }),
    );

    const again = await task(agent, mindId);
    expect(again.sentences.length).toBeGreaterThanOrEqual(1);
    const reported = structured<Reported>(
      await report(
        agent,
        mindId,
        again.task,
        again.sentences.map(({ n, text }) => ({
          n,
          verdict: "supported",
          cites: text.includes("twice") ? [twice2] : [largest2],
        })),
      ),
    );
    expect(reported.unconfirmed).toEqual([]);
    expect(reported.unreported).toEqual([]);

    const done = structured<Task & { checked?: { notChecked: number; needLook: number } }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
    const client = await connectToMind(core, mindId);
    await client.settled();
    const doc = readMind(client);
    const versions = new Map(
      (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
    );
    const judgedNow = new Map(Object.entries((await core.judgedWithNow(mindId)).lines));
    const uiClaims = claimsOf(doc, {
      footing: "not-yet-known",
      versions,
      folderId: coast.id,
      scope: null,
      judgedNow,
    }).claims;
    expect(done.sentences).toEqual([]);
    expect(done.checked).toBeDefined();
    expect(done.checked?.notChecked).toBeUndefined();
    expect(uiClaims.map((c) => c.shown.state)).toEqual(["supported", "supported", "supported"]);

    // Also verify when the replacement second sentence is "nothing to check": stale marks must not
    // linger on the second sentence or turn the unchanged first sentence into needs-recheck.
    const named2 = structured<{ markdown: string; version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
    );
    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: named2.version,
          changes: [
            {
              paragraph: listPara,
              text: `- **Tides:** Spring tides happen twice a month. ${twice2} See the notes below for details.`,
            },
          ],
        },
      }),
    );
    const again2 = await task(agent, mindId);
    structured<Reported>(
      await report(
        agent,
        mindId,
        again2.task,
        again2.sentences.map(({ n, text }) =>
          text.includes("See the notes")
            ? { n, verdict: "nothing to check" }
            : { n, verdict: "supported", cites: [twice2] },
        ),
      ),
    );
    const done2 = structured<Task & { checked?: { notChecked: number } }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
    await client.settled();
    const uiClaims2 = claimsOf(readMind(client), {
      footing: "not-yet-known",
      versions,
      folderId: coast.id,
      scope: null,
      judgedNow: new Map(Object.entries((await core.judgedWithNow(mindId)).lines)),
    }).claims;
    expect(done2.sentences).toEqual([]);
    expect(done2.checked).toBeDefined();
    expect(done2.checked?.notChecked).toBeUndefined();
    expect(uiClaims2.map((c) => c.shown.state)).not.toContain("needs-recheck");
  });

  // protects=the card of a sentence the agent found needs a look shows the change it gave and which of its quotes say otherwise (#3715); fails_when=a change is kept on a sentence that doesn't need one, or on words that aren't in the sentence once, or the roles are lost on the way to the Note
  it("keeps the change and the quotes that say otherwise the agent gives with a verdict that needs a look", async () => {
    const { core, agent, mindId } = await paired();
    const given = await task(agent, mindId);
    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    const reported = structured<Reported>(
      await report(agent, mindId, given.task, [
        {
          n: 1,
          verdict: "supported",
          cites: [twice],
          change: { replace: "twice", with: "two times" },
        },
        {
          n: 2,
          verdict: "contradicted",
          cites: [],
          otherwise: [largest],
          change: { replace: "Neap tides", with: "Spring tides" },
          explanation: "Tides gives the largest range to spring tides, not neap tides.",
        },
        { n: 3, verdict: "not found", change: { replace: "Penguins", with: "Gulls" } },
        {
          n: 4,
          verdict: "overstated",
          cites: [twice],
          change: { replace: "a fortnight", with: "a month" },
        },
      ]),
    );
    expect(reported).toMatchObject({ marked: 4, unconfirmed: [], unreported: [] });
    // A verdict that takes no change asks for nothing more, so the line never reads as a reason to
    // report the sentence with another verdict; words not in the sentence once ask for its words.
    expect(reported.next?.split("\n")).toEqual([
      "No change was kept for sentence 1, 3: a sentence with that verdict takes none. Nothing more is needed for it.",
      "No change was kept for sentence 4: its words to replace aren’t in the sentence exactly once. To give one, report that sentence again with the same verdict and replace copied exactly from the sentence’s words.",
      `Sentence 4: “${SOURCES}”`,
      COUNTED,
      translate("en", "agents.check.countedStands"),
    ]);

    const client = await connectToMind(core, mindId);
    await client.settled();
    const checks = new Map(
      claimSpans(readMind(client), null).map((span) => [span.sentence.text, span.check]),
    );
    expect(checks.get(NEAP)?.state).toBe("contradicted");
    expect(checks.get(NEAP)?.change).toEqual({ replace: "Neap tides", with: "Spring tides" });
    // A quote named only as saying otherwise is a quote the verdict rests on.
    expect(checks.get(NEAP)?.otherwise).toEqual([
      "The range of a spring tide is the largest of the month.",
    ]);
    expect(checks.get(NEAP)?.parts?.[0]?.evidence.map((each) => each.quote)).toEqual([
      "The range of a spring tide is the largest of the month.",
    ]);
    for (const sentence of [SPRING, PENGUINS, SOURCES]) {
      expect(checks.get(sentence)?.change).toBeUndefined();
      expect(checks.get(sentence)?.otherwise).toBeUndefined();
    }
  });

  // protects=the change an agent gives for a sentence with a no-break space is kept, in the sentence's own words (#5175); fails_when=its ordinary space is refused as words the sentence doesn't hold
  it("keeps a change whose words the sentence holds with a no-break space", async () => {
    const { core, agent } = await paired();
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Pasted", markdown: "Neap\u00a0tides have the largest\u00a0range." },
      }),
    );
    const given = await task(agent, mindId);
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    const reported = structured<Reported>(
      await report(agent, mindId, given.task, [
        {
          n: 1,
          verdict: "contradicted",
          cites: [],
          otherwise: [largest],
          change: { replace: "Neap tides", with: "Spring tides" },
          explanation: "Tides gives the largest range to spring tides.",
        },
      ]),
    );
    expect(reported).toMatchObject({ marked: 1, unconfirmed: [], unreported: [] });
    const client = await connectToMind(core, mindId);
    await client.settled();
    const [span] = claimSpans(readMind(client), null);
    expect(span?.sentence.text).toBe("Neap\u00a0tides have the largest\u00a0range.");
    expect(span?.check.change).toEqual({ replace: "Neap\u00a0tides", with: "Spring tides" });
  });

  // protects=a change is the sentence's words only: one holding a Citation token, a line break, the object character or more than a sentence is refused, and the agent is told why in plain words (#3715); fails_when=such a change is kept on the mark, or is dropped without a word
  it("refuses a change that holds a Citation token, a line break, the object character or more than a sentence, and says so", async () => {
    const { core, agent, mindId, tides } = await paired();
    await readWhole(agent, tides);
    const given = await task(agent, mindId);
    const twice = await cited(agent, "Spring tides happen twice a month");
    const largest = await cited(agent, "The range of a spring tide is the largest of the month.");
    const reported = structured<Reported>(
      await report(agent, mindId, given.task, [
        {
          n: 1,
          verdict: "overstated",
          cites: [twice],
          change: { replace: "every month", with: `a month ${twice}` },
        },
        {
          n: 2,
          verdict: "contradicted",
          cites: [largest],
          change: { replace: "Neap tides", with: "Spring\ntides" },
        },
        {
          n: 3,
          verdict: "partly supported",
          cites: [twice],
          change: { replace: "Penguins", with: `Gulls${INLINE_NODE}` },
        },
        {
          n: 4,
          verdict: "overstated",
          cites: [twice],
          change: { replace: "These notes", with: "word ".repeat(201) },
        },
      ]),
    );
    expect(reported.next?.split("\n")).toEqual([
      "No change was kept for sentence 1: it holds a citation handle or [cite:…] token. A change is the sentence’s words only, and its Citations stay where they are. To give one, report that sentence again with the same verdict and the change without the token.",
      `Sentence 1: “${SPRING}”`,
      "No change was kept for sentence 2: it runs over a line break. A change is words of one sentence, on one line. To give one, report that sentence again with the same verdict and the change on one line.",
      `Sentence 2: “${NEAP}”`,
      "No change was kept for sentence 3: it holds the character that stands for a Citation or figure in the sentence. To give one, report that sentence again with the same verdict and only the words around it.",
      `Sentence 3: “${PENGUINS}”`,
      "No change was kept for sentence 4: it is longer than one sentence can be (1000 characters). To give one, report that sentence again with the same verdict and a change of that sentence alone.",
      `Sentence 4: “${SOURCES}”`,
      COUNTED,
      translate("en", "agents.check.countedStands"),
    ]);
    const client = await connectToMind(core, mindId);
    await client.settled();
    for (const span of claimSpans(readMind(client), null))
      expect(span.check.change).toBeUndefined();
  });

  // protects=when report_check refuses a change because replace isn't in sentence n once (e.g. an agent passes Document numbers as sentence numbers), next quotes each refused sentence's held text in EN and ZH (never for takes-none or same) so the wrong sentence number is immediately identifiable, and 11 long refused sentences clip at 200 chars and stay inside DEFAULT_RESULT_BOUND (#3973); fails_when=changeNotOnce omits held sentence text, leaks beyond 200 chars, or overflows the result bound.
  it("quotes held sentence text on actionable change refusals in EN and ZH and keeps 11 long refused sentences inside the result bound (#3973)", async () => {
    // 1. Document-numbers-as-sentence-numbers scenario (11 sentences, wrong n for 3 changes):
    const docSentences = [
      "Larkmoor carried 41,200 passengers in 2025.",
      "79.6% of sailings left on time.",
      "Larkmoor logged 12 safety incidents in 2025.",
      "Pellin carried 33,638 passengers in 2025.",
      "77.4% of sailings left on time.",
      "Pellin logged 9 safety incidents in 2025.",
      "Corvane carried 52,110 passengers in 2025.",
      "81.2% of sailings left on time.",
      "Corvane logged 15 safety incidents in 2025.",
      "Fenholm carried 18,400 passengers in 2025.",
      "84.0% of sailings left on time.",
    ];
    const { core, agent } = await paired();
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Terminals", markdown: docSentences.join("\n\n") },
      }),
    );
    const given = await task(agent, mindId);
    const twice = await cited(agent, "Spring tides happen twice a month");
    const reportedEn = structured<Reported>(
      await report(agent, mindId, given.task, [
        // Agent sends Document numbers 2, 5, 8 instead of the passenger-count sentences 4, 7, 10:
        {
          n: 2,
          verdict: "contradicted",
          cites: [twice],
          change: { replace: "33,638", with: "23,638" },
        },
        {
          n: 5,
          verdict: "contradicted",
          cites: [twice],
          change: { replace: "52,110", with: "42,110" },
        },
        {
          n: 8,
          verdict: "contradicted",
          cites: [twice],
          change: { replace: "18,400", with: "14,400" },
        },
        // Non-actionable refusal ("same") asks for nothing more and does not quote sentence text.
        {
          n: 1,
          verdict: "contradicted",
          cites: [twice],
          change: { replace: "41,200", with: "41,200" },
        },
      ]),
    );
    const enLines = reportedEn.next?.split("\n") ?? [];
    expect(enLines).toContain("Sentence 2: “79.6% of sailings left on time.”");
    expect(enLines).toContain("Sentence 5: “77.4% of sailings left on time.”");
    expect(enLines).toContain("Sentence 8: “81.2% of sailings left on time.”");
    expect(reportedEn.next).not.toContain("Sentence 1:");

    // Same refusal in Simplified Chinese formats as "第 {n} 句：“{text}”".
    await core.updateSettings({ user: { language: "zh-CN" } });
    const reportedZh = structured<Reported>(
      await report(agent, mindId, given.task, [
        {
          n: 2,
          verdict: "contradicted",
          cites: [twice],
          change: { replace: "33,638", with: "23,638" },
        },
      ]),
    );
    expect(reportedZh.next).toContain("第 2 句：“79.6% of sailings left on time.”");
    await core.updateSettings({ user: { language: "en" } });

    // 2. 11 long sentences (>300 chars each) refused together: each clipped at 200 chars and whole reply stays inside DEFAULT_RESULT_BOUND.
    const longSentences = Array.from(
      { length: 11 },
      (_, idx) =>
        `Terminal ${idx + 1} recorded ${"long harbour traffic details ".repeat(14)}in 2025.`,
    );
    const longCreated = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Long sentences", markdown: longSentences.join("\n\n") },
      }),
    );
    const longGiven = await task(agent, longCreated.mindId);
    const longReported = structured<Reported>(
      await report(
        agent,
        longCreated.mindId,
        longGiven.task,
        longGiven.sentences.map(({ n }) => ({
          n,
          verdict: "contradicted",
          cites: [twice],
          change: { replace: "nonexistent figure", with: "other" },
        })),
      ),
    );
    const quotedLines = (longReported.next?.split("\n") ?? []).filter((line) =>
      line.startsWith("Sentence "),
    );
    expect(quotedLines).toHaveLength(11);
    for (const line of quotedLines) {
      expect(line).toMatch(/^Sentence \d+: “.{1,200}”$/);
      expect(line).toContain("…");
    }
    const serialized = JSON.stringify(longReported);
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(32_000);
  });

  // protects=an agent's library unsettled mark is settled for check_mind_yourself and read_mind, never becomes Supported, never leaks unshared Folder changes to the agent, re-queues on shared Folder changes, and handles a failed missing-column run_analysis cleanly (#2525); fails_when=check_mind_yourself loops on library unsettled, unshared Folder edits re-queue the agent, or a failed run masks library unsettled.
  it("holds library unsettled across unshared changes without leaking them, re-queues on shared Library changes, and lands after a failed run", async () => {
    const calls: ModelCall[] = [];
    const runtime = createFakeAnalysisRuntime({
      answer: () => ({ end: { kind: "error", message: "KeyError: 'added_at'", line: 1 } }),
    });
    const started = await startAgentsCore(checkingModel({}, calls), { analysisRuntime: runtime });
    const { core } = started;
    const sources = await createSourceFolder();
    const [tides, secret] = await addAndProcess(core, [
      await writeSourceFile(sources, "Tides.md", TIDES),
      await writeSourceFile(sources, "Secret.md", "# Secret\n\nPrivate board notes.\n"),
    ]);
    if (!tides || !secret) throw new Error("Documents weren't added.");
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    const privateFolder = await core.createLibraryGroup({ name: "Private", description: "" });
    await core.assignDocumentGroup(tides.id, coast.id);
    await core.assignDocumentGroup(secret.id, privateFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [coast.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const TOPICS = "Most of your files cover marine tides.";
    const DATES = "Two of your Documents were added in October.";
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Library summary", markdown: `${TOPICS}\n\n${DATES}` },
      }),
    );

    const given = await task(agent, mindId);
    expect(given.how).toContain("library unsettled");
    expect(given.sentences).toEqual([
      { n: 1, text: TOPICS },
      { n: 2, text: DATES },
    ]);

    const failedRun = structured<{ id: string | null }>(
      await agent.callTool({
        name: "run_analysis",
        arguments: {
          title: "Dates",
          inputs: [{ name: "docs", library: "documents" }],
          code: 'result("oct", len(inputs["docs"]["added_at"]))',
        },
      }),
    );
    expect(failedRun.id).not.toBeNull();
    const twice = await cited(agent, "Spring tides happen twice a month");
    const reported = structured<Reported>(
      await report(agent, mindId, given.task, [
        {
          n: 1,
          verdict: "library unsettled",
          cites: [twice],
          change: { replace: "Most", with: "All" },
          explanation: "The lists do not hold topics.",
        },
        {
          n: 2,
          verdict: "library unsettled",
          run: failedRun.id ?? undefined,
          explanation: "The lists do not hold dates added.",
        },
      ]),
    );
    expect(reported).toEqual({
      mindId,
      title: "Library summary",
      marked: 2,
      unconfirmed: [],
      unreported: [],
      next: COUNTED_PAGES,
      counts: { notChecked: 2 },
      toLook: [],
    });

    // Settled for both check_mind_yourself and read_mind; never becomes Supported or keeps change.
    const done = structured<
      Task & {
        checked?: {
          notChecked: number;
          needLook: number;
          supported: number;
          claims: { sentence: string; result: string; reason: string | null }[];
        };
      }
    >(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
    expect(done.sentences).toEqual([]);
    expect(done.checked).toMatchObject({ notChecked: 2 });
    expect(done.checked?.supported).toBeUndefined();
    expect(done.checked?.needLook).toBeUndefined();
    expect(done.checked?.claims).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sentence: TOPICS,
          result: "not-checked",
          reason: "library-unsettled",
        }),
        expect.objectContaining({
          sentence: DATES,
          result: "not-checked",
          reason: "library-unsettled",
        }),
      ]),
    );
    const read = structured<{ next: string | null }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId } }),
    );
    expect(read.next).toBeNull();

    const client = await connectToMind(core, mindId);
    const userShown = async () => {
      await client.settled();
      const versions = versionsWithLibrary(
        new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash])),
        await core.libraryListsVersion(mindId),
      );
      return claimSpans(readMind(client), null).map((span) => ({
        text: span.sentence.text,
        change: span.check.change,
        shown: claimCheckShown(span.check, {
          footing: "not-yet-known",
          text: span.sentence.text,
          versions,
          folderId: coast.id,
          scope: null,
        }),
      }));
    };
    expect(await userShown()).toEqual([
      {
        text: TOPICS,
        change: undefined,
        shown: { state: "not-checked", reason: "library-unsettled" },
      },
      {
        text: DATES,
        change: undefined,
        shown: { state: "not-checked", reason: "library-unsettled" },
      },
    ]);

    // Adding a Document in unshared Private flips the User's view to Needs re-check without leaking to the agent.
    const [secret2] = await addAndProcess(core, [
      await writeSourceFile(sources, "Secret2.md", "# Secret 2\n\nMore private notes.\n"),
    ]);
    if (secret2) await core.assignDocumentGroup(secret2.id, privateFolder.id);
    expect((await userShown()).every((each) => each.shown.state === "needs-recheck")).toBe(true);
    expect((await task(agent, mindId)).sentences).toEqual([]);

    // Adding a Document in shared Coast re-queues both sentences for the agent.
    const [harbour] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harbour.md", "# Harbour\n\nTwo stone quays.\n"),
    ]);
    if (harbour) await core.assignDocumentGroup(harbour.id, coast.id);
    expect((await task(agent, mindId)).sentences.map((each) => each.text)).toEqual([TOPICS, DATES]);
  });

  // protects=an own-AI check of a verified workbook marks each value cell rather than column 0 so figure changes land cleanly and accept edits only that cell across all 6 cases (#3920); fails_when=changes are refused with not-once, marks sit on column 0, merged/text/multi-error rows fail, or pre-#3920 col-0 marks lose standing or show unchecked
  describe("verified workbook per-cell own-AI checks (#3920)", () => {
    const applyPlaced = (
      doc: ReturnType<typeof readMind>,
      claim: ReturnType<typeof claimsOf>["claims"][number],
    ) => {
      const state = EditorState.create({ doc });
      const placed = placeChange(state, claim);
      expect(placed.ok).toBe(true);
      if (!placed.ok) throw new Error(`Refused: ${placed.why}`);
      let tr = state.tr;
      for (const edit of [...placed.edits].reverse()) {
        tr = tr.insertText(edit.text, edit.from, edit.to);
      }
      return tr.doc;
    };

    const tableRowsOf = (doc: ReturnType<typeof readMind>): string[][] => {
      const blocks: JSONContent[] = doc.toJSON().content ?? [];
      const table = blocks.find((node) => node.type === "table");
      return (table?.content ?? []).map((row) =>
        (row.content ?? []).map((cell) => cell.content?.[0]?.content?.[0]?.text ?? ""),
      );
    };

    async function workbookEnv(sourceBody: string) {
      const { core } = await startAgentsCore(checkingModel({}, []), undefined, {
        modelSetUp: false,
      });
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Source.md", sourceBody),
      ]);
      if (!doc) throw new Error("Source document wasn't added.");
      const folder = await core.createLibraryGroup({ name: "Audit", description: "Audit." });
      await core.assignDocumentGroup(doc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [folder.id],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      const askCheck = (mindId: string) =>
        core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
      /** Adds a workbook to the folder and makes its check, as pressing Check does (#4170). */
      const checkBook = async (path: string) => {
        const [book] = await addAndProcess(core, [path]);
        if (!book) throw new Error(`${path} wasn't added.`);
        await core.assignDocumentGroup(book.id, folder.id);
        const start = await core.checkItem({
          item: { kind: "file", documentId: book.id },
          pairingId: "none",
        });
        if (start.kind === "refused") return start.made;
        const { targetId } = await connectToFileCheck(core, book.id);
        return { ok: true as const, mind: { id: targetId } };
      };
      /**
       * A workbook's check copied into a Note in the folder, as earlier versions made it: the Note
       * is the User's to edit, which a file's check never is (#4170).
       */
      const checkNote = async (path: string) => {
        const made = await checkBook(path);
        if (!made.ok) return made;
        const check = await connectToMind(core, made.mind.id);
        const note = await core.createMind({ title: "Check", folderId: folder.id });
        await core.applyMindUpdate(note.id, Y.encodeStateAsUpdate(check.doc));
        return { ok: true as const, mind: { id: note.id } };
      };
      const citeQuote = async (query: string, quote: string): Promise<string> => {
        const { passages } = structured<{ passages: { passageId: string; document: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query } }),
        );
        const fromSource = passages.filter((each) => each.document === "Source");
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: { citations: fromSource.map(({ passageId }) => ({ passageId, quote })) },
          }),
        );
        const found = citations.find((each) => each.cite !== null)?.cite;
        if (!found) throw new Error(`Quote not cited: ${quote}`);
        return found;
      };
      const shownClaimsOf = async (
        mindId: string,
        client: Awaited<ReturnType<typeof connectToMind>>,
      ) => {
        await client.settled();
        const docs = await core.listDocuments();
        const { lines } = await core.judgedWithNow(mindId);
        return claimsOf(readMind(client), {
          footing: "not-yet-known",
          versions: versionsWithLibrary(
            new Map(docs.map((each) => [each.id, each.contentHash])),
            await core.libraryListsVersion(mindId),
          ),
          folderId: folder.id,
          scope: null,
          judgedNow: new Map(Object.entries(lines)),
          workbook: verificationOf(client.doc)?.workbook ?? null,
        }).claims;
      };
      return {
        core,
        folder,
        sources,
        agent,
        askCheck,
        checkBook,
        checkNote,
        citeQuote,
        shownClaimsOf,
      };
    }

    it("Case 1 & Case 2: marks figure cells in column 2 (B2) and later columns with duplicate row values (E5), landing changes on each cell only", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv(
          [
            "# Budget & Margins",
            "",
            "Rent for 2026 is 15000.",
            "Margin in Q1 is 18%, Q2 is 12%, Q3 is 14%, and Q4 is 15%.",
          ].join("\n"),
        );
      const book = new WorkbookBuilder();
      book
        .sheet("Summary")
        .text("A1", "Metric")
        .text("B1", "Q1")
        .text("C1", "Q2")
        .text("D1", "Q3")
        .text("E1", "Q4")
        .text("A2", "Rent")
        .number("B2", 14000)
        .text("A3", "Staff")
        .number("B3", 100)
        .text("A4", "Power")
        .number("B4", 200)
        .text("A5", "Margin")
        .text("B5", "18%")
        .text("C5", "12%")
        .text("D5", "14%")
        .text("E5", "18%");
      const path = await writeSourceFile(sources, "Budget.xlsx", book.xlsx());
      const verified = await checkBook(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const b2 = given.sentences.find((each) => each.row === "Rent" && each.column === "Q1");
      const b5 = given.sentences.find((each) => each.row === "Margin" && each.column === "Q1");
      const e5 = given.sentences.find((each) => each.row === "Margin" && each.column === "Q4");
      expect(b2).toMatchObject({ text: "14000", cell: "Summary!B2", row: "Rent", column: "Q1" });
      expect(b5).toMatchObject({ text: "18%", cell: "Summary!B5", row: "Margin", column: "Q1" });
      expect(e5).toMatchObject({ text: "18%", cell: "Summary!E5", row: "Margin", column: "Q4" });
      if (!b2 || !b5 || !e5) throw new Error("Expected workbook units missing.");

      const rentCite = await citeQuote("Rent 15000", "Rent for 2026 is 15000.");
      const marginCite = await citeQuote(
        "Margin Q1 Q4 15%",
        "Margin in Q1 is 18%, Q2 is 12%, Q3 is 14%, and Q4 is 15%.",
      );
      const handled = new Set([1, b2.n, b5.n, e5.n]);
      const q4Result = {
        n: e5.n,
        verdict: "contradicted",
        cites: [marginCite],
        explanation: "Q4 margin is 15%, not 18%.",
        change: { replace: "18%", with: "15%" },
      };
      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          { n: 1, verdict: "nothing to check" },
          {
            n: b2.n,
            verdict: "contradicted",
            cites: [rentCite],
            explanation: "Rent is 15000, not 14000.",
            change: { replace: "14000", with: "15000" },
          },
          { n: b5.n, verdict: "supported", cites: [marginCite] },
          q4Result,
          ...given.sentences
            .filter((each) => !handled.has(each.n))
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
        ]),
      );
      expect(reported).toMatchObject({ marked: 2, unreported: [e5.n] });
      // Its quote gives 18% too, for Q1, so it is asked again once, and says the same.
      expect(
        structured<Reported>(await report(agent, mindId, given.task, [q4Result])),
      ).toMatchObject({ marked: 1, unreported: [], next: expect.stringContaining(COUNTED) });

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      expect(claims.map((each) => [each.sentence.text, each.check.change])).toEqual([
        ["14000", { replace: "14000", with: "15000" }],
        ["18%", undefined],
        ["18%", { replace: "18%", with: "15%" }],
      ]);
      const [rentClaim, , q4Claim] = claims;
      if (!rentClaim || !q4Claim || !rentClaim.check.change || !q4Claim.check.change) {
        throw new Error("Expected cell changes missing.");
      }
      expect(changeView(rentClaim.sentence.text, rentClaim.check.change)).not.toBeNull();
      expect(changeView(q4Claim.sentence.text, q4Claim.check.change)).not.toBeNull();

      const afterB2 = applyPlaced(readMind(client), rentClaim);
      expect(tableRowsOf(afterB2)[1]).toEqual(["Rent", "15000", "", "", ""]);
      const afterE5 = applyPlaced(readMind(client), q4Claim);
      expect(tableRowsOf(afterE5)[4]).toEqual(["Margin", "18%", "12%", "14%", "15%"]);
    });

    it("Case 3: merged cells (horizontal figure, vertical figure, merged label) mark anchors only and land changes on each anchor", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv(
          [
            "# Merged Schedule",
            "",
            "Margin is 40%.",
            "Tax rate is 21%.",
            "Gross profit is 550.",
          ].join("\n"),
        );
      const inline = (ref: string, words: string) =>
        `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
      const mergedXlsx = xlsxPackage({
        sheets: [
          {
            name: "Merged",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Metric")}${inline("B1", "2026")}${inline("C1", "2027")}${inline("D1", "2028")}</row>`,
              `<row r="2">${inline("A2", "Margin")}${inline("B2", "42%")}</row>`,
              `<row r="3">${inline("A3", "Tax rate")}${inline("B3", "25%")}</row>`,
              `<row r="4">${inline("A4", "Tax note")}${inline("C4", "Standard")}</row>`,
              `<row r="5">${inline("A5", "Gross profit")}<c r="C5"><v>500</v></c></row>`,
              "</sheetData>",
              '<mergeCells count="3"><mergeCell ref="B2:D2"/><mergeCell ref="B3:B4"/><mergeCell ref="A5:B5"/></mergeCells>',
            ].join(""),
          },
        ],
      });
      const path = await writeSourceFile(sources, "Merged.xlsx", mergedXlsx);
      const verified = await checkBook(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      expect(given.sentences).toMatchObject([
        { n: 1, text: "Merged" },
        { n: 2, text: "42%", cell: "Merged!B2", row: "Margin", column: "2026" },
        { n: 3, text: "25%", cell: "Merged!B3", row: "Tax rate", column: "2026" },
        { n: 4, text: "Standard", cell: "Merged!C4", row: "Tax note", column: "2027" },
        { n: 5, text: "500", cell: "Merged!C5", row: "Gross profit", column: "2027" },
      ]);

      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          { n: 1, verdict: "nothing to check" },
          {
            n: 2,
            verdict: "contradicted",
            cites: [await citeQuote("Margin 40%", "Margin is 40%.")],
            explanation: "Margin is 40%.",
            change: { replace: "42%", with: "40%" },
          },
          {
            n: 3,
            verdict: "contradicted",
            cites: [await citeQuote("Tax rate 21%", "Tax rate is 21%.")],
            explanation: "Tax rate is 21%.",
            change: { replace: "25%", with: "21%" },
          },
          { n: 4, verdict: "nothing to check" },
          {
            n: 5,
            verdict: "contradicted",
            cites: [await citeQuote("Gross profit 550", "Gross profit is 550.")],
            explanation: "Gross profit is 550.",
            change: { replace: "500", with: "550" },
          },
        ]),
      );
      expect(reported).toMatchObject({ marked: 3, unreported: [], next: COUNTED });

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      expect(claims.map((each) => each.sentence.text)).toEqual(["42%", "25%", "500"]);
      const [marginClaim, taxClaim, profitClaim] = claims;
      if (!marginClaim || !taxClaim || !profitClaim) throw new Error("Anchor claims missing.");
      expect(tableRowsOf(applyPlaced(readMind(client), marginClaim))[1]).toEqual([
        "Margin",
        "40%",
        "",
        "",
      ]);
      expect(tableRowsOf(applyPlaced(readMind(client), taxClaim))[2]).toEqual([
        "Tax rate",
        "21%",
        "",
        "",
      ]);
      expect(tableRowsOf(applyPlaced(readMind(client), profitClaim))[4]).toEqual([
        "Gross profit",
        "",
        "550",
        "",
      ]);
    });

    it("Case 4: a row with two wrong figures gets two independent marks and accepting one leaves the sibling cell untouched", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv("# Revenue\n\nRevenue is 110 in Q1, 150 in Q2, and 220 in Q3.\n");
      const book = new WorkbookBuilder();
      book
        .sheet("Rev")
        .text("A1", "Line")
        .text("B1", "Q1")
        .text("C1", "Q2")
        .text("D1", "Q3")
        .text("A2", "Costs")
        .number("B2", 50)
        .text("A3", "Revenue")
        .number("B3", 100)
        .number("C3", 150)
        .number("D3", 200);
      const path = await writeSourceFile(sources, "Revenue.xlsx", book.xlsx());
      const verified = await checkBook(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const b3 = given.sentences.find((each) => each.row === "Revenue" && each.column === "Q1");
      const c3 = given.sentences.find((each) => each.row === "Revenue" && each.column === "Q2");
      const d3 = given.sentences.find((each) => each.row === "Revenue" && each.column === "Q3");
      if (!b3 || !c3 || !d3) throw new Error("Revenue cells missing.");

      const revCite = await citeQuote(
        "Revenue 110 150 220",
        "Revenue is 110 in Q1, 150 in Q2, and 220 in Q3.",
      );
      const revHandled = new Set([1, b3.n, c3.n, d3.n]);
      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          { n: 1, verdict: "nothing to check" },
          {
            n: b3.n,
            verdict: "contradicted",
            cites: [revCite],
            explanation: "Q1 revenue is 110.",
            change: { replace: "100", with: "110" },
          },
          { n: c3.n, verdict: "supported", cites: [revCite] },
          {
            n: d3.n,
            verdict: "contradicted",
            cites: [revCite],
            explanation: "Q3 revenue is 220.",
            change: { replace: "200", with: "220" },
          },
          ...given.sentences
            .filter((each) => !revHandled.has(each.n))
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
        ]),
      );
      expect(reported).toMatchObject({ marked: 3, unreported: [], next: COUNTED });

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      expect(
        claims.map((each) => [each.sentence.text, each.shown.state, each.check.change]),
      ).toEqual([
        ["100", "contradicted", { replace: "100", with: "110" }],
        ["150", "supported", undefined],
        ["200", "contradicted", { replace: "200", with: "220" }],
      ]);
      const [firstWrong, , secondWrong] = claims;
      if (!firstWrong || !secondWrong) throw new Error("Wrong claims missing.");

      // Accepting B3 changes only B3 in Yjs; sibling C3 and D3 MUST stay standing (not needs-recheck)
      // so D3's Accept action remains live.
      const afterB3 = applyPlaced(readMind(client), firstWrong);
      expect(tableRowsOf(afterB3)[2]).toEqual(["Revenue", "110", "150", "200"]);
      client.doc.transact(() => {
        const b3Node = everySentence(client.doc.getXmlFragment("blocks"), { headings: true }).find(
          (each) => each.text === "100",
        );
        const textNode = b3Node?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error("B3 text node missing.");
        const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
        const markAttrs = delta[0]?.attributes;
        textNode.delete(0, textNode.length);
        textNode.insert(0, "110", markAttrs);
      });
      await client.settled();

      const afterYjsAccept = await shownClaimsOf(mindId, client);
      expect(afterYjsAccept.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["110", "needs-recheck"],
        ["150", "supported"],
        ["200", "contradicted"],
      ]);
      const d3After = afterYjsAccept.find((each) => each.sentence.text === "200");
      if (!d3After) throw new Error("D3 claim missing after B3 accept.");
      const afterD3 = applyPlaced(readMind(client), d3After);
      expect(tableRowsOf(afterD3)[2]).toEqual(["Revenue", "110", "150", "220"]);
    });

    it("Case 5: text-only sheet sends { row, column } for non-numeric value cells, lands changes, leaves nothing-to-check unmarked, reads a single-column col-A text sheet, and refuses a workbook of headers only as no-text", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv("# Lease\n\nOnly the tenant may terminate on written notice.\n");
      const inline = (ref: string, words: string) =>
        `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
      const textXlsx = xlsxPackage({
        sheets: [
          {
            name: "Terms",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Topic")}${inline("B1", "Reference")}${inline("C1", "Summary")}</row>`,
              `<row r="2">${inline("A2", "Break clause")}${inline("B2", "Internal draft")}${inline("C2", "Either party may terminate on written notice.")}</row>`,
              "</sheetData>",
            ].join(""),
          },
          {
            name: "Notes",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Notes")}</row>`,
              `<row r="2">${inline("A2", "Prepared for internal review.")}</row>`,
              "</sheetData>",
            ].join(""),
          },
          {
            name: "HeadersOnly",
            xml: ["<sheetData>", `<row r="1">${inline("A1", "Notes")}</row>`, "</sheetData>"].join(
              "",
            ),
          },
        ],
      });
      const headersOnly = xlsxPackage({
        sheets: [
          {
            name: "HeadersOnly",
            xml: ["<sheetData>", `<row r="1">${inline("A1", "Notes")}</row>`, "</sheetData>"].join(
              "",
            ),
          },
        ],
      });
      expect(
        await checkBook(await writeSourceFile(sources, "HeadersOnly.xlsx", headersOnly)),
      ).toEqual({ ok: false, reason: "no-text" });

      const path = await writeSourceFile(sources, "TextTerms.xlsx", textXlsx);
      const verified = await checkBook(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      expect(given.sentences).toMatchObject([
        { n: 1, text: "Terms" },
        {
          n: 2,
          text: "Internal draft",
          cell: "Terms!B2",
          row: "Break clause",
          column: "Reference",
        },
        {
          n: 3,
          text: "Either party may terminate on written notice.",
          cell: "Terms!C2",
          row: "Break clause",
          column: "Summary",
        },
        { n: 4, text: "Notes" },
        { n: 5, text: "Prepared for internal review.", cell: "Notes!A2" },
      ]);
      const leaseCite = await citeQuote(
        "tenant terminate written notice",
        "Only the tenant may terminate on written notice.",
      );
      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          { n: 1, verdict: "nothing to check" },
          { n: 2, verdict: "nothing to check" },
          {
            n: 3,
            verdict: "contradicted",
            cites: [leaseCite],
            explanation: "Only the tenant may terminate.",
            change: { replace: "Either party", with: "Only the tenant" },
          },
          { n: 4, verdict: "nothing to check" },
          { n: 5, verdict: "nothing to check" },
        ]),
      );
      expect(reported).toMatchObject({ marked: 1, unreported: [], next: COUNTED });
      await askCheck(mindId);
      expect((await task(agent, mindId)).sentences).toEqual([]);

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      expect(claims).toHaveLength(1);
      const [clauseClaim] = claims;
      expect(clauseClaim?.sentence.text).toBe("Either party may terminate on written notice.");
      if (!clauseClaim?.check.change) throw new Error("Clause change missing.");
      expect(changeView(clauseClaim.sentence.text, clauseClaim.check.change)).not.toBeNull();
      expect(tableRowsOf(applyPlaced(readMind(client), clauseClaim))[1]).toEqual([
        "Break clause",
        "Internal draft",
        "Only the tenant may terminate on written notice.",
      ]);
    });

    it("Case 6 (Blocker 5): a pre-#3920 workbook without cells keeps main's row-anchored items unchanged with zero migration and no cross-sheet bleed", async () => {
      const { core, folder, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv("# Plan\n\nRent is 14000 in 2026 and 14000 in 2027.\n");
      const book = new WorkbookBuilder();
      for (const name of ["Budget", "Actual"]) {
        book
          .sheet(name)
          .text("A1", "Item")
          .text("B1", "2026")
          .text("C1", "2027")
          .text("A2", "Rent")
          .number("B2", 14000)
          .number("C2", 14000)
          .text("A3", "Total")
          .formula("B3", "SUM(B2:B2)", 14000)
          .formula("C3", "SUM(C2:C2)", 14000);
      }
      const path = await writeSourceFile(sources, "PlanLegacyTwoSheets.xlsx", book.xlsx());
      const verified = await checkNote(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;

      const client = await connectToMind(core, mindId);
      await client.settled();
      const saved = verificationOf(client.doc);
      if (!saved?.workbook) throw new Error("Workbook verification missing.");
      const { cells: _cells, ...legacyWb } = saved.workbook;
      client.doc.transact(() => {
        writeVerification(client.doc.getMap(MIND_SETTINGS_FIELD), {
          ...saved,
          workbook: legacyWb,
        });
      });
      await client.settled();
      const verification = verificationOf(client.doc);
      if (!verification?.workbook) throw new Error("Workbook verification missing.");
      const blocks = client.doc.getXmlFragment("blocks");
      const rentLabels = everySentence(blocks, { headings: true }).filter(
        (each) => each.text === "Rent",
      );
      expect(rentLabels).toHaveLength(2);
      const [budgetRent, actualRent] = rentLabels;
      if (!budgetRent || !actualRent) throw new Error("Rent labels missing.");

      const budgetStands = standsOn(budgetRent, verification);
      const actualStands = standsOn(actualRent, verification);
      const makeLegacyMark = (
        id: string,
        basis: ReturnType<typeof standsOn>,
      ): ClaimCheckAttributes => ({
        id,
        request: "req-yesterday",
        action: "check-against-documents",
        state: "supported",
        reason: null,
        detail: null,
        providerId: null,
        modelId: "Claude Code",
        text: "Rent",
        evidence: null,
        says: "Rent is 14000 in both years.",
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        scope: { folderId: folder.id, widened: false },
        versions: [],
        excluded: [],
        checkedAt: "2026-11-28T09:00:00.000Z",
        outside: true,
        judgedWith: { file: fingerprintOf(basis) },
      });
      client.doc.transact(() => {
        markSentence(
          budgetRent.element,
          budgetRent.from,
          budgetRent.to,
          makeLegacyMark("legacy-budget-a2", budgetStands),
        );
        markSentence(
          actualRent.element,
          actualRent.from,
          actualRent.to,
          makeLegacyMark("legacy-actual-a2", actualStands),
        );
        writeMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD), {
          at: "2026-11-28T09:00:00.000Z",
          sentences: 2,
          stop: null,
          skipped: [sentenceKey("Budget"), sentenceKey("Actual")],
          unexamined: [],
        });
      });
      await client.settled();

      // Standing: both col-0 row marks stay supported, 0 pending, Note health is not unchecked.
      const beforeClaims = await shownClaimsOf(mindId, client);
      expect(beforeClaims.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["Rent", "supported"],
        ["Rent", "supported"],
      ]);
      await askCheck(mindId);
      const beforeTask = structured<
        Task & { checked?: { supported: number; needLook: number; notChecked: number } }
      >(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      expect(beforeTask.sentences).toEqual([]);
      expect(beforeTask.checked).toMatchObject({ supported: 2 });
      expect(beforeTask.checked?.needLook).toBeUndefined();
      expect(beforeTask.checked?.notChecked).toBeUndefined();

      const docs = await core.listDocuments();
      const beforeNoteState = readNoteState({
        doc: client.doc,
        cellFigures: [],
        footing: [],
        documents: docs,
        keptCitationTexts: [],
        folderId: folder.id,
      });
      expect(beforeNoteState.health.toCheck).toEqual([]);
      const beforeHealth = noteHealth(readMind(client), {
        claims: beforeClaims,
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification.workbook,
        verification,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(beforeHealth.toCheck).toEqual([]);
      expect(checkRows(beforeHealth).some(({ row }) => row === "toCheck")).toBe(false);

      // Edit Budget!B2 ("14000" -> "15000"): ONLY Budget's row mark flips to needs-recheck;
      // Actual's identical-layout row stays standing, and check_mind_yourself stays row-anchored.
      client.doc.transact(() => {
        const budgetB2 = everySentence(blocks, { headings: true }).find(
          (each) => each.text === "14000",
        );
        const textNode = budgetB2?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error("Budget B2 text node missing.");
        textNode.delete(0, textNode.length);
        textNode.insert(0, "15000");
      });
      await client.settled();

      const staleClaims = await shownClaimsOf(mindId, client);
      expect(staleClaims.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["Rent", "needs-recheck"],
        ["Rent", "supported"],
      ]);

      await askCheck(mindId);
      const recheckTask = await task(agent, mindId);
      // Stays row-anchored on Budget (1 row item, no per-cell migration and no `cell` field).
      expect(recheckTask.sentences).toHaveLength(1);
      expect(recheckTask.sentences[0]?.cell).toBeUndefined();
      expect(recheckTask.sentences[0]?.text).toContain("Rent");
      expect(recheckTask.sentences[0]?.text).toContain("15000");

      const rentCite = await citeQuote(
        "Rent 14000 2026 2027",
        "Rent is 14000 in 2026 and 14000 in 2027.",
      );
      const rechecked = structured<Reported>(
        await report(agent, mindId, recheckTask.task, [
          {
            n: 1,
            verdict: "contradicted",
            cites: [rentCite],
            explanation: "2026 rent is 14000.",
          },
        ]),
      );
      expect(rechecked).toMatchObject({ marked: 1, unreported: [], next: COUNTED });

      const afterClaims = await shownClaimsOf(mindId, client);
      expect(afterClaims.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["Rent", "contradicted"],
        ["Rent", "supported"],
      ]);
      await askCheck(mindId);
      expect((await task(agent, mindId)).sentences).toEqual([]);
      const afterHealth = noteHealth(readMind(client), {
        claims: afterClaims,
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification.workbook,
        verification,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(afterHealth.toCheck).toEqual([]);
    });

    it("fully-checked per-cell workbook reports 0 unchecked in noteHealth, readNoteState, and checkRecord with multi-word/CJK labels, section rows, and nothing-to-check cells", async () => {
      const { core, folder, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv(
          [
            "# Accounts",
            "",
            "Net operating income for Q1 is 12000.",
            "Fixed assets in Q1 are 9470.",
            "Lease 2026 cost in Q1 is 5000.",
          ].join("\n"),
        );
      const inline = (ref: string, words: string) =>
        `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
      const xlsx = xlsxPackage({
        sheets: [
          {
            name: "Accounts",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Line item")}${inline("B1", "Q1")}${inline("C1", "Q2")}${inline("D1", "Note")}</row>`,
              `<row r="2">${inline("A2", "Revenue:")}</row>`,
              `<row r="3">${inline("A3", "Net operating income")}<c r="B3"><v>12000</v></c><c r="C3"><v>999</v></c></row>`,
              `<row r="4">${inline("A4", "固定资产")}<c r="B4"><v>9470</v></c>${inline("D4", "Internal review draft")}</row>`,
              `<row r="5">${inline("A5", "Lease 2026")}<c r="B5"><v>5000</v></c></row>`,
              "</sheetData>",
            ].join(""),
          },
        ],
      });
      const path = await writeSourceFile(sources, "Accounts.xlsx", xlsx);
      const verified = await checkBook(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const noiQ1 = given.sentences.find(
        (each) => each.row === "Net operating income" && each.column === "Q1",
      );
      const noiQ2 = given.sentences.find(
        (each) => each.row === "Net operating income" && each.column === "Q2",
      );
      const cjkQ1 = given.sentences.find((each) => each.row === "固定资产" && each.column === "Q1");
      const cjkNote = given.sentences.find(
        (each) => each.row === "固定资产" && each.column === "Note",
      );
      const leaseQ1 = given.sentences.find(
        (each) => each.row === "Lease 2026" && each.column === "Q1",
      );
      if (!noiQ1 || !noiQ2 || !cjkQ1 || !cjkNote || !leaseQ1) {
        throw new Error("Expected workbook cells missing.");
      }

      const handledAccounts = new Set([noiQ1.n, noiQ2.n, cjkQ1.n, cjkNote.n, leaseQ1.n]);
      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          ...given.sentences
            .filter((each) => !handledAccounts.has(each.n))
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          {
            n: noiQ1.n,
            verdict: "supported",
            cites: [
              await citeQuote(
                "Net operating income 12000",
                "Net operating income for Q1 is 12000.",
              ),
            ],
          },
          // Numeric cell skipped as nothing-to-check.
          { n: noiQ2.n, verdict: "nothing to check" },
          {
            n: cjkQ1.n,
            verdict: "supported",
            cites: [await citeQuote("Fixed assets 9470", "Fixed assets in Q1 are 9470.")],
          },
          // 3-word text cell skipped as nothing-to-check.
          { n: cjkNote.n, verdict: "nothing to check" },
          {
            n: leaseQ1.n,
            verdict: "supported",
            cites: [await citeQuote("Lease 2026 5000", "Lease 2026 cost in Q1 is 5000.")],
          },
        ]),
      );
      expect(reported).toMatchObject({ marked: 3, unreported: [], next: COUNTED });

      await askCheck(mindId);
      const done = structured<
        Task & {
          checked?: { supported: number; canBeCited: number; needLook: number; notChecked: number };
        }
      >(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      expect(done.sentences).toEqual([]);
      expect(done.checked).toMatchObject({ canBeCited: 3 });
      expect(done.checked?.needLook).toBeUndefined();
      expect(done.checked?.notChecked).toBeUndefined();

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      const docs = await core.listDocuments();
      const verification = verificationOf(client.doc);
      const skipped = new Set(mindCheckOf(client.doc)?.skipped ?? []);
      const health = noteHealth(readMind(client), {
        claims,
        skipped,
        workbook: verification?.workbook ?? null,
        verification: verification ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(health.toCheck).toEqual([]);
      expect(checkRows(health).some(({ row }) => row === "toCheck")).toBe(false);

      const noteReading = readNoteState({
        doc: client.doc,
        cellFigures: [],
        footing: [],
        documents: docs,
        keptCitationTexts: [],
        folderId: folder.id,
      });
      expect(noteReading.health.toCheck).toEqual([]);
      expect(noteReading.state?.kind).not.toBe("not-checked");
    });

    it("multi-sentence workbook cell keeps distinct claim and skipped keys per sentence", async () => {
      const { sources, agent, askCheck, checkBook, citeQuote } = await workbookEnv(
        "# Terms\n\nPayment is due in 45 days.\n",
      );
      const inline = (ref: string, words: string) =>
        `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
      const xlsx = xlsxPackage({
        sheets: [
          {
            name: "Terms",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Topic")}${inline("B1", "Summary")}</row>`,
              `<row r="2">${inline("A2", "Payment terms")}${inline("B2", "Clause 12 applies. Payment is due in 30 days.")}</row>`,
              "</sheetData>",
            ].join(""),
          },
        ],
      });
      const path = await writeSourceFile(sources, "MultiSentence.xlsx", xlsx);
      const verified = await checkBook(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      expect(given.sentences).toMatchObject([
        { n: 1, text: "Terms" },
        {
          n: 2,
          text: "Clause 12 applies.",
          cell: "Terms!B2",
          row: "Payment terms",
          column: "Summary",
        },
        {
          n: 3,
          text: "Payment is due in 30 days.",
          cell: "Terms!B2",
          row: "Payment terms",
          column: "Summary",
        },
      ]);

      // Skipping sentence 1 must NOT hide sentence 2.
      const partial = structured<Reported>(
        await report(agent, mindId, given.task, [
          { n: 1, verdict: "nothing to check" },
          { n: 2, verdict: "nothing to check" },
        ]),
      );
      expect(partial.unreported).toEqual([3]);

      const remaining = await task(agent, mindId);
      expect(remaining.sentences).toMatchObject([
        {
          n: 1,
          text: "Payment is due in 30 days.",
          cell: "Terms!B2",
          row: "Payment terms",
          column: "Summary",
        },
      ]);

      const payCite = await citeQuote("Payment 45 days", "Payment is due in 45 days.");
      const done = structured<Reported>(
        await report(agent, mindId, remaining.task, [
          {
            n: 1,
            verdict: "contradicted",
            cites: [payCite],
            explanation: "Payment is due in 45 days.",
            change: { replace: "30 days", with: "45 days" },
          },
        ]),
      );
      expect(done).toMatchObject({ marked: 1, unreported: [], next: COUNTED_PAGES });
    });

    it("A2:A3 vertical label merge works for fresh per-cell checks and lands changes on each anchor cleanly", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv("# Schedule\n\nYear 2026 is 200 and year 2027 is 350. Rent is 14000.\n");
      const inline = (ref: string, words: string) =>
        `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
      const verticalMergeXlsx = xlsxPackage({
        sheets: [
          {
            name: "Vert",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Item")}${inline("B1", "2026")}${inline("C1", "2027")}</row>`,
              `<row r="2">${inline("A2", "Rent")}<c r="B2"><v>14000</v></c><c r="C2"><v>14000</v></c></row>`,
              `<row r="3"><c r="B3"><v>200</v></c><c r="C3"><v>300</v></c></row>`,
              "</sheetData>",
              '<mergeCells count="1"><mergeCell ref="A2:A3"/></mergeCells>',
            ].join(""),
          },
        ],
      });
      const path = await writeSourceFile(sources, "VertMerge.xlsx", verticalMergeXlsx);

      const fresh = await checkBook(path);
      if (!fresh.ok) throw new Error(`Not verified: ${fresh.reason}`);
      await askCheck(fresh.mind.id);
      const freshTask = await task(agent, fresh.mind.id);
      expect(freshTask.sentences.some((each) => each.cell === "Vert!A2")).toBe(false);
      const b2Fresh = freshTask.sentences.find((each) => each.cell === "Vert!B2");
      const c2Fresh = freshTask.sentences.find((each) => each.cell === "Vert!C2");
      const b3Fresh = freshTask.sentences.find(
        (each) => each.text === "200" && each.column === "2026",
      );
      const c3Fresh = freshTask.sentences.find(
        (each) => each.text === "300" && each.column === "2027",
      );
      expect(b3Fresh).toMatchObject({ n: 4, text: "200", cell: "Vert!B3", column: "2026" });
      expect(c3Fresh).toMatchObject({ n: 5, text: "300", cell: "Vert!C3", column: "2027" });
      if (!b2Fresh || !c2Fresh || !b3Fresh || !c3Fresh) {
        throw new Error("Expected Vert cells missing.");
      }
      const schedCite = await citeQuote(
        "Year 2026 200 2027 350",
        "Year 2026 is 200 and year 2027 is 350. Rent is 14000.",
      );
      const freshDone = structured<Reported>(
        await report(agent, fresh.mind.id, freshTask.task, [
          { n: 1, verdict: "nothing to check" },
          { n: b2Fresh.n, verdict: "supported", cites: [schedCite] },
          { n: c2Fresh.n, verdict: "supported", cites: [schedCite] },
          { n: b3Fresh.n, verdict: "supported", cites: [schedCite] },
          {
            n: c3Fresh.n,
            verdict: "contradicted",
            cites: [schedCite],
            explanation: "2027 is 350.",
            change: { replace: "300", with: "350" },
          },
        ]),
      );
      expect(freshDone).toMatchObject({ marked: 4, unreported: [], next: COUNTED });
      const freshClient = await connectToMind(core, fresh.mind.id);
      const freshClaims = await shownClaimsOf(fresh.mind.id, freshClient);
      expect(freshClaims.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["14000", "supported"],
        ["14000", "supported"],
        ["200", "supported"],
        ["300", "contradicted"],
      ]);
      const c3Claim = freshClaims[3];
      if (!c3Claim) throw new Error("C3 claim missing.");
      expect(tableRowsOf(applyPlaced(readMind(freshClient), c3Claim))[2]).toEqual([
        "",
        "200",
        "350",
      ]);
    });

    it("emits col-0 cells for the model to judge while keeping covered merge cells out, and sends crisp cell guidance with unchanged main line 69 (#3920)", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv(
          "# Lease\n\nAnnual harbour rent is 14000 in Q1. Total operating expenses are 100 in Q1 and 500 in FY.\n",
        );
      const inline = (ref: string, words: string) =>
        `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
      const xlsx = xlsxPackage({
        sheets: [
          {
            name: "Schedule",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Topic")}${inline("B1", "Label")}${inline("C1", "Q1")}${inline("D1", "Q2")}${inline("E1", "Q3")}${inline("F1", "Q4")}${inline("G1", "FY")}</row>`,
              `<row r="2">${inline("A2", "This row records annual harbour rent under the lease.")}<c r="C2"><v>14000</v></c></row>`,
              `<row r="3">${inline("A3", "Total operating expenses (draft)")}<c r="C3"><v>100</v></c><c r="G3"><v>500</v></c></row>`,
              `<row r="4">${inline("A4", "Preliminary working schedule for internal committee review")}</row>`,
              `<row r="5">${inline("A5", "Note")}${inline("B5", "This note explains the internal drafting status and makes no claim about the Documents.")}</row>`,
              `<row r="8">${inline("A8", "Classification")}${inline("B8", "Internal working label")}</row>`,
              "</sheetData>",
              '<mergeCells count="3"><mergeCell ref="A3:B3"/><mergeCell ref="A4:G4"/><mergeCell ref="B8:C8"/></mergeCells>',
            ].join(""),
          },
        ],
      });
      const path = await writeSourceFile(sources, "LabelsAndMerges.xlsx", xlsx);
      const verified = await checkBook(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const wbTask = structured<Task & { sheets?: string[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      // SHOULD FIX 1: main's line 69 restored cleanly (no lists of kinds), crisp line 70 with cell.
      expect(wbTask.how).toContain("an item with `cell` is one cell of its sheet");
      expect(wbTask.how).toContain("only labels its row or notes the file itself");
      expect(wbTask.how).not.toContain("whether a short phrase, a merged label or a full sentence");
      expect(wbTask.how).not.toContain("every cell on that row is nothing to check");
      expect(wbTask.how).not.toContain("a drafting or review notice");
      expect(wbTask.how).not.toContain("an internal cross-reference");
      expect(wbTask.sheets?.join("\n")).toContain(
        "Preliminary working schedule for internal committee review",
      );
      // Every non-empty cell emits (including col A) but a row label of two words or fewer (Note,
      // Classification, #3506), while covered merge cells (B3, B4:G4, C8) do not.
      expect(wbTask.sentences).toMatchObject([
        { n: 1, text: "Schedule" },
        {
          n: 2,
          text: "This row records annual harbour rent under the lease.",
          cell: "Schedule!A2",
          column: "Topic",
        },
        {
          n: 3,
          text: "14000",
          cell: "Schedule!C2",
          row: "This row records annual harbour rent under the lease.",
          column: "Q1",
        },
        { n: 4, text: "Total operating expenses (draft)", cell: "Schedule!A3", column: "Topic" },
        {
          n: 5,
          text: "100",
          cell: "Schedule!C3",
          row: "Total operating expenses (draft)",
          column: "Q1",
        },
        {
          n: 6,
          text: "500",
          cell: "Schedule!G3",
          row: "Total operating expenses (draft)",
          column: "FY",
        },
        {
          n: 7,
          text: "Preliminary working schedule for internal committee review",
          cell: "Schedule!A4",
          column: "Topic",
        },
        {
          n: 8,
          text: "This note explains the internal drafting status and makes no claim about the Documents.",
          cell: "Schedule!B5",
          row: "Note",
          column: "Label",
        },
        {
          n: 9,
          text: "Internal working label",
          cell: "Schedule!B8",
          row: "Classification",
          column: "Label",
        },
      ]);

      const rentCite = await citeQuote(
        "Annual harbour rent 14000",
        "Annual harbour rent is 14000 in Q1.",
      );
      const opexCite = await citeQuote(
        "Total operating expenses 100 500",
        "Total operating expenses are 100 in Q1 and 500 in FY.",
      );
      const reported = structured<Reported>(
        await report(agent, mindId, wbTask.task, [
          { n: 1, verdict: "nothing to check" },
          { n: 2, verdict: "nothing to check" },
          { n: 3, verdict: "supported", cites: [rentCite] },
          { n: 4, verdict: "nothing to check" },
          { n: 5, verdict: "supported", cites: [opexCite] },
          { n: 6, verdict: "supported", cites: [opexCite] },
          { n: 7, verdict: "nothing to check" },
          { n: 8, verdict: "nothing to check" },
          { n: 9, verdict: "nothing to check" },
        ]),
      );
      expect(reported).toMatchObject({ marked: 3, unreported: [], next: COUNTED });

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      expect(claims.map((each) => each.sentence.text)).toEqual(["14000", "100", "500"]);

      await askCheck(mindId);
      const done = structured<
        Task & { checked?: { canBeCited: number; needLook: number; notChecked: number } }
      >(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      expect(done.sentences).toEqual([]);
      expect(done.checked).toMatchObject({ canBeCited: 3 });
      expect(done.checked?.needLook).toBeUndefined();
      expect(done.checked?.notChecked).toBeUndefined();

      const docs = await core.listDocuments();
      const verification = verificationOf(client.doc);
      const health = noteHealth(readMind(client), {
        claims,
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification?.workbook ?? null,
        verification: verification ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(health.toCheck).toEqual([]);
    });

    it("partial per-cell check on an empty-col-0 row keeps unmarked sibling C3 in noteHealth.toCheck (#3920)", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv("# Schedule\n\nYear 2026 is 200 and year 2027 is 300. Rent is 14000.\n");
      const inline = (ref: string, words: string) =>
        `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
      const verticalMergeXlsx = xlsxPackage({
        sheets: [
          {
            name: "Vert",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Item")}${inline("B1", "2026")}${inline("C1", "2027")}</row>`,
              `<row r="2">${inline("A2", "Rent")}<c r="B2"><v>14000</v></c><c r="C2"><v>14000</v></c></row>`,
              `<row r="3"><c r="B3"><v>200</v></c><c r="C3"><v>300</v></c></row>`,
              "</sheetData>",
              '<mergeCells count="1"><mergeCell ref="A2:A3"/></mergeCells>',
            ].join(""),
          },
        ],
      });
      const path = await writeSourceFile(sources, "VertEdge.xlsx", verticalMergeXlsx);
      const schedCite = await citeQuote(
        "Year 2026 200 2027 300",
        "Year 2026 is 200 and year 2027 is 300. Rent is 14000.",
      );

      const fresh = await checkBook(path);
      if (!fresh.ok) throw new Error(`Not verified: ${fresh.reason}`);
      await askCheck(fresh.mind.id);
      const freshTask = await task(agent, fresh.mind.id);
      const partialFresh = structured<Reported>(
        await report(agent, fresh.mind.id, freshTask.task, [
          { n: 1, verdict: "nothing to check" },
          { n: 2, verdict: "supported", cites: [schedCite] },
          { n: 3, verdict: "supported", cites: [schedCite] },
          { n: 4, verdict: "supported", cites: [schedCite] },
        ]),
      );
      expect(partialFresh.unreported).toEqual([5]);

      const freshClient = await connectToMind(core, fresh.mind.id);
      const freshClaims = await shownClaimsOf(fresh.mind.id, freshClient);
      const docs = await core.listDocuments();
      const freshVerification = verificationOf(freshClient.doc);
      const health = noteHealth(readMind(freshClient), {
        claims: freshClaims,
        skipped: new Set(mindCheckOf(freshClient.doc)?.skipped ?? []),
        workbook: freshVerification?.workbook ?? null,
        verification: freshVerification ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(health.toCheck).toHaveLength(1);
    });

    it("skipping a workbook sheet heading does not hide an unchecked table cell with the same raw text in noteHealth or readRecord (#3920)", async () => {
      const { core, folder, sources, agent, askCheck, checkBook, shownClaimsOf } =
        await workbookEnv("# Report\n\nOverview status is Annual revenue summary.\n");
      const inline = (ref: string, words: string) =>
        `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
      const xlsx = xlsxPackage({
        sheets: [
          {
            name: "Annual revenue summary",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Topic")}${inline("B1", "Status")}</row>`,
              `<row r="2">${inline("A2", "Overview")}${inline("B2", "Annual revenue summary")}</row>`,
              "</sheetData>",
            ].join(""),
          },
        ],
      });
      const path = await writeSourceFile(sources, "SameTextSkip.xlsx", xlsx);
      const verified = await checkBook(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      expect(given.sentences).toMatchObject([
        { n: 1, text: "Annual revenue summary" },
        {
          n: 2,
          text: "Annual revenue summary",
          cell: "Annual revenue summary!B2",
          row: "Overview",
          column: "Status",
        },
      ]);
      // Skip ONLY the sheet heading ("Annual revenue summary"), leaving table cell B2 unchecked.
      const partial = structured<Reported>(
        await report(agent, mindId, given.task, [{ n: 1, verdict: "nothing to check" }]),
      );
      expect(partial.unreported).toEqual([2]);

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      const docs = await core.listDocuments();
      const verification = verificationOf(client.doc);
      const health = noteHealth(readMind(client), {
        claims,
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification?.workbook ?? null,
        verification: verification ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(health.toCheck).toHaveLength(1);

      const record = readRecord({
        fragment: client.doc.getXmlFragment("blocks"),
        language: "en",
        documents: docs,
        kept: [],
        folderId: folder.id,
        title: "",
        t: (key, params) => translate("en", key, params),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
      });
      expect(record.notChecked).toBe(1);
    });

    it("BLOCKING 1 & 2 + Should-fix 1: col-A Findings claims, mixed-row formulas, and non-formula text claims on formula-only rows emit, mark independently, and accept changes cleanly while formula-only formulas stay excluded (#3920)", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv(
          [
            "# Audit",
            "",
            "Supplier holds ISO 9001 certification per Audit report p.4.",
            "Revenue base is 100 and adjusted revenue is 110.",
            "The totals were approved by the audit committee.",
          ].join("\n"),
        );
      const book = new WorkbookBuilder();
      book
        .sheet("Findings")
        .text("A1", "Finding")
        .text("B1", "Source")
        .text("A2", "Supplier holds ISO 27001 certification")
        .text("B2", "Audit report p.4");
      book
        .sheet("Model")
        .text("A1", "Line")
        .text("B1", "Base")
        .text("C1", "Adjusted")
        .text("D1", "Signoff")
        .text("A2", "Revenue")
        .number("B2", 100)
        .formula("C2", "B2*1.1", 110)
        .text("A3", "Total")
        .formula("B3", "B2", 100)
        .formula("C3", "C2", 110)
        .text("D3", "Approved by the board");
      const path = await writeSourceFile(sources, "FindingsAndMixed.xlsx", book.xlsx());
      const verified = await checkBook(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const findingA2 = given.sentences.find((each) => each.cell === "Findings!A2");
      const sourceB2 = given.sentences.find((each) => each.cell === "Findings!B2");
      const revB2 = given.sentences.find((each) => each.cell === "Model!B2");
      const revC2 = given.sentences.find((each) => each.cell === "Model!C2");
      const totalSignoffD3 = given.sentences.find((each) => each.cell === "Model!D3");
      expect(findingA2).toMatchObject({
        text: "Supplier holds ISO 27001 certification",
        cell: "Findings!A2",
        column: "Finding",
      });
      expect(sourceB2).toMatchObject({
        text: "Audit report p.4",
        cell: "Findings!B2",
        row: "Supplier holds ISO 27001 certification",
        column: "Source",
      });
      // Mixed-row formula Model!C2 IS emitted; on the formula-only Total row, formulas (B3/C3) stay
      // excluded while non-formula text claim Model!D3 ("Approved by the board") DOES emit.
      expect(revB2).toMatchObject({
        text: "100",
        cell: "Model!B2",
        row: "Revenue",
        column: "Base",
      });
      expect(revC2).toMatchObject({
        text: "110",
        cell: "Model!C2",
        row: "Revenue",
        column: "Adjusted",
      });
      expect(totalSignoffD3).toMatchObject({
        text: "Approved by the board",
        cell: "Model!D3",
        row: "Total",
        column: "Signoff",
      });
      expect(given.sentences.some((each) => each.cell === "Model!B3")).toBe(false);
      expect(given.sentences.some((each) => each.cell === "Model!C3")).toBe(false);
      if (!findingA2 || !sourceB2 || !revB2 || !revC2 || !totalSignoffD3) {
        throw new Error("Expected cells missing.");
      }

      const certCite = await citeQuote(
        "Supplier holds ISO 9001",
        "Supplier holds ISO 9001 certification per Audit report p.4.",
      );
      const revCite = await citeQuote(
        "Revenue base 100 adjusted 110",
        "Revenue base is 100 and adjusted revenue is 110.",
      );
      const signoffCite = await citeQuote(
        "totals approved audit committee",
        "The totals were approved by the audit committee.",
      );
      const handled = new Set([findingA2.n, sourceB2.n, revB2.n, revC2.n, totalSignoffD3.n]);
      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          ...given.sentences
            .filter((each) => !handled.has(each.n))
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          {
            n: findingA2.n,
            verdict: "contradicted",
            cites: [certCite],
            explanation: "Supplier holds ISO 9001, not ISO 27001.",
            change: { replace: "ISO 27001", with: "ISO 9001" },
          },
          { n: sourceB2.n, verdict: "nothing to check" },
          { n: revB2.n, verdict: "supported", cites: [revCite] },
          { n: revC2.n, verdict: "supported", cites: [revCite] },
          {
            n: totalSignoffD3.n,
            verdict: "contradicted",
            cites: [signoffCite],
            explanation: "Totals were approved by the audit committee, not the board.",
            change: { replace: "board", with: "audit committee" },
          },
        ]),
      );
      expect(reported).toMatchObject({ marked: 4, unreported: [], next: COUNTED });

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      // Col-A mark stayed intact even though col B landed after it, and D3 landed on formula-only row.
      expect(claims.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["Supplier holds ISO 27001 certification", "contradicted"],
        ["100", "supported"],
        ["110", "supported"],
        ["Approved by the board", "contradicted"],
      ]);
      const colAClaim = claims[0];
      const signoffClaim = claims[3];
      if (!colAClaim || !signoffClaim) throw new Error("Expected claims missing.");
      expect(tableRowsOf(applyPlaced(readMind(client), colAClaim))[1]).toEqual([
        "Supplier holds ISO 9001 certification",
        "Audit report p.4",
      ]);
      const afterSignoff = applyPlaced(readMind(client), signoffClaim);
      const signoffBlocks: JSONContent[] = afterSignoff.toJSON().content ?? [];
      const modelTable = signoffBlocks.filter((node) => node.type === "table")[1];
      const modelRow3 = (modelTable?.content?.[2]?.content ?? []).map((cell) =>
        (cell.content?.[0]?.content ?? []).map((n) => n.text ?? "").join(""),
      );
      expect(modelRow3).toEqual(["Total", "100", "110", "Approved by the audit committee"]);
    });

    it("BLOCKING 3 & 4 + SHOULD FIX 2: live sheets on re-check, qualifier/unit/indented-label/skipped-year invalidation, two-phase land, partial mid-row stability, and blockId+occurrence skip isolation (#3920)", async () => {
      const { core, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv(
          [
            "# Financial Report",
            "",
            "Revenue in 2025 is £110m (not £110k). Cost of sales is 110. Budget Q1 is 100 and Actual Q1 is 100.",
          ].join("\n"),
        );
      const inline = (ref: string, words: string) =>
        `<c r="${ref}" t="inlineStr"><is><t>${words}</t></is></c>`;
      const book = xlsxPackage({
        sheets: [
          {
            name: "Units",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Item")}${inline("B1", "Amount")}${inline("C1", "Unit")}</row>`,
              `<row r="2">${inline("A2", "Revenue")}<c r="B2"><v>110</v></c>${inline("C2", "£k")}</row>`,
              `<row r="3"><c r="A3"><v>2025</v></c><c r="B3"><v>110</v></c></row>`,
              `<row r="4">${inline("B4", "Cost of sales")}<c r="C4"><v>110</v></c></row>`,
              "</sheetData>",
            ].join(""),
          },
          {
            name: "Budget",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Line")}${inline("B1", "Q1")}${inline("C1", "Q2")}</row>`,
              `<row r="2">${inline("A2", "Revenue")}<c r="B2"><v>100</v></c><c r="C2"><v>150</v></c></row>`,
              "</sheetData>",
            ].join(""),
          },
          {
            name: "Actual",
            xml: [
              "<sheetData>",
              `<row r="1">${inline("A1", "Line")}${inline("B1", "Q1")}</row>`,
              `<row r="2">${inline("A2", "Revenue")}<c r="B2"><v>100</v></c></row>`,
              "</sheetData>",
            ].join(""),
          },
        ],
      });
      const path = await writeSourceFile(sources, "UnitsAndSheets.xlsx", book);
      const verified = await checkNote(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = structured<Task & { sheets?: string[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const revAmount = given.sentences.find((each) => each.cell === "Units!B2");
      const revUnit = given.sentences.find((each) => each.cell === "Units!C2");
      const yearA3 = given.sentences.find((each) => each.cell === "Units!A3");
      const yearAmount = given.sentences.find((each) => each.cell === "Units!B3");
      const cosAmount = given.sentences.find((each) => each.cell === "Units!C4");
      const budgetB2 = given.sentences.find((each) => each.cell === "Budget!B2");
      const budgetC2 = given.sentences.find((each) => each.cell === "Budget!C2");
      const actualB2 = given.sentences.find((each) => each.cell === "Actual!B2");
      expect(cosAmount).toMatchObject({
        text: "110",
        cell: "Units!C4",
        row: "Cost of sales",
        column: "Unit",
      });
      expect(budgetB2).toMatchObject({
        text: "100",
        cell: "Budget!B2",
        row: "Revenue",
        column: "Q1",
      });
      expect(actualB2).toMatchObject({
        text: "100",
        cell: "Actual!B2",
        row: "Revenue",
        column: "Q1",
      });
      if (
        !revAmount ||
        !revUnit ||
        !yearA3 ||
        !yearAmount ||
        !cosAmount ||
        !budgetB2 ||
        !budgetC2 ||
        !actualB2
      ) {
        throw new Error("Expected workbook cells missing.");
      }

      const finCite = await citeQuote(
        "Revenue 2025 110m Cost of sales 110",
        "Revenue in 2025 is £110m (not £110k). Cost of sales is 110. Budget Q1 is 100 and Actual Q1 is 100.",
      );
      // Partial mid-row check on Budget (Budget!B2 skipped as nothing-to-check, Budget!C2 left unreported,
      // Actual!B2 marked supported -> skipping Budget!B2 "100" must NOT skip Actual!B2 "100"!).
      // Also mark Units!B2 BEFORE Units!A3 (skipped) and Units!C2 to test two-phase stamping in land!
      const handled = new Set([
        revAmount.n,
        revUnit.n,
        yearA3.n,
        yearAmount.n,
        cosAmount.n,
        budgetB2.n,
        budgetC2.n,
        actualB2.n,
      ]);
      const revenueResult = {
        n: revAmount.n,
        verdict: "contradicted",
        cites: [finCite],
        explanation: "At £k scale, £110m would be 110,000.",
        change: { replace: "110", with: "110,000" },
      };
      const batch1 = structured<Reported>(
        await report(agent, mindId, given.task, [
          ...given.sentences
            .filter((each) => !handled.has(each.n))
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          revenueResult,
          {
            n: revUnit.n,
            verdict: "contradicted",
            cites: [finCite],
            explanation: "Revenue is in £m, not £k.",
            change: { replace: "£k", with: "£m" },
          },
          // Mark B3 BEFORE A3 is skipped in the same batch: two-phase stamping MUST include A3 in B3's basis!
          { n: yearAmount.n, verdict: "supported", cites: [finCite] },
          { n: yearA3.n, verdict: "nothing to check" },
          { n: cosAmount.n, verdict: "supported", cites: [finCite] },
          // Skip Budget!B2 ("100"): must NOT hide Actual!B2 ("100")! Leave Budget!C2 unreported.
          { n: budgetB2.n, verdict: "nothing to check" },
          { n: actualB2.n, verdict: "supported", cites: [finCite] },
        ]),
      );
      expect(batch1.unreported).toEqual([revAmount.n, budgetC2.n]);
      // The quote gives 110 too, so it is asked again once, and says the same.
      const again = structured<Reported>(await report(agent, mindId, given.task, [revenueResult]));
      expect(again.unreported).toEqual([budgetC2.n]);

      // Two-phase land: all 5 landed marks MUST start standing (not needs-recheck).
      const client = await connectToMind(core, mindId);
      const claimsAfterBatch1 = await shownClaimsOf(mindId, client);
      expect(claimsAfterBatch1.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["110", "contradicted"],
        ["£k", "contradicted"],
        ["110", "supported"],
        ["110", "supported"],
        ["100", "supported"],
      ]);

      // Call 2: land Budget!C2 (partial mid-row completion) -> existing marks stay standing!
      const task2 = await task(agent, mindId);
      expect(task2.sentences).toMatchObject([
        { n: 1, text: "150", cell: "Budget!C2", row: "Revenue", column: "Q2" },
      ]);
      await report(agent, mindId, task2.task, [{ n: 1, verdict: "supported", cites: [finCite] }]);
      await client.settled();

      // 1) Accept Units!C2 (£k -> £m): MUST immediately flip Units!B2 (110) to needs-recheck,
      // AND next check_mind_yourself MUST send LIVE sheets ("Row 2: Revenue | 110 | £m")!
      const blocks = client.doc.getXmlFragment("blocks");
      const editCellText = (oldText: string, newText: string, cellRef: string) => {
        const ver = verificationOf(client.doc);
        const cells = ver?.workbook?.cells ?? {};
        const target = everySentence(blocks, { headings: true }).find(
          (each) => each.text === oldText && cells[each.blockId] === cellRef,
        );
        const textNode = target?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error(`Cell ${cellRef} missing.`);
        const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
        const attrs = delta[0]?.attributes;
        textNode.delete(0, textNode.length);
        textNode.insert(0, newText, attrs);
      };

      client.doc.transact(() => {
        editCellText("£k", "£m", "Units!C2");
      });
      await client.settled();

      const afterUnitAccept = await shownClaimsOf(mindId, client);
      const unitsB2After = afterUnitAccept.find(
        (each) => each.sentence.text === "110" && each.check.change?.with === "110,000",
      );
      expect(unitsB2After?.shown).toEqual({ state: "needs-recheck", why: "context" });

      await askCheck(mindId);
      const liveRecheck = structured<Task & { sheets?: string[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(liveRecheck.sheets?.join("\n")).toContain("Units!2: Revenue | 110 | £m");
      expect(liveRecheck.sheets?.join("\n")).not.toContain("Units!2: Revenue | 110 | £k");
      expect(liveRecheck.sentences.map((each) => each.cell)).toEqual(["Units!B2", "Units!C2"]);

      // 2) Edit skipped numeric year Units!A3 (2025 -> 2026) -> invalidates Units!B3 AND re-enables Units!A3!
      // 3) Rename indented row label Units!B4 (Cost of sales -> Other income) -> invalidates Units!C4!
      // 4) Edit skipped Budget!B2 (100 -> 250) -> re-enables Budget!B2 while keeping Actual!B2 standing!
      // 5) Type a new unit ("£m") into previously-empty cell Units!C3 -> invalidates Units!B3 too;
      //    verify independently on Actual!B2 by typing into empty cell or checking Budget!C2 stays standing!
      client.doc.transact(() => {
        editCellText("2025", "2026", "Units!A3");
        editCellText("Cost of sales", "Other income", "Units!B4");
        editCellText("100", "250", "Budget!B2");
      });
      await client.settled();

      const afterEdits = await shownClaimsOf(mindId, client);
      const verNow = verificationOf(client.doc);
      const cellOfClaim = (claim: (typeof afterEdits)[number]) => {
        const mark = markedSentences(blocks).find((each) => each.check.id === claim.check.id);
        const blockId = mark?.element.getAttribute(BLOCK_ID_ATTRIBUTE);
        return typeof blockId === "string" ? verNow?.workbook?.cells?.[blockId] : undefined;
      };
      // Under file-alone framing (#3920), editing Budget!B2 (100 -> 250) withdraws Budget!B2's own
      // skip while leaving headed numeric sibling Budget!C2 and other-sheet Actual!B2 standing.
      expect(afterEdits.map((each) => [cellOfClaim(each), each.shown.state])).toEqual([
        ["Units!B2", "needs-recheck"],
        ["Units!C2", "needs-recheck"],
        ["Units!B3", "needs-recheck"],
        ["Units!C4", "needs-recheck"],
        ["Budget!C2", "supported"],
        ["Actual!B2", "supported"],
      ]);

      // 5) Typing a unit qualifier ("£m") into a previously empty unmarked cell beside Units!B3
      // (after restoring Units!A3 to 2025 so Units!B3 returns to supported) immediately flips Units!B3 to needs-recheck.
      client.doc.transact(() => {
        editCellText("2026", "2025", "Units!A3");
      });
      await client.settled();
      const restoredB3 = (await shownClaimsOf(mindId, client)).find(
        (each) => cellOfClaim(each) === "Units!B3",
      );
      expect(restoredB3?.shown.state).toBe("supported");
      client.doc.transact(() => {
        const ver = verificationOf(client.doc);
        const cells = ver?.workbook?.cells ?? {};
        const c3Id = Object.entries(cells).find(([, ref]) => ref === "Units!C3")?.[0];
        if (!c3Id) throw new Error("Units!C3 block id missing.");
        let c3Para: Y.XmlElement | null = null;
        for (const node of blocks.createTreeWalker(() => true)) {
          if (node instanceof Y.XmlElement && node.getAttribute(BLOCK_ID_ATTRIBUTE) === c3Id) {
            c3Para = node;
            break;
          }
        }
        if (!c3Para) throw new Error("Units!C3 paragraph missing.");
        const textNode = new Y.XmlText("£m");
        c3Para.insert(0, [textNode]);
      });
      await client.settled();
      const afterTypedUnit = (await shownClaimsOf(mindId, client)).find(
        (each) => cellOfClaim(each) === "Units!B3",
      );
      expect(afterTypedUnit?.shown).toEqual({ state: "needs-recheck", why: "context" });
      // Restore Units!A3 to 2026 and clear Units!C3 for the remaining assertions.
      client.doc.transact(() => {
        editCellText("2025", "2026", "Units!A3");
        editCellText("£m", "", "Units!C3");
      });
      await client.settled();

      await askCheck(mindId);
      const afterEditTask = structured<Task & { sheets?: string[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(afterEditTask.sentences.map((each) => each.cell)).toEqual([
        "Units!B2",
        "Units!C2",
        "Units!A3",
        "Units!B3",
        "Units!C4",
        "Budget!B2",
      ]);
      expect(afterEditTask.sheets?.join("\n")).toContain("Units!3: 2026 | 110");
      expect(afterEditTask.sheets?.join("\n")).toContain("Units!4:  | Other income | 110");
      expect(afterEditTask.sheets?.join("\n")).toContain("Budget!2: Revenue | 250 | 150");
    });

    it("P1-1, P1-2, and O(N) perf: preserves fresh col-A marks across calls, keeps Call-1 marks standing with Accept live when Call 2 skips numeric year sibling, and lands 300 cells linearly (#3920)", async () => {
      const { core, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv(
          [
            "# Audit",
            "",
            "Supplier holds ISO 27001 certification; Audit report confirms 99%.",
            "Year 2025 revenue is 110 and target is 180.",
            "Every metric value in the schedule is 42.",
          ].join("\n"),
        );

      // P1-1 + P1-2 workbook: Findings col-A claim + numeric year row 2025 | 110 | 150.
      const book = new WorkbookBuilder();
      book
        .sheet("Audit")
        .text("A1", "ColA")
        .text("B1", "ColB")
        .text("C1", "ColC")
        .text("A2", "Supplier holds ISO 27001 certification")
        .text("B2", "Audit report confirms 99%")
        .number("A3", 2025)
        .number("B3", 110)
        .number("C3", 150);
      const path = await writeSourceFile(sources, "PartialChecks.xlsx", book.xlsx());
      const verified = await checkNote(path);
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const t1 = await task(agent, mindId);
      const a2 = t1.sentences.find((each) => each.cell === "Audit!A2");
      const b2 = t1.sentences.find((each) => each.cell === "Audit!B2");
      const a3 = t1.sentences.find((each) => each.cell === "Audit!A3");
      const b3 = t1.sentences.find((each) => each.cell === "Audit!B3");
      const c3 = t1.sentences.find((each) => each.cell === "Audit!C3");
      if (!a2 || !b2 || !a3 || !b3 || !c3) throw new Error("Expected Audit cells missing.");

      const certCite = await citeQuote(
        "Supplier holds ISO 27001",
        "Supplier holds ISO 27001 certification; Audit report confirms 99%.",
      );
      const revCite = await citeQuote(
        "Year 2025 revenue 110 target 180",
        "Year 2025 revenue is 110 and target is 180.",
      );

      // Call 1: mark A2 (col-A claim), B3 (supported), C3 (contradicted); leave B2 and numeric A3 unreported.
      await report(agent, mindId, t1.task, [
        { n: 1, verdict: "nothing to check" },
        { n: a2.n, verdict: "supported", cites: [certCite] },
        { n: b3.n, verdict: "supported", cites: [revCite] },
        {
          n: c3.n,
          verdict: "contradicted",
          cites: [revCite],
          explanation: "Target is 180, not 150.",
          change: { replace: "150", with: "180" },
        },
      ]);

      // Call 2: land B2 (supported) and skip numeric A3 (nothing to check).
      // P1-1: A2's fresh col-A mark MUST NOT be wiped even if B2 is edited later.
      // P1-2: B3 and C3 MUST stay supported / contradicted (NOT needs-recheck!) with C3 Accept live.
      const t2 = await task(agent, mindId);
      const b2Next = t2.sentences.find((each) => each.cell === "Audit!B2");
      const a3Next = t2.sentences.find((each) => each.cell === "Audit!A3");
      if (!b2Next || !a3Next) throw new Error("Expected remaining Audit cells missing.");
      await report(agent, mindId, t2.task, [
        { n: b2Next.n, verdict: "supported", cites: [certCite] },
        { n: a3Next.n, verdict: "nothing to check" },
      ]);

      const client = await connectToMind(core, mindId);
      const afterCall2 = await shownClaimsOf(mindId, client);
      expect(afterCall2.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["Supplier holds ISO 27001 certification", "supported"],
        ["Audit report confirms 99%", "supported"],
        ["110", "supported"],
        ["150", "contradicted"],
      ]);
      const c3Standing = afterCall2.find((each) => each.sentence.text === "150");
      if (!c3Standing) throw new Error("C3 claim missing.");
      expect(placeChange(EditorState.create({ doc: readMind(client) }), c3Standing).ok).toBe(true);

      // Edit B2 ("Audit report confirms 99%" -> "Audit report confirms 98%") and re-check ONLY B2:
      // A2 goes needs-recheck (qualifier sibling changed), and landing B2 MUST NOT delete A2's mark!
      const blocks = client.doc.getXmlFragment("blocks");
      client.doc.transact(() => {
        const b2Sentence = everySentence(blocks, { headings: true }).find(
          (each) => each.text === "Audit report confirms 99%",
        );
        const textNode = b2Sentence?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error("B2 text node missing.");
        const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
        textNode.delete(0, textNode.length);
        textNode.insert(0, "Audit report confirms 98%", delta[0]?.attributes);
      });
      await client.settled();

      await askCheck(mindId);
      const t3 = await task(agent, mindId);
      const b2Edit = t3.sentences.find((each) => each.cell === "Audit!B2");
      if (!b2Edit) throw new Error("Edited B2 missing from recheck task.");
      await report(agent, mindId, t3.task, [
        { n: b2Edit.n, verdict: "supported", cites: [certCite] },
      ]);
      const afterB2Only = await shownClaimsOf(mindId, client);
      expect(
        afterB2Only.some(
          (each) =>
            each.sentence.text === "Supplier holds ISO 27001 certification" &&
            each.shown.state === "needs-recheck",
        ),
      ).toBe(true);

      // Editing A3 ("2025" -> "2026") MUST flip BOTH B3 and C3 to needs-recheck and drop Accept on C3!
      client.doc.transact(() => {
        const a3Sentence = everySentence(blocks, { headings: true }).find(
          (each) => each.text === "2025",
        );
        const textNode = a3Sentence?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error("A3 text node missing.");
        textNode.delete(0, textNode.length);
        textNode.insert(0, "2026");
      });
      await client.settled();
      const afterA3Edit = await shownClaimsOf(mindId, client);
      const b3After = afterA3Edit.find((each) => each.sentence.text === "110");
      const c3After = afterA3Edit.find((each) => each.sentence.text === "150");
      expect(b3After?.shown).toEqual({ state: "needs-recheck", why: "context" });
      expect(c3After?.shown).toEqual({ state: "needs-recheck", why: "context" });
      if (!c3After) throw new Error("C3 after A3 edit missing.");
      expect(placeChange(EditorState.create({ doc: readMind(client) }), c3After)).toEqual({
        ok: false,
        why: "none",
      });

      // PERF: paging and landing a 4× larger workbook scales linearly rather than quadratically (#3920, #1741).
      const metricCite = await citeQuote(
        "metric value 42",
        "Every metric value in the schedule is 42.",
      );
      const runSizedWorkbook = async (rowCount: number, name: string) => {
        const book = new WorkbookBuilder();
        const sheet = book.sheet("Large");
        sheet
          .text("A1", "Item")
          .text("B1", "Q1")
          .text("C1", "Q2")
          .text("D1", "Q3")
          .text("E1", "Q4")
          .text("F1", "FY");
        for (let r = 2; r <= rowCount + 1; r++) {
          sheet
            .text(`A${r}`, `Metric ${r}`)
            .number(`B${r}`, 42)
            .number(`C${r}`, 42)
            .number(`D${r}`, 42)
            .number(`E${r}`, 42)
            .number(`F${r}`, 42);
        }
        const path = await writeSourceFile(sources, name, book.xlsx());
        const ver = await checkNote(path);
        if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
        await askCheck(ver.mind.id);
        const workbook = (await core.listDocuments()).find(
          (doc) => doc.name === name.replace(/\.xlsx$/, ""),
        );
        if (!workbook) throw new Error("Workbook missing.");

        // Bounded check_mind_yourself (#3941) pages a workbook across small results.
        let totalSentences = 0;
        let totalMarked = 0;
        let firstTaskReads: { sentences: number; marks: number } | undefined;
        let firstReportReads: { sentences: number; marks: number } | undefined;
        let batches = 0;
        let lastReport: Reported | null = null;
        const counted = async <T>(call: () => Promise<T>) => {
          const sentences = vi.spyOn(checkSentences, "everySentence");
          const marks = vi.spyOn(checkSentences, "markedSentences");
          try {
            const result = await call();
            const fromWorkbook = (blocks: Y.XmlFragment) =>
              blocks.doc !== null && verificationOf(blocks.doc)?.documentId === workbook.id;
            return {
              result,
              reads: {
                sentences: sentences.mock.calls.filter(([blocks]) => fromWorkbook(blocks)).length,
                marks: marks.mock.calls.filter(([blocks]) => fromWorkbook(blocks)).length,
              },
            };
          } finally {
            sentences.mockRestore();
            marks.mockRestore();
          }
        };
        while (batches < 20) {
          const taskRead = await counted(() => task(agent, ver.mind.id));
          const curTask = taskRead.result;
          firstTaskReads ??= taskRead.reads;
          expect(fitsSheetResultBound(curTask)).toBe(true);
          if (curTask.sentences.length === 0) break;
          batches += 1;
          totalSentences += curTask.sentences.length;

          const reportRead = await counted(async () =>
            structured<Reported>(
              await report(
                agent,
                ver.mind.id,
                curTask.task,
                curTask.sentences.map((each) =>
                  each.row
                    ? { n: each.n, verdict: "supported", cites: [metricCite] }
                    : { n: each.n, verdict: "nothing to check" },
                ),
              ),
            ),
          );
          const curReport = reportRead.result;
          firstReportReads ??= reportRead.reads;
          expect(curReport.unreported).toEqual([]);
          totalMarked += curReport.marked;
          lastReport = curReport;
          if (!curTask.more) break;
        }
        expect(totalSentences).toBe(rowCount * 6 + 1);
        expect(totalMarked).toBe(rowCount * 5);
        expect(lastReport).toMatchObject({
          unreported: [],
          next: batches > 1 ? COUNTED_PAGES : COUNTED,
        });
        return { firstTaskReads, firstReportReads };
      };

      const small = await runSizedWorkbook(18, "Small108.xlsx");
      const large = await runSizedWorkbook(72, "Large432.xlsx");
      for (const size of [small, large]) {
        expect(size.firstTaskReads?.sentences).toBeGreaterThan(0);
        expect(size.firstTaskReads?.sentences).toBeLessThanOrEqual(2);
        expect(size.firstTaskReads?.marks).toBeLessThanOrEqual(3);
        expect(size.firstReportReads?.sentences).toBeLessThanOrEqual(4);
        expect(size.firstReportReads?.marks).toBeLessThanOrEqual(10);
      }
    });

    it("Blocker 1: edit-during-check across unit cell, one-cell unit line, two-cell unit row, row label, and column header refuses report_check with NO mark and NO Accept (#3920)", async () => {
      const { core, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv("# Summary\n\nRevenue is 110 in £k and 110 in £m.\n");
      const revCite = await citeQuote("Revenue 110", "Revenue is 110 in £k and 110 in £m.");
      const CHANGED_MSG =
        "The note changed after check_mind_yourself gave its sentences. Call check_mind_yourself again, then report.";

      const editCellByRef = (
        client: Awaited<ReturnType<typeof connectToMind>>,
        cellRef: string,
        newText: string,
      ) => {
        const blocks = client.doc.getXmlFragment("blocks");
        const cells = verificationOf(client.doc)?.workbook?.cells ?? {};
        const targetId = Object.entries(cells).find(([, ref]) => ref === cellRef)?.[0];
        if (!targetId) throw new Error(`Cell ${cellRef} blockId missing.`);
        client.doc.transact(() => {
          for (const node of blocks.createTreeWalker(() => true)) {
            if (
              node instanceof Y.XmlElement &&
              node.getAttribute(BLOCK_ID_ATTRIBUTE) === targetId
            ) {
              const textNode = node.toArray()[0];
              if (!(textNode instanceof Y.XmlText))
                throw new Error(`Cell ${cellRef} text missing.`);
              const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
              textNode.delete(0, textNode.length);
              textNode.insert(0, newText, delta[0]?.attributes);
              return;
            }
          }
          throw new Error(`Cell ${cellRef} element missing.`);
        });
      };

      // Case 1 (exact CEO sequence): Revenue | 120 | £k, £k already skipped -> task holds only B ->
      // User edits C to £m while AI works -> report_check for B refused as changed, NO mark, NO Accept,
      // next task draws BOTH B and C.
      {
        const book = new WorkbookBuilder();
        book
          .sheet("S")
          .text("A1", "Item")
          .text("B1", "2025")
          .text("C1", "Unit")
          .text("A2", "Revenue")
          .number("B2", 120)
          .text("C2", "£k");
        const path = await writeSourceFile(sources, "B1-UnitCell.xlsx", book.xlsx());
        const ver = await checkNote(path);
        if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
        const mindId = ver.mind.id;
        await askCheck(mindId);
        const prep = await task(agent, mindId);
        const b2Prep = prep.sentences.find((each) => each.cell === "S!B2");
        if (!b2Prep) throw new Error("S!B2 missing.");
        // Skip title and C2 ("£k") so the next task hands out ONLY S!B2.
        await report(
          agent,
          mindId,
          prep.task,
          prep.sentences
            .filter((each) => each.n !== b2Prep.n)
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
        );

        const given = await task(agent, mindId);
        expect(given.sentences).toMatchObject([
          { n: 1, text: "120", cell: "S!B2", row: "Revenue", column: "2025" },
        ]);

        const client = await connectToMind(core, mindId);
        editCellByRef(client, "S!C2", "£m");
        await client.settled();

        expect(
          refusal(
            await report(agent, mindId, given.task, [
              {
                n: 1,
                verdict: "contradicted",
                cites: [revCite],
                explanation: "Revenue is 110.",
                change: { replace: "120", with: "110" },
              },
            ]),
          ),
        ).toBe(CHANGED_MSG);

        // NO mark on B2 and NO Accept offered!
        expect(await shownClaimsOf(mindId, client)).toEqual([]);

        // Next task draws BOTH B2 ("120") and edited C2 ("£m"); A2 only labels its row (#3506).
        await askCheck(mindId);
        const nextTask = await task(agent, mindId);
        expect(nextTask.sentences.map((each) => [each.cell, each.text])).toEqual([
          ["S!B2", "120"],
          ["S!C2", "£m"],
        ]);
      }

      // Cases 2-5: one-cell unit line, two-cell unit row, row label, column header edited during check.
      const cases: {
        name: string;
        build: (book: WorkbookBuilder) => void;
        editRef: string;
        editTo: string;
        targetCell: string;
        skipRefs: string[];
      }[] = [
        {
          name: "one-cell-unit-line",
          build: (book) => {
            book
              .sheet("S")
              .text("A1", "Item")
              .text("B1", "2025")
              .text("A2", "All figures in £k")
              .text("A3", "Revenue")
              .number("B3", 120);
          },
          editRef: "S!A2",
          editTo: "All figures in £m",
          targetCell: "S!B3",
          skipRefs: ["S!A2"],
        },
        {
          name: "two-cell-unit-row",
          build: (book) => {
            book
              .sheet("S")
              .text("A1", "Item")
              .text("B1", "2025")
              .text("A2", "Units")
              .text("B2", "£ thousands")
              .text("A3", "Revenue")
              .number("B3", 120);
          },
          editRef: "S!B2",
          editTo: "£ millions",
          targetCell: "S!B3",
          skipRefs: ["S!B2"],
        },
        {
          name: "row-label",
          build: (book) => {
            book
              .sheet("S")
              .text("A1", "Item")
              .text("B1", "2025")
              .text("A2", "Revenue")
              .number("B2", 120);
          },
          editRef: "S!A2",
          editTo: "Cost of sales",
          targetCell: "S!B2",
          skipRefs: [],
        },
        {
          name: "column-header",
          build: (book) => {
            book
              .sheet("S")
              .text("A1", "Item")
              .text("B1", "2025")
              .text("A2", "Revenue")
              .number("B2", 120);
          },
          editRef: "S!B1",
          editTo: "2026",
          targetCell: "S!B2",
          skipRefs: [],
        },
      ];

      for (const spec of cases) {
        const book = new WorkbookBuilder();
        spec.build(book);
        const path = await writeSourceFile(sources, `B1-${spec.name}.xlsx`, book.xlsx());
        const ver = await checkNote(path);
        if (!ver.ok) throw new Error(`Not verified (${spec.name}): ${ver.reason}`);
        const mindId = ver.mind.id;
        await askCheck(mindId);
        const prep = await task(agent, mindId);
        const skipSet = new Set(spec.skipRefs);
        await report(
          agent,
          mindId,
          prep.task,
          prep.sentences
            .filter((each) => !each.cell || skipSet.has(each.cell))
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
        );
        const given = await task(agent, mindId);
        expect(given.sentences.map((each) => each.cell)).toEqual([spec.targetCell]);

        const client = await connectToMind(core, mindId);
        editCellByRef(client, spec.editRef, spec.editTo);
        await client.settled();

        expect(
          refusal(
            await report(agent, mindId, given.task, [
              {
                n: 1,
                verdict: "contradicted",
                cites: [revCite],
                explanation: "Revenue is 110.",
                change: { replace: "120", with: "110" },
              },
            ]),
          ),
        ).toBe(CHANGED_MSG);
        expect(await shownClaimsOf(mindId, client)).toEqual([]);
      }
    });

    it("Blocker 1 two-partial-call report: edit between Call 1 and Call 2 refuses Call 2 and flips Call 1's mark to needs-recheck without Accept or re-stamping (#3920)", async () => {
      const { core, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv("# Summary\n\nRevenue Q1 is 110 and Q2 is 140 in £ thousands.\n");
      const revCite = await citeQuote(
        "Revenue Q1 110 Q2 140",
        "Revenue Q1 is 110 and Q2 is 140 in £ thousands.",
      );
      const book = new WorkbookBuilder();
      book
        .sheet("P")
        .text("A1", "Item")
        .text("B1", "Q1")
        .text("C1", "Q2")
        .text("A2", "Units")
        .text("B2", "£ thousands")
        .text("A3", "Revenue")
        .number("B3", 120)
        .number("C3", 150);
      const path = await writeSourceFile(sources, "TwoPartialCalls.xlsx", book.xlsx());
      const ver = await checkNote(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const b3 = given.sentences.find((each) => each.cell === "P!B3");
      const c3 = given.sentences.find((each) => each.cell === "P!C3");
      if (!b3 || !c3) throw new Error("Expected P!B3/P!C3 missing.");

      // Call 1: skip framing/labels and land B3 (contradicted, 120 -> 110); leave C3 unreported.
      const call1 = structured<Reported>(
        await report(agent, mindId, given.task, [
          ...given.sentences
            .filter((each) => each.n !== b3.n && each.n !== c3.n)
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          {
            n: b3.n,
            verdict: "contradicted",
            cites: [revCite],
            explanation: "Q1 revenue is 110.",
            change: { replace: "120", with: "110" },
          },
        ]),
      );
      expect(call1).toMatchObject({ marked: 1, unreported: [c3.n] });

      const client = await connectToMind(core, mindId);
      const beforeEdit = await shownClaimsOf(mindId, client);
      expect(beforeEdit.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["120", "contradicted"],
      ]);
      const b3Standing = beforeEdit[0];
      if (!b3Standing) throw new Error("B3 standing mark missing.");
      expect(placeChange(EditorState.create({ doc: readMind(client) }), b3Standing).ok).toBe(true);
      const b3JudgedWithBefore = b3Standing.check.judgedWith;

      // User edits two-cell unit row P!B2 ("£ thousands" -> "£ millions") between Call 1 and Call 2!
      const blocks = client.doc.getXmlFragment("blocks");
      const cells = verificationOf(client.doc)?.workbook?.cells ?? {};
      const b2Id = Object.entries(cells).find(([, ref]) => ref === "P!B2")?.[0];
      if (!b2Id) throw new Error("P!B2 blockId missing.");
      client.doc.transact(() => {
        for (const node of blocks.createTreeWalker(() => true)) {
          if (node instanceof Y.XmlElement && node.getAttribute(BLOCK_ID_ATTRIBUTE) === b2Id) {
            const textNode = node.toArray()[0];
            if (!(textNode instanceof Y.XmlText)) throw new Error("P!B2 text missing.");
            textNode.delete(0, textNode.length);
            textNode.insert(0, "£ millions");
            break;
          }
        }
      });
      await client.settled();

      // Call 2 reports C3 on the original task: MUST be refused as changed, leaving NO mark on C3,
      // AND Call 1's mark on B3 MUST be needs-recheck with NO Accept and UNCHANGED judgedWith!
      expect(
        refusal(
          await report(agent, mindId, given.task, [
            {
              n: c3.n,
              verdict: "contradicted",
              cites: [revCite],
              explanation: "Q2 revenue is 140.",
              change: { replace: "150", with: "140" },
            },
          ]),
        ),
      ).toBe(
        "The note changed after check_mind_yourself gave its sentences. Call check_mind_yourself again, then report.",
      );

      const afterCall2 = await shownClaimsOf(mindId, client);
      expect(afterCall2.map((each) => [each.sentence.text, each.shown])).toEqual([
        ["120", { state: "needs-recheck", why: "context" }],
      ]);
      const b3After = afterCall2[0];
      if (!b3After) throw new Error("B3 mark missing.");
      expect(b3After.check.judgedWith).toEqual(b3JudgedWithBefore);
      expect(placeChange(EditorState.create({ doc: readMind(client) }), b3After)).toEqual({
        ok: false,
        why: "none",
      });
    });

    it("Blocker 2: ✓ / ✗ checklist cells emit, mark on the cell, and Accept cleanly replaces ✓ with ✗ (#3920)", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv(
          "# Compliance\n\nISO 27001 certification is not held. SOC 2 is not held.\n",
        );
      const book = new WorkbookBuilder();
      book
        .sheet("Checklist")
        .text("A1", "Certification")
        .text("B1", "Held")
        .text("A2", "ISO 27001")
        .text("B2", "✓")
        .text("A3", "SOC 2")
        .text("B3", "✗");
      const path = await writeSourceFile(sources, "Checklist.xlsx", book.xlsx());
      const ver = await checkBook(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const isoTick = given.sentences.find((each) => each.cell === "Checklist!B2");
      const socCross = given.sentences.find((each) => each.cell === "Checklist!B3");
      expect(isoTick).toMatchObject({
        text: "✓",
        cell: "Checklist!B2",
        row: "ISO 27001",
        column: "Held",
      });
      expect(socCross).toMatchObject({
        text: "✗",
        cell: "Checklist!B3",
        row: "SOC 2",
        column: "Held",
      });
      if (!isoTick || !socCross) throw new Error("Symbol cells missing.");

      const cite = await citeQuote(
        "ISO 27001 SOC 2 not held",
        "ISO 27001 certification is not held. SOC 2 is not held.",
      );
      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          ...given.sentences
            .filter((each) => each.n !== isoTick.n && each.n !== socCross.n)
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          {
            n: isoTick.n,
            verdict: "contradicted",
            cites: [cite],
            explanation: "ISO 27001 is not held.",
            change: { replace: "✓", with: "✗" },
          },
          { n: socCross.n, verdict: "supported", cites: [cite] },
        ]),
      );
      expect(reported).toMatchObject({ marked: 2, unreported: [], next: COUNTED });

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      expect(claims.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["✓", "contradicted"],
        ["✗", "supported"],
      ]);
      const tickClaim = claims[0];
      if (!tickClaim) throw new Error("Tick claim missing.");
      expect(tableRowsOf(applyPlaced(readMind(client), tickClaim))[1]).toEqual(["ISO 27001", "✗"]);

      await askCheck(mindId);
      expect((await task(agent, mindId)).sentences).toEqual([]);
      const docs = await core.listDocuments();
      const verification = verificationOf(client.doc);
      const health = noteHealth(readMind(client), {
        claims,
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification?.workbook ?? null,
        verification: verification ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(health.toCheck).toEqual([]);
    });

    it("Blocker 3: renaming row label from 'Prepared by' to 'Approved by' withdraws skip on 'Finance team', re-queues B2, and surfaces it in noteHealth and checkRecord (#3920)", async () => {
      const { core, folder, sources, agent, askCheck, checkNote, shownClaimsOf } =
        await workbookEnv("# Governance\n\nApproved by the Board.\n");
      const book = new WorkbookBuilder();
      book
        .sheet("Signoff")
        .text("A1", "Role")
        .text("B1", "Owner")
        .text("A2", "Prepared by")
        .text("B2", "Finance team");
      const path = await writeSourceFile(sources, "Signoff.xlsx", book.xlsx());
      const ver = await checkNote(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      await report(
        agent,
        mindId,
        given.task,
        given.sentences.map((each) => ({ n: each.n, verdict: "nothing to check" })),
      );
      await askCheck(mindId);
      expect((await task(agent, mindId)).sentences).toEqual([]);

      const client = await connectToMind(core, mindId);
      const docs = await core.listDocuments();
      const verification = verificationOf(client.doc);
      const beforeHealth = noteHealth(readMind(client), {
        claims: await shownClaimsOf(mindId, client),
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification?.workbook ?? null,
        verification: verification ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(beforeHealth.toCheck).toEqual([]);

      // User renames A2 from "Prepared by" to "Approved by".
      const blocks = client.doc.getXmlFragment("blocks");
      client.doc.transact(() => {
        const a2 = everySentence(blocks, { headings: true }).find(
          (each) => each.text === "Prepared by",
        );
        const textNode = a2?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error("A2 text missing.");
        textNode.delete(0, textNode.length);
        textNode.insert(0, "Approved by");
      });
      await client.settled();

      // B2 ("Finance team") skip is withdrawn -> re-sent in next task, AND counted in noteHealth & checkRecord!
      await askCheck(mindId);
      const afterTask = await task(agent, mindId);
      expect(afterTask.sentences).toMatchObject([
        {
          n: 1,
          text: "Finance team",
          cell: "Signoff!B2",
          row: "Approved by",
          column: "Owner",
        },
      ]);

      const afterHealth = noteHealth(readMind(client), {
        claims: await shownClaimsOf(mindId, client),
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification?.workbook ?? null,
        verification: verification ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(afterHealth.toCheck.length).toBeGreaterThanOrEqual(1);

      const record = readRecord({
        fragment: blocks,
        language: "en",
        documents: docs,
        kept: [],
        folderId: folder.id,
        title: "",
        t: (key, params) => translate("en", key, params),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
      });
      expect(record.notChecked).toBeGreaterThanOrEqual(1);
    });

    it("Blocker 4: editing a two-cell unit row ('Units | £ thousands' or 'Scale | 1000') flips every figure mark on the sheet to needs-recheck and removes Accept (#3920)", async () => {
      const { core, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv("# P&L\n\nRevenue is 110 and costs are 80 in £ thousands.\n");
      const cite = await citeQuote(
        "Revenue 110 costs 80",
        "Revenue is 110 and costs are 80 in £ thousands.",
      );
      const book = new WorkbookBuilder();
      book
        .sheet("PL")
        .text("A1", "Metric")
        .text("B1", "FY25")
        .text("A2", "Units")
        .text("B2", "£ thousands")
        .text("A3", "Scale")
        .number("B3", 1000)
        .text("A4", "Revenue")
        .number("B4", 120)
        .text("A5", "Costs")
        .number("B5", 80);
      const path = await writeSourceFile(sources, "TwoCellUnitRows.xlsx", book.xlsx());
      const ver = await checkNote(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const revB4 = given.sentences.find((each) => each.cell === "PL!B4");
      const costB5 = given.sentences.find((each) => each.cell === "PL!B5");
      if (!revB4 || !costB5) throw new Error("Expected PL figure cells missing.");

      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          ...given.sentences
            .filter((each) => each.n !== revB4.n && each.n !== costB5.n)
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          {
            n: revB4.n,
            verdict: "contradicted",
            cites: [cite],
            explanation: "Revenue is 110.",
            change: { replace: "120", with: "110" },
          },
          { n: costB5.n, verdict: "supported", cites: [cite] },
        ]),
      );
      expect(reported).toMatchObject({ marked: 2, unreported: [], next: COUNTED });

      const client = await connectToMind(core, mindId);
      const editText = (from: string, to: string) => {
        const blocks = client.doc.getXmlFragment("blocks");
        client.doc.transact(() => {
          const target = everySentence(blocks, { headings: true }).find(
            (each) => each.text === from,
          );
          const textNode = target?.element.toArray()[0];
          if (!(textNode instanceof Y.XmlText)) throw new Error(`Cell "${from}" missing.`);
          textNode.delete(0, textNode.length);
          textNode.insert(0, to);
        });
      };

      const initial = await shownClaimsOf(mindId, client);
      expect(initial.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["120", "contradicted"],
        ["80", "supported"],
      ]);
      const revInit = initial[0];
      if (!revInit) throw new Error("Revenue mark missing.");
      expect(placeChange(EditorState.create({ doc: readMind(client) }), revInit).ok).toBe(true);

      // Edit "£ thousands" -> "£ millions": EVERY figure mark flips to needs-recheck and Accept is gone!
      editText("£ thousands", "£ millions");
      await client.settled();
      const afterUnits = await shownClaimsOf(mindId, client);
      expect(afterUnits.map((each) => [each.sentence.text, each.shown])).toEqual([
        ["120", { state: "needs-recheck", why: "context" }],
        ["80", { state: "needs-recheck", why: "context" }],
      ]);
      const revAfterUnits = afterUnits[0];
      if (!revAfterUnits) throw new Error("Revenue mark missing after unit edit.");
      expect(placeChange(EditorState.create({ doc: readMind(client) }), revAfterUnits)).toEqual({
        ok: false,
        why: "none",
      });

      // Restore "£ thousands" -> standing again; edit "1000" -> "1000000" -> flips BOTH again!
      editText("£ millions", "£ thousands");
      await client.settled();
      expect((await shownClaimsOf(mindId, client)).map((each) => each.shown.state)).toEqual([
        "contradicted",
        "supported",
      ]);

      editText("1000", "1000000");
      await client.settled();
      const afterScale = await shownClaimsOf(mindId, client);
      expect(afterScale.map((each) => [each.sentence.text, each.shown])).toEqual([
        ["120", { state: "needs-recheck", why: "context" }],
        ["80", { state: "needs-recheck", why: "context" }],
      ]);
      const revAfterScale = afterScale[0];
      if (!revAfterScale) throw new Error("Revenue mark missing after scale edit.");
      expect(placeChange(EditorState.create({ doc: readMind(client) }), revAfterScale)).toEqual({
        ok: false,
        why: "none",
      });
    });

    it("Should-fix 2 & CodeRabbit Major #3: editing a non-col-0 qualifier year ('2024' -> '2025') or sentence 1 of a multi-sentence cell flips dependent marks to needs-recheck and removes Accept (#3920)", async () => {
      const { core, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv(
          [
            "# Contract & Revenue",
            "",
            "Revenue for 2024 is 120.",
            "The contract renews for a 24-month period.",
          ].join("\n"),
        );
      const revCite = await citeQuote("Revenue 2024 120", "Revenue for 2024 is 120.");
      const renewCite = await citeQuote(
        "renews 24-month period",
        "The contract renews for a 24-month period.",
      );
      const book = new WorkbookBuilder();
      book
        .sheet("Years")
        .text("A1", "Line")
        .text("B1", "Year")
        .text("C1", "Amount")
        .text("A2", "Revenue")
        .number("B2", 2024)
        .number("C2", 110);
      book
        .sheet("Clauses")
        .text("A1", "Topic")
        .text("B1", "Terms")
        .text("A2", "Renewal")
        .text("B2", "The initial term is 12 months. It renews for the same period.");
      const path = await writeSourceFile(sources, "YearAndMultiSentence.xlsx", book.xlsx());
      const ver = await checkNote(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const amountC2 = given.sentences.find((each) => each.cell === "Years!C2");
      const renewS2 = given.sentences.find(
        (each) => each.cell === "Clauses!B2" && each.text === "It renews for the same period.",
      );
      if (!amountC2 || !renewS2) throw new Error("Expected cells missing.");

      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          ...given.sentences
            .filter((each) => each.n !== amountC2.n && each.n !== renewS2.n)
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          {
            n: amountC2.n,
            verdict: "contradicted",
            cites: [revCite],
            explanation: "2024 revenue is 120.",
            change: { replace: "110", with: "120" },
          },
          {
            n: renewS2.n,
            verdict: "contradicted",
            cites: [renewCite],
            explanation: "Renews for a 24-month period.",
            change: { replace: "the same period", with: "a 24-month period" },
          },
        ]),
      );
      expect(reported).toMatchObject({ marked: 2, unreported: [], next: COUNTED });

      const client = await connectToMind(core, mindId);
      const before = await shownClaimsOf(mindId, client);
      expect(before.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["110", "contradicted"],
        ["It renews for the same period.", "contradicted"],
      ]);
      for (const claim of before) {
        expect(placeChange(EditorState.create({ doc: readMind(client) }), claim).ok).toBe(true);
      }

      // 1) Edit non-col-0 qualifier Year B2 ("2024" -> "2025")
      // 2) Edit sentence 1 of multi-sentence cell Clauses!B2 ("12 months" -> "24 months")
      const blocks = client.doc.getXmlFragment("blocks");
      client.doc.transact(() => {
        const yearNode = everySentence(blocks, { headings: true }).find(
          (each) => each.text === "2024",
        );
        const yearText = yearNode?.element.toArray()[0];
        if (!(yearText instanceof Y.XmlText)) throw new Error("2024 text missing.");
        yearText.delete(0, yearText.length);
        yearText.insert(0, "2025");

        const s1Node = everySentence(blocks, { headings: true }).find(
          (each) => each.text === "The initial term is 12 months.",
        );
        const clauseText = s1Node?.element.toArray()[0];
        if (!(clauseText instanceof Y.XmlText)) throw new Error("Clause text missing.");
        const full = clauseText.toString();
        const at = full.indexOf("12 months");
        if (at < 0) throw new Error("12 months missing in clause.");
        clauseText.delete(at, "12 months".length);
        clauseText.insert(at, "24 months");
      });
      await client.settled();

      const after = await shownClaimsOf(mindId, client);
      expect(after.map((each) => [each.sentence.text, each.shown])).toEqual([
        ["110", { state: "needs-recheck", why: "context" }],
        ["It renews for the same period.", { state: "needs-recheck", why: "context" }],
      ]);
      for (const claim of after) {
        expect(placeChange(EditorState.create({ doc: readMind(client) }), claim)).toEqual({
          ok: false,
          why: "none",
        });
      }
    });

    it("P0-1a & P0-1b: skipping Row 4 or bottom-of-sheet Row 45 in Call 2 never collapses Call 1's skips or marks above (#3920)", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote, shownClaimsOf } =
        await workbookEnv("# Summary\n\nRevenue in 2025 is 100 in £ thousands.\n");
      const revCite = await citeQuote("Revenue 2025 100", "Revenue in 2025 is 100 in £ thousands.");
      const book = new WorkbookBuilder();
      const sheet = book.sheet("Summary");
      sheet
        .text("A1", "Metric")
        .text("B1", "2025")
        .text("A2", "Units")
        .text("B2", "£ thousands")
        .text("A3", "Revenue")
        .number("B3", 100)
        .text("A4", "Prepared by")
        .text("B4", "Finance team")
        .text("A45", "Source")
        .text("B45", "Annual Report");
      const path = await writeSourceFile(sources, "TwoCallNoCollapse.xlsx", book.xlsx());
      const ver = await checkBook(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const t1 = await task(agent, mindId);
      const byCell = (ref: string) => {
        const found = t1.sentences.find((each) => each.cell === ref);
        if (!found) throw new Error(`Missing ${ref}`);
        return found;
      };
      // Each row's label only labels it (#3506): Units, Revenue, Prepared by and Source are no items.
      for (const label of ["A2", "A3", "A4", "A45"])
        expect(t1.sentences.some((each) => each.cell === `Summary!${label}`)).toBe(false);
      const b2 = byCell("Summary!B2");
      const b3 = byCell("Summary!B3");
      const b4 = byCell("Summary!B4");
      const b45 = byCell("Summary!B45");

      // Call 1: skip title and Row 2 (Units | £ thousands); mark B3 (100) supported.
      const r1 = structured<Reported>(
        await report(agent, mindId, t1.task, [
          { n: 1, verdict: "nothing to check" },
          { n: b2.n, verdict: "nothing to check" },
          { n: b3.n, verdict: "supported", cites: [revCite] },
        ]),
      );
      expect(r1.marked).toBe(1);
      expect(r1.unreported).toEqual([b4.n, b45.n]);

      const client = await connectToMind(core, mindId);
      expect(
        (await shownClaimsOf(mindId, client)).map((c) => [c.sentence.text, c.shown.state]),
      ).toEqual([["100", "supported"]]);

      // Call 2 (P0-1a): skip Row 4 (Prepared by | Finance team) -> Row 2's skip and B3 MUST stand!
      await report(agent, mindId, t1.task, [{ n: b4.n, verdict: "nothing to check" }]);
      expect(
        (await shownClaimsOf(mindId, client)).map((c) => [c.sentence.text, c.shown.state]),
      ).toEqual([["100", "supported"]]);

      // Call 3 (P0-1b): skip bottom-of-sheet Row 45 (Source | Annual Report) -> everything above stands!
      const r3 = structured<Reported>(
        await report(agent, mindId, t1.task, [{ n: b45.n, verdict: "nothing to check" }]),
      );
      expect(r3).toMatchObject({ marked: 0, unreported: [], next: COUNTED_PAGES });
      expect(
        (await shownClaimsOf(mindId, client)).map((c) => [c.sentence.text, c.shown.state]),
      ).toEqual([["100", "supported"]]);
      await askCheck(mindId);
      expect((await task(agent, mindId)).sentences).toEqual([]);
    });

    it("P0-1c (PR #3954 concurrent tasks): editing an unmarked row above refuses an in-flight report on Row 3, while accepting a marked data row above does not (#3920)", async () => {
      const { core, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv("# Plan\n\nCosts are 60 and revenue is 90.\n");
      const cite = await citeQuote("Costs 60 revenue 90", "Costs are 60 and revenue is 90.");
      const CHANGED_MSG =
        "The note changed after check_mind_yourself gave its sentences. Call check_mind_yourself again, then report.";

      // Part 1: Row 2 ("Tag | 50" — NOT a unit label!) is temporarily marked so Task 2 hands out ONLY Row 3
      // (simulating PR #3954 sharded Task 2 without Row 2 in sentences or handoutSkipped).
      // Task 1 then skips Row 2 (clearing its mark), User edits B2 (50 -> 60), Task 2 lands B3 -> REFUSED!
      const book = new WorkbookBuilder();
      book
        .sheet("S")
        .text("A1", "Item")
        .text("B1", "Value")
        .text("A2", "Tag")
        .number("B2", 50)
        .text("A3", "Revenue")
        .number("B3", 100);
      const path = await writeSourceFile(sources, "ConcurrentUnmarked.xlsx", book.xlsx());
      const ver = await checkNote(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const task1 = await task(agent, mindId);
      const b2 = task1.sentences.find((each) => each.cell === "S!B2");
      const b3 = task1.sentences.find((each) => each.cell === "S!B3");
      if (!b2 || !b3) throw new Error("Expected cells missing.");

      await report(agent, mindId, task1.task, [
        { n: 1, verdict: "nothing to check" },
        { n: b2.n, verdict: "supported", cites: [cite] },
      ]);

      // Hand out Task 2 containing ONLY Row 3's B3; B2 is NOT in Task 2's sentences or activeSkippedItems.
      const task2 = await task(agent, mindId);
      expect(task2.sentences.map((each) => each.cell)).toEqual(["S!B3"]);

      // Concurrent Task 1 turns B2 into nothing-to-check (unmarked!), then User edits B2 (50 -> 60).
      await report(agent, mindId, task1.task, [{ n: b2.n, verdict: "nothing to check" }]);
      const client = await connectToMind(core, mindId);
      const blocks = client.doc.getXmlFragment("blocks");
      client.doc.transact(() => {
        const b2Node = everySentence(blocks, { headings: true }).find((each) => each.text === "50");
        const textNode = b2Node?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error("B2 text missing.");
        textNode.delete(0, textNode.length);
        textNode.insert(0, "60");
      });
      await client.settled();

      // Task 2 tries to land B3: MUST be refused as changed, leaving NO mark and NO Accept on B3!
      expect(
        refusal(
          await report(agent, mindId, task2.task, [
            {
              n: 1,
              verdict: "contradicted",
              cites: [cite],
              explanation: "Revenue is 90.",
              change: { replace: "100", with: "90" },
            },
          ]),
        ),
      ).toBe(CHANGED_MSG);
      expect(await shownClaimsOf(mindId, client)).toEqual([]);

      // Part 2: When Row 2 HAS a claim mark (e.g. User accepts contradicted Costs 50 -> 60),
      // Task 2 landing Row 3 (Revenue 100) MUST NOT be spuriously refused!
      const book2 = new WorkbookBuilder();
      book2
        .sheet("S")
        .text("A1", "Item")
        .text("B1", "Value")
        .text("A2", "Costs")
        .number("B2", 50)
        .text("A3", "Revenue")
        .number("B3", 100);
      const path2 = await writeSourceFile(sources, "ConcurrentMarked.xlsx", book2.xlsx());
      const ver2 = await checkNote(path2);
      if (!ver2.ok) throw new Error(`Not verified: ${ver2.reason}`);
      const mind2 = ver2.mind.id;
      await askCheck(mind2);

      const mTask1 = await task(agent, mind2);
      const mB2 = mTask1.sentences.find((each) => each.cell === "S!B2");
      if (!mB2) throw new Error("Missing marked cells.");
      await report(agent, mind2, mTask1.task, [
        { n: 1, verdict: "nothing to check" },
        {
          n: mB2.n,
          verdict: "contradicted",
          cites: [cite],
          explanation: "Costs are 60.",
          change: { replace: "50", with: "60" },
        },
      ]);
      const mTask2 = await task(agent, mind2);
      expect(mTask2.sentences.map((each) => each.cell)).toEqual(["S!B3"]);

      // User accepts marked Row 2 B2 (50 -> 60, keeping its claimCheck mark in place).
      const client2 = await connectToMind(core, mind2);
      const blocks2 = client2.doc.getXmlFragment("blocks");
      client2.doc.transact(() => {
        const b2Node = everySentence(blocks2, { headings: true }).find(
          (each) => each.text === "50",
        );
        const textNode = b2Node?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error("B2 text missing.");
        const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
        textNode.delete(0, textNode.length);
        textNode.insert(0, "60", delta[0]?.attributes);
      });
      await client2.settled();

      const landed2 = structured<Reported>(
        await report(agent, mind2, mTask2.task, [
          {
            n: 1,
            verdict: "contradicted",
            cites: [cite],
            explanation: "Revenue is 90.",
            change: { replace: "100", with: "90" },
          },
        ]),
      );
      expect(landed2).toMatchObject({ marked: 1, unreported: [] });
      expect(landed2.next).toContain("IncarnaMind holds 2 results of this check");
    });

    it("#530 real-model wins: supported 'Units | £ thousands' and 'Scale | 1000' invalidate lower figures and refuse in-flight reports, while Findings and numeric data rows stay independent (#3920)", async () => {
      const { core, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv(
          [
            "# Report",
            "",
            "All figures are in £ thousands with scale 1000. Revenue is 1100 and costs are 310.",
            "Supplier holds ISO 27001 certification. Audit confirmed SOC 2 compliance.",
          ].join("\n"),
        );
      const finCite = await citeQuote(
        "£ thousands scale 1000 Revenue 1100 costs 310",
        "All figures are in £ thousands with scale 1000. Revenue is 1100 and costs are 310.",
      );
      const findCite = await citeQuote(
        "ISO 27001 SOC 2 compliance",
        "Supplier holds ISO 27001 certification. Audit confirmed SOC 2 compliance.",
      );
      const CHANGED_MSG =
        "The note changed after check_mind_yourself gave its sentences. Call check_mind_yourself again, then report.";

      const book = new WorkbookBuilder();
      book
        .sheet("PL")
        .text("A1", "Metric")
        .text("B1", "2025")
        .text("A2", "Units")
        .text("B2", "£ thousands")
        .text("A3", "Scale")
        .number("B3", 1000)
        .text("A4", "Revenue")
        .number("B4", 1200)
        .text("A5", "Costs")
        .number("B5", 310);
      book
        .sheet("Findings")
        .text("A1", "Finding")
        .text("B1", "Status")
        .text("C1", "Owner")
        .text("A2", "Supplier holds ISO 27001 certification")
        .text("B2", "Verified")
        .text("C2", "Security")
        .text("A3", "Audit confirmed SOC 2 compliance")
        .text("B3", "Verified")
        .text("C3", "Security");
      const path = await writeSourceFile(sources, "SupportedUnitAndFindings.xlsx", book.xlsx());
      const ver = await checkNote(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const cellOf = (ref: string) => {
        const found = given.sentences.find((each) => each.cell === ref);
        if (!found) throw new Error(`Missing ${ref}`);
        return found;
      };
      const unitB2 = cellOf("PL!B2");
      const scaleB3 = cellOf("PL!B3");
      const revB4 = cellOf("PL!B4");
      const costB5 = cellOf("PL!B5");
      const findA2 = cellOf("Findings!A2");
      const findA3 = cellOf("Findings!A3");
      const markedSet = new Set([unitB2.n, scaleB3.n, revB4.n, costB5.n, findA2.n, findA3.n]);

      // Mark BOTH "£ thousands" (B2) AND "1000" (B3) as SUPPORTED (NOT skipped — matching DeepSeek Proof (d)!).
      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          ...given.sentences
            .filter((each) => !markedSet.has(each.n))
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          { n: unitB2.n, verdict: "supported", cites: [finCite] },
          { n: scaleB3.n, verdict: "supported", cites: [finCite] },
          {
            n: revB4.n,
            verdict: "contradicted",
            cites: [finCite],
            explanation: "Revenue is 1100.",
            change: { replace: "1200", with: "1100" },
          },
          { n: costB5.n, verdict: "supported", cites: [finCite] },
          { n: findA2.n, verdict: "supported", cites: [findCite] },
          { n: findA3.n, verdict: "supported", cites: [findCite] },
        ]),
      );
      expect(reported).toMatchObject({ marked: 6, unreported: [], next: COUNTED });

      const client = await connectToMind(core, mindId);
      const blocks = client.doc.getXmlFragment("blocks");
      const editText = (from: string, to: string) => {
        client.doc.transact(() => {
          const target = everySentence(blocks, { headings: true }).find(
            (each) => each.text === from,
          );
          const textNode = target?.element.toArray()[0];
          if (!(textNode instanceof Y.XmlText)) throw new Error(`Missing "${from}"`);
          const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
          textNode.delete(0, textNode.length);
          textNode.insert(0, to, delta[0]?.attributes);
        });
      };

      // Win 1: Editing supported B2 ("£ thousands" -> "£ millions") flips B4 & B5 to needs-recheck (Accept gone)!
      editText("£ thousands", "£ millions");
      await client.settled();
      const afterUnit = await shownClaimsOf(mindId, client);
      const stateByText = (claims: typeof afterUnit, text: string) =>
        claims.find((c) => c.sentence.text === text);
      expect(stateByText(afterUnit, "1200")?.shown).toEqual({
        state: "needs-recheck",
        why: "context",
      });
      expect(stateByText(afterUnit, "310")?.shown).toEqual({
        state: "needs-recheck",
        why: "context",
      });
      const revAfterUnit = stateByText(afterUnit, "1200");
      if (!revAfterUnit) throw new Error("Rev missing.");
      expect(placeChange(EditorState.create({ doc: readMind(client) }), revAfterUnit)).toEqual({
        ok: false,
        why: "none",
      });
      // Restore B2 -> B4 & B5 stand again.
      editText("£ millions", "£ thousands");
      await client.settled();
      expect(stateByText(await shownClaimsOf(mindId, client), "1200")?.shown.state).toBe(
        "contradicted",
      );

      // Win 2: Editing supported Scale B3 ("1000" -> "1000000") flips B4 & B5 to needs-recheck (Accept gone)!
      editText("1000", "1000000");
      await client.settled();
      const afterScale = await shownClaimsOf(mindId, client);
      expect(stateByText(afterScale, "1200")?.shown).toEqual({
        state: "needs-recheck",
        why: "context",
      });
      expect(stateByText(afterScale, "310")?.shown).toEqual({
        state: "needs-recheck",
        why: "context",
      });
      editText("1000000", "1000");
      await client.settled();

      // Win 3: Under the unified framing rule, editing a pure-text Findings row invalidates sibling
      // text rows too (and restoring it restores standing)!
      editText("Supplier holds ISO 27001 certification", "Supplier holds ISO 9001 certification");
      await client.settled();
      expect(
        stateByText(await shownClaimsOf(mindId, client), "Audit confirmed SOC 2 compliance")?.shown
          .state,
      ).toBe("needs-recheck");
      editText("Supplier holds ISO 9001 certification", "Supplier holds ISO 27001 certification");
      await client.settled();
      expect(
        stateByText(await shownClaimsOf(mindId, client), "Audit confirmed SOC 2 compliance")?.shown
          .state,
      ).toBe("supported");

      // Win 4: Numeric sheet — editing Revenue (1200 -> 1100) does NOT invalidate Costs (310)!
      editText("1200", "1100");
      await client.settled();
      expect(stateByText(await shownClaimsOf(mindId, client), "310")?.shown.state).toBe(
        "supported",
      );

      // In-flight check refusal when supported B2 ("£ thousands" -> "£ millions") is edited mid-check!
      await askCheck(mindId);
      const recheck = await task(agent, mindId);
      const recheckRev = recheck.sentences.find((each) => each.cell === "PL!B4");
      if (!recheckRev) throw new Error("PL!B4 missing from recheck.");
      editText("£ thousands", "£ millions");
      await client.settled();
      expect(
        refusal(
          await report(agent, mindId, recheck.task, [
            { n: recheckRev.n, verdict: "supported", cites: [finCite] },
          ]),
        ),
      ).toBe(CHANGED_MSG);
    });

    it("P1-1 (2-row 1-col Cover sheet), P1-2 (HIPAA/SOC2/GDPR short symbols in noteHealth & checkRecord), and P2-1 (Year 1 | Year 2 | Year 3 independence) (#3920)", async () => {
      const { core, folder, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv(
          [
            "# Audit",
            "",
            "Revenue is 1100 in £ thousands. Forecast is 110 in Year 1, 150 in Year 2, 220 in Year 3.",
            "HIPAA is held; SOC2 is not held.",
          ].join("\n"),
        );
      const revCite = await citeQuote(
        "Revenue 1100 Forecast 110 150 220",
        "Revenue is 1100 in £ thousands. Forecast is 110 in Year 1, 150 in Year 2, 220 in Year 3.",
      );
      const CHANGED_MSG =
        "The note changed after check_mind_yourself gave its sentences. Call check_mind_yourself again, then report.";

      // P1-1: 2-row 1-col Cover sheet ("Overview" / "All figures in £ thousands") + P&L.
      {
        const book = new WorkbookBuilder();
        book.sheet("Cover").text("A1", "Overview").text("A2", "All figures in £ thousands");
        book
          .sheet("PL")
          .text("A1", "Metric")
          .text("B1", "2025")
          .text("A2", "Revenue")
          .number("B2", 1200);
        const path = await writeSourceFile(sources, "CoverAndPL.xlsx", book.xlsx());
        const ver = await checkNote(path);
        if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
        const mindId = ver.mind.id;
        await askCheck(mindId);

        const t1 = await task(agent, mindId);
        const plB2 = t1.sentences.find((each) => each.cell === "PL!B2");
        if (!plB2) throw new Error("PL!B2 missing.");
        // Skip Cover & headers first so t2 holds ONLY PL!B2.
        await report(
          agent,
          mindId,
          t1.task,
          t1.sentences
            .filter((each) => each.n !== plB2.n)
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
        );
        const t2 = await task(agent, mindId);
        expect(t2.sentences.map((each) => each.cell)).toEqual(["PL!B2"]);

        // Edit Cover!A2 ("All figures in £ thousands" -> "All figures in £ millions") while t2 is in flight -> REFUSED!
        const client = await connectToMind(core, mindId);
        const blocks = client.doc.getXmlFragment("blocks");
        const editCover = (from: string, to: string) => {
          client.doc.transact(() => {
            const target = everySentence(blocks, { headings: true }).find(
              (each) => each.text === from,
            );
            const textNode = target?.element.toArray()[0];
            if (!(textNode instanceof Y.XmlText)) throw new Error(`Cover "${from}" missing.`);
            textNode.delete(0, textNode.length);
            textNode.insert(0, to);
          });
        };
        editCover("All figures in £ thousands", "All figures in £ millions");
        await client.settled();
        expect(
          refusal(
            await report(agent, mindId, t2.task, [
              {
                n: 1,
                verdict: "contradicted",
                cites: [revCite],
                explanation: "Revenue is 1100.",
                change: { replace: "1200", with: "1100" },
              },
            ]),
          ),
        ).toBe(CHANGED_MSG);
        expect(await shownClaimsOf(mindId, client)).toEqual([]);

        // Re-check fresh, land PL!B2, then edit Cover again -> PL!B2 flips to needs-recheck and drops Accept!
        await askCheck(mindId);
        const t3 = await task(agent, mindId);
        const plB2Fresh = t3.sentences.find((each) => each.cell === "PL!B2");
        if (!plB2Fresh) throw new Error("PL!B2 missing in t3.");
        await report(agent, mindId, t3.task, [
          ...t3.sentences
            .filter((each) => each.n !== plB2Fresh.n)
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          {
            n: plB2Fresh.n,
            verdict: "contradicted",
            cites: [revCite],
            explanation: "Revenue is 1100.",
            change: { replace: "1200", with: "1100" },
          },
        ]);
        expect((await shownClaimsOf(mindId, client))[0]?.shown.state).toBe("contradicted");

        editCover("All figures in £ millions", "All figures in £ billions");
        await client.settled();
        const stale = (await shownClaimsOf(mindId, client))[0];
        expect(stale?.shown).toEqual({ state: "needs-recheck", why: "context" });
        if (!stale) throw new Error("Stale mark missing.");
        expect(placeChange(EditorState.create({ doc: readMind(client) }), stale)).toEqual({
          ok: false,
          why: "none",
        });
      }

      // P1-2: HIPAA | ✓, HIPAA | —, SOC2 | ✗, GDPR | — counted in BOTH noteHealth.toCheck AND checkRecord.notChecked!
      {
        const book = new WorkbookBuilder();
        book
          .sheet("Check")
          .text("A1", "Std")
          .text("B1", "Held")
          .text("A2", "HIPAA")
          .text("B2", "✓")
          .text("A3", "HIPAA")
          .text("B3", "—")
          .text("A4", "SOC2")
          .text("B4", "✗")
          .text("A5", "GDPR")
          .text("B5", "—");
        const path = await writeSourceFile(sources, "ShortSymbols.xlsx", book.xlsx());
        const ver = await checkNote(path);
        if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
        const client = await connectToMind(core, ver.mind.id);
        await client.settled();
        const docs = await core.listDocuments();
        const verification = verificationOf(client.doc);
        const health = noteHealth(readMind(client), {
          claims: [],
          skipped: new Set(),
          workbook: verification?.workbook ?? null,
          verification: verification ?? null,
          headings: true,
          citationCheck: (attributes) => citationState(attributes, docs, []).check,
        });
        // 1 sheet heading ("Check", #4374) + 4 short symbols (✓, —, ✗, —) unchecked; their labels only label their rows (#3506).
        expect(health.toCheck).toHaveLength(5);
        const record = readRecord({
          fragment: client.doc.getXmlFragment("blocks"),
          language: "en",
          documents: docs,
          kept: [],
          folderId: folder.id,
          title: "",
          t: (key, params) => translate("en", key, params),
          model: () => null,
          readQuote: (attrs) => attrs.quote ?? null,
          personId: null,
        });
        expect(record.notChecked).toBe(5);
      }

      // P2-1: Year 1 | Year 2 | Year 3 projection columns stay independent when Year 1 is accepted!
      {
        const book = new WorkbookBuilder();
        book
          .sheet("Forecast")
          .text("A1", "Line")
          .text("B1", "Year 1")
          .text("C1", "Year 2")
          .text("D1", "Year 3")
          .text("A2", "Revenue")
          .number("B2", 100)
          .number("C2", 150)
          .number("D2", 200);
        const path = await writeSourceFile(sources, "YearProjection.xlsx", book.xlsx());
        const ver = await checkNote(path);
        if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
        const mindId = ver.mind.id;
        await askCheck(mindId);

        const given = await task(agent, mindId);
        const y1 = given.sentences.find((each) => each.cell === "Forecast!B2");
        const y2 = given.sentences.find((each) => each.cell === "Forecast!C2");
        const y3 = given.sentences.find((each) => each.cell === "Forecast!D2");
        if (!y1 || !y2 || !y3) throw new Error("Forecast cells missing.");
        const handled = new Set([y1.n, y2.n, y3.n]);
        await report(agent, mindId, given.task, [
          ...given.sentences
            .filter((each) => !handled.has(each.n))
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          {
            n: y1.n,
            verdict: "contradicted",
            cites: [revCite],
            explanation: "Year 1 is 110.",
            change: { replace: "100", with: "110" },
          },
          { n: y2.n, verdict: "supported", cites: [revCite] },
          {
            n: y3.n,
            verdict: "contradicted",
            cites: [revCite],
            explanation: "Year 3 is 220.",
            change: { replace: "200", with: "220" },
          },
        ]);

        const client = await connectToMind(core, mindId);
        const blocks = client.doc.getXmlFragment("blocks");
        // Accept Year 1 (100 -> 110): Year 2 MUST stay supported and Year 3 MUST stay contradicted with Accept live!
        client.doc.transact(() => {
          const y1Node = everySentence(blocks, { headings: true }).find(
            (each) => each.text === "100",
          );
          const textNode = y1Node?.element.toArray()[0];
          if (!(textNode instanceof Y.XmlText)) throw new Error("Year 1 text missing.");
          const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
          textNode.delete(0, textNode.length);
          textNode.insert(0, "110", delta[0]?.attributes);
        });
        await client.settled();

        const afterAccept = await shownClaimsOf(mindId, client);
        expect(afterAccept.map((each) => [each.sentence.text, each.shown.state])).toEqual([
          ["110", "needs-recheck"],
          ["150", "supported"],
          ["200", "contradicted"],
        ]);
        const y3After = afterAccept[2];
        if (!y3After) throw new Error("Year 3 claim missing.");
        expect(placeChange(EditorState.create({ doc: readMind(client) }), y3After).ok).toBe(true);
      }
    });

    it("Blocker 1 (own-AI end-to-end): below-figure unit row, 2-col Cover with typed year, Notes & numbered Notes, wide 4-col banner vs row isolation, headerless row, Chinese/symbol unit rows, and documented gap (#3920)", async () => {
      const { core, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv(
          "# Audit\n\nRevenue is 125 and costs are 80. Figures are in £ thousands. Supplier lease is open.\n",
        );
      const cite = await citeQuote(
        "Revenue 125 costs 80",
        "Revenue is 125 and costs are 80. Figures are in £ thousands.",
      );
      const CHANGED_MSG =
        "The note changed after check_mind_yourself gave its sentences. Call check_mind_yourself again, then report.";

      // 1) Unit row BELOW figures + 2-col Cover with typed 2025 + numbered Notes + wide 4-col Findings banner & 4-cell row & 3-cell unknown-word gap.
      const book = new WorkbookBuilder();
      book
        .sheet("Cover")
        .text("A1", "Company")
        .text("B1", "Acme Ltd")
        .text("A2", "Year end")
        .number("B2", 2025)
        .text("A3", "Currency")
        .text("B3", "GBP thousands");
      book
        .sheet("Notes")
        .number("A1", 1)
        .text("B1", "Figures are in £ thousands")
        .text("A2", "Convention")
        .text("B2", "Figures reported in thousands of pounds");
      book
        .sheet("Findings")
        .text("A1", "Item")
        .text("B1", "Status")
        .text("C1", "Owner")
        .text("D1", "Notes")
        .text("A2", "All figures in £ thousands")
        .text("A3", "Lease")
        .text("B3", "Open")
        .text("C3", "Legal")
        .text("D3", "Audit p.4")
        .text("A4", "Notes")
        .text("B4", "Convention")
        .text("C4", "Figures reported in thousands of pounds");
      book
        .sheet("PL")
        .text("A1", "Item")
        .text("B1", "Amount")
        .text("A2", "Revenue")
        .number("B2", 120)
        .text("A3", "Costs")
        .number("B3", 80)
        .text("A4", "Units")
        .text("B4", "£ thousands");
      const path = await writeSourceFile(sources, "Blocker1Multi.xlsx", book.xlsx());
      const ver = await checkNote(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const rev = given.sentences.find((each) => each.cell === "PL!B2");
      const costs = given.sentences.find((each) => each.cell === "PL!B3");
      const noteCell = given.sentences.find((each) => each.cell === "Notes!B1");
      if (!rev || !costs || !noteCell) throw new Error("Expected cells missing.");
      // Mark Notes!B1 as supported (not skipped!) to prove Notes framing is 100% file-alone.
      await report(agent, mindId, given.task, [
        {
          n: rev.n,
          verdict: "contradicted",
          cites: [cite],
          explanation: "Revenue is 125.",
          change: { replace: "120", with: "125" },
        },
        { n: costs.n, verdict: "supported", cites: [cite] },
        { n: noteCell.n, verdict: "supported", cites: [cite] },
      ]);

      const client = await connectToMind(core, mindId);
      const blocks = client.doc.getXmlFragment("blocks");
      const replaceCell = (cellRef: string, nextText: string) => {
        const map = verificationOf(client.doc)?.workbook?.cells ?? {};
        const blockId = Object.entries(map).find(([, ref]) => ref === cellRef)?.[0];
        if (!blockId) throw new Error(`Missing blockId for ${cellRef}`);
        client.doc.transact(() => {
          for (const node of blocks.createTreeWalker(() => true)) {
            if (node instanceof Y.XmlElement && node.getAttribute(BLOCK_ID_ATTRIBUTE) === blockId) {
              const textNode = node.toArray()[0];
              if (textNode instanceof Y.XmlText) {
                const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
                textNode.delete(0, textNode.length);
                textNode.insert(0, nextText, delta[0]?.attributes);
              }
              break;
            }
          }
        });
      };
      const plStates = async () => {
        const claims = await shownClaimsOf(mindId, client);
        const revClaim = claims.find((c) => c.sentence.text === "120");
        const costsClaim = claims.find((c) => c.sentence.text === "80");
        return {
          rev: revClaim?.shown.state,
          costs: costsClaim?.shown.state,
          revAccept: revClaim
            ? placeChange(EditorState.create({ doc: readMind(client) }), revClaim).ok
            : false,
        };
      };

      expect(await plStates()).toEqual({
        rev: "contradicted",
        costs: "supported",
        revAccept: true,
      });

      // Under the unified framing rule, editing any non-figure row (including 4-cell Findings!B3 or
      // 3-cell Findings!C4) invalidates PL immediately, and restoring it restores standing!
      replaceCell("Findings!B3", "Closed");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "needs-recheck",
        costs: "needs-recheck",
        revAccept: false,
      });
      replaceCell("Findings!B3", "Open");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "contradicted",
        costs: "supported",
        revAccept: true,
      });

      // Flipped from the removed 3+-cell gap: editing Findings!C4 to "Figures reported in millions of pounds"
      // now invalidates PL rev & costs immediately!
      replaceCell("Findings!C4", "Figures reported in millions of pounds");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "needs-recheck",
        costs: "needs-recheck",
        revAccept: false,
      });
      replaceCell("Findings!C4", "Figures reported in thousands of pounds");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "contradicted",
        costs: "supported",
        revAccept: true,
      });

      // Editing 1-cell banner on 4-col Findings (Findings!A2) invalidates PL!
      replaceCell("Findings!A2", "All figures in £ millions");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "needs-recheck",
        costs: "needs-recheck",
        revAccept: false,
      });
      replaceCell("Findings!A2", "All figures in £ thousands");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "contradicted",
        costs: "supported",
        revAccept: true,
      });

      // Case (a): Unit row BELOW figures (PL!B4) invalidates PL and refuses in-flight report!
      await askCheck(mindId);
      const inFlightBelow = structured<Task>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId, again: true },
        }),
      );
      const inFlightRev = inFlightBelow.sentences.find((each) => each.cell === "PL!B2");
      if (!inFlightRev) throw new Error("inFlightRev missing.");
      replaceCell("PL!B4", "£ millions");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "needs-recheck",
        costs: "needs-recheck",
        revAccept: false,
      });
      expect(
        refusal(
          await report(agent, mindId, inFlightBelow.task, [
            { n: inFlightRev.n, verdict: "supported", cites: [cite] },
          ]),
        ),
      ).toBe(CHANGED_MSG);
      replaceCell("PL!B4", "£ thousands");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "contradicted",
        costs: "supported",
        revAccept: true,
      });

      // Case (b): 2-col Cover with typed 2025 (Cover!B3) invalidates PL and refuses in-flight report!
      await askCheck(mindId);
      const inFlightCover = structured<Task>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId, again: true },
        }),
      );
      const inFlightCoverRev = inFlightCover.sentences.find((each) => each.cell === "PL!B2");
      if (!inFlightCoverRev) throw new Error("inFlightCoverRev missing.");
      replaceCell("Cover!B3", "GBP millions");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "needs-recheck",
        costs: "needs-recheck",
        revAccept: false,
      });
      expect(
        refusal(
          await report(agent, mindId, inFlightCover.task, [
            { n: inFlightCoverRev.n, verdict: "supported", cites: [cite] },
          ]),
        ),
      ).toBe(CHANGED_MSG);
      replaceCell("Cover!B3", "GBP thousands");
      await client.settled();

      // Case (c2): Numbered Notes (typed 1 in col 0, Notes!B1 marked supported) invalidates PL!
      replaceCell("Notes!B1", "Figures are in £ millions");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "needs-recheck",
        costs: "needs-recheck",
        revAccept: false,
      });
      replaceCell("Notes!B1", "Figures are in £ thousands");
      await client.settled();

      // Unknown-word 2-cell row on Notes (Notes!B2: "Convention | Figures reported in thousands of pounds") caught by shape!
      replaceCell("Notes!B2", "Figures reported in millions of pounds");
      await client.settled();
      expect(await plStates()).toEqual({
        rev: "needs-recheck",
        costs: "needs-recheck",
        revAccept: false,
      });

      // 2) Headerless row (Revenue | 120 | 1000 / 500 / 百万): editing col 2 sends col 1 to needs-recheck and drops Accept!
      const nhBook = new WorkbookBuilder();
      nhBook.sheet("NoHeader").text("A1", "Revenue").number("B1", 120).number("C1", 1000);
      const nhPath = await writeSourceFile(sources, "HeaderlessB1.xlsx", nhBook.xlsx());
      const nhVer = await checkNote(nhPath);
      if (!nhVer.ok) throw new Error(`Not verified: ${nhVer.reason}`);
      await askCheck(nhVer.mind.id);
      const nhTask = await task(agent, nhVer.mind.id);
      const nhB1 = nhTask.sentences.find((each) => each.cell === "NoHeader!B1");
      if (!nhB1) throw new Error("NoHeader!B1 missing.");
      await report(agent, nhVer.mind.id, nhTask.task, [
        {
          n: nhB1.n,
          verdict: "contradicted",
          cites: [cite],
          explanation: "Revenue is 125.",
          change: { replace: "120", with: "125" },
        },
      ]);
      const nhClient = await connectToMind(core, nhVer.mind.id);
      const nhBlocks = nhClient.doc.getXmlFragment("blocks");
      const editNhCol2 = (fromText: string, toText: string) => {
        nhClient.doc.transact(() => {
          const target = everySentence(nhBlocks, { headings: true }).find(
            (e) => e.text === fromText,
          );
          const textNode = target?.element.toArray()[0];
          if (!(textNode instanceof Y.XmlText)) throw new Error(`Missing "${fromText}"`);
          textNode.delete(0, textNode.length);
          textNode.insert(0, toText);
        });
      };
      for (const [prev, next] of [
        ["1000", "500"],
        ["500", "百万"],
      ] as const) {
        editNhCol2(prev, next);
        await nhClient.settled();
        const nhClaims = await shownClaimsOf(nhVer.mind.id, nhClient);
        const b1Claim = nhClaims.find((c) => c.sentence.text === "120");
        expect(b1Claim?.shown.state).toBe("needs-recheck");
        expect(
          b1Claim ? placeChange(EditorState.create({ doc: readMind(nhClient) }), b1Claim).ok : true,
        ).toBe(false);
      }

      // 3) Chinese & symbol unit-labelled rows (单位：万元, 金额单位：人民币千元, 币种 | 人民币, £k, ¥m, %) invalidate figures!
      const zhBook = new WorkbookBuilder();
      zhBook
        .sheet("CN")
        .text("A1", "项目")
        .text("B1", "金额")
        .text("A2", "单位：万元")
        .text("A3", "营收")
        .number("B3", 120);
      zhBook
        .sheet("Sym")
        .text("A1", "Item")
        .text("B1", "Amount")
        .text("A2", "币种")
        .text("B2", "人民币")
        .text("A3", "Scale")
        .text("B3", "¥m")
        .text("A4", "Costs")
        .number("B4", 80);
      const zhPath = await writeSourceFile(sources, "ChineseUnits.xlsx", zhBook.xlsx());
      const zhVer = await checkNote(zhPath);
      if (!zhVer.ok) throw new Error(`Not verified: ${zhVer.reason}`);
      await askCheck(zhVer.mind.id);
      const zhTask = await task(agent, zhVer.mind.id);
      const cnRev = zhTask.sentences.find((each) => each.cell === "CN!B3");
      const symCosts = zhTask.sentences.find((each) => each.cell === "Sym!B4");
      if (!cnRev || !symCosts) throw new Error("CN/Sym cells missing.");
      // The unit has nothing to judge, and still gives the figures theirs (#5023).
      expect(zhTask.sentences.map((each) => each.text)).not.toContain("单位：万元");
      await report(agent, zhVer.mind.id, zhTask.task, [
        { n: cnRev.n, verdict: "supported", cites: [cite] },
        { n: symCosts.n, verdict: "supported", cites: [cite] },
      ]);
      const zhClient = await connectToMind(core, zhVer.mind.id);
      const zhBlocks = zhClient.doc.getXmlFragment("blocks");
      zhClient.doc.transact(() => {
        const [textNode] = zhBlocks.createTreeWalker(
          (node) => node instanceof Y.XmlText && node.toString() === "单位：万元",
        );
        if (!(textNode instanceof Y.XmlText)) throw new Error("单位：万元 missing.");
        textNode.delete(0, textNode.length);
        textNode.insert(0, "单位：亿元");
      });
      await zhClient.settled();
      const zhClaims = await shownClaimsOf(zhVer.mind.id, zhClient);
      // Editing 单位：万元 -> 单位：亿元 invalidates BOTH CN!B3 (own sheet) AND Sym!B4 (cross-sheet unit-labelled row)!
      expect(zhClaims.map((c) => [c.sentence.text, c.shown.state])).toEqual([
        ["120", "needs-recheck"],
        ["80", "needs-recheck"],
      ]);
    });

    it("Item #5: handout workbook snapshot pool shares one table snapshot across 200 draws and caps distinct snapshots at WORKBOOK_SNAPSHOTS_KEPT (#3920)", async () => {
      // 1) Pool unit invariant: 200 distinct draws of an unchanged 1,000-item table share ONE object reference.
      const buildSnapshot = (variant: number) => [
        {
          caption: "Model",
          headings: ["Item", "Q1", "Q2", "Q3"],
          rows: Array.from({ length: 250 }, (_, r) => ({
            excelRow: r + 2,
            sheetPage: 1,
            isHeader: false,
            cells: [
              {
                blockId: `a-${r}`,
                cellRef: `Model!A${r + 2}`,
                text: `Row ${r}-${variant}`,
                isFormula: false,
                isTyped: false,
                sentences: [{ blockId: `a-${r}`, occurrence: 0, text: `Row ${r}-${variant}` }],
              },
              {
                blockId: `b-${r}`,
                cellRef: `Model!B${r + 2}`,
                text: String(r + 1),
                isFormula: false,
                isTyped: true,
                sentences: [{ blockId: `b-${r}`, occurrence: 0, text: String(r + 1) }],
              },
              {
                blockId: `c-${r}`,
                cellRef: `Model!C${r + 2}`,
                text: String(r + 2),
                isFormula: false,
                isTyped: true,
                sentences: [{ blockId: `c-${r}`, occurrence: 0, text: String(r + 2) }],
              },
              {
                blockId: `d-${r}`,
                cellRef: `Model!D${r + 2}`,
                text: String(r + 3),
                isFormula: false,
                isTyped: true,
                sentences: [{ blockId: `d-${r}`, occurrence: 0, text: String(r + 3) }],
              },
            ],
          })),
        },
      ];

      const pool = createWorkbookSnapshotPool();
      const first = pool.acquire(buildSnapshot(0), new Set());
      for (let draw = 1; draw < 200; draw++) {
        // Fresh WorkbookTableInput[] copy per draw, plus growing skips: table reference MUST stay identical!
        const next = pool.acquire(buildSnapshot(0), new Set([`item-${draw}`]));
        expect(next.tables).toBe(first.tables);
      }
      expect(pool.tableSnapshotCount()).toBe(1);

      // 20 distinct table edits -> evicts oldest snapshots so tableSnapshotCount stays <= WORKBOOK_SNAPSHOTS_KEPT (16).
      const evictedAll: string[] = [];
      for (let edit = 1; edit <= WORKBOOK_SNAPSHOTS_KEPT + 4; edit++) {
        pool.acquire(buildSnapshot(edit), new Set());
        evictedAll.push(...pool.evictOverflow());
      }
      expect(pool.tableSnapshotCount()).toBe(WORKBOOK_SNAPSHOTS_KEPT);
      expect(evictedAll.length).toBe(5);
      expect(evictedAll[0]).toBe(first.tableKey);

      // 2) End-to-end Core check: 18 distinct edits evict the oldest task so reporting it returns "changed".
      const { core, sources, agent, askCheck, checkNote, citeQuote } = await workbookEnv(
        "# Plan\n\nRevenue is 120.\n",
      );
      const cite = await citeQuote("Revenue 120", "Revenue is 120.");
      const book = new WorkbookBuilder();
      book
        .sheet("S")
        .text("A1", "Item")
        .text("B1", "Amount")
        .text("A2", "Revenue")
        .number("B2", 120);
      const path = await writeSourceFile(sources, "PoolEvict.xlsx", book.xlsx());
      const ver = await checkNote(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const firstTask = await task(agent, mindId);
      const b2 = firstTask.sentences.find((each) => each.cell === "S!B2");
      if (!b2) throw new Error("S!B2 missing.");

      const client = await connectToMind(core, mindId);
      const blocks = client.doc.getXmlFragment("blocks");
      for (let i = 1; i <= WORKBOOK_SNAPSHOTS_KEPT + 2; i++) {
        client.doc.transact(() => {
          const rev = everySentence(blocks, { headings: true }).find((e) =>
            e.text.startsWith("Revenue"),
          );
          const textNode = rev?.element.toArray()[0];
          if (!(textNode instanceof Y.XmlText)) throw new Error("Revenue missing.");
          textNode.delete(0, textNode.length);
          textNode.insert(0, `Revenue v${i}`);
        });
        await client.settled();
        await askCheck(mindId);
        await task(agent, mindId);
      }
      // Reporting the evicted stale first task MUST be refused, as a task no longer held!
      expect(
        refusal(
          await report(agent, mindId, firstTask.task, [
            { n: b2.n, verdict: "supported", cites: [cite] },
          ]),
        ),
      ).toBe(translate("en", "agents.check.taskUnknown"));
    });

    it("unified cross-sheet framing invalidates supported PL!B2 across all 5 cross-sheet unit probes and drops deleted imported Cover tables (#3920)", async () => {
      const { core, sources, agent, askCheck, checkNote, citeQuote, shownClaimsOf } =
        await workbookEnv("# Financials\n\nRevenue is 120. Costs are 80.\n");
      const cite = await citeQuote("Revenue 120", "Revenue is 120. Costs are 80.");

      const addPl = (book: WorkbookBuilder) =>
        book
          .sheet("P&L")
          .text("A1", "Item")
          .text("B1", "FY25")
          .text("A2", "Revenue")
          .number("B2", 120)
          .text("A3", "Costs")
          .number("B3", 80);

      const runProbe = async (options: {
        name: string;
        book: WorkbookBuilder;
        editUnit: { cellRef: string; next: string };
        editFigure?: { cellRef: string; next: string };
      }) => {
        const path = await writeSourceFile(sources, `${options.name}.xlsx`, options.book.xlsx());
        const ver = await checkNote(path);
        if (!ver.ok) throw new Error(`${options.name} not verified: ${ver.reason}`);
        const mindId = ver.mind.id;
        await askCheck(mindId);
        const given = await task(agent, mindId);
        const rev = given.sentences.find((each) => each.cell === "P&L!B2");
        if (!rev) throw new Error(`${options.name}: P&L!B2 missing.`);
        await report(agent, mindId, given.task, [
          { n: rev.n, verdict: "supported", cites: [cite] },
        ]);

        const client = await connectToMind(core, mindId);
        const blocks = client.doc.getXmlFragment("blocks");
        const replaceByRef = (cellRef: string, nextText: string) => {
          const map = verificationOf(client.doc)?.workbook?.cells ?? {};
          const blockId = Object.entries(map).find(([, ref]) => ref === cellRef)?.[0];
          if (!blockId) throw new Error(`${options.name}: missing blockId for ${cellRef}`);
          client.doc.transact(() => {
            for (const node of blocks.createTreeWalker(() => true)) {
              if (
                node instanceof Y.XmlElement &&
                node.getAttribute(BLOCK_ID_ATTRIBUTE) === blockId
              ) {
                const textNode = node.toArray()[0];
                if (textNode instanceof Y.XmlText) {
                  const delta = textNode.toDelta() as { attributes?: Record<string, unknown> }[];
                  textNode.delete(0, textNode.length);
                  textNode.insert(0, nextText, delta[0]?.attributes);
                }
                break;
              }
            }
          });
        };
        const revState = async () =>
          (await shownClaimsOf(mindId, client)).find((c) => c.sentence.text === "120")?.shown.state;

        expect(await revState(), `${options.name}: baseline`).toBe("supported");
        if (options.editFigure) {
          replaceByRef(options.editFigure.cellRef, options.editFigure.next);
          await client.settled();
          expect(await revState(), `${options.name}: figure edit must stay supported`).toBe(
            "supported",
          );
        }
        replaceByRef(options.editUnit.cellRef, options.editUnit.next);
        await client.settled();
        expect(await revState(), `${options.name}: unit edit must invalidate`).toBe(
          "needs-recheck",
        );
        return { mindId, client };
      };

      // Probe 1: Notes with "Note 1 | Figures are in £ thousands" + "Note 2 | Average employees | 45"
      const p1 = new WorkbookBuilder();
      p1.sheet("Notes")
        .text("A1", "Note 1")
        .text("B1", "Figures are in £ thousands")
        .text("A2", "Note 2")
        .text("B2", "Average employees")
        .number("C2", 45);
      addPl(p1);
      await runProbe({
        name: "Probe1",
        book: p1,
        editFigure: { cellRef: "Notes!C2", next: "50" },
        editUnit: { cellRef: "Notes!B1", next: "Figures are in £ millions" },
      });

      // Probe 2: Notes with "Note 1 | Amounts in £ thousands" + "Note 2 | Tax rate | 25%"
      const p2 = new WorkbookBuilder();
      p2.sheet("Notes")
        .text("A1", "Note 1")
        .text("B1", "Amounts in £ thousands")
        .text("A2", "Note 2")
        .text("B2", "Tax rate")
        .text("C2", "25%");
      addPl(p2);
      await runProbe({
        name: "Probe2",
        book: p2,
        editFigure: { cellRef: "Notes!C2", next: "30%" },
        editUnit: { cellRef: "Notes!B1", next: "Amounts in £ millions" },
      });

      // Probe 3: Cover with "Company | Acme Ltd", "Company number | 01234567", "Presentation currency | GBP thousands"
      const p3 = new WorkbookBuilder();
      p3.sheet("Cover")
        .text("A1", "Company")
        .text("B1", "Acme Ltd")
        .text("A2", "Company number")
        .text("B2", "01234567")
        .text("A3", "Presentation currency")
        .text("B3", "GBP thousands");
      addPl(p3);
      const { mindId: p3MindId, client: p3Client } = await runProbe({
        name: "Probe3",
        book: p3,
        editUnit: { cellRef: "Cover!B3", next: "GBP millions" },
      });

      p3Client.doc.transact(() => {
        const blocks = p3Client.doc.getXmlFragment("blocks");
        const arr = blocks.toArray();
        const firstTableIdx = arr.findIndex(
          (node) => node instanceof Y.XmlElement && node.nodeName === "table",
        );
        if (firstTableIdx >= 0) blocks.delete(firstTableIdx, 1);
      });
      await p3Client.settled();
      await askCheck(p3MindId);
      const afterDeleteCover = structured<Task & { sheets?: string[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: p3MindId } }),
      );
      expect(afterDeleteCover.sheets?.join("\n")).not.toContain("GBP thousands");
      expect(afterDeleteCover.sheets?.join("\n")).not.toContain("GBP millions");

      // Probe 4: 附注 with "附注1 | 金额单位：万元" + "附注2 | 员工人数 | 45"
      const p4 = new WorkbookBuilder();
      p4.sheet("附注")
        .text("A1", "附注1")
        .text("B1", "金额单位：万元")
        .text("A2", "附注2")
        .text("B2", "员工人数")
        .number("C2", 45);
      addPl(p4);
      await runProbe({
        name: "Probe4",
        book: p4,
        editFigure: { cellRef: "附注!C2", next: "50" },
        editUnit: { cellRef: "附注!B1", next: "金额单位：亿元" },
      });

      // Probe 5: Notes without a figure — all 3 shapes
      const p5Shapes: [
        string,
        (s: ReturnType<WorkbookBuilder["sheet"]>) => void,
        string,
        string,
      ][] = [
        [
          "Probe5a",
          (s) =>
            s
              .number("A1", 1)
              .text("B1", "Basis of preparation")
              .text("C1", "Figures are presented in £ thousands"),
          "Notes!C1",
          "Figures are presented in £ millions",
        ],
        [
          "Probe5b",
          (s) => s.number("A1", 1).text("B1", "Units").text("C1", "£ thousands"),
          "Notes!C1",
          "£ millions",
        ],
        [
          "Probe5c",
          (s) =>
            s
              .text("A1", "Note 1")
              .text("B1", "Units")
              .text("C1", "£ thousands")
              .text("A2", "Note 2")
              .text("B2", "Accounting policy")
              .text("C2", "IFRS"),
          "Notes!C1",
          "£ millions",
        ],
      ];
      for (const [name, fill, cellRef, next] of p5Shapes) {
        const b = new WorkbookBuilder();
        fill(b.sheet("Notes"));
        addPl(b);
        await runProbe({ name, book: b, editUnit: { cellRef, next } });
      }
    });

    it("hands grouped digits beside bare workbook figures without altering text or change.replace (#4038)", async () => {
      const { core, sources, agent, askCheck, checkBook, citeQuote } = await workbookEnv(
        "# Yarrowby\n\nIn 2025 Yarrowby operating costs were GBP 10,037,500 across 134 staff.\n",
      );
      const cite = await citeQuote(
        "Yarrowby operating costs",
        "In 2025 Yarrowby operating costs were GBP 10,037,500 across 134 staff.",
      );
      const workbook = new WorkbookBuilder();
      workbook
        .sheet("Figures")
        .text("A1", "Terminal")
        .text("B1", "Year")
        .text("C1", "Staff")
        .text("D1", "Operating Costs (GBP)")
        .text("E1", "Postcode")
        .text("F1", "Date code")
        .text("A2", "Yarrowby")
        .number("B2", 2025)
        .number("C2", 134)
        .number("D2", 9917500)
        .text("E2", "94103")
        .text("F2", "20250117");
      const path = await writeSourceFile(sources, "figures.xlsx", workbook.xlsx());
      const ver = await checkBook(path);
      if (!ver.ok) throw new Error(`Not verified: ${ver.reason}`);
      const mindId = ver.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const costs = given.sentences.find((each) => each.cell === "Figures!D2");
      const year = given.sentences.find((each) => each.cell === "Figures!B2");
      const staff = given.sentences.find((each) => each.cell === "Figures!C2");
      const postcode = given.sentences.find((each) => each.cell === "Figures!E2");
      const dateCode = given.sentences.find((each) => each.cell === "Figures!F2");

      expect(costs?.text).toBe("9917500");
      expect(costs?.grouped).toBe("9,917,500");
      expect(year?.text).toBe("2025");
      expect(year?.grouped).toBeUndefined();
      expect(staff?.text).toBe("134");
      expect(staff?.grouped).toBeUndefined();
      expect(postcode?.text).toBe("94103");
      expect(postcode?.grouped).toBeUndefined();
      expect(dateCode?.text).toBe("20250117");
      expect(dateCode?.grouped).toBeUndefined();

      if (!costs) throw new Error("Costs cell not found.");
      const reported = structured<Reported>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [
              {
                n: costs.n,
                verdict: "contradicted",
                cites: [cite],
                otherwise: [cite],
                explanation:
                  "The Note states operating costs of 9,917,500 and the Document gives GBP 10,037,500.",
                change: { replace: "9917500", with: "10037500" },
              },
            ],
          },
        }),
      );
      expect(reported.marked).toBe(1);
      const client = await connectToMind(core, mindId);
      const marks = markedSentences(client.doc.getXmlFragment("blocks"));
      const mark = marks.find((each) => each.check.text === "9917500");
      expect(mark?.check.state).toBe("contradicted");
      expect(mark?.check.change).toEqual({ replace: "9917500", with: "10037500" });
    });
  });
});
