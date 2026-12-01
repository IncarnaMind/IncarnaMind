/**
 * A check asked for in chat, driven in a seeded random order the way a busy AI app can (#3948):
 * two Notes on one AI, reports duplicated, stale and out of order, one leaving a sentence out,
 * `check_mind_yourself` between reports, checks of every sentence again begun and abandoned, and
 * the connection replaced mid-check. Whatever the order, every sentence ends with one mark of its
 * own verdict, and a report says a check is done only once every sentence of it has a result
 * from it.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { type Agent, called, type Given } from "../helpers/ownRunShared";

/** A seeded generator, so a failing case comes back the same. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A sentence of about 380 characters, so a Note of 90 takes three pages or more. */
const sentenceOf = (note: string, at: number) =>
  `${note} ${at} handled ${at * 7 + 3} ships in March while the harbour master logged every berth, ${"the tide gauge, the crane hours and the pilot boarding times for the north quay ".repeat(4)}and filed the log on day ${at}.`;

const NOTES = {
  pier: Array.from({ length: 90 }, (_, at) => sentenceOf("Pier", at + 1)),
  quay: Array.from({ length: 60 }, (_, at) => sentenceOf("Quay", at + 1)),
};

/** Each sentence's one verdict, whichever report of it lands, and the mark it leaves. */
const verdictOf = (text: string) => (text.length % 2 === 0 ? "not found" : "own view");
const STATE_OF = { "not found": "unsupported", "own view": "own-view" } as const;

interface Page extends Given {
  more?: string;
  counts?: Record<string, number>;
}

/** What one Note's check has given, as the AI would hold it. */
interface Held {
  mindId: string;
  sentences: readonly string[];
  pages: Page[];
  again: boolean;
  /** In a check of every sentence again, the sentences a report of one of its pages carried. */
  reported: Set<string>;
  /** The tasks given since this check began, so a report of an older one isn't counted in it. */
  tasks: Set<string>;
  /** Whether a plain check goes on, or would on a call without again once one over it ends. */
  plainGoing: boolean;
  /** Whether the check of every sentence going on began over a plain one. */
  over: boolean;
  /** The tasks of the plain check that one began over. */
  plainTasks: Set<string>;
}

async function setUp() {
  const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
  const sources = await createSourceFolder();
  const [log] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour log.md", "# Harbour log\n\nThe quays were busy.\n"),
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
  const held: Held[] = [];
  for (const [title, sentences] of Object.entries(NOTES)) {
    const created = await called(agent, "create_mind", {
      title,
      folderId: folder.id,
      markdown: sentences.join("\n\n"),
    });
    const { mindId } = created.given as { mindId: string };
    held.push({
      mindId,
      sentences,
      pages: [],
      again: false,
      reported: new Set(),
      tasks: new Set(),
      plainGoing: false,
      over: false,
      plainTasks: new Set(),
    });
  }
  return { core, launch, agent, held };
}

