/**
 * What matching quotes decides in a check, kept exactly as it was while a cited page's normalised
 * text came to be kept from one quote to the next (#3948): each sentence, Passage and [cite:…]
 * handed out, every report's answer, the Note's marks and check record after each, and the cite
 * Tool's answer for each quote, as recorded before that change. The quotes are found only once
 * normalised (curly quotes, full-width punctuation, soft hyphens, a line break, traditional
 * characters), or are on their page twice, or on no page.
 */

import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { citationOf } from "../helpers/citations";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { type Agent, citeOf, type Given, mindIdOf, runner } from "../helpers/ownRunShared";
import { noteNow, shapeOf, stable } from "../helpers/transcript";

/** A sentence of the Note, citing `quote` in the Passage that holds `select` of `file`. */
interface Cited {
  note: string;
  file: string;
  select: string;
  quote: string;
}

const FILLER = Array.from(
  { length: 40 },
  (_, at) => `Mooring ${at + 1} was checked on the morning round.`,
);

const HARBOUR = [
  'The keeper said "the tide turns at noon" and rang the bell.',
  "Ferry times： 9：30， 11：00 and 14：30．",
  "Tickets cost 12 dollars (cash only).",
  "The break\u00adwater shelters the inner harbour from storms.",
  "The pilots meet every ship at the out\u00ad",
  "side buoy before dawn.",
  "The tide gauge at the north pier",
  "records the sea level every six minutes.",
  "Gulls follow the fishing boats home.",
  "The harbour has an inter-",
  "national crew in summer.",
  "Gulls follow the fishing boats home.",
  ...FILLER.slice(0, 50 - 12 - 1),
  "The harbour wall was raised in 1953",
  "after the great North Sea flood.",
  ...FILLER.slice(0, 5),
].join("\n");

const TIDES_ZH = [
  "大潮每月出现两次，在新月和满月的时候。",
  "小潮的潮差最小，约为一米。",
  "港口的潮位站建于1953年。",
  "潮汐是由月球和太阳的引力",
  "共同作用形成的。",
].join("\n");

const HARBOUR_NOTE: Cited[] = [
  {
    note: "The keeper rang the bell when the tide turned at noon.",
    file: "Harbour.txt",
    select: 'The keeper said "the tide turns at noon" and rang the bell.',
    quote: "The keeper said “the tide turns at noon” and rang the bell.",
  },
  {
    note: "The first ferry leaves at half past nine.",
    file: "Harbour.txt",
    select: "Ferry times： 9：30， 11：00 and 14：30．",
    quote: "Ferry times: 9:30, 11:00 and 14:30.",
  },
  {
    note: "The last ferry leaves at half past two.",
    file: "Harbour.txt",
    select: "Ferry times： 9：30， 11：00 and 14：30．",
    quote: "Ferry times:9:30,11:00 and 14:30.",
  },
  {
    note: "A ticket costs twelve dollars.",
    file: "Harbour.txt",
    select: "Tickets cost 12 dollars (cash only).",
    quote: "Tickets cost １２ dollars (cash only).",
  },
  {
    note: "A breakwater shelters the inner harbour.",
    file: "Harbour.txt",
    select: "The break\u00adwater shelters the inner harbour from storms.",
    quote: "The breakwater shelters the inner harbour from storms.",
  },
  {
    note: "Pilots meet ships at the outside buoy.",
    file: "Harbour.txt",
    select: "side buoy before dawn.",
    quote: "The pilots meet every ship at the outside buoy before dawn.",
  },
  {
    note: "The north pier gauge records the sea level every six minutes.",
    file: "Harbour.txt",
    select: "records the sea level every six minutes.",
    quote: "The tide gauge at the north pier records the sea level every six minutes.",
  },
  {
    note: "The crew is international in summer.",
    file: "Harbour.txt",
    select: "national crew in summer.",
    quote: "The harbour has an international crew in summer.",
  },
  {
    note: "Gulls follow the boats home.",
    file: "Harbour.txt",
    select: "Gulls follow the fishing boats home.",
    quote: "Gulls follow the fishing boats home.",
  },
  {
    note: "The wall was raised after the 1953 flood.",
    file: "Harbour.txt",
    select: "after the great North Sea flood.",
    quote: "The harbour wall was raised in 1953 after the great North Sea flood.",
  },
  {
    note: "Whales visit the harbour every spring.",
    file: "Harbour.txt",
    select: "Tickets cost 12 dollars (cash only).",
    quote: "Whales visit the harbour every spring.",
  },
  {
    note: "大潮每月出现两次。",
    file: "潮汐.txt",
    select: "大潮每月出现两次，在新月和满月的时候。",
    quote: "大潮每月出現兩次，在新月和滿月的時候。",
  },
  {
    note: "小潮的潮差约为一米。",
    file: "潮汐.txt",
    select: "小潮的潮差最小，约为一米。",
    quote: "小潮的潮差最小, 约为一米。",
  },
  {
    note: "潮位站建于1953年。",
    file: "潮汐.txt",
    select: "港口的潮位站建于1953年。",
    quote: "港口的潮位站建于１９５３年。",
  },
  {
    note: "潮汐由月球和太阳的引力形成。",
    file: "潮汐.txt",
    select: "共同作用形成的。",
    quote: "潮汐是由月球和太阳的引力共同作用形成的。",
  },
];

