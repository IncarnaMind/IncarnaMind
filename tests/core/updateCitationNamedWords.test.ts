/**
 * Update the sentence on a sentence that holds an abbreviation (#4637): the app takes "The U.K.
 * Treasury…" to start at "Treasury", so a rewrite of the whole sentence is taken only when the
 * program names the words it replaces, and they stand once in the paragraph and hold the Citation.
 * Those words may reach the User's other sentences, so such a rewrite waits for the User; one
 * within the app's own sentence applies at once, as before.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import type * as Y from "yjs";
import { CITATION_NODE } from "../../src/core/api";
import { resolveOwnAiPrompt } from "../../src/core/ownAiPrompt";
import { whyItWaits } from "../../src/shared/askedChanges";
import { recordNoteWriter } from "../../src/shared/noteWriter";
import { decideProposals, pendingProposals } from "../../src/shared/proposals";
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
const MINUTES = "# Minutes\n\nThe Bank publishes minutes eight times a year.\n";
const OLD = "The U.K. Treasury set the rate at 4%.";
const SECONDS = { timeout: 20_000, interval: 50 };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The change a scripted program sends, from the paragraph's words and its kept Citation. */
type Change = (words: string, kept: string) => { text: string; replaces?: string };

/** The whole sentence rewritten, naming the words it replaces. */
const WHOLE: Change = (words, kept) => ({
  text: `From 2026 the U.K. Treasury sets the rate at 5%${kept}.`,
  replaces: words,
});

interface UpdateOptions {
  lead?: string;
  tail?: string;
  /** Second Citation placed right before the final stop of `tail`. */
  tailCited?: boolean;
  /** Extra User paragraphs so rewriting the first paragraph removes under half the Note. */
  extraParagraphs?: readonly string[];
  programsNote?: boolean;
}

async function rewrite(agent: Agent, mindId: string, change: Change) {
  const read = structured<{ markdown: string; version: string }>(
    await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
  );
  const line = read.markdown.split("\n").find((each) => each.includes("Treasury")) ?? "";
  const [paragraph = "", ...rest] = line.split(" ");
  // In a Note the program wrote, read_mind says who wrote a paragraph before its words.
  const words = rest.join(" ").replace(/^\([^)]*\) /, "");
  const kept = words.match(/\[kept:[^\]]*\]/)?.[0] ?? "";
  return agent.callTool({
    name: "propose_changes",
    arguments: {
      mindId,
      version: read.version,
      changes: [{ paragraph, ...change(words, kept) }],
    },
  });
}

/**
 * Asks to update the cited sentence in the first paragraph; in a Note the program wrote when
 * `programsNote`, where its changes apply at once.
 */
