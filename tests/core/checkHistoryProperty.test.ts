/**
 * A check asked for in chat, in seeded random sequences of an AI's calls and the User's changes
 * (#3948): plain pages, checks of every sentence again begun, carried on and run to their end, a
 * second and a third, plain calls after one, results taken off, sentences edited and deleted, and
 * late reports of any page of any check before. Whatever the sequence, a report never replaces a
 * result that a check of every sentence again begun after its page was given landed, while that
 * result stands; every line saying what a check holds, or which results stand, is true of the Note
 * when given; and an honest run then reaches the end with every sentence marked.
 *
 * Each report gives every sentence the verdict other than its mark's, so whatever lands shows.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, readMind, takeResultOff } from "../helpers/minds";
import { called } from "../helpers/ownRunShared";

/** A seeded generator, so a failing sequence comes back the same. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A sentence of about 380 characters, so a Note of 45 takes two pages. */
const sentenceOf = (at: number) =>
  `Berth ${at} took ${at * 5 + 2} ships in April while the harbour master logged every mooring, ${"the tide gauge, the crane hours and the pilot boarding times for the south quay ".repeat(4)}and filed the log on day ${at}.`;

const NOTE = Array.from({ length: 45 }, (_, at) => sentenceOf(at + 1));
const STEPS = 100;

type Verdict = "not found" | "own view";
const STATE_OF: Record<Verdict, string> = { "not found": "unsupported", "own view": "own-view" };

/** A check of every sentence again, as the AI sees it: when its first page came, and whether that call surely began it. */
interface Pass {
  began: number;
  sure: boolean;
}

interface Page {
  task: string;
  sentences: { n: number; text: string }[];
  /** The step it was given at. */
  at: number;
  pass?: Pass;
}

interface Result {
  task?: string;
  sentences?: { n: number; text: string }[];
  next?: string | null;
  how?: string;
  counts?: Record<string, number>;
  marked?: number;
}

const tally = {
  sequences: 0,
  steps: 0,
  reports: 0,
  landed: 0,
  sentencesLanded: 0,
  heldBack: 0,
  guarded: 0,
  callsRefused: 0,
  reportsRefused: 0,
  factsLines: 0,
};

/** The numbers "1–3, 5, 7–9" names. */
const numbersIn = (runs: string): number[] =>
  runs.split(", ").flatMap((run) => {
    const [from, to = from] = run.split("–").map(Number);
    if (from === undefined || to === undefined || Number.isNaN(from) || Number.isNaN(to)) {
      throw new Error(`“${runs}” names no numbers.`);
    }
    return Array.from({ length: to - from + 1 }, (_, at) => from + at);
  });

const STANDS =
  /Sentences? (.+?) (?:have results|has a result) from the check of every sentence again, which began after this page was given/;

