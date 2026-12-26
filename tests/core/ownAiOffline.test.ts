/**
 * A request to the User's own program that fails while the computer has no network connection
 * says so, whatever program it is: in the Note's conversation and in its Check. With a
 * connection, the same failure keeps its own words.
 */

import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiFailure } from "../../src/core/adapters";
import type { NoteTurnEvent } from "../../src/core/api";
import { ownCheckProblemKey } from "../../src/renderer/src/components/agents/agentWords";
import { failureProblemText } from "../../src/renderer/src/components/noteAsk/noteAskProblemText";
import { sendsAgain } from "../../src/renderer/src/components/noteAsk/sendsAgain";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { buildAgentShim } from "../helpers/agents";
import { gate, judging, LOG, runner, written } from "../helpers/ownRunShared";

const en = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
const zh = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

/** A program that fails each request as `reason`, on a computer whose connection `online` says. */
async function failing(reason: OwnAiFailure, online: boolean) {
  const run = runner(async () => ({ kind: "failed", reason }));
  const started = await written({ ...run.adapter, online: () => online }, LOG.slice(0, 2));
  const turns: NoteTurnEvent[] = [];
  started.core.on("agents.noteTurn", (turn) => turns.push(turn));
  const turnEnded = () =>
    expect
      .poll(() => turns.find((turn) => turn.state !== "working"), { timeout: 30_000 })
      .toBeDefined()
      .then(() => turns.find((turn) => turn.state !== "working"));
  return { ...started, turnEnded };
}

