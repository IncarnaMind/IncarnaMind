/**
 * An outside agent checks the Note it wrote with its own model (#3342): through the shim the app
 * ships, it takes the Note's sentences with `check_mind_yourself`, and hands its results back with
 * `report_check`. IncarnaMind sends nothing to a model, confirms each Citation in its Document and
 * marks the Note, where the User sees the marks.
 */

import { writeFile } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, type ClaimCheckAttributes, MIND_SETTINGS_FIELD } from "../../src/core";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import {
  everySentence,
  markedSentences,
  markSentence,
} from "../../src/core/answers/checks/sentences";
import { fingerprintOf, legacyWorkbookStandsOn } from "../../src/core/answers/checks/standing";
import { readRecord } from "../../src/core/checkRecord/read";
import { placeChange } from "../../src/renderer/src/editor/changePlacement";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { decodeHomeSnapshot, homeReading, readNoteState } from "../../src/renderer/src/noteState";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { changeView } from "../../src/shared/checkChange";
import { citationState } from "../../src/shared/citations";
import { checkedWith, claimCheckShown } from "../../src/shared/claimChecks";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { translate } from "../../src/shared/i18n";
import {
  GRANT_LIBRARY_FACTS,
  LIBRARY_FACTS,
  versionsWithLibrary,
} from "../../src/shared/libraryFacts";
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
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { connectToMind } from "../helpers/mindClient";
import { editMind, readMind, writeMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";
import { xlsxPackage } from "../helpers/office";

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
  sentences: { n: number; text: string; cell?: string; row?: string; column?: string }[];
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
  return { ...started, core, coast, agent, mindId, calls, tides };
}

const task = async (agent: Agent, mindId: string) =>
  structured<Task>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));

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

