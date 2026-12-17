/**
 * Update the sentence on a sentence that holds an abbreviation (#4637): the app takes "The U.K.
 * Treasury…" to start at "Treasury", so a rewrite of the whole sentence lands only when the program
 * names the words it replaces, and they stand once in the paragraph and hold the Citation.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import type * as Y from "yjs";
import { resolveOwnAiPrompt } from "../../src/core/adapters";
import { CITATION_NODE } from "../../src/core/api";
import { pendingProposals } from "../../src/shared/proposals";
import { startAgentsCore } from "../helpers/agents";
import {
  type Agent,
  makeRunner,
  type RunRequest,
  structured,
} from "../helpers/checkInConversation";
import { checkingModel } from "../helpers/checks";
import { conversationFilesOn } from "../helpers/conversationFilesOn";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

const V1 = "# Rates\n\nThe U.K. Treasury set the rate at 4%.\n";
const V2 = "# Rates\n\nFrom 2026 the U.K. Treasury sets the rate at 5%.\n";
const OLD = "The U.K. Treasury set the rate at 4%.";
const SECONDS = { timeout: 20_000, interval: 50 };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Rewrites the whole sentence, naming the words it replaces only when `name` is set. */
async function rewrite(agent: Agent, mindId: string, name: boolean) {
  const read = structured<{ markdown: string; version: string }>(
    await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
  );
  const line = read.markdown.split("\n").find((each) => each.includes("Treasury")) ?? "";
  const [paragraph = "", ...rest] = line.split(" ");
  const words = rest.join(" ");
  const kept = words.match(/\[kept:[^\]]*\]/)?.[0] ?? "";
  return agent.callTool({
    name: "propose_changes",
    arguments: {
      mindId,
      version: read.version,
      changes: [
        {
          paragraph,
          text: `From 2026 the U.K. Treasury sets the rate at 5%${kept}.`,
          ...(name ? { replaces: words } : {}),
        },
      ],
    },
  });
}

async function update(name: boolean) {
  const results: Awaited<ReturnType<typeof rewrite>>[] = [];
  const { adapter } = makeRunner(async (agent, request: RunRequest) => {
    const prompt = resolveOwnAiPrompt(
      request.deliverPrompt ? request.deliverPrompt() : request.prompt,
    );
    const mindId = prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
    results.push(await rewrite(agent, mindId, name));
    return { kind: "finished", reply: "Updated the sentence." };
  });
  const { core } = await startAgentsCore(checkingModel({}), await conversationFilesOn(adapter), {
    modelSetUp: false,
  });
  cleanups.push(async () => core.close());
  const sources = await createSourceFolder();
  const [rates] = await addAndProcess(core, [await writeSourceFile(sources, "Rates.md", V1)]);
  if (!rates?.contentHash) throw new Error("The Rates file was not added.");
  const folder = await core.createLibraryGroup({ name: "Treasury", description: "" });
  await core.assignDocumentGroup(rates.id, folder.id);
  await core.setOwnAiProgram("antigravity", true);
  const mind = await core.createMind({ title: "Rate notes", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  const blockId = randomUUID();
  writeMind(client, [
    {
      type: "paragraph",
      attrs: { id: blockId },
      content: [
        { type: "text", text: "The U.K. Treasury set the rate at 4%" },
        {
          type: CITATION_NODE,
          attrs: {
            id: "c-old",
            passageId: "",
            documentId: rates.id,
            documentName: "Rates.md",
            contentHash: rates.contentHash,
            quote: OLD,
            pageFrom: null,
            pageTo: null,
            check: "found",
          },
        },
        { type: "text", text: "." },
      ],
    },
  ]);
  await client.settled();
  await writeSourceFile(sources, "Rates.md", V2);
  await core.reconcileDocuments();
  let newHash = "";
  await waitForDocuments(core, (documents) => {
    const now = documents.find((each) => each.id === rates.id);
    expect(now?.status).toBe("ready");
    expect(now?.contentHash).not.toBe(rates.contentHash);
    newHash = now?.contentHash ?? "";
  });
  const start = await core.askInNote({
    mindId: mind.id,
    words: `The Document cited by this sentence in my note changed. Update only this sentence:\n\n“Treasury set the rate at 4%.”`,
    clientId: "named-words-test",
    fixAsk: true,
    purpose: {
      kind: "update-citation",
      target: {
        blockId,
        before: "The U.K. ",
        sentence: "Treasury set the rate at 4%.",
        after: "",
        documentId: rates.id,
        newContentHash: newHash,
        citationId: "c-old",
      },
    },
  });
  expect(start.kind).toBe("started");
  await expect.poll(() => results.length, SECONDS).toBe(1);
  const paragraph = client.blocks.get(0) as Y.XmlElement;
  return { result: results[0], client, paragraph };
}

describe("Update the sentence past an abbreviation (#4637)", () => {
  // fails_when=the named whole sentence is refused, or the rewrite lands without waiting for the User
  test("the program names the whole sentence it replaces, and the rewrite waits for the User", async () => {
    const { result, client } = await update(true);
    expect(result?.isError).not.toBe(true);
    await expect.poll(() => pendingProposals(client.blocks).length, SECONDS).toBeGreaterThan(0);
  });

  // fails_when=a rewrite past the app's sentence lands without the program naming its words
  test("without named words, today's sentence holds and the rewrite is refused", async () => {
    const { result, client, paragraph } = await update(false);
    expect(result?.isError).toBe(true);
    expect(JSON.stringify(result?.content)).toContain("only the cited sentence");
    expect(pendingProposals(client.blocks)).toEqual([]);
    expect(paragraph.toString()).toContain("The U.K. Treasury set the rate at 4%");
  });
});
