/**
 * What a source says of every one (#5036): a check gives a few lines of a call, and a run that
 * read only those reported "only for the named depots" of what each manager had asked for. Its
 * first such result waits until it has read the rest, when one read holds it.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { createRestOfSource } from "../../src/core/agents/restOfSource";
import { buildAgentShim } from "../helpers/agents";
import { checkOnOwnAi, type Judge } from "../helpers/ownCheckAnswers";
import { type Agent, called, citeOf, type Given } from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const DEPOTS = [
  ...["Aldermoor", "Birkfield", "Castlewick", "Dunmere", "Eastbrook", "Farrowdale"],
  ...["Glenhays", "Holmbury", "Inverleith", "Kingsmarsh", "Langthorne", "Millhaven"],
];
const wants = (depot: string) =>
  `The depot manager at ${depot} wants the training outside the loading hours.`;
const CALL = DEPOTS.map(
  (depot, at) =>
    `Speaker 1: Next is ${depot}. How many vehicles are there?\n\nSpeaker 2: There are ${at + 9} vehicles at ${depot}, and the loading starts at five in the morning. RouteDesk can give each vehicle its gate before it arrives, so the queue at ${depot} should shrink.\n\nSpeaker 3: ${wants(depot)}\n\nSpeaker 1: Then ${depot} goes live in week ${at + 2}. I'll put ${depot} in the cost sheet, with the tablets on a line of their own.`,
).join("\n\n");
const LONG = `${CALL}\n\n${Array.from(
  { length: 3_000 },
  (_, at) => `Speaker 2: Line ${at} of the timetable stays as it was printed for the crews.`,
).join("\n\n")}`;

const EACH = "Each depot manager wants the training outside the loading hours.";

const oneOf = (given: Given): string | null => {
  for (const { text } of given.passages ?? [])
    for (const depot of DEPOTS) {
      const cite = citeOf(text, wants(depot));
      if (cite) return cite;
    }
  return null;
};
const answer = (given: Given, verdict: string) =>
  (given.sentences ?? []).map(({ n }) => ({
    n,
    verdict,
    explanation: "It says so only of some depots.",
    cites: [oneOf(given)],
  }));
const readCall = async (agent: Agent, given: Given) => {
  const [call] = (given.passages ?? []) as { documentId?: string }[];
  return called(agent, "read_passages", { documentId: call?.documentId, cited: true });
};
const check = (sentence: string, judge: Judge, call = CALL) =>
  checkOnOwnAi(sentence, judge, { "Call.md": call });

// protects=an "overstated" of a sentence that speaks of all, by a run that read only the lines given, waits once for the rest of the source, and what it finds there lands (#5036); fails_when=the first result lands, or the message doesn't name the Document
test("a sentence on each depot is judged once more after the whole call was read", async () => {
  let told = "";
  let page = 0;
  const { pages, states } = await check(EACH, async (agent, given) => {
    if (page++ === 0) return answer(given, "overstated");
    told = JSON.stringify(given);
    const whole = await readCall(agent, given);
    const cites = DEPOTS.map((depot) => citeOf(whole.text, wants(depot)));
    return [{ n: given.sentences?.[0]?.n, verdict: "supported", cites: cites.slice(0, 5) }];
  });
  expect(pages).toHaveLength(2);
  expect(told).toContain("The lines given are only part of “Call”");
  expect(states).toEqual(["supported"]);
});

// protects=the hold comes once, and never where reading more can't help (#5036); fails_when=a second result is held, a run that read the call is asked to read it, or one too long for a read is asked for
test("a second result stands, as does one of a run that read the call or can't in one read", async () => {
  const twice = await check(EACH, async (_agent, given) => answer(given, "overstated"));
  expect(twice.pages).toHaveLength(2);
  expect(twice.states).toEqual(["unsupported"]);
  for (const cited of [true, false]) {
    const read = await check(EACH, async (agent, given) => {
      const [call] = (given.passages ?? []) as { documentId?: string }[];
      await called(agent, "read_passages", { documentId: call?.documentId, cited });
      return answer(given, "partly supported");
    });
    expect(read.pages).toHaveLength(1);
  }
  const long = await check(EACH, async (_agent, given) => answer(given, "overstated"), LONG);
  expect(long.pages).toHaveLength(1);
  expect(long.states).toEqual(["unsupported"]);
});

test("a short Document given whole counts as read, and a sentence on one depot isn't asked again", async () => {
  const short = await check(
    EACH,
    async (_agent, given) => answer(given, "overstated"),
    `${wants("Aldermoor")} The one at Birkfield has no wish.`,
  );
  expect(short.pages).toHaveLength(1);
  const one = await check("The Aldermoor manager wants no training.", async (_agent, given) =>
    answer(given, "overstated"),
  );
  expect(one.pages).toHaveLength(1);
});

describe("which sentences speak of all", () => {
  const heldFor = (sentence: string) => {
    const held: string[] = [];
    createRestOfSource({
      shown: () => [],
      inOneRead: () => ({ document: "Call", passages: [{ text: "[:1.1aa] One." }] }),
    }).readResults(
      undefined,
      [{ n: 1, verdict: "overstated", evidence: [{ documentId: "call" }] }],
      () => `b1\u00000\u0000${sentence}\u0000`,
      (_n, documents) => held.push(documents),
    );
    return held.length > 0;
  };
  test.each([
    ["Every site opens in May.", true],
    ["Both managers agreed.", true],
    ["各站的站长都希望避开装货时间。", true],
    ["所有车辆已登记。", true],
    ["两个部门均已签字。", true],
    ["The Aldermoor site opens in May.", false],
    ["Overall revenue rose.", false],
    ["平均价格上涨。", false],
    ["首都的办公室已开放。", false],
  ])("%s: %s", (sentence, all) => expect(heldFor(sentence)).toBe(all));
});
