/**
 * Presses on Check beside one another (#5063): what was asked is asked once, nothing asked is lost,
 * and none waits on one that failed or was stopped.
 */
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { changingSources, wordOf } from "../helpers/changingSources";
import { checkEvery, gate, makeRunner, setup, startedIn } from "../helpers/checkInConversation";
import { checkGenerate, checkReply } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { scriptedModel, scriptedModels } from "../helpers/models";

/** What the next reads of a checked file wait for, in the order they are asked, and why one fails. */
const reads = vi.hoisted((): { until?: Promise<void>; why?: "held" }[] => []);
vi.mock("../../src/core/documents/savedAgain", async (original) => {
  const actual = await original<typeof import("../../src/core/documents/savedAgain")>();
  return {
    ...actual,
    createSavedAgain: (deps: Parameters<typeof actual.createSavedAgain>[0]) => {
      const savedAgain = actual.createSavedAgain(deps);
      return {
        ...savedAgain,
        readAgain: async (documentId: string, stop?: AbortSignal) => {
          const read = reads.shift();
          const why = await savedAgain.readAgain(documentId, stop);
          await read?.until;
          return read?.why ?? why;
        },
      };
    },
  };
});

/** What the next checks asked in a Note's conversation wait for as they start, and then fail. */
const failingStarts = vi.hoisted((): Promise<void>[] => []);
vi.mock("../../src/core/agents/conversationNoteCheck", async (original) => {
  const actual = await original<typeof import("../../src/core/agents/conversationNoteCheck")>();
  return {
    ...actual,
    createConversationNoteChecks: (
      options: Parameters<typeof actual.createConversationNoteChecks>[0],
    ) =>
      actual.createConversationNoteChecks({
        ...options,
        candidates: async (mindId) => {
          const until = failingStarts.shift();
          if (until) {
            await until;
            throw new Error("The programs couldn't be read.");
          }
          return options.candidates(mindId);
        },
      }),
  };
});

beforeAll(buildAgentShim, 60_000);
beforeEach(() => {
  reads.length = 0;
  failingStarts.length = 0;
});

const SECONDS = { timeout: 30_000 };
const LAMP = "The Kestrel lamp costs 120 euros.";
const ROPE = "The Heron rope costs 45 euros.";
const GOODS = ["brass bell", "canvas sail", "copper kettle", "oak barrel", "signal flag"];
/** A list long enough that a second one like it is taken for its newer version. */
const PRICES = (lamp: number) =>
  wordOf([
    "Price list of the harbour shop.",
    `The Kestrel lamp costs ${lamp} euros.`,
    ROPE,
    ...GOODS.map((good, at) => `A ${good} from the shop on the pier costs ${at + 11} euros.`),
  ]);

/** A report checked before a newer price list joined the first, so Check again has lines to ask. */
async function checkedReport() {
  let hold: Promise<void> | undefined;
  const folder = await changingSources(
    { "Prices.docx": PRICES(120), "Report.docx": wordOf([LAMP, ROPE]) },
    () => hold,
  );
  const item = await folder.file("Report.docx");
  expect([...(await folder.press(item))].sort()).toEqual([ROPE, LAMP].sort());
  await folder.save("Prices v2.docx", PRICES(118));
  folder.asked.length = 0;
  folder.ends.length = 0;
  folder.runs.length = 0;
  const over = (count: number) => expect.poll(() => folder.ends.length, SECONDS).toBe(count);
  return {
    ...folder,
    item,
    over,
    holdRuns: (until: Promise<void>) => {
      hold = until;
    },
  };
}

