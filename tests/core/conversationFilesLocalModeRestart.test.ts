import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { ended, startConversationFilesCore } from "../helpers/conversationFilesCore";
import { createTempDataFolder } from "../helpers/core";

type Env = Awaited<ReturnType<typeof startConversationFilesCore>>;

async function askInNewNote(env: Env, title: string): Promise<string> {
  const mind = await env.core.createMind({ title });
  const start = await env.core.askInNote({ mindId: mind.id, words: "Lay out my files." });
  expect((await ended(env.core, start, env.events)).state).toBe("landed");
  if (start.kind !== "started") throw new Error(`Expected a started request, got ${start.kind}`);
  return start.conversationId;
}

const laidOut = (env: Env, conversationId: string) =>
  existsSync(join(env.conversationsDir, conversationId, CONVERSATION_INDEX_REL));

const reopen = (before: Env, stateFile: string, hooks?: Env["hooks"]) =>
  startConversationFilesCore({
    dataDir: before.dataDir,
    conversationsDir: before.conversationsDir,
    stateFile,
    ...(hooks && { hooks }),
  });

// While Local mode is on no copy may stay on disk, so a start in Local mode owes the clear a quit
// cut short (#4392).
describe("Local mode across a restart", () => {
  it("a start in Local mode clears the copies a quit in the middle of Clear all left", async () => {
    const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
    const first = await startConversationFilesCore({ stateFile });
    const c1 = await askInNewNote(first, "First Note");
    const c2 = await askInNewNote(first, "Second Note");
    await first.core.close();

    let quit: (error: Error) => void = () => undefined;
    const quitting = new Promise<void>((_resolve, reject) => {
      quit = reject;
    });
    let reachedC2 = false;
    const second = await reopen(first, stateFile, {
      async beforeClear(key) {
        if (key !== c2) return;
        reachedC2 = true;
        await quitting;
      },
    });
    const turningOn = second.core.setLocalOnly(true);
    await vi.waitFor(() => expect(!laidOut(second, c1) && reachedC2).toBe(true), {
      timeout: 10_000,
    });
    const closing = second.core.close();
    quit(new Error("The app quit."));
    await closing;
    await turningOn.catch(() => undefined);
    expect(laidOut(second, c2)).toBe(true);

    const third = await reopen(first, stateFile);
    try {
      await vi.waitFor(() => expect(laidOut(third, c2)).toBe(false), { timeout: 10_000 });
      const activity = await third.core.listAgentActivity(third.pairing.id);
      expect(activity.filter((each) => each.problem === "files-clear-failed")).toEqual([]);
    } finally {
      await third.core.close();
    }
  });

  it("a start with Local mode off leaves every copy alone", async () => {
    const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
    const first = await startConversationFilesCore({ stateFile });
    const c1 = await askInNewNote(first, "A Note");
    await first.core.close();

    const cleared: string[] = [];
    const second = await reopen(first, stateFile, {
      async beforeClear(key) {
        cleared.push(key);
      },
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(cleared).toEqual([]);
      expect(laidOut(second, c1)).toBe(true);
    } finally {
      await second.core.close();
    }
  });

  it("a start in Local mode with nothing on disk writes nothing", async () => {
    const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
    const first = await startConversationFilesCore({ stateFile });
    await first.core.setLocalOnly(true);
    await first.core.close();

    const second = await reopen(first, stateFile);
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(existsSync(stateFile)).toBe(false);
      expect(await readdir(second.conversationsDir)).toEqual([]);
      const activity = await second.core.listAgentActivity(second.pairing.id);
      expect(activity.filter((each) => each.problem === "files-clear-failed")).toEqual([]);
    } finally {
      await second.core.close();
    }
  });
});