async function marks(
  core: Awaited<ReturnType<typeof paired>>["core"],
  mindId: string,
  folderId: string,
) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const versions = new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash]));
  return claimSpans(readMind(client)).map((span) => ({
    text: span.sentence.text,
    state: claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId,
      scope: null,
    }).state,
    by: checkedWith(span.check)?.models.map((model) => model.modelId) ?? [],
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
    expect(reported).toMatchObject({ marked: 3, unconfirmed: [], unreported: [], next: null });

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
    // A result handed back again is held to what a first one is: Supported only on a quote found.
    expect(
      structured<Reported>(
        await report(agent, mindId, again.task, [
          { n: neap, verdict: "contradicted", cites: [largest] },
          { n: penguins, verdict: "supported", cites: ["[cite:made-up]"] },
        ]),
      ),
    ).toMatchObject({ marked: 2, unconfirmed: [penguins] });
    expect((await marks(core, mindId, coast.id)).map((each) => [each.text, each.state])).toEqual([
      [SPRING, "supported"],
      [NEAP, "contradicted"],
      [PENGUINS, "not-checked"],
    ]);
  });

  // protects=a ✓ in the User's Note always rests on words that are in their Document; fails_when=an agent's supported with no Citation, or with one it made up, is marked Supported
  it("marks Not checked a supported or contradicted result with no Citation it can confirm, and gives it out again", async () => {
    const { core, agent, mindId, coast } = await paired();
    const given = await task(agent, mindId);

    const reported = structured<Reported>(
      await report(agent, mindId, given.task, [
        { n: 1, verdict: "supported", cites: [], explanation: "It is well known." },
        { n: 2, verdict: "contradicted", cites: ["[cite:made-up]"], explanation: "Not so." },
      ]),
    );
    expect(reported).toMatchObject({ marked: 2, unconfirmed: [1, 2], unreported: [3, 4] });
    expect(reported.next).toContain("check_mind_yourself");
    expect((await marks(core, mindId, coast.id)).map((each) => [each.text, each.state])).toEqual([
      [SPRING, "not-checked"],
      [NEAP, "not-checked"],
    ]);

    const again = await task(agent, mindId);
    expect(again.sentences.map((each) => each.text)).toEqual([SPRING, NEAP, PENGUINS, SOURCES]);
    expect(again.task).toBe(given.task);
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
      return claimSpans(readMind(client)).map(({ sentence, check }) => ({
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
      const done = structured<Task & { checked: { supported: number; needLook: number } }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      return {
        page: Object.fromEntries(checkRows(health).map(({ row, places }) => [row, places.length])),
        left: done.sentences,
        told: { supported: done.checked.supported, needLook: done.checked.needLook },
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
      told: { supported: 0, needLook: 2 },
    });

    const again = structured<Task>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId, again: true } }),
    );
    const numbered = (text: string) => again.sentences.find((each) => each.text === text)?.n;
    structured<Reported>(
      await report(agent, mindId, again.task, [
        { n: numbered(SPRING), verdict: "supported", cites: [twice, largest] },
        { n: numbered(PENGUINS), verdict: "partly supported", cites: [largest, twice] },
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
      claimSpans(readMind(client)).map((span) => [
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
    expect(done.checked?.notChecked).toBe(0);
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
    expect(done.checked?.notChecked).toBe(0);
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
    expect(done2.checked?.notChecked).toBe(0);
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
    ]);

    const client = await connectToMind(core, mindId);
    await client.settled();
    const checks = new Map(
      claimSpans(readMind(client)).map((span) => [span.sentence.text, span.check]),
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

  // protects=a change is the sentence's words only: one holding a Citation token, a line break, the object character or more than a sentence is refused, and the agent is told why in plain words (#3715); fails_when=such a change is kept on the mark, or is dropped without a word
  it("refuses a change that holds a Citation token, a line break, the object character or more than a sentence, and says so", async () => {
    const { core, agent, mindId } = await paired();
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
      "No change was kept for sentence 1: it holds a [cite:…] token. A change is the sentence’s words only, and its Citations stay where they are. To give one, report that sentence again with the same verdict and the change without the token.",
      "No change was kept for sentence 2: it runs over a line break. A change is words of one sentence, on one line. To give one, report that sentence again with the same verdict and the change on one line.",
      "No change was kept for sentence 3: it holds the character that stands for a Citation or figure in the sentence. To give one, report that sentence again with the same verdict and only the words around it.",
      "No change was kept for sentence 4: it is longer than one sentence can be (1000 characters). To give one, report that sentence again with the same verdict and a change of that sentence alone.",
    ]);
    const client = await connectToMind(core, mindId);
    await client.settled();
    for (const span of claimSpans(readMind(client))) expect(span.check.change).toBeUndefined();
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
      next: null,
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
    expect(done.checked).toMatchObject({ supported: 0, needLook: 0, notChecked: 2 });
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
      return claimSpans(readMind(client)).map((span) => ({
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
        }).claims;
      };
      return { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf };
    }

    it("Case 1 & Case 2: marks figure cells in column 2 (B2) and later columns with duplicate row values (E5), landing changes on each cell only", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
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
      const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Summary" });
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
          {
            n: e5.n,
            verdict: "contradicted",
            cites: [marginCite],
            explanation: "Q4 margin is 15%, not 18%.",
            change: { replace: "18%", with: "15%" },
          },
          ...given.sentences
            .filter((each) => !handled.has(each.n))
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
        ]),
      );
      expect(reported).toMatchObject({ marked: 3, unreported: [], next: null });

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
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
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
      const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Merged" });
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      expect(given.sentences).toEqual([
        { n: 1, text: "Merged" },
        { n: 2, text: "Margin", cell: "Merged!A2", column: "Metric" },
        { n: 3, text: "42%", cell: "Merged!B2", row: "Margin", column: "2026" },
        { n: 4, text: "Tax rate", cell: "Merged!A3", column: "Metric" },
        { n: 5, text: "25%", cell: "Merged!B3", row: "Tax rate", column: "2026" },
        { n: 6, text: "Tax note", cell: "Merged!A4", column: "Metric" },
        { n: 7, text: "Standard", cell: "Merged!C4", row: "Tax note", column: "2027" },
        { n: 8, text: "Gross profit", cell: "Merged!A5", column: "Metric" },
        { n: 9, text: "500", cell: "Merged!C5", row: "Gross profit", column: "2027" },
      ]);

      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          { n: 1, verdict: "nothing to check" },
          { n: 2, verdict: "nothing to check" },
          {
            n: 3,
            verdict: "contradicted",
            cites: [await citeQuote("Margin 40%", "Margin is 40%.")],
            explanation: "Margin is 40%.",
            change: { replace: "42%", with: "40%" },
          },
          { n: 4, verdict: "nothing to check" },
          {
            n: 5,
            verdict: "contradicted",
            cites: [await citeQuote("Tax rate 21%", "Tax rate is 21%.")],
            explanation: "Tax rate is 21%.",
            change: { replace: "25%", with: "21%" },
          },
          { n: 6, verdict: "nothing to check" },
          { n: 7, verdict: "nothing to check" },
          { n: 8, verdict: "nothing to check" },
          {
            n: 9,
            verdict: "contradicted",
            cites: [await citeQuote("Gross profit 550", "Gross profit is 550.")],
            explanation: "Gross profit is 550.",
            change: { replace: "500", with: "550" },
          },
        ]),
      );
      expect(reported).toMatchObject({ marked: 3, unreported: [], next: null });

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
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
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
      const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Rev" });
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
      expect(reported).toMatchObject({ marked: 3, unreported: [], next: null });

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

    it("Case 5: text-only sheet sends { row, column } for non-numeric value cells, lands changes, leaves nothing-to-check unmarked, and keeps single-column notes no-text", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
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
        ],
      });
      const path = await writeSourceFile(sources, "TextTerms.xlsx", textXlsx);
      expect(await core.verifyDocument({ path, folderId: folder.id, sheet: "Notes" })).toEqual({
        ok: false,
        reason: "no-text",
      });

      const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Terms" });
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      expect(given.sentences).toEqual([
        { n: 1, text: "Terms" },
        { n: 2, text: "Break clause", cell: "Terms!A2", column: "Topic" },
        {
          n: 3,
          text: "Internal draft",
          cell: "Terms!B2",
          row: "Break clause",
          column: "Reference",
        },
        {
          n: 4,
          text: "Either party may terminate on written notice.",
          cell: "Terms!C2",
          row: "Break clause",
          column: "Summary",
        },
      ]);

      const leaseCite = await citeQuote(
        "tenant terminate written notice",
        "Only the tenant may terminate on written notice.",
      );
      const reported = structured<Reported>(
        await report(agent, mindId, given.task, [
          { n: 1, verdict: "nothing to check" },
          { n: 2, verdict: "nothing to check" },
          { n: 3, verdict: "nothing to check" },
          {
            n: 4,
            verdict: "contradicted",
            cites: [leaseCite],
            explanation: "Only the tenant may terminate.",
            change: { replace: "Either party", with: "Only the tenant" },
          },
        ]),
      );
      expect(reported).toMatchObject({ marked: 1, unreported: [], next: null });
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

    it("Case 6: a pre-#3920 col-0 workbook mark stays standing with 0 pending and healthy Note health, then transitions cleanly to per-cell marks after an edit", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
        await workbookEnv("# Plan\n\nRent is 14000 in 2026 and 14000 in 2027.\n");
      const book = new WorkbookBuilder();
      book
        .sheet("Plan")
        .text("A1", "Item")
        .text("B1", "2026")
        .text("C1", "2027")
        .text("A2", "Rent")
        .number("B2", 14000)
        .number("C2", 14000)
        .text("A3", "Total")
        .formula("B3", "SUM(B2:B2)", 14000)
        .formula("C3", "SUM(C2:C2)", 14000);
      const path = await writeSourceFile(sources, "PlanLegacy.xlsx", book.xlsx());
      const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Plan" });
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
      const rentLabel = everySentence(blocks, { headings: true }).find(
        (each) => each.text === "Rent",
      );
      if (!rentLabel) throw new Error("Rent label missing.");
      const legacy = legacyWorkbookStandsOn(rentLabel, verification);
      if (!legacy) throw new Error("Legacy row claim missing.");

      const legacyCheck: ClaimCheckAttributes = {
        id: "legacy-a2",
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
        judgedWith: fingerprintOf(legacy),
      };
      client.doc.transact(() => {
        markSentence(rentLabel.element, rentLabel.from, rentLabel.to, legacyCheck);
        writeMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD), {
          at: "2026-11-28T09:00:00.000Z",
          sentences: 1,
          stop: null,
          skipped: [sentenceKey("Plan")],
          unexamined: [],
        });
      });
      await client.settled();

      // Standing: col-0 mark stays supported, check_mind_yourself has 0 pending, Note health is not unchecked.
      const beforeClaims = await shownClaimsOf(mindId, client);
      expect(beforeClaims.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["Rent", "supported"],
      ]);
      await askCheck(mindId);
      const beforeTask = structured<
        Task & { checked?: { supported: number; needLook: number; notChecked: number } }
      >(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      expect(beforeTask.sentences).toEqual([]);
      expect(beforeTask.checked).toMatchObject({ supported: 1, needLook: 0, notChecked: 0 });

      const docs = await core.listDocuments();
      const { legacyRows } = await core.judgedWithNow(mindId);
      const [snapshot] = await core.readMindContents([mindId]);
      expect(snapshot?.legacyRows).toEqual(["legacy-a2"]);
      const beforeNoteState = readNoteState({
        doc: client.doc,
        cellFigures: snapshot?.cellFigures ?? [],
        footing: snapshot?.footing ?? [],
        legacyRows: snapshot?.legacyRows,
        documents: docs,
        keptCitationTexts: [],
        folderId: folder.id,
      });
      expect(beforeNoteState.health.toCheck).toEqual([]);
      const beforeHealth = noteHealth(readMind(client), {
        claims: beforeClaims,
        workbook: verification.workbook,
        legacyMarks: new Set(legacyRows ?? []),
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(beforeHealth.toCheck).toEqual([]);
      expect(checkRows(beforeHealth).some(({ row }) => row === "toCheck")).toBe(false);

      // Edit B2 ("14000" -> "15000"): old A2 mark turns needs-recheck, and check_mind_yourself queues A2, B2 and C2.
      client.doc.transact(() => {
        const b2 = everySentence(blocks, { headings: true }).find((each) => each.text === "14000");
        const textNode = b2?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error("B2 text node missing.");
        textNode.delete(0, textNode.length);
        textNode.insert(0, "15000");
      });
      await client.settled();

      const staleClaims = await shownClaimsOf(mindId, client);
      expect(staleClaims.map((each) => [each.sentence.text, each.shown])).toEqual([
        ["Rent", { state: "needs-recheck", why: "context" }],
      ]);
      const staleHealth = noteHealth(readMind(client), {
        claims: staleClaims,
        workbook: verification.workbook,
        legacyMarks: new Set(),
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(staleHealth.toCheck.length).toBeGreaterThan(0);

      await askCheck(mindId);
      const recheckTask = await task(agent, mindId);
      expect(recheckTask.sentences).toEqual([
        { n: 1, text: "Rent", column: "Item" },
        { n: 2, text: "15000", row: "Rent", column: "2026" },
        { n: 3, text: "14000", row: "Rent", column: "2027" },
      ]);

      const rentCite = await citeQuote(
        "Rent 14000 2026 2027",
        "Rent is 14000 in 2026 and 14000 in 2027.",
      );
      const rechecked = structured<Reported>(
        await report(agent, mindId, recheckTask.task, [
          { n: 1, verdict: "nothing to check" },
          {
            n: 2,
            verdict: "contradicted",
            cites: [rentCite],
            explanation: "2026 rent is 14000.",
            change: { replace: "15000", with: "14000" },
          },
          { n: 3, verdict: "supported", cites: [rentCite] },
        ]),
      );
      expect(rechecked).toMatchObject({ marked: 2, unreported: [], next: null });

      // Old col-0 mark on A2 is cleared; per-cell marks sit on B2 and C2 only.
      const afterClaims = await shownClaimsOf(mindId, client);
      expect(
        afterClaims.map((each) => [each.sentence.text, each.shown.state, each.check.change]),
      ).toEqual([
        ["15000", "contradicted", { replace: "15000", with: "14000" }],
        ["14000", "supported", undefined],
      ]);
      await askCheck(mindId);
      expect((await task(agent, mindId)).sentences).toEqual([]);
      const afterHealth = noteHealth(readMind(client), {
        claims: afterClaims,
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification.workbook,
        legacyMarks: new Set(),
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(afterHealth.toCheck).toEqual([]);
    });

    it("fully-checked per-cell workbook reports 0 unchecked in noteHealth, readNoteState, and checkRecord with multi-word/CJK labels, section rows, and nothing-to-check cells", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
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
      const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Accounts" });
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
      expect(reported).toMatchObject({ marked: 3, unreported: [], next: null });

      await askCheck(mindId);
      const done = structured<
        Task & {
          checked?: { supported: number; canBeCited: number; needLook: number; notChecked: number };
        }
      >(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      expect(done.sentences).toEqual([]);
      expect(done.checked).toMatchObject({ canBeCited: 3, needLook: 0, notChecked: 0 });

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      const docs = await core.listDocuments();
      const verification = verificationOf(client.doc);
      const skipped = new Set(mindCheckOf(client.doc)?.skipped ?? []);
      const health = noteHealth(readMind(client), {
        claims,
        skipped,
        workbook: verification?.workbook ?? null,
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
      const { core, folder, sources, agent, askCheck, citeQuote } = await workbookEnv(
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
      const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Terms" });
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      expect(given.sentences).toEqual([
        { n: 1, text: "Terms" },
        { n: 2, text: "Payment terms", cell: "Terms!A2", column: "Topic" },
        {
          n: 3,
          text: "Clause 12 applies.",
          cell: "Terms!B2",
          row: "Payment terms",
          column: "Summary",
        },
        {
          n: 4,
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
          { n: 3, verdict: "nothing to check" },
        ]),
      );
      expect(partial.unreported).toEqual([4]);

      const remaining = await task(agent, mindId);
      expect(remaining.sentences).toEqual([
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
      expect(done).toMatchObject({ marked: 1, unreported: [], next: null });
    });

    it("partial again:true report on a standing legacy row clears the col-0 mark and keeps uncovered sibling cells unreported", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote } = await workbookEnv(
        "# Plan\n\nRent is 14000 in 2026 and 14000 in 2027.\n",
      );
      const book = new WorkbookBuilder();
      book
        .sheet("Plan")
        .text("A1", "Item")
        .text("B1", "2026")
        .text("C1", "2027")
        .text("A2", "Rent")
        .number("B2", 14000)
        .number("C2", 14000);
      const path = await writeSourceFile(sources, "PartialLegacy.xlsx", book.xlsx());
      const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Plan" });
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;

      const client = await connectToMind(core, mindId);
      await client.settled();
      const saved = verificationOf(client.doc);
      if (!saved?.workbook) throw new Error("Verification missing.");
      const { cells: _cells, ...legacyWb } = saved.workbook;
      client.doc.transact(() => {
        writeVerification(client.doc.getMap(MIND_SETTINGS_FIELD), {
          ...saved,
          workbook: legacyWb,
        });
      });
      await client.settled();
      const verification = verificationOf(client.doc);
      if (!verification) throw new Error("Verification missing.");
      const blocks = client.doc.getXmlFragment("blocks");
      const rentLabel = everySentence(blocks, { headings: true }).find(
        (each) => each.text === "Rent",
      );
      if (!rentLabel) throw new Error("Rent label missing.");
      const legacy = legacyWorkbookStandsOn(rentLabel, verification);
      if (!legacy) throw new Error("Legacy claim missing.");

      client.doc.transact(() => {
        markSentence(rentLabel.element, rentLabel.from, rentLabel.to, {
          id: "legacy-partial",
          request: "req-yesterday",
          action: "check-against-documents",
          state: "supported",
          reason: null,
          detail: null,
          providerId: null,
          modelId: "Claude Code",
          text: "Rent",
          evidence: null,
          says: "Rent is 14000.",
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: folder.id, widened: false },
          versions: [],
          excluded: [],
          checkedAt: "2026-11-28T09:00:00.000Z",
          outside: true,
          judgedWith: fingerprintOf(legacy),
        });
        writeMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD), {
          at: "2026-11-28T09:00:00.000Z",
          sentences: 1,
          stop: null,
          skipped: [sentenceKey("Plan")],
          unexamined: [],
        });
      });
      await client.settled();

      await askCheck(mindId);
      const again = structured<Task>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId, again: true } }),
      );
      expect(again.sentences).toEqual([
        { n: 1, text: "Rent", column: "Item" },
        { n: 2, text: "14000", row: "Rent", column: "2026" },
        { n: 3, text: "14000", row: "Rent", column: "2027" },
      ]);

      const rentCite = await citeQuote(
        "Rent 14000 2026 2027",
        "Rent is 14000 in 2026 and 14000 in 2027.",
      );
      // Report only B2: A2's legacy mark is cleared, so A2 and C2 MUST appear in unreported.
      const partial = structured<Reported>(
        await report(agent, mindId, again.task, [
          { n: 2, verdict: "supported", cites: [rentCite] },
        ]),
      );
      expect(partial.marked).toBe(1);
      expect(partial.unreported).toEqual([1, 3]);
      expect(partial.next).not.toBeNull();

      const nextTask = await task(agent, mindId);
      expect(nextTask.sentences).toEqual([
        { n: 1, text: "Rent", column: "Item" },
        { n: 2, text: "14000", row: "Rent", column: "2027" },
      ]);
    });

    it("A2:A3 vertical label merge works for fresh per-cell checks and pre-#3920 empty-col-0 legacy marks, plus library-unsettled standing parity", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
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

      // Part A: fresh per-cell check on A2:A3 vertical label merge (landing C3 must NOT clear B3's per-cell mark).
      const fresh = await core.verifyDocument({ path, folderId: folder.id, sheet: "Vert" });
      if (!fresh.ok) throw new Error(`Not verified: ${fresh.reason}`);
      await askCheck(fresh.mind.id);
      const freshTask = await task(agent, fresh.mind.id);
      const a2Fresh = freshTask.sentences.find((each) => each.cell === "Vert!A2");
      const b2Fresh = freshTask.sentences.find((each) => each.cell === "Vert!B2");
      const c2Fresh = freshTask.sentences.find((each) => each.cell === "Vert!C2");
      const b3Fresh = freshTask.sentences.find(
        (each) => each.text === "200" && each.column === "2026",
      );
      const c3Fresh = freshTask.sentences.find(
        (each) => each.text === "300" && each.column === "2027",
      );
      expect(b3Fresh).toEqual({ n: 5, text: "200", cell: "Vert!B3", column: "2026" });
      expect(c3Fresh).toEqual({ n: 6, text: "300", cell: "Vert!C3", column: "2027" });
      if (!a2Fresh || !b2Fresh || !c2Fresh || !b3Fresh || !c3Fresh) {
        throw new Error("Expected Vert cells missing.");
      }
      const schedCite = await citeQuote(
        "Year 2026 200 2027 350",
        "Year 2026 is 200 and year 2027 is 350. Rent is 14000.",
      );
      const freshDone = structured<Reported>(
        await report(agent, fresh.mind.id, freshTask.task, [
          { n: 1, verdict: "nothing to check" },
          { n: a2Fresh.n, verdict: "nothing to check" },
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
      expect(freshDone).toMatchObject({ marked: 4, unreported: [], next: null });
      const freshClient = await connectToMind(core, fresh.mind.id);
      const freshClaims = await shownClaimsOf(fresh.mind.id, freshClient);
      expect(freshClaims.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["14000", "supported"],
        ["14000", "supported"],
        ["200", "supported"],
        ["300", "contradicted"],
      ]);

      // Part B: pre-#3920 empty-col-0 legacy mark on B3 + library-unsettled standing mark on A2.
      const legacyMind = await core.verifyDocument({ path, folderId: folder.id, sheet: "Vert" });
      if (!legacyMind.ok) throw new Error(`Not verified: ${legacyMind.reason}`);
      const client = await connectToMind(core, legacyMind.mind.id);
      await client.settled();
      const savedLegacy = verificationOf(client.doc);
      if (!savedLegacy?.workbook) throw new Error("Verification missing.");
      const { cells: _cells, ...legacyWb } = savedLegacy.workbook;
      client.doc.transact(() => {
        writeVerification(client.doc.getMap(MIND_SETTINGS_FIELD), {
          ...savedLegacy,
          workbook: legacyWb,
        });
      });
      await client.settled();
      const verification = verificationOf(client.doc);
      if (!verification?.workbook) throw new Error("Verification missing.");
      const blocks = client.doc.getXmlFragment("blocks");
      const all = everySentence(blocks, { headings: true });
      const a2 = all.find((each) => each.text === "Rent");
      const b3 = all.find((each) => each.text === "200");
      if (!a2 || !b3) throw new Error("Expected cells missing.");
      const legacyA2 = legacyWorkbookStandsOn(a2, verification);
      const legacyB3 = legacyWorkbookStandsOn(b3, verification);
      if (!legacyA2 || !legacyB3) throw new Error("Legacy row claims missing.");

      const libVersion = await core.libraryListsVersion(legacyMind.mind.id);
      client.doc.transact(() => {
        markSentence(a2.element, a2.from, a2.to, {
          id: "legacy-a2-lib",
          request: "req-yesterday",
          action: "check-against-documents",
          state: "not-checked",
          reason: "library-unsettled",
          detail: null,
          providerId: null,
          modelId: "Claude Code",
          text: "Rent",
          evidence: null,
          says: "Library unsettled.",
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: folder.id, widened: false },
          versions: [
            { documentId: LIBRARY_FACTS, contentHash: libVersion },
            { documentId: GRANT_LIBRARY_FACTS, contentHash: libVersion },
          ],
          excluded: [],
          checkedAt: "2026-11-28T09:00:00.000Z",
          outside: true,
          judgedWith: fingerprintOf(legacyA2),
        });
        markSentence(b3.element, b3.from, b3.to, {
          id: "legacy-b3",
          request: "req-yesterday",
          action: "check-against-documents",
          state: "supported",
          reason: null,
          detail: null,
          providerId: null,
          modelId: "Claude Code",
          text: "200",
          evidence: null,
          says: "2026 is 200 and 2027 is 300.",
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: folder.id, widened: false },
          versions: [],
          excluded: [],
          checkedAt: "2026-11-28T09:00:00.000Z",
          outside: true,
          judgedWith: fingerprintOf(legacyB3),
        });
        writeMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD), {
          at: "2026-11-28T09:00:00.000Z",
          sentences: 2,
          stop: null,
          skipped: [sentenceKey("Vert")],
          unexamined: [],
        });
      });
      await client.settled();

      await askCheck(legacyMind.mind.id);
      expect((await task(agent, legacyMind.mind.id)).sentences).toEqual([]);

      const docs = await core.listDocuments();
      const standingClaims = await shownClaimsOf(legacyMind.mind.id, client);
      const { legacyRows } = await core.judgedWithNow(legacyMind.mind.id);
      expect(legacyRows).toEqual(expect.arrayContaining(["legacy-a2-lib", "legacy-b3"]));
      const standingHealth = noteHealth(readMind(client), {
        claims: standingClaims,
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification.workbook,
        legacyMarks: new Set(legacyRows ?? []),
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      // Only A2's own library-unsettled mark counts in toCheck; neither B2/C2 nor C3 is added as fresh unchecked.
      expect(standingHealth.toCheck).toHaveLength(1);
      expect(standingHealth.failed).toHaveLength(1);

      // Edit C3 ("300" -> "350"): empty-col-0 legacy mark on B3 goes stale and both B3 & C3 re-queue;
      // landing C3 clears the stale legacy mark on B3.
      client.doc.transact(() => {
        const c3Node = everySentence(blocks, { headings: true }).find(
          (each) => each.text === "300",
        );
        const textNode = c3Node?.element.toArray()[0];
        if (!(textNode instanceof Y.XmlText)) throw new Error("C3 text node missing.");
        textNode.delete(0, textNode.length);
        textNode.insert(0, "350");
      });
      await client.settled();

      await askCheck(legacyMind.mind.id);
      const afterEdit = await task(agent, legacyMind.mind.id);
      expect(afterEdit.sentences).toEqual([
        { n: 1, text: "200", column: "2026" },
        { n: 2, text: "350", column: "2027" },
      ]);
      const landC3Only = structured<Reported>(
        await report(agent, legacyMind.mind.id, afterEdit.task, [
          { n: 2, verdict: "supported", cites: [schedCite] },
        ]),
      );
      expect(landC3Only.unreported).toEqual([1]);
      // Stale legacy mark on B3 was cleared when C3 landed.
      const midClaims = await shownClaimsOf(legacyMind.mind.id, client);
      expect(midClaims.map((each) => each.sentence.text)).toEqual(["Rent", "350"]);
    });

    it("emits col-0 cells for the model to judge while keeping covered merge cells out, and sends crisp cell guidance with unchanged main line 69 (#3920)", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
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
      const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Schedule" });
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
      expect(wbTask.sheets?.[0]).toContain(
        "Preliminary working schedule for internal committee review",
      );
      // Every non-empty cell emits (including col A) while covered merge cells (B3, B4:G4, C8) do not.
      expect(wbTask.sentences).toEqual([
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
        { n: 8, text: "Note", cell: "Schedule!A5", column: "Topic" },
        {
          n: 9,
          text: "This note explains the internal drafting status and makes no claim about the Documents.",
          cell: "Schedule!B5",
          row: "Note",
          column: "Label",
        },
        { n: 10, text: "Classification", cell: "Schedule!A8", column: "Topic" },
        {
          n: 11,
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
          { n: 10, verdict: "nothing to check" },
          { n: 11, verdict: "nothing to check" },
        ]),
      );
      expect(reported).toMatchObject({ marked: 3, unreported: [], next: null });

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      expect(claims.map((each) => each.sentence.text)).toEqual(["14000", "100", "500"]);

      await askCheck(mindId);
      const done = structured<
        Task & { checked?: { canBeCited: number; needLook: number; notChecked: number } }
      >(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      expect(done.sentences).toEqual([]);
      expect(done.checked).toMatchObject({ canBeCited: 3, needLook: 0, notChecked: 0 });

      const docs = await core.listDocuments();
      const verification = verificationOf(client.doc);
      const health = noteHealth(readMind(client), {
        claims,
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification?.workbook ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(health.toCheck).toEqual([]);
    });

    it("partial per-cell check on an empty-col-0 row keeps unmarked sibling C3 in noteHealth.toCheck, and partial again:true on a standing legacy B3 anchor reports C3 unreported (#3920)", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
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

      // P2-1: New per-cell workbook with B3 marked and C3 still unmarked MUST keep C3 in toCheck.
      const fresh = await core.verifyDocument({ path, folderId: folder.id, sheet: "Vert" });
      if (!fresh.ok) throw new Error(`Not verified: ${fresh.reason}`);
      await askCheck(fresh.mind.id);
      const freshTask = await task(agent, fresh.mind.id);
      const partialFresh = structured<Reported>(
        await report(agent, fresh.mind.id, freshTask.task, [
          { n: 1, verdict: "nothing to check" },
          { n: 2, verdict: "nothing to check" },
          { n: 3, verdict: "supported", cites: [schedCite] },
          { n: 4, verdict: "supported", cites: [schedCite] },
          { n: 5, verdict: "supported", cites: [schedCite] },
        ]),
      );
      expect(partialFresh.unreported).toEqual([6]);

      const freshClient = await connectToMind(core, fresh.mind.id);
      const freshClaims = await shownClaimsOf(fresh.mind.id, freshClient);
      const freshJudged = await core.judgedWithNow(fresh.mind.id);
      expect(freshJudged.legacyRows).toBeUndefined();
      const docs = await core.listDocuments();
      const freshVerification = verificationOf(freshClient.doc);
      const withLegacySet = noteHealth(readMind(freshClient), {
        claims: freshClaims,
        skipped: new Set(mindCheckOf(freshClient.doc)?.skipped ?? []),
        workbook: freshVerification?.workbook ?? null,
        legacyMarks: new Set(freshJudged.legacyRows ?? []),
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(withLegacySet.toCheck).toHaveLength(1);
      const withoutLegacySet = noteHealth(readMind(freshClient), {
        claims: freshClaims,
        skipped: new Set(mindCheckOf(freshClient.doc)?.skipped ?? []),
        workbook: freshVerification?.workbook ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(withoutLegacySet.toCheck).toHaveLength(1);

      // P2-2: Standing pre-#3920 legacy row on empty-col-0 B3; partial again:true report landing
      // ONLY on B3 overwrites B3's legacy mark and MUST surface newly-uncovered C3 in unreported.
      const legacyMind = await core.verifyDocument({ path, folderId: folder.id, sheet: "Vert" });
      if (!legacyMind.ok) throw new Error(`Not verified: ${legacyMind.reason}`);
      const legacyClient = await connectToMind(core, legacyMind.mind.id);
      await legacyClient.settled();
      const savedLegacyVer = verificationOf(legacyClient.doc);
      if (!savedLegacyVer?.workbook) throw new Error("Verification missing.");
      const { cells: _legacyCells, ...strippedLegacyWb } = savedLegacyVer.workbook;
      legacyClient.doc.transact(() => {
        writeVerification(legacyClient.doc.getMap(MIND_SETTINGS_FIELD), {
          ...savedLegacyVer,
          workbook: strippedLegacyWb,
        });
      });
      await legacyClient.settled();
      const legacyVerification = verificationOf(legacyClient.doc);
      if (!legacyVerification?.workbook) throw new Error("Verification missing.");
      const blocks = legacyClient.doc.getXmlFragment("blocks");
      const all = everySentence(blocks, { headings: true });
      const a2 = all.find((each) => each.text === "Rent");
      const b3 = all.find((each) => each.text === "200");
      if (!a2 || !b3) throw new Error("Expected cells missing.");
      const legacyA2 = legacyWorkbookStandsOn(a2, legacyVerification);
      const legacyB3 = legacyWorkbookStandsOn(b3, legacyVerification);
      if (!legacyA2 || !legacyB3) throw new Error("Legacy row claims missing.");

      legacyClient.doc.transact(() => {
        markSentence(a2.element, a2.from, a2.to, {
          id: "legacy-a2-standing",
          request: "req-yesterday",
          action: "check-against-documents",
          state: "supported",
          reason: null,
          detail: null,
          providerId: null,
          modelId: "Claude Code",
          text: "Rent",
          evidence: null,
          says: "Rent is 14000.",
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: folder.id, widened: false },
          versions: [],
          excluded: [],
          checkedAt: "2026-11-28T09:00:00.000Z",
          outside: true,
          judgedWith: fingerprintOf(legacyA2),
        });
        markSentence(b3.element, b3.from, b3.to, {
          id: "legacy-b3-standing",
          request: "req-yesterday",
          action: "check-against-documents",
          state: "supported",
          reason: null,
          detail: null,
          providerId: null,
          modelId: "Claude Code",
          text: "200",
          evidence: null,
          says: "2026 is 200 and 2027 is 300.",
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: folder.id, widened: false },
          versions: [],
          excluded: [],
          checkedAt: "2026-11-28T09:00:00.000Z",
          outside: true,
          judgedWith: fingerprintOf(legacyB3),
        });
        writeMindCheck(legacyClient.doc.getMap(MIND_SETTINGS_FIELD), {
          at: "2026-11-28T09:00:00.000Z",
          sentences: 2,
          stop: null,
          skipped: [sentenceKey("Vert")],
          unexamined: [],
        });
      });
      await legacyClient.settled();

      await askCheck(legacyMind.mind.id);
      const againTask = structured<Task>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: legacyMind.mind.id, again: true },
        }),
      );
      const b3Unit = againTask.sentences.find(
        (each) => each.text === "200" && each.column === "2026",
      );
      const c3Unit = againTask.sentences.find(
        (each) => each.text === "300" && each.column === "2027",
      );
      if (!b3Unit || !c3Unit) throw new Error("Expected B3/C3 units missing.");
      const landB3Only = structured<Reported>(
        await report(agent, legacyMind.mind.id, againTask.task, [
          { n: b3Unit.n, verdict: "supported", cites: [schedCite] },
        ]),
      );
      expect(landB3Only.unreported).toEqual([c3Unit.n]);
      expect(landB3Only.next).not.toBeNull();
      expect((await task(agent, legacyMind.mind.id)).sentences).toEqual([
        { n: 1, text: "300", column: "2027" },
      ]);
    });

    it("skipping a workbook sheet heading does not hide an unchecked table cell with the same raw text in noteHealth or readRecord (#3920)", async () => {
      const { core, folder, sources, agent, askCheck, shownClaimsOf } = await workbookEnv(
        "# Report\n\nOverview status is Annual revenue summary.\n",
      );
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
      const verified = await core.verifyDocument({
        path,
        folderId: folder.id,
        sheet: "Annual revenue summary",
      });
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      expect(given.sentences).toEqual([
        { n: 1, text: "Annual revenue summary" },
        { n: 2, text: "Overview", cell: "Annual revenue summary!A2", column: "Topic" },
        {
          n: 3,
          text: "Annual revenue summary",
          cell: "Annual revenue summary!B2",
          row: "Overview",
          column: "Status",
        },
      ]);
      // Skip ONLY the sheet heading ("Annual revenue summary"), leaving table cell B2 unchecked.
      const partial = structured<Reported>(
        await report(agent, mindId, given.task, [
          { n: 1, verdict: "nothing to check" },
          { n: 2, verdict: "nothing to check" },
        ]),
      );
      expect(partial.unreported).toEqual([3]);

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      const docs = await core.listDocuments();
      const verification = verificationOf(client.doc);
      const health = noteHealth(readMind(client), {
        claims,
        skipped: new Set(mindCheckOf(client.doc)?.skipped ?? []),
        workbook: verification?.workbook ?? null,
        citationCheck: (attributes) => citationState(attributes, docs, []).check,
      });
      expect(health.toCheck).toHaveLength(1);

      const record = readRecord({
        fragment: client.doc.getXmlFragment("blocks"),
        language: "en",
        documents: docs,
        kept: [],
        folderId: folder.id,
        t: (key, params) => translate("en", key, params),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
      });
      expect(record.notChecked).toBe(1);
    });

    it("BLOCKING 1 & 2: col-A Findings claims and mixed-row formula cells emit, mark independently, and accept changes cleanly while all-formula rows stay excluded (#3920)", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
        await workbookEnv(
          [
            "# Audit",
            "",
            "Supplier holds ISO 9001 certification per Audit report p.4.",
            "Revenue base is 100 and adjusted revenue is 110.",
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
        .text("A2", "Revenue")
        .number("B2", 100)
        .formula("C2", "B2*1.1", 110)
        .text("A3", "Total")
        .formula("B3", "B2", 100)
        .formula("C3", "C2", 110);
      const path = await writeSourceFile(sources, "FindingsAndMixed.xlsx", book.xlsx());
      const verified = await core.verifyDocument({ path, folderId: folder.id, allSheets: true });
      if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
      const mindId = verified.mind.id;
      await askCheck(mindId);

      const given = await task(agent, mindId);
      const findingA2 = given.sentences.find((each) => each.cell === "Findings!A2");
      const sourceB2 = given.sentences.find((each) => each.cell === "Findings!B2");
      const revB2 = given.sentences.find((each) => each.cell === "Model!B2");
      const revC2 = given.sentences.find((each) => each.cell === "Model!C2");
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
      // Mixed-row formula Model!C2 IS emitted; formula-only Total row (Model!A3/B3/C3) is NOT.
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
      expect(given.sentences.some((each) => each.cell?.startsWith("Model!A3"))).toBe(false);
      expect(given.sentences.some((each) => each.cell?.startsWith("Model!B3"))).toBe(false);
      expect(given.sentences.some((each) => each.cell?.startsWith("Model!C3"))).toBe(false);
      if (!findingA2 || !sourceB2 || !revB2 || !revC2) throw new Error("Expected cells missing.");

      const certCite = await citeQuote(
        "Supplier holds ISO 9001",
        "Supplier holds ISO 9001 certification per Audit report p.4.",
      );
      const revCite = await citeQuote(
        "Revenue base 100 adjusted 110",
        "Revenue base is 100 and adjusted revenue is 110.",
      );
      const handled = new Set([findingA2.n, sourceB2.n, revB2.n, revC2.n]);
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
        ]),
      );
      expect(reported).toMatchObject({ marked: 3, unreported: [], next: null });

      const client = await connectToMind(core, mindId);
      const claims = await shownClaimsOf(mindId, client);
      // Col-A mark stayed intact even though col B landed after it!
      expect(claims.map((each) => [each.sentence.text, each.shown.state])).toEqual([
        ["Supplier holds ISO 27001 certification", "contradicted"],
        ["100", "supported"],
        ["110", "supported"],
      ]);
      const colAClaim = claims[0];
      if (!colAClaim) throw new Error("Col-A claim missing.");
      expect(tableRowsOf(applyPlaced(readMind(client), colAClaim))[1]).toEqual([
        "Supplier holds ISO 9001 certification",
        "Audit report p.4",
      ]);
    });

    it("BLOCKING 3 & 4 + SHOULD FIX 2: live sheets on re-check, qualifier/unit/indented-label/skipped-year invalidation, two-phase land, partial mid-row stability, and blockId+occurrence skip isolation (#3920)", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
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
      const verified = await core.verifyDocument({ path, folderId: folder.id, allSheets: true });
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
      const batch1 = structured<Reported>(
        await report(agent, mindId, given.task, [
          ...given.sentences
            .filter((each) => !handled.has(each.n))
            .map((each) => ({ n: each.n, verdict: "nothing to check" })),
          {
            n: revAmount.n,
            verdict: "contradicted",
            cites: [finCite],
            explanation: "At £k scale, £110m would be 110,000.",
            change: { replace: "110", with: "110,000" },
          },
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
      expect(batch1.unreported).toEqual([budgetC2.n]);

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
      expect(task2.sentences).toEqual([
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
      expect(liveRecheck.sheets?.[0]).toContain("Row 2: Revenue | 110 | £m");
      expect(liveRecheck.sheets?.[0]).not.toContain("Row 2: Revenue | 110 | £k");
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
      // Editing skipped Budget!B2 (100 -> 250) invalidates sibling Budget!C2 (since B2 was a skipped
      // neighbour) while leaving Actual!B2 ("100" on another sheet) completely standing.
      expect(afterEdits.map((each) => [cellOfClaim(each), each.shown.state])).toEqual([
        ["Units!B2", "needs-recheck"],
        ["Units!C2", "needs-recheck"],
        ["Units!B3", "needs-recheck"],
        ["Units!C4", "needs-recheck"],
        ["Budget!C2", "needs-recheck"],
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
        "Units!B4",
        "Units!C4",
        "Budget!B2",
        "Budget!C2",
      ]);
      expect(afterEditTask.sheets?.[0]).toContain("Row 3: 2026 | 110");
      expect(afterEditTask.sheets?.[0]).toContain("Row 4:  | Other income | 110");
      expect(afterEditTask.sheets?.[1]).toContain("Row 2: Revenue | 250 | 150");
    });

    it("P1-1, P1-2, P2-5, and O(N) perf: preserves fresh col-A marks across calls, keeps Call-1 marks standing when Call 2 skips numeric sibling, normalizes empty legacyRows on Home, and lands 300 cells well under 1 s (#3920)", async () => {
      const { core, folder, sources, agent, askCheck, citeQuote, shownClaimsOf } =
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
      const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Audit" });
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

      // Editing A3 ("2025" -> "2026") AFTER Call 2 re-stamping MUST flip BOTH B3 and C3 to needs-recheck!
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

      // P2-5: Upgraded pre-#3920 workbook (`cells === undefined`) with a fresh per-cell col-A mark
      // and unchecked col B: Home `homeReading` and `decodeHomeSnapshot` MUST normalize `legacyRows ?? []`
      // so col B stays in `toCheck` (matching Editor).
      const upgraded = await core.verifyDocument({ path, folderId: folder.id, sheet: "Audit" });
      if (!upgraded.ok) throw new Error(`Not verified: ${upgraded.reason}`);
      const upClient = await connectToMind(core, upgraded.mind.id);
      await upClient.settled();
      const upSaved = verificationOf(upClient.doc);
      if (!upSaved?.workbook) throw new Error("Upgraded verification missing.");
      const { cells: _upCells, ...upNoCells } = upSaved.workbook;
      upClient.doc.transact(() => {
        writeVerification(upClient.doc.getMap(MIND_SETTINGS_FIELD), {
          ...upSaved,
          workbook: upNoCells,
        });
      });
      await upClient.settled();
      await askCheck(upgraded.mind.id);
      const upTask = await task(agent, upgraded.mind.id);
      const upA2 = upTask.sentences.find(
        (each) => each.text === "Supplier holds ISO 27001 certification",
      );
      if (!upA2) throw new Error("Upgraded col-A cell missing.");
      await report(agent, upgraded.mind.id, upTask.task, [
        { n: 1, verdict: "nothing to check" },
        { n: upA2.n, verdict: "supported", cites: [certCite] },
      ]);
      await upClient.settled();
      const [upSnapshot] = await core.readMindContents([upgraded.mind.id]);
      if (!upSnapshot) throw new Error("Upgraded snapshot missing.");
      expect(upSnapshot.legacyRows).toBeUndefined();
      const docs = await core.listDocuments();
      const homeCtx = {
        documents: docs,
        keptCitationTexts: [],
        library: { folders: [], groups: [], minds: [], documents: docs },
        folderId: folder.id,
      };
      const syncHome = homeReading(upSnapshot, homeCtx);
      const decodedHome = await decodeHomeSnapshot(upSnapshot);
      const withoutNormalization = readNoteState({
        doc: upClient.doc,
        cellFigures: upSnapshot.cellFigures,
        footing: upSnapshot.footing,
        documents: docs,
        keptCitationTexts: [],
        folderId: folder.id,
      });
      try {
        const asyncHome = await decodedHome.read(homeCtx);
        // B2 ("Audit report confirms 99%"), B3 ("110"), C3 ("150") = 3 (year "2025" is not a figure).
        // Without `legacyRows ?? []`, A2's per-cell mark would be misread as legacy and hide B2 (2).
        expect(withoutNormalization.health.toCheck).toHaveLength(2);
        expect(syncHome.health.toCheck).toHaveLength(3);
        expect(asyncHome.health.toCheck).toHaveLength(3);
      } finally {
        decodedHome.dispose();
      }

      // PERF: 50 rows × 6 columns = 300 cells must finish check_mind_yourself + report_check well under 1 s.
      const big = new WorkbookBuilder();
      const bigSheet = big.sheet("Large");
      bigSheet
        .text("A1", "Item")
        .text("B1", "Q1")
        .text("C1", "Q2")
        .text("D1", "Q3")
        .text("E1", "Q4")
        .text("F1", "FY");
      for (let r = 2; r <= 51; r++) {
        bigSheet
          .text(`A${r}`, `Metric ${r}`)
          .number(`B${r}`, 42)
          .number(`C${r}`, 42)
          .number(`D${r}`, 42)
          .number(`E${r}`, 42)
          .number(`F${r}`, 42);
      }
      const bigPath = await writeSourceFile(sources, "Large300.xlsx", big.xlsx());
      const bigVer = await core.verifyDocument({
        path: bigPath,
        folderId: folder.id,
        sheet: "Large",
      });
      if (!bigVer.ok) throw new Error(`Not verified: ${bigVer.reason}`);
      await askCheck(bigVer.mind.id);
      const metricCite = await citeQuote(
        "metric value 42",
        "Every metric value in the schedule is 42.",
      );

      const tTaskStart = performance.now();
      const bigTask = await task(agent, bigVer.mind.id);
      const taskMs = performance.now() - tTaskStart;
      expect(bigTask.sentences).toHaveLength(301);

      const tLandStart = performance.now();
      const bigReport = structured<Reported>(
        await report(
          agent,
          bigVer.mind.id,
          bigTask.task,
          bigTask.sentences.map((each) =>
            each.row
              ? { n: each.n, verdict: "supported", cites: [metricCite] }
              : { n: each.n, verdict: "nothing to check" },
          ),
        ),
      );
      const landMs = performance.now() - tLandStart;
      expect(bigReport).toMatchObject({ marked: 250, unreported: [], next: null });
      // Target < 1000 ms (down from 49,500 ms O(N²) regression).
      expect(taskMs).toBeLessThan(1_000);
      expect(landMs).toBeLessThan(1_000);
    });
  });
});
