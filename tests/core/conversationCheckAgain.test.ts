/**
 * Asking again for a whole-Note Check in the Note's conversation, and what the step says of a Check
 * that outlives its request (#4138 boxes 4 and 5), in English and Chinese.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { AgentThisNoteCheck } from "../../src/core/agents/access";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  type Agent,
  checkStepOf,
  type Gate,
  gate,
  HARBOUR,
  judgeAllSentences,
  makeRunner,
  type RunRequest,
  setupHarbour,
  structured,
} from "../helpers/conversationCheck";
import { editMind } from "../helpers/minds";

type Setup = Awaited<ReturnType<typeof setupHarbour>>;

const checkThisNote = async (agent: Agent): Promise<AgentThisNoteCheck> =>
  structured(await agent.callTool({ name: "check_this_note", arguments: {} }));

async function editSentence({ client }: Setup, from: string, to: string): Promise<void> {
  editMind(client, (blocks) =>
    blocks.map((block) =>
      block.content?.[0]?.text === from
        ? { ...block, content: [{ type: "text", text: to }] }
        : block,
    ),
  );
  await client.settled();
}

async function ask({ core, mind }: Setup, words: string, conversationId?: string) {
  if (conversationId)
    await expect
      .poll(async () => (await core.noteConversation(conversationId)).at(-1)?.outcome)
      .not.toBe("working");
  const start = await core.askInNote({
    mindId: mind.id,
    words,
    ...(conversationId && { conversationId }),
  });
  if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
  return start.conversationId;
}

const turnsOf = async ({ core }: Setup, conversationId: string) =>
  (await core.noteConversation(conversationId)).map(({ outcome, steps }) => ({
    outcome,
    check: checkStepOf(steps ?? [])?.check,
  }));

describe.each(["en", "zh-CN"] as const)("asked to check again (%s, #4138)", (language) => {
  beforeAll(buildAgentShim);
  const { about, s1, s2, s3, s2Edited } = HARBOUR[language];

  /**
   * The conversation's program asks for the Check and replies at once, or waits for it when its
   * words say so; `judged` holds the sentences each Check run was given, in order.
   */
  async function harbour(report: { first: Gate; end: Gate }) {
    const judged: string[][] = [];
    const told: AgentThisNoteCheck[] = [];
    const target = { id: "" };
    const inConversation = async (agent: Agent, request: RunRequest) => {
      let result = await checkThisNote(agent);
      while (request.prompt.includes("Wait") && result.status === "running")
        result = await checkThisNote(agent);
      told.push(result);
      return { kind: "finished" as const, reply: "Done." };
    };
    const setup = await setupHarbour(
      makeRunner(async (agent, request) => {
        if (request.conversation) return inConversation(agent, request);
        const sentences: string[] = [];
        const first = judged.push(sentences) === 1;
        await judgeAllSentences(
          agent,
          target.id,
          sentences,
          async () => {
            if (!first) return;
            report.first.reached();
            await report.first.shut;
          },
          about,
        );
        if (first) {
          report.end.reached();
          await report.end.shut;
        }
        return { kind: "finished", reply: "Checked." };
      }),
      { checkWaitMs: 30, language },
    );
    target.id = setup.mind.id;
    return { setup, judged, told };
  }

  // protects=asking again in the middle of a Check joins it, the step says so, and no sentence is asked twice (#4138 box 4); fails_when=a second Check starts, a sentence is judged twice, or the step reads as a Check of its own
  it("joins the Check that is running, and says so", async () => {
    const report = { first: gate(), end: gate() };
    report.end.open();
    const { setup, judged } = await harbour(report);
    const conversation = await ask(setup, "Check");
    await report.first.at;
    await ask(setup, "Check again", conversation);
    await expect
      .poll(async () => (await turnsOf(setup, conversation)).map(({ outcome }) => outcome))
      .toEqual(["landed", "landed"]);
    expect((await turnsOf(setup, conversation)).map(({ check }) => check)).toEqual([
      { state: "checking" },
      { state: "checking", joined: true },
    ]);

    report.first.open();
    await expect
      .poll(async () => (await turnsOf(setup, conversation)).map(({ check }) => check))
      .toEqual([{ state: "checked" }, { state: "checked" }]);
    expect(judged).toEqual([[s1, s2, s3]]);
    expect(setup.checkEnds).toHaveLength(1);
  });

  // protects=asked again just after a Check ended, only the sentence changed since is asked (#4138 box 4); fails_when=a sentence whose result stands is given to a program again
  it("asks only what changed once the Check has ended", async () => {
    const report = { first: gate(), end: gate() };
    report.first.open();
    report.end.open();
    const { setup, judged, told } = await harbour(report);
    const conversation = await ask(setup, "Wait for the check");
    await expect.poll(() => told.length).toBe(1);
    expect(judged).toEqual([[s1, s2, s3]]);

    await ask(setup, "Wait for the check again", conversation);
    await expect.poll(() => told.length).toBe(2);
    expect(judged.flat()).toEqual([s1, s2, s3]);
    expect(told[1]).toMatchObject({ status: "checked", counts: { canBeCited: 3 } });

    await editSentence(setup, s2, s2Edited);
    await ask(setup, "Wait for the check once more", conversation);
    await expect.poll(() => told.length).toBe(3);
    expect(judged.flat()).toEqual([s1, s2, s3, s2Edited]);
    expect(told[2]).toMatchObject({ status: "checked", counts: { canBeCited: 3 } });
  });

  // protects=a sentence edited while its results are being worked out is asked again in the same Check, and the others keep their results (#4138 box 4); fails_when=the whole report is refused and every sentence is asked twice, or the edited one keeps its old result
  it("keeps the other results when a sentence is edited during the Check", async () => {
    const report = { first: gate(), end: gate() };
    report.end.open();
    const { setup, judged, told } = await harbour(report);
    const conversation = await ask(setup, "Check");
    await report.first.at;
    await editSentence(setup, s2, s2Edited);
    await ask(setup, "Wait for the check", conversation);
    await expect
      .poll(() => setup.events.at(-1)?.doing)
      .toEqual({ kind: "checking", done: 0, total: 3, joined: true });
    report.first.open();
    await expect.poll(() => told.length).toBe(2);
    expect(judged).toEqual([[s1, s2, s3, s2Edited]]);
    expect(told[1]).toMatchObject({ status: "checked", counts: { canBeCited: 3 } });
    await expect
      .poll(async () => (await turnsOf(setup, conversation)).map(({ check }) => check))
      .toEqual([{ state: "checked" }, { state: "checked" }]);
  });

  // protects=a Check that ends with a sentence edited since says it checked part of the Note, and asking again asks that sentence alone (#4138 boxes 4 and 5); fails_when=the step says the Note is checked while a sentence isn't, or the others are asked again
  it("says part of the Note is checked when a sentence changed after its result", async () => {
    const report = { first: gate(), end: gate() };
    report.first.open();
    const { setup, judged, told } = await harbour(report);
    const conversation = await ask(setup, "Check");
    await report.end.at;
    await editSentence(setup, s2, s2Edited);
    report.end.open();
    await expect
      .poll(async () => (await turnsOf(setup, conversation))[0]?.check)
      .toEqual({ state: "checked", partly: true });

    await ask(setup, "Wait for the check", conversation);
    await expect.poll(() => told.length).toBe(2);
    expect(judged).toEqual([[s1, s2, s3], [s2Edited]]);
    await expect
      .poll(async () => (await turnsOf(setup, conversation))[1]?.check)
      .toEqual({ state: "checked" });
  });

  // protects=a Check stopped after some results landed says so once its request is over (#4138 box 5); fails_when=the step stays on checking, says finished, or says nothing was checked while results stand
  it("says a Check stopped part way kept its results", async () => {
    const report = { first: gate(), end: gate() };
    report.first.open();
    const { setup } = await harbour(report);
    const conversation = await ask(setup, "Check");
    await report.end.at;
    await expect
      .poll(async () => (await turnsOf(setup, conversation))[0])
      .toEqual({ outcome: "landed", check: { state: "checking", partly: true } });
    await setup.core.stopOwnAiCheck(setup.mind.id);
    report.end.open();
    await expect
      .poll(async () => (await turnsOf(setup, conversation))[0]?.check)
      .toEqual({ state: "stopped", problem: "user", agent: "Claude Code", partly: true });
  });

  // protects=IncarnaMind closed while a Check went on after its request: the step says it stopped and that its results stay (#4138 box 5); fails_when=the step reads checking after a restart, or says nothing was checked
  it("says so when IncarnaMind closed during the Check", async () => {
    const report = { first: gate(), end: gate() };
    report.first.open();
    const { setup } = await harbour(report);
    const conversation = await ask(setup, "Check");
    await report.end.at;
    await expect
      .poll(async () => (await turnsOf(setup, conversation))[0]?.check)
      .toEqual({ state: "checking", partly: true });
    const closing = setup.core.close();
    report.end.open();
    await closing;

    const { core } = await startAgentsCore(checkingModel({}, []), {}, { dataDir: setup.dataDir });
    try {
      expect(
        checkStepOf((await core.noteConversation(conversation))[0]?.steps ?? [])?.check,
      ).toEqual({ state: "stopped", problem: "app-closed", partly: true });
    } finally {
      await core.close();
    }
  });
});