async function update(change: Change, options: UpdateOptions = {}) {
  const {
    lead = "",
    tail = "",
    tailCited = false,
    extraParagraphs = [],
    programsNote = false,
  } = options;
  const results: Awaited<ReturnType<typeof rewrite>>[] = [];
  let ready = (): void => undefined;
  const written = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const { adapter } = makeRunner(async (agent, request: RunRequest) => {
    await written;
    const prompt = resolveOwnAiPrompt(
      request.deliverPrompt ? request.deliverPrompt() : request.prompt,
    );
    const mindId = prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
    results.push(await rewrite(agent, mindId, change));
    return { kind: "finished", reply: "Updated the sentence." };
  });
  const { core } = await startAgentsCore(checkingModel({}), await conversationFilesOn(adapter), {
    modelSetUp: false,
  });
  cleanups.push(async () => core.close());
  const sources = await createSourceFolder();
  const [rates, minutes] = await addAndProcess(core, [
    await writeSourceFile(sources, "Rates.md", V1),
    await writeSourceFile(sources, "Minutes.md", MINUTES),
  ]);
  if (!rates?.contentHash || !minutes?.contentHash) {
    throw new Error("The source files were not added.");
  }
  const folder = await core.createLibraryGroup({ name: "Treasury", description: "" });
  await core.assignDocumentGroup(rates.id, folder.id);
  await core.assignDocumentGroup(minutes.id, folder.id);
  await core.setOwnAiProgram("antigravity", true);
  const mind = await core.createMind({ title: "Rate notes", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  const blockId = randomUUID();
  const tailContent =
    tailCited && tail.endsWith(".")
      ? [
          { type: "text", text: `.${tail.slice(0, -1)}` },
          {
            type: CITATION_NODE,
            attrs: {
              id: "c2",
              passageId: "",
              documentId: minutes.id,
              documentName: "Minutes.md",
              contentHash: minutes.contentHash,
              quote: "The Bank publishes minutes eight times a year.",
              pageFrom: null,
              pageTo: null,
              check: "found",
            },
          },
          { type: "text", text: "." },
        ]
      : [{ type: "text", text: `.${tail}` }];
  writeMind(client, [
    {
      type: "paragraph",
      attrs: { id: blockId },
      content: [
        { type: "text", text: `${lead}The U.K. Treasury set the rate at 4%` },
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
        ...tailContent,
      ],
    },
    ...extraParagraphs.map((text) => ({
      type: "paragraph",
      attrs: { id: randomUUID() },
      content: [{ type: "text", text }],
    })),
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
        before: `${lead}The U.K. `,
        sentence: "Treasury set the rate at 4%.",
        after: tail,
        documentId: rates.id,
        newContentHash: newHash,
        citationId: "c-old",
      },
    },
  });
  if (start.kind !== "started") throw new Error(`The request did not start: ${start.kind}`);
  if (programsNote) {
    recordNoteWriter(client.doc, {
      source: "outside-agent",
      agent: start.pairing.name,
      pairingId: start.pairing.id,
      createdAt: new Date().toISOString(),
      mindId: mind.id,
    });
    await client.settled();
  }
  ready();
  await expect.poll(() => results.length, SECONDS).toBe(1);
  const paragraph = client.blocks.get(0) as Y.XmlElement;
  /** What the window does once the turn ends: applies its changes, unless they wait for the User. */
  const applyAsTheWindow = () =>
    core.applyAskedChanges({
      answerId: "named-words-turn",
      mindId: mind.id,
      requests: [...new Set(pendingProposals(client.blocks).map((each) => each.request))],
    });
  return { result: results[0], mind, client, paragraph, applyAsTheWindow };
}

const told = (result: unknown) => structured<{ status: string; waiting: number }>(result as never);

