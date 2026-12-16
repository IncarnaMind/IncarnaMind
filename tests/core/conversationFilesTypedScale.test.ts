/**
 * A request typed in a Note's box at 2,000 Documents (#4392): the files are laid out from the
 * first character, so the Send should add almost nothing. The assertions count layouts and reads;
 * the clock numbers are printed for the pull request's table: Send to request start, and the main
 * thread's longest block while the typing's layout ran.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { expect, it } from "vitest";
import { CONVERSATION_FILES_IDLE_MS } from "../../src/core/agents/conversationFilesAdapter";
import { ended, startConversationFilesCore } from "../helpers/conversationFilesCore";
import { blockedProbe, buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { createTempDataFolder } from "../helpers/core";

const DOCUMENTS = 2000;

it("a typed request at 2,000 Documents starts without waiting for its files", {
  timeout: 300_000,
}, async () => {
  const env = await startConversationFilesCore();
  const { core, counts, timing, events, probe } = env;
  await buildSyntheticLibrary(core, env.dataDir, await createTempDataFolder(), DOCUMENTS);
  const mind = await core.createMind({ title: "Typed at scale" });

  const typingProbe = blockedProbe();
  /** Starts typing, sends `typingMs` later; what each step cost. */
  const typedThenSent = async (conversationId: string | null, typingMs: number) => {
    const syncsBefore = counts.syncs;
    const typedAt = performance.now();
    typingProbe.start();
    const typing = core
      .typedInNote({ mindId: mind.id, conversationId })
      .then(() => ({ layoutMs: performance.now() - typedAt, blockedMs: typingProbe.stopMs() }));
    await sleep(typingMs);
    timing.startedAt = performance.now();
    probe.start();
    const start = await core.askInNote({
      mindId: mind.id,
      words: "Which regions rose?",
      conversationId,
    });
    const end = await ended(core, start, events);
    expect(end.state, String(end.problem)).toBe("landed");
    if (start.kind !== "started") throw new Error(`Expected a started request, got ${start.kind}`);
    const typed = await typing;
    // One layout for the typing and the Send together: the Send never lays out a second time.
    expect(counts.syncs - syncsBefore).toBe(1);
    return {
      conversationId: start.conversationId,
      sendToStartMs: Math.round(timing.readyMs),
      sendBlockedMs: Math.round(timing.blockedMs),
      layoutMs: Math.round(typed.layoutMs),
      typingBlockedMs: Math.round(typed.blockedMs),
    };
  };

  const first = await typedThenSent(null, 3000);
  const nothingChanged = await typedThenSent(first.conversationId, 3000);
  const second = await typedThenSent(null, 3000);
  await env.store.evict?.({
    nowMs: Date.now() + CONVERSATION_FILES_IDLE_MS + 60_000,
    idleMs: CONVERSATION_FILES_IDLE_MS,
  });
  const afterIdle = await typedThenSent(first.conversationId, 3000);
  const sentSoon = await typedThenSent(null, 300);
  const conversations = new Set([first, second, sentSoon].map((each) => each.conversationId));
  expect(conversations.size).toBe(3);

  const row = {
    documents: DOCUMENTS,
    platform: process.platform,
    first,
    nothingChanged,
    second,
    afterIdle,
    sentSoon,
  };
  console.log(`[conversation-files-typed] ${JSON.stringify(row)}`);
});
