/**
 * Update the sentence where the AI reads Documents as files (#4392), on the User's own text: the
 * rewrite waits for review with the old Citation marked to come out with it; accepted, it stands
 * uncited and not checked, for the Note's Check and Add Citation; rejected, the sentence is back as
 * it was, its Citation still on the old version. The rewrite and the Citation's removal are one
 * decision, whichever of them the User decides.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { CITATION_NODE, CLAIM_CHECK_MARK, PROPOSAL_ATTRIBUTE } from "../../src/core/api";
import { resolveOwnAiPrompt } from "../../src/core/ownAiPrompt";
import { decideProposals } from "../../src/shared/proposals";
import { startAgentsCore } from "../helpers/agents";
import {
  type Agent,
  makeRunner,
  offerIn,
  reportSupported,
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
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

const V1 = "# Harbour\n\nThe 07:40 crossing leaves from Pier 2.\n";
const V2 = "# Harbour\n\nThe 07:45 crossing leaves from Pier 2.\n";
const OLD = "The 07:40 crossing leaves from Pier 2.";
const NEW = "The 07:45 crossing leaves from Pier 2.";
const SECONDS = { timeout: 20_000, interval: 50 };

type RunRequest = Parameters<Parameters<typeof makeRunner>[0]>[1];
const promptOf = (request: RunRequest): string =>
  resolveOwnAiPrompt(request.deliverPrompt ? request.deliverPrompt() : request.prompt);

/** Rewrites the cited sentence away from its Citation, keeping the paragraph's handle. */
async function rewrite(agent: Agent, mindId: string): Promise<void> {
  const read = structured<{ markdown: string; version: string }>(
    await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
  );
  const line = read.markdown.split("\n").find((each) => each.includes("07:40")) ?? "";
  const [paragraph = "", ...rest] = line.split(" ");
  const kept = rest.join(" ").match(/\[kept:[^\]]*\]/)?.[0] ?? "";
  await agent.callTool({
    name: "propose_changes",
    arguments: {
      mindId,
      version: read.version,
      changes: [{ paragraph, text: `The 07:45 crossing leaves from Pier 2${kept}.` }],
    },
  });
}

interface Shown {
  text: string;
  citations: { hash: unknown; removing: boolean }[];
  /** The id of the change that takes a Citation out. */
  removal?: unknown;
  verdicts: { state: unknown; hash: unknown }[];
}