async function sequence(seed: number) {
  const random = seeded(seed);
  const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(random() * list.length)];
  const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
  const sources = await createSourceFolder();
  const [log] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour log.md", "# Harbour log\n\nThe moorings were full.\n"),
  ]);
  if (!log) throw new Error("The harbour log wasn't added.");
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "The port." });
  await core.assignDocumentGroup(log.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const created = await called(agent, "create_mind", {
    title: "Berth notes",
    folderId: folder.id,
    markdown: NOTE.join("\n\n"),
  });
  const { mindId } = created.given as { mindId: string };
  const client = await connectToMind(core, mindId);

  const marks = async () => {
    await client.settled();
    return new Map(
      claimSpans(readMind(client)).map((span) => [
        span.sentence.text,
        span.check.state === "unsupported" && span.check.unsupported?.word === "own-view"
          ? "own-view"
          : span.check.state,
      ]),
    );
  };
  const sentencesNow = () => {
    const texts: string[] = [];
    readMind(client).forEach((block) => {
      if (block.type.name === "paragraph" && block.textContent !== "") {
        texts.push(block.textContent);
      }
    });
    return texts;
  };

  let at = 0;
  const pages: Page[] = [];
  /** Each task's check of every sentence again, by a name a call with again: true gave. */
  const passOf = new Map<string, Pass>();
  /** Whether a check of every sentence again may be going on: no report has ended a check since. */
  let mayGo = false;
  /** The page whose report landed each sentence's mark. */
  const landedFrom = new Map<string, Page>();
  /** When each task was last given: a report names a task, so it is of that task's latest page. */
  const lastGiven = new Map<string, number>();

  const textOf = (task: string, n: number) =>
    pages
      .find((each) => each.task === task && each.sentences.some((s) => s.n === n))
      ?.sentences.find((s) => s.n === n)?.text;

  /** Every line a result leads with about what its check holds is true of the Note now. */
  const factsTrue = (result: Result, now: ReadonlyMap<string, string>) => {
    const lines = `${result.next ?? ""}\n${result.how ?? ""}`
      .split("\n")
      .filter((line) => line.startsWith("IncarnaMind holds "));
    for (const line of lines) {
      tally.factsLines += 1;
      const said =
        /^IncarnaMind holds (\d+) results? of this check, for sentences? (.+?)\.(?: |$)/.exec(line);
      const [, count, named = ""] = said ?? [];
      // Past its bound the line counts by task, naming no sentence to read back.
      if (!said || named.startsWith("of ")) continue;
      let total = 0;
      for (const part of named.split("; ")) {
        const of = /^(.+) of task (\S+)$/.exec(part);
        expect(of, line).not.toBeNull();
        const [, runs = "", task = ""] = of ?? [];
        for (const n of numbersIn(runs)) {
          total += 1;
          const text = textOf(task, n);
          expect(text, `${line}: sentence ${n} of task ${task} was never given`).toBeDefined();
          expect(now.has(text ?? ""), `${line}: “${text}” has no result`).toBe(true);
        }
      }
      expect(total, line).toBe(Number(count));
    }
  };

  /** Takes in a page the AI was given, and checks what the result says. */
  const take = (
    result: Result,
    via: "again" | "plain" | "handed",
    now: ReadonlyMap<string, string>,
  ) => {
    factsTrue(result, now);
    const sure = !mayGo;
    if (via === "again") mayGo = true;
    if (result.counts) mayGo = false;
    const sentences = result.sentences ?? [];
    if (!result.task || sentences.length === 0) return undefined;
    let pass = passOf.get(result.task);
    if (!pass && via === "again") {
      pass = { began: at, sure };
      passOf.set(result.task, pass);
    }
    const page: Page = { task: result.task, sentences, at, ...(pass && { pass }) };
    pages.push(page);
    lastGiven.set(result.task, at);
    return page;
  };

  const ask = async (again: boolean) => {
    at += 1;
    const call = await called(agent, "check_mind_yourself", {
      mindId,
      ...(again && { again: true }),
    });
    if (call.refused) {
      tally.callsRefused += 1;
      return undefined;
    }
    return take(call.given as Result, again ? "again" : "plain", await marks());
  };

  const report = async (page: Page) => {
    at += 1;
    tally.reports += 1;
    const before = await marks();
    const results = page.sentences.map(({ n, text }) => {
      const mark = before.get(text);
      const verdict: Verdict =
        mark === "own-view"
          ? "not found"
          : mark === "unsupported"
            ? "own view"
            : text.length % 2 === 0
              ? "not found"
              : "own view";
      return { n, text, verdict };
    });
    const givenAt = lastGiven.get(page.task) ?? page.at;
    const guarded = page.sentences.filter(({ text }) => {
      const from = landedFrom.get(text)?.pass;
      return before.has(text) && from?.sure === true && from.began > givenAt;
    });
    const call = await called(agent, "report_check", {
      mindId,
      task: page.task,
      results: results.map(({ n, verdict }) => ({ n, verdict })),
    });
    const after = await marks();
    tally.guarded += guarded.length;
    for (const { text } of guarded) {
      expect(after.get(text), `a later check of every sentence again's result on “${text}”`).toBe(
        before.get(text),
      );
    }
    if (call.refused) {
      tally.reportsRefused += 1;
      for (const { text } of page.sentences) expect(after.get(text)).toBe(before.get(text));
      return { page: undefined, ended: false };
    }
    const result = call.given as Result;
    let landed = 0;
    for (const { text, verdict } of results) {
      if (after.get(text) !== before.get(text) && after.get(text) === STATE_OF[verdict]) {
        landedFrom.set(text, page);
        landed += 1;
      }
    }
    if (landed > 0) {
      tally.landed += 1;
      tally.sentencesLanded += landed;
    }
    const stands = STANDS.exec(result.next ?? "");
    for (const n of stands ? numbersIn(stands[1] ?? "") : []) {
      tally.heldBack += 1;
      const text = page.sentences.find((each) => each.n === n)?.text ?? "";
      expect(after.has(text), `sentence ${n}, said to have a result that stands`).toBe(true);
      expect(after.get(text)).toBe(before.get(text));
      expect(
        landedFrom.get(text)?.at ?? -1,
        `sentence ${n}'s result came after its page`,
      ).toBeGreaterThan(givenAt);
    }
    return { page: take(result, "handed", after), ended: result.counts !== undefined };
  };

  const runToEnd = async (again: boolean) => {
    let next = await ask(again);
    for (let round = 0; round < 8; round += 1) {
      if (!next) return;
      const reported = await report(next);
      if (reported.ended) return;
      next = reported.page ?? (await ask(again));
    }
  };

  const change = async (texts: (blocks: string[]) => string[] | null) => {
    at += 1;
    const now = sentencesNow();
    const changed = texts(now);
    if (!changed) return;
    editMind(client, (blocks) =>
      blocks.flatMap((block) => {
        const text = block.content?.map((each) => each.text ?? "").join("") ?? "";
        const at = now.indexOf(text);
        const to = at >= 0 ? changed[at] : text;
        if (to === undefined || to === "") return [];
        return to === text ? [block] : [{ ...block, content: [{ type: "text", text: to }] }];
      }),
    );
    await client.settled();
  };

  await ask(false);
  for (let step = 0; step < STEPS; step += 1) {
    tally.steps += 1;
    const roll = random();
    const latest = pages.at(-1);
    if (roll < 0.28 && latest) await report(latest);
    else if (roll < 0.44) {
      const earlier = pick(pages);
      if (earlier) await report(earlier);
    } else if (roll < 0.53) await ask(false);
    else if (roll < 0.62) await ask(true);
    else if (roll < 0.7) await runToEnd(true);
    else if (roll < 0.76) await runToEnd(false);
    else if (roll < 0.84) {
      const marked = [...(await marks()).keys()];
      const text = pick(marked);
      if (text) {
        at += 1;
        await takeResultOff(client, text);
        landedFrom.delete(text);
      }
    } else if (roll < 0.93) {
      await change((now) => {
        const text = pick(now);
        return text
          ? now.map((each) => (each === text ? each.replace(" took ", " then took ") : each))
          : null;
      });
    } else {
      await change((now) => {
        const text = pick(now);
        return text && now.length > 30 ? now.map((each) => (each === text ? "" : each)) : null;
      });
    }
  }

  // An honest run: each page reported whole, the next taken from its result or a call, until a
  // report ends the check or a call finds nothing left.
  let ended = false;
  let next = await ask(false);
  for (let round = 0; round < 20 && !ended; round += 1) {
    if (!next) {
      next = await ask(false);
      if (!next) ended = true;
      continue;
    }
    const reported = await report(next);
    ended = reported.ended;
    next = reported.page;
  }
  expect(ended, "the honest run reached the end").toBe(true);
  const finalMarks = await marks();
  for (const text of sentencesNow()) {
    expect(finalMarks.has(text), `“${text}” has no result at the end`).toBe(true);
  }
  tally.sequences += 1;
  await agent.close();
  await core.close();
}

describe("a check asked for in chat over checks before it (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  afterAll(() => {
    console.info(`check history property: ${JSON.stringify(tally)}`);
  });

  // protects=whatever the order of plain pages, checks of every sentence again begun, carried on and ended, a second and third one, plain calls after one, results taken off, sentences edited and deleted, and late reports of any page of any check before, a report never replaces a result a check of every sentence again begun after its page landed while that result stands, every facts line and every line about such results is true of the Note when given, and an honest run reaches the end with every sentence marked; fails_when=such a result changes under a late report, a line names a sentence with no result or one whose result came before the page, or the honest run ends with a sentence unmarked or never ends
  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    "keeps later checks' results and says only what holds (seed %i)",
    async (seed) => {
      await sequence(seed);
    },
    300_000,
  );
});
