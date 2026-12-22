/**
 * Whose check a footnote's words hold, and where they go (#4978): a result made for the sentence
 * around a footnote is none of the footnote's, and its words leave the Note as that sentence's do.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { createElement, type NodeJSON } from "../../src/core/answers/blocks";
import { checkedSentences } from "../../src/core/answers/checks/sentences";
import { CLAIM_CHECK_MARK } from "../../src/core/api";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, countsOf } from "../helpers/checkedFiles";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { note, noteMark, paragraph, run, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const BODY = "The 2019 figure was 30.";
const NOTE = "It counts the north pier only.";

/** The body sentence's check as the versions before #4978 wrote it: on the footnote's words too. */
const markIn = (folderId: string) => ({
  type: CLAIM_CHECK_MARK,
  attrs: {
    id: "body",
    request: "request",
    action: "check-against-documents",
    state: "contradicted",
    text: BODY,
    says: "It was 40.",
    scope: { folderId, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-12-01T00:00:00.000Z",
  },
});
const text = (words: string, ...marks: ReturnType<typeof markIn>[]): NodeJSON => ({
  type: "text",
  text: words,
  ...(marks.length > 0 && { marks }),
});
const sentenceWithNote = (...marks: ReturnType<typeof markIn>[]) =>
  createElement({
    type: "paragraph",
    attrs: { id: randomUUID() },
    content: [
      text(BODY, ...marks),
      { type: "footnote", attrs: { id: randomUUID() }, content: [text(NOTE, ...marks)] },
    ],
  });

const footnotesOf = (blocks: Y.XmlFragment) =>
  [...blocks.createTreeWalker(() => true)].filter(
    (each): each is Y.XmlElement => each instanceof Y.XmlElement && each.nodeName === "footnote",
  );
const textIn = (element: Y.XmlElement | undefined): Y.XmlText => {
  const found = element?.toArray().find((each) => each instanceof Y.XmlText);
  if (!(found instanceof Y.XmlText)) throw new Error("No text.");
  return found;
};

describe("a footnote's own check", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a Note checked before footnotes were read shows its footnotes as not checked yet, in what the core counts and in a Word file's comments, written new or into the User's own file, before and after the sentence around them is edited (#4978); fails_when=the body's result counts, or is commented, as the footnote's
  test.each(["new", "imported"] as const)("isn't the body's, a Note %s", async (how) => {
    const { core, files, coast } = await checkedFilesCore("The figure was 40.", () => "supported");
    const mark = markIn(coast.id);
    const imported = wordFile({
      footnotes: note("footnote", 2, [NOTE]),
      body: paragraph(`${run(BODY)}${noteMark("footnote", 2)}`),
    });
    const { mindId, client } =
      how === "new"
        ? await core
            .createMind({ title: "Memo", folderId: coast.id })
            .then(async ({ id }) => ({ mindId: id, client: await connectToMind(core, id) }))
        : await importWordBytes(core, files, imported, { origin: "own", folderId: coast.id });
    if (how === "new") client.blocks.insert(0, [sentenceWithNote(mark)]);
    else {
      const [footnote] = footnotesOf(client.blocks);
      for (const each of [textIn(footnote), textIn(footnote?.parent as Y.XmlElement)])
        each.format(0, each.length, { [CLAIM_CHECK_MARK]: mark.attrs });
    }
    await client.settled();

    const commentsOf = async () => {
      const parts = unzip(
        (await core.exportMind(mindId, { format: "docx", commentFailedChecks: true })).data,
      );
      return [...parts.keys()].includes("word/comments.xml")
        ? part(parts, "word/comments.xml").match(/<w:comment /gu)?.length
        : 0;
    };
    const counts = async () => (await countsOf(core, client, mindId, coast.id)).health;
    expect(checkedSentences(client.blocks).map(({ sentence }) => sentence)).toEqual([
      expect.stringContaining(BODY),
    ]);
    expect((await counts()).toCheck).toHaveLength(1);
    expect(await commentsOf()).toBe(1);

    const body = textIn(footnotesOf(client.blocks)[0]?.parent as Y.XmlElement);
    client.doc.transact(() => {
      body.delete(0, body.length);
      body.insert(0, "The 2019 figure was 40.", {});
    });
    await client.settled();
    expect(checkedSentences(client.blocks)).toEqual([]);
    expect((await counts()).toCheck).toHaveLength(2);
    expect(await commentsOf()).toBe(0);
  });

  // protects=a footnote's words go to an AI only when the sentence's around it do: from a Folder that keeps its Documents inside, neither to an AI connected to another Folder and both to one connected to it (#4978); fails_when=a footnote with no Citation is sent where its Note's text isn't
  test("goes to an AI only when the body does", async () => {
    const { core, files, asked, press } = await checkedFilesCore(
      "The figure was 40.",
      () => "not found",
    );
    const vault = await core.createLibraryGroup({ name: "Vault", description: "" });
    await core.updateLibraryGroup(vault.id, { name: "Vault", description: "", keepInside: true });
    const [ledger] = await addAndProcess(core, [
      await writeSourceFile(files, "Ledger.md", "The 2019 figure was 40."),
    ]);
    if (!ledger) throw new Error("The ledger wasn't added.");
    await core.assignDocumentGroup(ledger.id, vault.id);
    const memo = await core.createMind({ title: "Memo", folderId: vault.id });
    const client = await connectToMind(core, memo.id);
    client.blocks.insert(0, [sentenceWithNote()]);
    await client.settled();

    const item = { kind: "note", mindId: memo.id } as const;
    expect((await core.checkItem({ item })).kind).not.toBe("own-ai");
    expect(asked.sentences).toEqual([]);

    const [agent] = await core.listNoteAgents(null);
    if (!agent) throw new Error("No AI is connected.");
    await core.updateAgent(agent.id, { folderIds: [vault.id] });
    await press(item);
    expect(asked.sentences.map((each) => each.replaceAll("￼", ""))).toEqual([BODY, NOTE]);
  });
});
