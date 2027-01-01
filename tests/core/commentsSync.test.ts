/**
 * A comment goes with its Mind (#328): a second window open on the same Mind
 * receives its record and the mark on its words, so both show it in the same
 * place.
 */

import type { JSONContent } from "@tiptap/core";
import { expect, test } from "vitest";
import { COMMENT_MARK, MIND_COMMENTS_FIELD, type MindComment } from "../../src/core/api";
import { mindCommentsOf } from "../../src/shared/mindComments";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";

const COMMENT: MindComment = {
  id: "comment-sync",
  author: null,
  createdAt: "2026-10-03T09:00:00Z",
  text: "Seen in both windows.",
  resolvedAt: null,
  replies: [],
};

const commentedBlocks = (): JSONContent[] => [
  {
    type: "paragraph",
    content: [
      { type: "text", text: "The same " },
      {
        type: "text",
        text: "words",
        marks: [{ type: COMMENT_MARK, attrs: { id: COMMENT.id } }],
      },
      { type: "text", text: " in both." },
    ],
  },
];

test("a comment stays on its words when its Block moves", async () => {
  const core = startCore(await createTempDataFolder());
  const mind = await core.createMind({ title: "Moved" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    { type: "paragraph", content: [{ type: "text", text: "First." }] },
    ...commentedBlocks(),
  ]);
  client.doc.getMap(MIND_COMMENTS_FIELD).set(COMMENT.id, COMMENT);
  await client.settled();

  // The commented paragraph moved above the other, as dragging a Block does.
  writeMind(client, [...commentedBlocks()]);
  await client.settled();
  const moved = readMind(client).toJSON().content as JSONContent[];
  const marks = (moved[0]?.content ?? []).flatMap((node) => node.marks ?? []);
  expect(marks).toContainEqual({ type: COMMENT_MARK, attrs: { id: COMMENT.id } });
  expect(mindCommentsOf(client.doc)).toEqual([COMMENT]);
  core.close();
});

test("a comment made in one window reaches the other, on the same words", async () => {
  const core = startCore(await createTempDataFolder());
  const mind = await core.createMind({ title: "Shared" });
  const first = await connectToMind(core, mind.id);
  const second = await connectToMind(core, mind.id);

  writeMind(first, commentedBlocks());
  first.doc.getMap(MIND_COMMENTS_FIELD).set(COMMENT.id, COMMENT);
  await first.settled();
  await expect.poll(() => mindCommentsOf(second.doc).map((each) => each.id)).toEqual([COMMENT.id]);

  const marked = (blocks: JSONContent[]): string =>
    blocks
      .flatMap((block) => block.content ?? [])
      .filter((node) =>
        (node.marks ?? []).some(
          (mark) => mark.type === COMMENT_MARK && mark.attrs?.id === COMMENT.id,
        ),
      )
      .map((node) => node.text ?? "")
      .join("");
  await expect.poll(() => marked(readMind(second).toJSON().content as JSONContent[])).toBe("words");
  core.close();
});

test.each(["deleted", "edited"] as const)(
  "restoring a Checkpoint preserves later work on %s comments",
  async (action) => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const mind = await core.createMind({ title: "Draft" });
    const client = await connectToMind(core, mind.id);
    const other = await connectToMind(core, mind.id);
    const savedComment: MindComment = {
      ...COMMENT,
      replies: [
        { id: "reply", author: null, createdAt: "2026-10-03T09:01:00Z", text: "Check it." },
      ],
    };
    writeMind(client, commentedBlocks());
    client.doc.getMap(MIND_COMMENTS_FIELD).set(COMMENT.id, savedComment);
    await client.settled();
    const checkpoint = await core.saveCheckpoint(mind.id, "accept");

    const laterEdit: MindComment = {
      ...savedComment,
      text: "Edited later.",
      resolvedAt: "2026-10-03T09:02:00Z",
      replies: [
        ...savedComment.replies,
        { id: "later-reply", author: null, createdAt: "2026-10-03T09:02:00Z", text: "Done." },
      ],
    };
    if (action === "deleted") client.doc.getMap(MIND_COMMENTS_FIELD).delete(COMMENT.id);
    else client.doc.getMap(MIND_COMMENTS_FIELD).set(COMMENT.id, laterEdit);
    const laterComment: MindComment = { ...COMMENT, id: "later", text: "Added later." };
    client.doc.getMap(MIND_COMMENTS_FIELD).set(laterComment.id, laterComment);
    await client.settled();
    const beforeComments = action === "deleted" ? [laterComment] : [laterEdit, laterComment];
    const restoredComments = [action === "deleted" ? savedComment : laterEdit, laterComment];
    expect(mindCommentsOf(client.doc)).toEqual(beforeComments);

    const { before } = await core.restoreCheckpoint(mind.id, checkpoint.id);
    await client.settled();
    expect(mindCommentsOf(client.doc)).toEqual(restoredComments);
    await expect.poll(() => mindCommentsOf(other.doc)).toEqual(restoredComments);

    await core.restoreCheckpoint(mind.id, before.id);
    await client.settled();
    expect(mindCommentsOf(client.doc)).toEqual(restoredComments);
    await core.restoreCheckpoint(mind.id, checkpoint.id);
    await client.settled();
    expect(mindCommentsOf(client.doc)).toEqual(restoredComments);
    core.close();
    const reopened = startCore(dataDir);
    const afterRestart = await connectToMind(reopened, mind.id);
    expect(mindCommentsOf(afterRestart.doc)).toEqual(restoredComments);
    reopened.close();
  },
);