describe("a check asked for in chat, in any order (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  // protects=whatever order an AI's calls come in, duplicated, stale or out of order, with sentences left out, check_mind_yourself between reports, checks of every sentence again begun and plain calls and reports made while one is going on, and the connection replaced mid-check, two Notes at once, every sentence ends with one mark of its own verdict, and a report says a check of every sentence again is done only once a report of this check carried each sentence; fails_when=a sentence ends with no mark, two, or another sentence's verdict, or a check of every sentence again says it is done while a sentence of it was never reported in it
  it.each([1, 2, 3, 4])(
    "ends with one mark of its own verdict on every sentence (seed %i)",
    async (seed) => {
      const random = seeded(seed);
      const pick = <T>(list: readonly T[]): T | undefined =>
        list[Math.floor(random() * list.length)];
      const started = await setUp();
      const { core, launch, held } = started;
      let agent: Agent = started.agent;
      const reconnect = async () => {
        await agent.close();
        agent = await connectLegacyAgent(launch);
      };
      const live = () => agent;

      /** Takes a page the AI was given in: a check_mind_yourself result or a report's. */
      const take = (note: Held, given: Page) => {
        if ((given.sentences ?? []).length === 0) return;
        note.pages.push(given);
        if (given.task) note.tasks.add(given.task);
      };
      const ask = async (note: Held, again: boolean) => {
        // A plain call while a check of every sentence again is going on goes on with it, unless
        // that check landed nothing and began over a plain one, which then goes on.
        const resumes = !again && note.again && note.reported.size === 0 && note.over;
        const every = !resumes && (again || note.again);
        if (every && !note.again) {
          note.over = note.plainGoing;
          note.plainTasks = new Set(note.over ? note.tasks : []);
        }
        if (every !== note.again || (again && note.reported.size === 0)) {
          note.reported.clear();
          note.tasks = new Set(resumes ? note.plainTasks : []);
        }
        if (!every) note.plainGoing = true;
        note.again = every;
        const call = await called(live(), "check_mind_yourself", {
          mindId: note.mindId,
          ...(again && { again: true }),
        });
        expect(call.refused, call.text).toBe(false);
        take(note, call.given as Page);
      };
      const tell = async (note: Held, given: Page, leaveOut: boolean) => {
        const sentences = given.sentences ?? [];
        const sent = leaveOut ? sentences.slice(1) : sentences;
        const call = await called(live(), "report_check", {
          mindId: note.mindId,
          task: given.task,
          results: sent.map(({ n, text }) => ({ n, verdict: verdictOf(text) })),
        });
        if (call.refused) return;
        const result = call.given as Page;
        // A report of the plain check's page, before a report of the check of every sentence again
        // begun over it carried any, carries the plain check on.
        if (
          note.again &&
          note.over &&
          note.reported.size === 0 &&
          given.task &&
          note.plainTasks.has(given.task)
        ) {
          note.again = false;
          note.tasks = new Set(note.plainTasks);
        }
        if (note.again && given.task && note.tasks.has(given.task)) {
          const unreported = new Set(result.unreported ?? []);
          for (const each of sent) if (!unreported.has(each.n)) note.reported.add(each.text);
        }
        if (result.counts && note.again) {
          expect(
            note.sentences.filter((each) => !note.reported.has(each)),
            "sentences never reported in this check of every sentence again",
          ).toEqual([]);
          note.again = false;
        }
        if (result.counts) {
          note.plainGoing = false;
          note.tasks.clear();
        }
        take(note, result);
      };

      for (const note of held) await ask(note, false);
      for (let step = 0; step < 120; step += 1) {
        const note = pick(held);
        if (!note) continue;
        const roll = random();
        const given = pick(note.pages);
        if (roll < 0.45 && given) await tell(note, given, false);
        else if (roll < 0.55 && given) await tell(note, given, true);
        else if (roll < 0.7) await ask(note, note.again);
        else if (roll < 0.8) await ask(note, true);
        else if (roll < 0.85) await ask(note, false);
        else if (roll < 0.92) await reconnect();
        else if (note.pages.length > 1) {
          const latest = note.pages.at(-1);
          if (latest) await tell(note, latest, false);
        }
      }

      // Each Note's check is then carried to its end, in the order its pages came.
      for (const note of held) {
        await ask(note, note.again);
        for (let left = 0; left < 40; left += 1) {
          const latest = note.pages.at(-1);
          if (!latest) break;
          await tell(note, latest, false);
          const after = note.pages.at(-1);
          if (after === latest) {
            const before = note.pages.length;
            await ask(note, note.again);
            if (note.pages.length === before) break;
          }
        }
        const client = await connectToMind(core, note.mindId);
        await client.settled();
        const marks = claimSpans(readMind(client)).map((span) => ({
          text: span.sentence.text,
          state:
            span.check.state === "unsupported" && span.check.unsupported?.word === "own-view"
              ? "own-view"
              : span.check.state,
        }));
        expect([...marks.map(({ text }) => text)].sort()).toEqual([...note.sentences].sort());
        for (const { text, state } of marks) expect(state).toBe(STATE_OF[verdictOf(text)]);
      }
      await live().close();
      await core.close();
    },
    240_000,
  );
});
