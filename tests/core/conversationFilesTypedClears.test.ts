/**
 * Every clear reaches the files typing laid out (#4392), a typed-only conversation's as well as
 * one with a row, a layout queued or running as well as one finished; a layout counts only once
 * it proves it may, and a Send joins the layout typing started rather than making another.
 */

import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import {
  ended,
  startConversationFilesCore,
  startTypedNote,
} from "../helpers/conversationFilesCore";
import { createTempDataFolder } from "../helpers/core";

type TypedNote = Awaited<ReturnType<typeof startTypedNote>>;

/** The conversation folders that still hold anything laid out. */
async function copiesLeft(env: TypedNote): Promise<string[]> {
  const left: string[] = [];
  for (const name of await readdir(env.conversationsDir)) {
    if ((await readdir(join(env.conversationsDir, name))).length > 0) left.push(name);
  }
  return left;
}

/** Holds the next layout before it reaches the store, or once the store is writing it. */
function holdNextLayout(env: Pick<TypedNote, "hooks">, where: "before" | "inside") {
  const reached = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const hold = async () => {
    reached.resolve();
    await held.promise;
  };
  env.hooks.beforeSync = async () => {
    env.hooks.beforeSync = undefined;
    if (where === "before") return hold();
    env.hooks.inSync = async () => {
      env.hooks.inSync = undefined;
      await hold();
    };
  };
  return { reached: reached.promise, release: () => held.resolve() };
}

/**
 * Resolves once a clear has been asked for: it marks the files in the store first, and then waits
 * in the conversation's lane for the layout ahead of it to stop.
 */
function clearAsked(env: Pick<TypedNote, "hooks">): Promise<void> {
  const asked = Promise.withResolvers<void>();
  env.hooks.onMarkPendingClear = () => {
    env.hooks.onMarkPendingClear = undefined;
    asked.resolve();
  };
  return asked.promise;
}

/** A typed layout held at the store, and a second one for the other Folder queued behind it. */
async function twoTypedLayouts(env: TypedNote, conversationId?: string) {
  await env.scopeTo(env.folders[0] ?? "");
  const hold = holdNextLayout(env, "before");
  const typed = { mindId: env.mind.id, pairingId: env.pairing.id, conversationId };
  const first = env.core.typedInNote(typed);
  await hold.reached;
  await env.scopeTo(env.folders[1] ?? "");
  const second = env.core.typedInNote(typed);
  return { hold, settled: () => Promise.all([first, second]) };
}