describe("Update the sentence past an abbreviation (#4637)", () => {
  // protects=a whole sentence the app split at an abbreviation can be rewritten when the program names it, and the rewrite waits for the User; fails_when=the named sentence is refused, the program is told it applied, or accepting it leaves the old Citation where Documents are files
  test("the program names the whole sentence it replaces, and the rewrite waits for the User", async () => {
    const { result, client, paragraph, applyAsTheWindow } = await update(WHOLE);
    expect(result?.isError).not.toBe(true);
    expect(told(result)).toMatchObject({ status: "waiting" });
    expect(told(result).waiting).toBeGreaterThan(0);
    await expect.poll(() => pendingProposals(client.blocks).length, SECONDS).toBeGreaterThan(0);
    expect(await applyAsTheWindow()).toMatchObject({ held: true, accepted: [] });
    expect(pendingProposals(client.blocks).length).toBeGreaterThan(0);
    expect(paragraph.toString()).toContain("The U.K. Treasury set the rate at 4%");
    client.doc.transact(() => decideProposals(client.blocks, () => true, "accept"));
    expect(paragraph.toString().replace(/<[^>]*>/g, "")).toBe(
      "From 2026 the U.K. Treasury sets the rate at 5%.",
    );
    expect(paragraph.toString()).not.toContain("c-old");
  });

  // protects=named words that take in the User's other sentences never change them without the User, even when the rewrite removes under half the Note; fails_when=a rewrite of the whole first paragraph, dropping a sentence and its Citation, applies at once
  test("named words that reach the User's other sentences wait for the User", async () => {
    const lead = "Our team must never quote this outside the room. ";
    const tail = " The Bank publishes minutes eight times a year.";
    const { result, mind, client, paragraph, applyAsTheWindow } = await update(
      (words, kept) => ({
        text: `Quote this freely. The U.K. Treasury sets the rate at 5%${kept}.`,
        replaces: words,
      }),
      {
        lead,
        tail,
        tailCited: true,
        extraParagraphs: [
          "Committee desks track sovereign funding costs across every quarter, comparing gilt issuance schedules against liquidity operations and reserve balances in London.",
          "Treasury staff prepare internal sensitivity tables ahead of each policy cycle so portfolio managers can review duration exposure before any public statement.",
        ],
      },
    );
    expect(result?.isError).not.toBe(true);
    expect(told(result)).toMatchObject({ status: "waiting" });
    expect(told(result).waiting).toBeGreaterThan(0);
    await expect.poll(() => pendingProposals(client.blocks).length, SECONDS).toBeGreaterThan(0);
    const requests = [...new Set(pendingProposals(client.blocks).map((each) => each.request))];
    expect(requests).toHaveLength(1);
    expect(whyItWaits(client.doc, new Set(requests), mind.id)).toEqual({
      why: "past-the-sentence",
    });
    expect(await applyAsTheWindow()).toMatchObject({ held: true, accepted: [] });
    expect(pendingProposals(client.blocks).length).toBeGreaterThan(0);
    expect(paragraph.toString()).toContain("c2");
    client.doc.transact(() => decideProposals(client.blocks, () => true, "reject"));
    expect(paragraph.toString().replace(/<[^>]*>/g, "")).toBe(
      "Our team must never quote this outside the room. The U.K. Treasury set the rate at 4%. The Bank publishes minutes eight times a year.",
    );
    expect(paragraph.toString()).toContain("c-old");
    expect(paragraph.toString()).toContain("c2");
  });

  // protects=a Note the program wrote takes its changes at once, but not words past the app's sentence; fails_when=the named rewrite applies there without the User
  test("in a Note the program wrote, named words past the app's sentence still wait", async () => {
    const tail =
      " The Bank publishes minutes eight times a year, and markets expect two more moves.";
    const { result, client, paragraph, applyAsTheWindow } = await update(
      (words, kept) => ({
        text: `From 2026 the U.K. Treasury sets the rate at 5%${kept}.${tail}`,
        replaces: words,
      }),
      { tail, programsNote: true },
    );
    expect(result?.isError).not.toBe(true);
    expect(told(result)).toMatchObject({ status: "waiting" });
    expect(pendingProposals(client.blocks).length).toBeGreaterThan(0);
    expect(await applyAsTheWindow()).toMatchObject({ held: true, accepted: [] });
    expect(paragraph.toString()).toContain("The U.K. Treasury set the rate at 4%");
  });

  // protects=named words narrower than the app's sentence don't stop a rewrite of that sentence, which applies as on main; fails_when=it is refused or held
  test("a rewrite within the app's own sentence still applies at once", async () => {
    const { result, client, paragraph, applyAsTheWindow } = await update((words, kept) => ({
      text: `The U.K. Treasury sets the rate at 5%${kept}.`,
      replaces: words.slice(words.indexOf("at 4%")),
    }));
    expect(result?.isError).not.toBe(true);
    expect(told(result)).toMatchObject({ status: "applied", waiting: 0 });
    expect(await applyAsTheWindow()).toMatchObject({ held: false });
    expect(pendingProposals(client.blocks)).toEqual([]);
    expect(paragraph.toString().replace(/<[^>]*>/g, "")).toBe(
      "The U.K. Treasury sets the rate at 5%.",
    );
    expect(paragraph.toString()).not.toContain("c-old");
  });

  // fails_when=a rewrite past the app's sentence lands without the program naming its words
  test("without named words, today's sentence holds and the rewrite is refused", async () => {
    const { result, client, paragraph } = await update((_words, kept) => ({
      text: `From 2026 the U.K. Treasury sets the rate at 5%${kept}.`,
    }));
    expect(result?.isError).toBe(true);
    expect(JSON.stringify(result?.content)).toContain("only the cited sentence");
    expect(pendingProposals(client.blocks)).toEqual([]);
    expect(paragraph.toString()).toContain("The U.K. Treasury set the rate at 4%");
  });
});