const buoy = (at: number) =>
  `Buoy ${at + 1} reported a swell of ${(at % 9) + 1} metres at ${String(at % 24).padStart(2, "0")}:${String((at * 7) % 60).padStart(2, "0")}.`;
const QUIET = "Buoy 7 went quiet for an hour.";
const LONG_PARTS = {
  start: "The survey of the outer banks began on the first of May.",
  middle: 'The log notes "calm seas" on the longest day.',
  end: "The survey closed when the last buoy was hauled in.",
};
/** A Document of 130,000 characters on one line: a plain text file's one Unit. */
const LONG = (() => {
  const half = (from: number) => Array.from({ length: 1240 }, (_, at) => buoy(from + at)).join(" ");
  const text = [
    LONG_PARTS.start,
    half(0),
    LONG_PARTS.middle,
    QUIET,
    half(1240),
    QUIET,
    LONG_PARTS.end,
  ].join(" ");
  return `${text} ${"Calm. ".repeat(Math.ceil((130_000 - text.length) / 6))}`.slice(0, 130_000);
})();

const LONG_NOTE: Cited[] = [
  {
    note: "The survey began on the first of May.",
    file: "Survey.txt",
    select: LONG_PARTS.start,
    quote: "the Survey of the outer banks began on the First of May.",
  },
  {
    note: "The longest day had calm seas.",
    file: "Survey.txt",
    select: LONG_PARTS.middle,
    quote: "The log notes “calm seas” on the longest day.",
  },
  {
    note: "Buoy 7 went quiet.",
    file: "Survey.txt",
    select: QUIET,
    quote: QUIET,
  },
  {
    note: "The survey closed with the last buoy.",
    file: "Survey.txt",
    select: LONG_PARTS.end,
    quote: "The survey closed when the last buoy was hauled\u00ad in.",
  },
  {
    note: "The survey found a wreck.",
    file: "Survey.txt",
    select: LONG_PARTS.start,
    quote: "The survey found a wreck off the outer banks.",
  },
];

/**
 * The User's own Claude Code checking a Note of `cited` sentences, each with its Citation, then
 * the cite Tool's answer for each quote: every step as the agent and the User see it.
 */
