/**
 * A Note conversation's files laid out as the User starts typing a request (#4392), so the Send
 * doesn't wait for them: when it starts, what a Send then does, and what removes them.
 */

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CONVERSATION_FILES_IDLE_MS } from "../../src/core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { setMindScope } from "../../src/shared/mindScope";
import { ended, startConversationFilesCore } from "../helpers/conversationFilesCore";
import { buildSyntheticLibrary, changeDocumentText } from "../helpers/conversationFilesScale";
import { createTempDataFolder } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";

/** Six Documents in two Folders: the even ones in the first, named Report-n; the odd in the second. */
async function typedNote() {
  const env = await startConversationFilesCore();
  const library = await buildSyntheticLibrary(
    env.core,
    env.dataDir,
    await createTempDataFolder(),
    6,
    2,
  );
  const mind = await env.core.createMind({ title: "Typed Note" });
  const [first, second] = library.folderIds;
  if (!first || !second) throw new Error("Expected two Folders");
  const scopeTo = async (folderId: string) => {
    const client = await connectToMind(env.core, mind.id);
    setMindScope(client.doc, { folderIds: [folderId], documentIds: [], tagIds: [] });
    await client.settled();
    client.doc.destroy();
  };
  /** The conversation folders that hold a laid-out index. */
  const laidOut = async () =>
    (await readdir(env.conversationsDir)).filter((name) =>
      existsSync(join(env.conversationsDir, name, CONVERSATION_INDEX_REL)),
    );
  const indexOf = (conversationId: string) =>
    readFile(join(env.conversationsDir, conversationId, CONVERSATION_INDEX_REL), "utf8");
  const send = async (words: string) => {
    const start = await env.core.askInNote({ mindId: mind.id, words });
    expect((await ended(env.core, start, env.events)).state).toBe("landed");
    if (start.kind !== "started") throw new Error(`Expected a started request, got ${start.kind}`);
    return start.conversationId;
  };
  return { ...env, library, mind, folders: [first, second], scopeTo, laidOut, indexOf, send };
}