describe("clears reach every conversation typing laid out (#4392)", { timeout: 60_000 }, () => {
  it("disconnecting the program removes a typed-only conversation's files", async () => {
    const env = await startTypedNote();
    await env.core.typedInNote({ mindId: env.mind.id });
    expect(await env.laidOut()).toHaveLength(1);

    await env.core.disconnectAgent(env.pairing.id);

    await vi.waitFor(async () => expect(await copiesLeft(env)).toEqual([]), { timeout: 10_000 });
  });

  it("Local mode turned on before a typed layout writes leaves nothing on disk", async () => {
    const env = await startTypedNote();
    const hold = holdNextLayout(env, "before");
    const typing = env.core.typedInNote({ mindId: env.mind.id });
    await hold.reached;

    const asked = clearAsked(env);
    const local = env.core.setLocalOnly(true);
    await asked;
    hold.release();
    await Promise.all([local, typing]);

    expect(await copiesLeft(env)).toEqual([]);
  });

  it("Local mode turned on while a typed layout writes, after a restart: the next Send's program finds INDEX.txt", async () => {
    const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
    const before = await startConversationFilesCore({ stateFile });
    const mind = await before.core.createMind({ title: "Asked before the restart" });
    const first = await before.core.askInNote({ mindId: mind.id, words: "The first request." });
    expect((await ended(before.core, first, before.events)).state).toBe("landed");
    if (first.kind !== "started") throw new Error(`Expected a started request, got ${first.kind}`);
    const { conversationId } = first;
    await before.core.close();
    const env = await startConversationFilesCore({
      dataDir: before.dataDir,
      conversationsDir: before.conversationsDir,
      stateFile,
    });
    const index = join(env.conversationsDir, conversationId, CONVERSATION_INDEX_REL);

    const hold = holdNextLayout(env, "inside");
    const typing = env.core.typedInNote({ mindId: mind.id, conversationId });
    await hold.reached;
    const readsBefore = env.counts.reads;
    const asked = clearAsked(env);
    const local = env.core.setLocalOnly(true);
    await asked;
    hold.release();
    await Promise.all([local, typing]);
    // The write the store was making stopped once the clear was asked, before it read a Document.
    expect(env.counts.reads).toBe(readsBefore);
    await env.core.setLocalOnly(false);

    let indexAtRun = false;
    env.hooks.onRun = () => {
      indexAtRun = existsSync(index);
    };
    const start = await env.core.askInNote({
      mindId: mind.id,
      conversationId,
      words: "Asked after Local mode was turned off.",
    });

    expect((await ended(env.core, start, env.events)).state).toBe("landed");
    expect(indexAtRun).toBe(true);
    await env.core.close();
  });

  it("deleting the Note while a second typed layout waits leaves nothing on disk", async () => {
    const env = await startTypedNote();
    const { hold, settled } = await twoTypedLayouts(env);

    const asked = clearAsked(env);
    const deleting = env.core.deleteMind(env.mind.id);
    await asked;
    hold.release();
    await Promise.all([deleting, settled()]);

    await vi.waitFor(async () => expect(await copiesLeft(env)).toEqual([]), { timeout: 10_000 });
    expect(await copiesLeft(env)).toEqual([]);
  });

  it("taking consent back while a second typed layout waits leaves nothing on disk", async () => {
    const env = await startTypedNote();
    const { hold, settled } = await twoTypedLayouts(env);

    await env.core.revokeConsent("hosted-agents", `agent:${env.pairing.id}`);
    hold.release();
    await settled();

    await vi.waitFor(async () => expect(await copiesLeft(env)).toEqual([]), { timeout: 10_000 });
    expect(await copiesLeft(env)).toEqual([]);
  });

  it("deleting the conversation while a second typed layout waits leaves nothing on disk", async () => {
    const env = await startTypedNote();
    const conversationId = await env.send("The first request.");
    const { hold, settled } = await twoTypedLayouts(env, conversationId);

    const asked = clearAsked(env);
    const deleting = env.core.deleteNoteConversation(conversationId);
    await asked;
    hold.release();
    await Promise.all([deleting, settled()]);

    await vi.waitFor(async () => expect(await copiesLeft(env)).toEqual([]), { timeout: 10_000 });
    expect(await copiesLeft(env)).toEqual([]);
  });

  it("a Send made before typing knows the program takes over typing's conversation", async () => {
    const env = await startTypedNote();
    const checking = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    env.hooks.installed = async () => {
      env.hooks.installed = undefined;
      checking.resolve();
      await answer.promise;
    };
    const typing = env.core.typedInNote({ mindId: env.mind.id });
    await checking.promise;

    const conversationId = await env.send("Pasted and sent at once.");
    answer.resolve();
    await typing;

    expect(await env.laidOut()).toEqual([conversationId]);
    expect(await copiesLeft(env)).toEqual([conversationId]);
    expect(env.counts.syncs).toBe(1);
  });

  it("after a restart, a typed-only conversation's files are removed", async () => {
    const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
    const before = await startConversationFilesCore({ stateFile });
    const mind = await before.core.createMind({ title: "Typed before the restart" });
    await before.core.typedInNote({ mindId: mind.id });
    const [typedId] = await readdir(before.conversationsDir);
    expect(existsSync(join(before.conversationsDir, typedId ?? "", CONVERSATION_INDEX_REL))).toBe(
      true,
    );
    await before.core.close();

    const after = await startConversationFilesCore({
      dataDir: before.dataDir,
      conversationsDir: before.conversationsDir,
      stateFile,
    });

    await vi.waitFor(
      async () => {
        const left = await readdir(join(after.conversationsDir, typedId ?? ""));
        expect(left).toEqual([]);
      },
      { timeout: 10_000 },
    );
    await after.core.close();
  });
});