async function checked(files: { file: string; body: string }[], cited: Cited[]) {
  const steps: unknown[] = [];
  let client: MindClient | null = null;
  const noteAfter = async (after: string) => {
    if (client) steps.push({ after, ...(await noteNow(client)) });
  };
  const call = async (agent: Agent, name: string, args: Record<string, unknown>) => {
    const shaped = shapeOf(await agent.callTool({ name, arguments: args }));
    steps.push({ call: name, ...shaped });
    return shaped;
  };
  const run = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    const seen = new Map<string, string[]>();
    let given = (await call(agent, "check_mind_yourself", { mindId })).given as Given;
    while ((given.sentences ?? []).length > 0 && given.task) {
      const passages = new Map<string, string[]>();
      for (const each of given.passages ?? []) {
        if (each.text !== undefined) {
          const list = seen.get(each.passageId) ?? [];
          list.push(each.text);
          seen.set(each.passageId, list);
          passages.set(each.ref, [each.text]);
        } else if (each.held) {
          passages.set(each.ref, [...(seen.get(each.passageId) ?? [])]);
        }
      }
      const results = (given.sentences ?? []).map((sentence) => {
        const own = cited.find((each) => each.note === sentence.text);
        const needle = own?.select.slice(0, 12) ?? sentence.text;
        const shown = (sentence.passages ?? [])
          .flatMap((ref) => passages.get(ref) ?? [])
          .map((text) => citeOf(text, needle))
          .filter((cite): cite is string => cite !== null)
          .slice(0, 1);
        const cites = [...(sentence.cited ?? []), ...shown];
        return { n: sentence.n, verdict: cites.length > 0 ? "supported" : "not found", cites };
      });
      const reported = await call(agent, "report_check", { mindId, task: given.task, results });
      await noteAfter("a report");
      given = (
        reported.refused
          ? (await call(agent, "check_mind_yourself", { mindId })).given
          : reported.given
      ) as Given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: run.adapter },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const docs = await addAndProcess(
    core,
    await Promise.all(files.map(({ file, body }) => writeSourceFile(sources, file, body))),
  );
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  for (const doc of docs) await core.assignDocumentGroup(doc.id, coast.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [coast.id],
    propose: false,
  });
  const mind = await core.createMind({ title: "Harbour notes", folderId: coast.id });
  client = await connectToMind(core, mind.id);
  const blocks = [];
  for (const each of cited) {
    const doc = docs[files.findIndex(({ file }) => file === each.file)];
    if (!doc) throw new Error(`${each.file} wasn't added.`);
    const citation = await citationOf(core, doc, each.select);
    const paragraph = note(each.note);
    blocks.push({
      ...paragraph,
      content: [
        ...(paragraph.content ?? []),
        { ...citation, attrs: { ...citation.attrs, quote: each.quote } },
      ],
    });
  }
  writeMind(client, blocks);
  await client.settled();
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  await core.checkWithOwnAi(mind.id);
  await expect.poll(() => ends.length, { timeout: 60_000 }).toBeGreaterThan(0);
  steps.push({ ended: ends });

  const agent = await connectLegacyAgent(launch);
  for (const each of cited) {
    const { passages } = shapeOf(
      await agent.callTool({ name: "search", arguments: { query: each.select } }),
    ).given as { passages: { passageId: string }[] };
    steps.push({ quote: each.quote });
    await call(agent, "cite", {
      citations: passages.slice(0, 3).map(({ passageId }) => ({ passageId, quote: each.quote })),
    });
  }
  return stable(steps);
}

const snapshot = (name: string) => `../fixtures/quote-match/${name}.json.snap`;

describe("what matching quotes decides in a check stays as it was (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a check's sentences, Passages, [cite:…], report answers, marks and check record, and the cite Tool's answers, stay as recorded while a cited page's normalised text is kept between quotes (#3948): quotes found only once normalised (curly quotes, full-width punctuation, soft hyphens, line breaks, a Unit's end, traditional characters, spaces by Chinese), one on its page twice and one on no page; fails_when=any step of the transcript differs from the recording
  it("quotes found only once normalised, in English and Chinese", async () => {
    const transcript = await checked(
      [
        { file: "Harbour.txt", body: HARBOUR },
        { file: "潮汐.txt", body: TIDES_ZH },
      ],
      HARBOUR_NOTE,
    );
    await expect(transcript).toMatchFileSnapshot(snapshot("normalised"));
  }, 120_000);

  // protects=the same transcript on one page of 130,000 characters (#3948): quotes at its start, middle and end, one on it twice and one not on it; fails_when=any step of the transcript differs from the recording
  it("quotes on a page of 130,000 characters", async () => {
    expect(LONG.length).toBe(130_000);
    const transcript = await checked([{ file: "Survey.txt", body: LONG }], LONG_NOTE);
    await expect(transcript).toMatchFileSnapshot(snapshot("long-page"));
  }, 120_000);
});