describe("conversation files laid out as the User types (#4392)", { timeout: 60_000 }, () => {
  it("1. the first character typed lays out the files for the scope the box shows, starting no program", async () => {
    const env = await typedNote();
    await env.scopeTo(env.folders[0] ?? "");

    await env.core.typedInNote({ mindId: env.mind.id });

    const [conversationId, ...others] = await env.laidOut();
    expect(others).toEqual([]);
    if (!conversationId) throw new Error("Nothing was laid out");
    const index = await env.indexOf(conversationId);
    expect(index).toContain("Report-0");
    expect(index).not.toContain("报告-1");
    expect(env.counts.syncs).toBe(1);
    expect(env.counts.runs).toBe(0);
    expect(await env.core.noteConversations()).toEqual([]);
  });

  it("1. nothing is laid out while the program may not read the Note's Documents", async () => {
    const env = await typedNote();
    await env.core.revokeConsent("hosted-agents", `agent:${env.pairing.id}`);

    await env.core.typedInNote({ mindId: env.mind.id });

    expect(await env.laidOut()).toEqual([]);
    expect(env.counts.syncs).toBe(0);
  });

  it("2. a Send waits for the layout in flight and doesn't lay out again", async () => {
    const env = await typedNote();
    const held = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    env.hooks.beforeSync = async () => {
      env.hooks.beforeSync = undefined;
      reached.resolve();
      await held.promise;
    };
    const typing = env.core.typedInNote({ mindId: env.mind.id });
    await reached.promise;

    const sending = env.send("Sent while the layout runs.");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(env.counts.runs).toBe(0);
    held.resolve();
    const conversationId = await sending;
    await typing;

    expect(env.counts.syncs).toBe(1);
    expect(env.counts.runs).toBe(1);
    expect(await env.laidOut()).toEqual([conversationId]);
  });

  it("2. a layout finished while typing counts for the Send until something in its scope changes", async () => {
    const env = await typedNote();
    await env.core.typedInNote({ mindId: env.mind.id });
    const conversationId = await env.send("Nothing changed since typing.");
    expect(env.counts.syncs).toBe(1);

    await env.core.typedInNote({ mindId: env.mind.id, conversationId });
    expect(env.counts.syncs).toBe(2);
    const changed = env.library.documentIds[0] ?? "";
    changeDocumentText(env.dataDir, changed, "Report 0 now says the metric fell.\n");
    env.counts.reads = 0;
    const start = await env.core.askInNote({
      mindId: env.mind.id,
      conversationId,
      words: "One Document changed after typing.",
    });
    expect((await ended(env.core, start, env.events)).state).toBe("landed");

    expect(env.counts.syncs).toBe(3);
    expect(env.counts.reads).toBe(1);
  });

  it("3. changing the scope while typing lays out the new scope, and the Send keeps it", async () => {
    const env = await typedNote();
    await env.scopeTo(env.folders[0] ?? "");
    await env.core.typedInNote({ mindId: env.mind.id });

    await env.scopeTo(env.folders[1] ?? "");
    await env.core.typedInNote({ mindId: env.mind.id });
    const conversationId = await env.send("Asked about the second Folder.");

    const index = await env.indexOf(conversationId);
    expect(index).toContain("报告-1");
    expect(index).not.toContain("Report-0");
    expect(env.counts.syncs).toBe(2);
  });

  it("4. consent taken back, Local mode and deleting the Note remove the files typing laid out", async () => {
    const revoked = await typedNote();
    await revoked.core.typedInNote({ mindId: revoked.mind.id });
    expect(await revoked.laidOut()).toHaveLength(1);
    await revoked.core.revokeConsent("hosted-agents", `agent:${revoked.pairing.id}`);
    await vi.waitFor(async () => expect(await revoked.laidOut()).toEqual([]), { timeout: 10_000 });

    const local = await typedNote();
    await local.core.typedInNote({ mindId: local.mind.id });
    expect(await local.laidOut()).toHaveLength(1);
    await local.core.setLocalOnly(true);
    await vi.waitFor(async () => expect(await local.laidOut()).toEqual([]), { timeout: 10_000 });

    const deleted = await typedNote();
    await deleted.core.typedInNote({ mindId: deleted.mind.id });
    expect(await deleted.laidOut()).toHaveLength(1);
    await deleted.core.deleteMind(deleted.mind.id);
    await vi.waitFor(async () => expect(await deleted.laidOut()).toEqual([]), { timeout: 10_000 });
  });

  it("4. a Document deleted after typing is gone from the files the Send gives", async () => {
    const env = await typedNote();
    await env.core.typedInNote({ mindId: env.mind.id });
    const [typedId] = await env.laidOut();
    expect(await env.indexOf(typedId ?? "")).toContain("Report-0");

    await env.core.deleteDocument(env.library.documentIds[0] ?? "");
    const conversationId = await env.send("After a Document was deleted.");

    expect(conversationId).toBe(typedId);
    expect(await env.indexOf(conversationId)).not.toContain("Report-0");
    expect(env.counts.syncs).toBe(2);
  });

  it("5. typed and never sent, the files stay until the idle removal takes them", async () => {
    const env = await typedNote();
    await env.core.typedInNote({ mindId: env.mind.id });
    const idle = { idleMs: CONVERSATION_FILES_IDLE_MS };

    await env.store.evict?.({ ...idle, nowMs: Date.now() });
    expect(await env.laidOut()).toHaveLength(1);
    await env.store.evict?.({ ...idle, nowMs: Date.now() + CONVERSATION_FILES_IDLE_MS + 60_000 });
    expect(await env.laidOut()).toEqual([]);
  });

  it("6. a request that wasn't typed in the box lays out at its Send, as before", async () => {
    const env = await typedNote();
    expect(env.counts.syncs).toBe(0);

    const conversationId = await env.send("Write notes from this.");

    expect(env.counts.syncs).toBe(1);
    expect(await env.laidOut()).toEqual([conversationId]);
  });
});