/** The cited paragraph as the editor shows it: words, Citation chips and check marks. */
function shown(client: MindClient): Shown {
  const paragraph = client.blocks.get(0) as Y.XmlElement;
  const out: Shown = { text: "", citations: [], verdicts: [] };
  const seen = new Set<unknown>();
  for (const child of paragraph.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as {
        insert?: unknown;
        attributes?: Record<
          string,
          { id?: unknown; state?: unknown; evidence?: { contentHash?: unknown } }
        >;
      }[]) {
        if (typeof run.insert === "string") out.text += run.insert;
        for (const [key, check] of Object.entries(run.attributes ?? {})) {
          if (!key.startsWith(CLAIM_CHECK_MARK) || seen.has(check.id)) continue;
          seen.add(check.id);
          out.verdicts.push({ state: check.state, hash: check.evidence?.contentHash });
        }
      }
    } else if (child instanceof Y.XmlElement && child.nodeName === CITATION_NODE) {
      const proposal = child.getAttribute(PROPOSAL_ATTRIBUTE) as
        | { kind?: string; id?: unknown }
        | undefined;
      if (proposal?.kind === "delete") out.removal = proposal.id;
      out.citations.push({
        hash: child.getAttribute("contentHash"),
        removing: proposal?.kind === "delete",
      });
    }
  }
  return out;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setUpdate() {
  const { adapter, runs } = makeRunner(async (agent, request) => {
    const offer = offerIn(request);
    if (offer) {
      await reportSupported(agent, offer, request);
      return { kind: "finished", reply: "The sentence is backed." };
    }
    const mindId = promptOf(request).match(/mindId: ([^)]+)\)/)?.[1] ?? "";
    await rewrite(agent, mindId);
    return { kind: "finished", reply: "Updated the sentence." };
  });
  const { core } = await startAgentsCore(checkingModel({}), await conversationFilesOn(adapter), {
    modelSetUp: false,
  });
  cleanups.push(async () => core.close());
  const sources = await createSourceFolder();
  const [harbour] = await addAndProcess(core, [await writeSourceFile(sources, "Harbour.md", V1)]);
  if (!harbour?.contentHash) throw new Error("The Harbour file was not added.");
  const bay = await core.createLibraryGroup({ name: "Kestrel Bay", description: "" });
  await core.assignDocumentGroup(harbour.id, bay.id);
  await core.setOwnAiProgram("antigravity", true);
  const mind = await core.createMind({ title: "Kestrel notes", folderId: bay.id });
  const client = await connectToMind(core, mind.id);
  const blockId = randomUUID();
  writeMind(client, [
    {
      type: "paragraph",
      attrs: { id: blockId },
      content: [
        { type: "text", text: "The 07:40 crossing leaves from Pier 2" },
        {
          type: CITATION_NODE,
          attrs: {
            id: "c-old",
            passageId: "",
            documentId: harbour.id,
            documentName: "Harbour.md",
            contentHash: harbour.contentHash,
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
  await writeSourceFile(sources, "Harbour.md", V2);
  await core.reconcileDocuments();
  let newHash = "";
  await waitForDocuments(core, (documents) => {
    const now = documents.find((each) => each.id === harbour.id);
    expect(now?.status).toBe("ready");
    expect(now?.contentHash).not.toBe(harbour.contentHash);
    newHash = now?.contentHash ?? "";
  });
  const start = await core.askInNote({
    mindId: mind.id,
    words: `The Document cited by this sentence in my note changed. Update only this sentence:\n\n“${OLD}”`,
    clientId: "update-citation-test",
    fixAsk: true,
    purpose: {
      kind: "update-citation",
      target: {
        blockId,
        before: "",
        sentence: OLD,
        after: "",
        documentId: harbour.id,
        newContentHash: newHash,
        citationId: "c-old",
      },
    },
  });
  expect(start.kind).toBe("started");
  await expect
    .poll(() => shown(client).citations.some((each) => each.removing), SECONDS)
    .toBe(true);
  return { core, client, runs, mindId: mind.id, oldHash: harbour.contentHash, newHash };
}

describe("Update the sentence on the User's text where Documents are files (#4392)", () => {
  // fails_when=the request asks the AI to cite or to report a check, the waiting rewrite keeps the old Citation, or accepting the words leaves the Citation behind
  test("accepting the rewritten words takes the old Citation out, and Check marks the sentence supported on the new version", async () => {
    const { core, client, runs, mindId, oldHash, newHash } = await setUpdate();
    const asked = promptOf(runs[0] as RunRequest);
    expect(asked).toMatch(/in this conversation’s files \(library\/[^)]+\)/);
    expect(asked).not.toContain("cite the new version");
    expect(asked).not.toContain("report it");
    const waiting = shown(client);
    expect(waiting.citations).toEqual([{ hash: oldHash, removing: true }]);
    expect(waiting.verdicts.filter((each) => each.state === "supported")).toEqual([]);

    const words = (ref: { id: string }) => ref.id !== waiting.removal;
    await expect
      .poll(
        () => client.doc.transact(() => decideProposals(client.blocks, words, "accept")).length,
        SECONDS,
      )
      .toBeGreaterThan(0);
    await client.settled();
    expect(shown(client)).toEqual({ text: NEW, citations: [], verdicts: [] });

    await core.checkItem({ item: { kind: "note", mindId } });
    await expect
      .poll(() => shown(client).verdicts.map((each) => each.state), SECONDS)
      .toEqual(["supported"]);
    const checked = shown(client);
    expect(checked.text).toBe(NEW);
    expect(new Set(checked.verdicts.map((each) => each.hash))).toEqual(new Set([newHash]));
    expect(checked.citations.filter((each) => each.hash === oldHash)).toEqual([]);
  });

  // fails_when=keeping the Citation leaves the rewritten words, or the old sentence shows as supported
  test("keeping the old Citation rejects the rewrite too, the sentence as it was", async () => {
    const { client, oldHash } = await setUpdate();
    const removal = shown(client).removal;
    await expect
      .poll(
        () =>
          client.doc.transact(() =>
            decideProposals(client.blocks, (ref) => ref.id === removal, "reject"),
          ).length,
        SECONDS,
      )
      .toBeGreaterThan(0);
    await client.settled();
    const back = shown(client);
    expect(back.text).toBe(OLD);
    expect(back.citations).toEqual([{ hash: oldHash, removing: false }]);
    expect(back.verdicts.filter((each) => each.state === "supported")).toEqual([]);
  });

  // fails_when=read_mind(named:true) in a Note conversation mints [cite:…] for a Citation with a live passageId, so echoing it back in propose_changes turns the token into literal text and drops the Citation
  test("read_mind(named:true) in a Note conversation renders Citations with a live passageId as [kept:1] and keeps them when echoed back", async () => {
    let seenMarkdown = "";
    let proposeText = "";
    let proposeError = false;
    const { adapter } = makeRunner(async (agent, request) => {
      const mindId = promptOf(request).match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const read = structured<{ markdown: string; version: string }>(
        await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
      );
      seenMarkdown = read.markdown;
      const line = read.markdown.split("\n").find((each) => each.includes("07:40")) ?? "";
      const [paragraph = "", ...rest] = line.split(" ");
      const res = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [{ paragraph, text: rest.join(" ") }],
        },
      });
      proposeError = res.isError === true;
      proposeText = Array.isArray(res.content)
        ? res.content
            .map((part) =>
              part && typeof part === "object" && "text" in part ? String(part.text) : "",
            )
            .join("\n")
        : "";
      return { kind: "finished", reply: "No change." };
    });
    const { core } = await startAgentsCore(checkingModel({}), await conversationFilesOn(adapter), {
      modelSetUp: false,
    });
    cleanups.push(async () => core.close());
    const sources = await createSourceFolder();
    const [harbour] = await addAndProcess(core, [await writeSourceFile(sources, "Harbour.md", V1)]);
    if (!harbour?.contentHash) throw new Error("The Harbour file was not added.");
    const bay = await core.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    await core.assignDocumentGroup(harbour.id, bay.id);
    await core.setOwnAiProgram("antigravity", true);
    const mind = await core.createMind({ title: "Kestrel notes", folderId: bay.id });
    const client = await connectToMind(core, mind.id);
    const blockId = randomUUID();
    const [foundPassage] = await core.findPassages({
      text: OLD,
      scope: null,
      mindId: mind.id,
    });
    if (!foundPassage) throw new Error("Expected a passage for Harbour.md.");
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: blockId },
        content: [
          { type: "text", text: "The 07:40 crossing leaves from Pier 2" },
          {
            type: CITATION_NODE,
            attrs: {
              id: "c-live",
              passageId: foundPassage.passageId,
              documentId: harbour.id,
              documentName: "Harbour.md",
              contentHash: harbour.contentHash,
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
    await writeSourceFile(sources, "Harbour.md", V2);
    await core.reconcileDocuments();
    let newHash = "";
    await waitForDocuments(core, (documents) => {
      const now = documents.find((each) => each.id === harbour.id);
      expect(now?.status).toBe("ready");
      expect(now?.contentHash).not.toBe(harbour.contentHash);
      newHash = now?.contentHash ?? "";
    });
    const start = await core.askInNote({
      mindId: mind.id,
      words: `The Document cited by this sentence in my note changed. Update only this sentence:\n\n“${OLD}”`,
      clientId: "update-citation-live-passage",
      fixAsk: true,
      purpose: {
        kind: "update-citation",
        target: {
          blockId,
          before: "",
          sentence: OLD,
          after: "",
          documentId: harbour.id,
          newContentHash: newHash,
          citationId: "c-live",
        },
      },
    });
    expect(start.kind).toBe("started");
    await expect.poll(() => seenMarkdown !== "", SECONDS).toBe(true);
    await expect.poll(() => proposeText !== "", SECONDS).toBe(true);
    expect(seenMarkdown).toContain("[kept:1]");
    expect(seenMarkdown).not.toContain("[cite:");
    expect(proposeError).toBe(true);
    expect(proposeText).toMatch(/cited sentence’s words didn’t change/i);
    await client.settled();
    const after = shown(client);
    expect(after.text).toBe(OLD);
    expect(after.citations).toEqual([{ hash: harbour.contentHash, removing: false }]);
  });
});