describe("a request that fails while the computer is offline", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("keeps a Check as no answer and runs it again when the program answers", async () => {
    let answers = false;
    const judge = judging({ drawn: [], bytes: [] });
    const run = runner((agent, request) =>
      answers ? judge(agent, request) : Promise.resolve({ kind: "failed", reason: "no-answer" }),
    );
    const { core, mindId, ended } = await written(run.adapter, LOG.slice(0, 2), {
      program: "codex",
    });
    try {
      await core.checkWithOwnAi(mindId);
      const ends = await ended();
      expect(ends[0]).toMatchObject({ outcome: "failed", problem: "no-answer" });
      expect(run.runs).toHaveLength(1);
      answers = true;
      await core.checkWithOwnAi(mindId);
      await expect.poll(() => ends.length).toBeGreaterThanOrEqual(2);
      expect(ends[1]).toMatchObject({ outcome: "landed" });
    } finally {
      await core.close();
    }
  });

  // protects=a conversation's request that fails with no cause of its own while the computer is offline says the connection, offers Try again, in both languages; fails_when=it says only that the program stopped, or offers no way to send it again
  it.each(["service", "stalled", "other"] as const)(
    "says the connection in the conversation when it fails as %s",
    async (reason) => {
      const { core, mindId, turnEnded } = await failing(reason, false);
      await core.askInNote({ mindId, words: "what do the stations log?" });
      const ended = await turnEnded();
      expect(ended).toMatchObject({ state: "failed", problem: "offline" });
      expect(sendsAgain(ended?.problem ?? null)).toBe(true);
      const ask = { problem: ended?.problem ?? null, agent: "Claude Code", versions: null };
      expect(failureProblemText(en, "en", ask)).toBe(
        "Claude Code couldn’t reach its AI service. Check your internet connection or sign in to this network.",
      );
      expect(failureProblemText(zh, "zh-CN", ask)).toBe(
        "Claude Code 无法连接它的 AI 服务。请检查网络连接，或先登录当前网络。",
      );
    },
  );

  // protects=the same failure with a connection keeps its old words; fails_when=every failure reads as offline
  it("keeps the program's own failure while the computer is online", async () => {
    const { core, mindId, turnEnded } = await failing("service", true);
    await core.askInNote({ mindId, words: "what do the stations log?" });
    expect(await turnEnded()).toMatchObject({ state: "failed", problem: "service" });
  });

  // protects=a failure with a cause of its own keeps it though the computer is offline; fails_when=a plan limit or sign-in reads as offline
  it("keeps a named cause while the computer is offline", async () => {
    const { core, mindId, turnEnded } = await failing("plan-limit", false);
    await core.askInNote({ mindId, words: "what do the stations log?" });
    expect(await turnEnded()).toMatchObject({ state: "failed", problem: "plan-limit" });
  });

  // protects=a question the model's safety rules refused says so, offline or not, asks for other words or another AI, and offers no Try again, in both languages; fails_when=it reads as a network problem or a stop with no reason, or the same words are sent again to the same refusal
  it.each([true, false])(
    "says the safety rules refused a question (online: %s)",
    async (online) => {
      const { core, mindId, turnEnded } = await failing("safety", online);
      await core.askInNote({ mindId, words: "what do the stations log?" });
      const ended = await turnEnded();
      expect(ended).toMatchObject({ state: "failed", problem: "safety" });
      expect(sendsAgain(ended?.problem ?? null)).toBe(false);
      const ask = { problem: ended?.problem ?? null, agent: "Claude Code", versions: null };
      expect(failureProblemText(en, "en", ask)).toBe(
        "The safety rules of Claude Code stopped it from answering this. Try other words, or another AI.",
      );
      expect(failureProblemText(zh, "zh-CN", ask)).toBe(
        "Claude Code 的安全规则不允许它回答这个问题。请换个说法，或换一个 AI。",
      );
    },
  );

  // protects=a Note's background Check that fails while offline ends as offline with the connection's words; fails_when=it reads as the program stopping, or online it reads as offline
  it("says the connection when the Note's Check fails offline, and not online", async () => {
    for (const online of [false, true]) {
      const { core, mindId, ended } = await failing("service", online);
      await core.checkWithOwnAi(mindId);
      const [end] = await ended();
      expect(end).toMatchObject({ outcome: "failed", problem: online ? "service" : "offline" });
      if (online || !end?.problem) continue;
      const key = ownCheckProblemKey(end.problem, "claude-code");
      expect(en(key, { agent: "Claude Code" })).toBe(
        "Claude Code couldn’t reach its AI service. Check your internet connection or sign in to this network.",
      );
      expect(zh(key, { agent: "Claude Code" })).toBe(
        "Claude Code 无法连接它的 AI 服务。请检查网络连接，或先登录当前网络。",
      );
    }
  });

  // protects=pressing Stop on a turn while offline never reads the graceful Stop's "other" failure as offline even when endedTurnOutcome falls back to answeredOf; fails_when=a stopped turn while offline ends with problem "offline" ("Codex couldn't connect")
  it("leaves a graceful Stop out of the offline reading when endedTurnOutcome falls back to answeredOf", async () => {
    // 1. Normal graceful Stop returning failed "other" while offline ends as stopped, not offline.
    {
      const startedRun = gate();
      const run = runner(async (_agent, request) => {
        startedRun.open();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          else request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "failed", reason: "other" };
      });
      const started = await written({ ...run.adapter, online: () => false }, LOG.slice(0, 2));
      try {
        const turns: NoteTurnEvent[] = [];
        started.core.on("agents.noteTurn", (turn) => turns.push(turn));
        const asked = await started.core.askInNote({
          mindId: started.mindId,
          words: "what do the stations log?",
        });
        if (asked.kind !== "started") throw new Error("Expected started turn.");
        await startedRun.shut;
        await started.core.stopInNote(asked.conversationId);
        await expect
          .poll(() => turns.find((turn) => turn.state !== "working"), { timeout: 30_000 })
          .toMatchObject({ state: "stopped", problem: null });
      } finally {
        started.core.close();
      }
    }

    // 2. When endedTurnOutcome falls back to answeredOf after Stop while offline, "other" is never
    //    read as "offline" ("Codex couldn't connect").
    {
      const startedRun = gate();
      const run = runner(async (_agent, request) => {
        startedRun.open();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          else request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "finished", reply: "", backgroundStopped: true, endedBy: "other" };
      });
      const started = await written({ ...run.adapter, online: () => false }, LOG.slice(0, 2));
      try {
        const turns: NoteTurnEvent[] = [];
        started.core.on("agents.noteTurn", (turn) => turns.push(turn));
        const asked = await started.core.askInNote({
          mindId: started.mindId,
          words: "what do the stations log?",
        });
        if (asked.kind !== "started") throw new Error("Expected started turn.");
        await startedRun.shut;
        await started.core.stopInNote(asked.conversationId);
        await expect
          .poll(() => turns.find((turn) => turn.state !== "working"), { timeout: 30_000 })
          .toBeDefined();
        const ended = turns.find((turn) => turn.state !== "working");
        expect(ended?.problem).not.toBe("offline");
        expect(ended?.problem).toBe("failed");
      } finally {
        started.core.close();
      }
    }
  });

  // protects=a program that quits mid-request ends with problem "failed" and preserves the model and mode choices already reported for the conversation; fails_when=a mid-request crash drops the offered models, last-ran/chosen model, or current mode
  it("keeps offered models and mode after a program quits mid-request", async () => {
    let calls = 0;
    const run = runner(async (_agent, request) => {
      calls += 1;
      if (calls === 1) {
        request.progress?.({
          kind: "models",
          models: [
            {
              value: "sonnet",
              resolvedModel: "claude-sonnet-5-5",
              displayName: "Sonnet 5.5",
              description: "Default",
            },
            {
              value: "haiku",
              resolvedModel: "claude-haiku-5-5",
              displayName: "Haiku 5.5",
              description: "Fast",
            },
          ],
        });
        request.progress?.({ kind: "model", model: "claude-sonnet-5-5" });
        request.progress?.({ kind: "mode", mode: "default" });
        return { kind: "finished", reply: "Here are the figures." };
      }
      return { kind: "failed", reason: "other" };
    });
    const started = await written(
      { ...run.adapter, choosesModes: () => true, online: () => true },
      LOG.slice(0, 2),
    );
    try {
      const turns: NoteTurnEvent[] = [];
      started.core.on("agents.noteTurn", (turn) => turns.push(turn));
      const first = await started.core.askInNote({
        mindId: started.mindId,
        words: "what do the stations log?",
      });
      if (first.kind !== "started") throw new Error("Expected started turn.");
      await expect
        .poll(() => turns.find((turn) => turn.state !== "working"), { timeout: 30_000 })
        .toBeDefined();

      turns.length = 0;
      const second = await started.core.askInNote({
        mindId: started.mindId,
        conversationId: first.conversationId,
        words: "break down the figures",
      });
      if (second.kind !== "started") throw new Error("Expected second started turn.");
      await expect
        .poll(() => turns.find((turn) => turn.state !== "working"), { timeout: 30_000 })
        .toMatchObject({ state: "failed", problem: "failed" });

      const models = await started.core.noteModels(started.mindId, first.conversationId);
      expect(models.models.map((each) => each.value)).toEqual(["sonnet", "haiku"]);
      expect(models.ran).toBe("claude-sonnet-5-5");
      expect(models.mode).toBe("default");
    } finally {
      started.core.close();
    }
  });
});