describe("two presses on a file, on the User's own AI", () => {
  test("a later press whose read is quicker lets the first start, and joins it", async () => {
    const { core, item, asked, runs, over } = await checkedReport();
    const slow = gate();
    reads.push({ until: slow.opened }, {});
    const first = core.checkItem({ item, added: true });
    const second = core.checkItem({ item });
    await expect.poll(() => reads.length, SECONDS).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runs).toHaveLength(0);
    slow.open();
    expect(await first).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
    expect(await second).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
    await over(1);
    expect([...asked].sort()).toEqual([ROPE, LAMP].sort());
  });

  test("a press that asks for more than the check going on gets it after that one", async () => {
    const { core, item, asked, over, holdRuns } = await checkedReport();
    const running = gate();
    holdRuns(running.opened);
    expect(await core.checkItem({ item })).toMatchObject({ start: { kind: "started" } });
    const more = core.checkItem({ item, added: true });
    const beside = core.checkItem({ item });
    running.open();
    expect(await more).toMatchObject({ start: { kind: "started" } });
    expect(await beside).toMatchObject({ start: { kind: "started" } });
    await over(2);
    expect([...asked].sort()).toEqual([ROPE, LAMP].sort());
  });

  test("a press whose earlier one couldn't read the file goes on by itself", async () => {
    const { core, item, asked, over } = await checkedReport();
    const slow = gate();
    reads.push({ until: slow.opened, why: "held" }, {});
    const first = core.checkItem({ item });
    const second = core.checkItem({ item, added: true });
    slow.open();
    expect(await first).toMatchObject({ kind: "refused", made: { reason: "saved-again" } });
    expect(await second).toMatchObject({ start: { kind: "started" } });
    await over(1);
    expect([...asked].sort()).toEqual([ROPE, LAMP].sort());
  });

  test("Stop ends every press that waits, and one after it starts at once", async () => {
    const { core, item, asked, runs, over } = await checkedReport();
    const never = gate();
    reads.push({ until: never.opened }, {});
    const first = core.checkItem({ item, added: true });
    const second = core.checkItem({ item });
    await expect.poll(() => reads.length, SECONDS).toBe(0);
    await core.stopItemCheck(item);
    expect(await second).toMatchObject({ result: { kind: "cancelled" } });
    expect(runs).toHaveLength(0);
    expect(await core.checkItem({ item, added: true })).toMatchObject({
      start: { kind: "started" },
    });
    await over(1);
    expect([...asked].sort()).toEqual([ROPE, LAMP].sort());
    never.open();
    expect(await first).toMatchObject({ result: { kind: "cancelled" } });
  });
});

test("on IncarnaMind's model, Check again pressed beside a plain check runs after it", async () => {
  const running = gate();
  const plans = {
    [LAMP]: { verdict: "supported", quote: LAMP, says: "The list gives the price." },
  } as const;
  const model = scriptedModel(
    (call) => {
      const reply = checkReply(call, plans);
      return typeof reply === "object" && reply !== null && "text" in reply
        ? { ...reply, pause: { after: 0, until: running.opened } }
        : reply;
    },
    { generate: checkGenerate(plans) },
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const folder = await createTempDataFolder();
  await addAndProcess(core, [await writeSourceFile(folder, "Prices.md", `# Prices\n\n${LAMP}\n`)]);
  const { documents } = await core.addDocuments([
    await writeSourceFile(folder, "Report.md", `${LAMP}\n`),
  ]);
  const item = { kind: "file", documentId: documents[0]?.id ?? "" } as const;
  const plain = core.checkItem({ item });
  const again = core.checkItem({ item, again: true });
  running.open();
  const checked = { kind: "checked", claims: 1, checked: 1 };
  expect(await plain).toMatchObject({ kind: "app", result: checked });
  expect(await again).toMatchObject({ kind: "app", result: checked });
  await core.close();
});

describe("a Note's Check beside the one in its conversation", () => {
  test("Check again asks every sentence once the plain one there is over", async () => {
    const running = gate();
    const run = makeRunner(async (agent, request) => {
      await running.opened;
      return checkEvery(agent, request);
    });
    const { core, mindId, ends } = await setup(run.adapter);
    const item = { kind: "note", mindId } as const;
    const plain = startedIn(await core.checkItem({ item }));
    const again = core.checkItem({ item, again: true });
    running.open();
    expect(startedIn(await again).turnId).not.toBe(plain.turnId);
    await expect.poll(() => ends.length, SECONDS).toBe(2);
    const turns = await core.noteTurnsForMind(mindId);
    expect(turns.map(({ purpose }) => purpose)).toEqual([
      { kind: "check" },
      { kind: "check", again: true },
    ]);
  }, 90_000);

  test("Check again starts its own when the plain one there couldn't start", async () => {
    const run = makeRunner(checkEvery);
    const { core, mindId, ends } = await setup(run.adapter);
    const item = { kind: "note", mindId } as const;
    const starting = gate();
    failingStarts.push(starting.opened);
    const plain = core.checkItem({ item });
    await expect.poll(() => failingStarts.length, SECONDS).toBe(0);
    const again = core.checkItem({ item, again: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    starting.open();
    await expect(plain).rejects.toThrow("The programs couldn't be read.");
    startedIn(await again);
    await expect.poll(() => ends.length, SECONDS).toBe(1);
    const turns = await core.noteTurnsForMind(mindId);
    expect(turns.map(({ purpose }) => purpose)).toEqual([{ kind: "check", again: true }]);
  }, 90_000);
});
