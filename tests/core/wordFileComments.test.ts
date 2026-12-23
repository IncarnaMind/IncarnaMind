/**
 * What a Word file of the User's own Note carries (#5017): their remarks stay out until they
 * include them, for that Note only, and a clean copy holds nobody's comments, no marks and no
 * tracked edits of theirs, but never decides on someone else's changes.
 */
import { readFile } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { COMMENT_MARK, GENERATED_MARK, MIND_COMMENTS_FIELD } from "../../src/core/api";
import { mindCommentsOf } from "../../src/shared/mindComments";
import { addSignOff } from "../../src/shared/signOffs";
import { createTempDataFolder, startCore } from "../helpers/core";
import { checkWellFormed, unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, writeMind } from "../helpers/minds";
import { commented, note, noteMark, paragraph, run, tracked, wordFile } from "../helpers/word";
import { citationNode } from "../helpers/wordCitations";
import { importWordBytes } from "../helpers/wordMinds";

const comment = (id: string, text: string) => ({
  id,
  author: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  text,
  resolvedAt: null,
  replies: [],
});

const on = (id: string) => ({ type: COMMENT_MARK, attrs: { id } });

function partsOf(data: Uint8Array) {
  const files = unzip(data);
  for (const [name, content] of files) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) checkWellFormed(content.toString("utf8"));
  }
  return (name: string) => files.get(name)?.toString("utf8") ?? "";
}

const commentsIn = (data: Uint8Array) => partsOf(data)("word/comments.xml");

/** A Note of the User's own with one remark of theirs on its words. */
async function remarkedNote() {
  const core = startCore(await createTempDataFolder());
  const mind = await core.createMind({ title: "Chapter 2" });
  const client = await connectToMind(core, mind.id);
  const paragraphs: JSONContent[] = [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Sales rose 12%.", marks: [on("mine")] }],
    },
  ];
  writeMind(client, paragraphs);
  client.doc.getMap(MIND_COMMENTS_FIELD).set("mine", comment("mine", "Is this right??"));
  await client.settled();
  return { core, mindId: mind.id };
}

const saved = async (result: ReturnType<ReturnType<typeof startCore>["saveMindExport"]>) => {
  const each = await result;
  if (each.status !== "saved") throw new Error(`Not saved: ${each.status}`);
  return each;
};

describe("the User's own remarks in their own Note's Word file", () => {
  // protects=a remark the User wrote to themselves never leaves in a Word file they didn't ask it in; fails_when=a default export of their own Note holds it, or the line can't say so
  test("stay out, and the result counts them", async () => {
    const { core, mindId } = await remarkedNote();
    const result = await core.exportMind(mindId, { format: "docx" });
    expect(result).toMatchObject({
      myComments: 1,
      myCommentsLeftOut: 1,
      myCommentsOptional: 1,
      myCommentsIncluded: false,
      fromSomeoneElse: false,
    });
    expect(commentsIn(result.data)).not.toContain("Is this right??");
    expect(result.word).toBeNull();
    core.close();
  });

  // protects=Undo of one file never puts the User's remarks back into later files; fails_when=a rewrite that left the choice as it was gives it back over one made since
  test("a later choice to leave them out stays when a file written before it is undone", async () => {
    const { core, mindId } = await remarkedNote();
    await core.setMyComments(mindId, true);
    const first = await saved(core.saveMindExport(mindId, { format: "docx" }));
    const again = await core.rewriteMindExport(
      mindId,
      { format: "docx", includeMyComments: true },
      first.file.path,
    );
    if (again.status !== "saved") throw new Error("Not written again.");
    await core.setMyComments(mindId, false);
    await core.restoreMindExport(first.file.path, again.step);
    expect((await core.exportMind(mindId, { format: "docx" })).myCommentsLeftOut).toBe(1);
    core.close();
  });

  // protects=Include them writes the same file with them and is kept for that Note's next file, Undo takes both back, and a copy of the Note starts without; fails_when=the choice is lost, reaches another Note, or stays after Undo
  test("go in once included, for that Note's next files too, until Undo", async () => {
    const { core, mindId } = await remarkedNote();
    const first = await saved(core.saveMindExport(mindId, { format: "docx" }));
    const { path } = first.file;

    const asked = await core.rewriteMindExport(
      mindId,
      { format: "docx", includeMyComments: true },
      path,
    );
    if (asked.status !== "saved") throw new Error("Not written again.");
    expect(asked).toMatchObject({ myComments: 1, myCommentsLeftOut: 0 });
    expect(commentsIn(await readFile(path))).toContain("Is this right??");
    expect(commentsIn((await core.exportMind(mindId, { format: "docx" })).data)).toContain(
      "Is this right??",
    );
    const copy = await core.duplicateMind(mindId);
    expect((await core.exportMind(copy.id, { format: "docx" })).myCommentsLeftOut).toBe(1);

    await core.restoreMindExport(path, asked.step);
    expect(commentsIn(await readFile(path))).not.toContain("Is this right??");
    expect((await core.exportMind(mindId, { format: "docx" })).myCommentsLeftOut).toBe(1);

    await core.setMyComments(mindId, true);
    expect(await core.previewMindExport(mindId, { format: "docx" })).toMatchObject({
      myCommentsIncluded: true,
      myCommentsLeftOut: 0,
    });
    core.close();
  });
});

const REMARK = "Which year, Joey?";
const FOOT_REMARK = "Check this page.";

/** The User's own thesis chapter, back from Dana with comments, one in a footnote, and Priya's changes. */
async function chapter(origin: "own" | "someone-else" = "own") {
  const folder = await createTempDataFolder();
  const core = startCore(folder);
  const body = commented(0, "Dana Kim", REMARK, run("Sales rose 12%"));
  const foot = commented(1, "Dana Kim", FOOT_REMARK, run("Annual report, p. 4."));
  const bytes = wordFile({
    body:
      paragraph(`${body.inline}${tracked("ins", 11, "Priya Nair", " in May")}${run(".")}`) +
      paragraph(`${run("Costs fell")}${tracked("del", 12, "Priya Nair", " a lot")}${run(".")}`) +
      paragraph(`${run("Staff grew")}${noteMark("footnote", 1)}${run(".")}`),
    footnotes: note("footnote", 1, [foot.inline]),
    comments: body.comment + foot.comment,
  });
  const imported = await importWordBytes(core, folder, bytes, { origin });
  return { core, bytes, ...imported };
}

/** The User edits the last paragraph, adds AI text and a remark, and answers Dana. */
async function worked(client: MindClient) {
  editMind(client, (blocks) => [
    ...blocks,
    {
      type: "paragraph",
      content: [
        { type: "text", text: "We expect more.", marks: [on("mine")] },
        { type: "text", text: " Growth should last.", marks: [{ type: GENERATED_MARK }] },
      ],
    },
  ]);
  const map = client.doc.getMap(MIND_COMMENTS_FIELD);
  const dana = mindCommentsOf(client.doc).find((each) => each.text === REMARK);
  if (!dana) throw new Error("Dana's comment wasn't imported.");
  map.set("mine", comment("mine", "Too bold?"));
  map.set(dana.id, { ...dana, replies: [{ ...comment("reply", "2025."), replies: undefined }] });
  await client.settled();
}

const ALL_CHOICES = {
  format: "docx",
  trackChanges: true,
  markAiText: true,
  commentFailedChecks: true,
  includeMyComments: true,
} as const;

describe("a Word file of the User's own, back with comments and changes", () => {
  // protects=#328: an answer to a supervisor's comment goes back to them while the User's own remark stays out; fails_when=the reply is dropped with the remark, or the remark goes with the reply
  test("holds the reply to someone's comment and not the User's own remark", async () => {
    const { core, mindId, client } = await chapter();
    await worked(client);
    const result = await core.exportMind(mindId, { format: "docx" });
    expect(result).toMatchObject({ myComments: 2, myCommentsLeftOut: 1, fromSomeoneElse: false });
    const comments = commentsIn(result.data);
    expect(comments).toContain(REMARK);
    expect(comments).toContain("2025.");
    expect(comments).not.toContain("Too bold?");
    core.close();
  });

  // protects=a clean copy holds no comment of anyone, in the text or a footnote, no AI mark and no tracked edit of the User's, and leaves someone's undecided changes tracked and named, whatever the other choices say; fails_when=any comment, mark or dangling reference stays, or a change of Priya's is accepted
  test("a clean copy holds nobody's comments and only someone else's undecided changes", async () => {
    const { core, mindId, client } = await chapter();
    await worked(client);

    const plain = partsOf((await core.exportMind(mindId, ALL_CHOICES)).data);
    expect(plain("word/comments.xml").match(/<w:comment /g)?.length).toBeGreaterThan(4);

    const result = await core.exportMind(mindId, { ...ALL_CHOICES, cleanCopy: true });
    const part = partsOf(result.data);
    for (const name of ["word/document.xml", "word/footnotes.xml"]) {
      expect(part(name)).not.toMatch(/w:comment(?:RangeStart|RangeEnd|Reference)/);
    }
    expect(part("word/comments.xml")).not.toMatch(/<w:comment[ >]/);
    expect(part("word/commentsExtended.xml")).not.toMatch(/<w15:commentEx /);
    expect(part("word/footnotes.xml")).toContain("Annual report, p. 4.");
    const document = part("word/document.xml");
    expect(document).toContain("We expect more.");
    expect(document).toContain("Growth should last.");
    const authors = [...document.matchAll(/<w:(?:ins|del) [^>]*w:author="([^"]*)"/g)];
    expect(authors.map((each) => each[1])).toEqual(["Priya Nair", "Priya Nair"]);
    expect(result).toMatchObject({
      trackedChanges: 2,
      cleanCopy: { changesBy: ["Priya Nair"], suggestedLeftOut: 0 },
      myComments: 0,
      myCommentsLeftOut: 0,
      fileComments: 0,
      markAiText: false,
    });
    expect(result.word?.editsTracked).toBeUndefined();
    expect(result.word?.notKept).toEqual([]);
    core.close();
  });

  // protects=a clean copy is written without the AI's waiting changes and says how many, one out of date not among them; fails_when=the User sends the old text thinking the changes are in it, or an unusable one is counted
  test("a clean copy counts the suggested changes it leaves out", async () => {
    const { core, mindId, client } = await chapter();
    const change = (kind: "Insert" | "Delete", id: string, target?: string) => ({
      type: `proposal${kind}`,
      attrs: { id, request: `request-${id}`, ...(target && { target }) },
    });
    editMind(client, (blocks) => [
      ...blocks,
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Prices held" },
          { type: "text", text: " for now", marks: [change("Delete", "shorter")] },
          { type: "text", text: " in every region", marks: [change("Insert", "longer")] },
          { type: "text", text: "." },
        ],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Rents rose.", marks: [change("Delete", "stale", "other-words")] },
        ],
      },
    ]);
    await client.settled();

    const result = await core.exportMind(mindId, { format: "docx", cleanCopy: true });
    expect(result.cleanCopy).toEqual({ changesBy: ["Priya Nair"], suggestedLeftOut: 2 });
    const document = partsOf(result.data)("word/document.xml");
    expect(document).toContain("Prices held");
    expect(document).toContain(" for now");
    expect(document).not.toContain("in every region");
    expect(document).toContain("Rents rose.");
    expect((await core.exportMind(mindId, { format: "docx" })).trackedChanges).toBe(4);
    core.close();
  });

  // protects=the User's own record of who checked a Citation stays out of a clean copy and in the normal file; fails_when=a client reads "Checked by Ada" in it, or the normal file loses it
  test("a clean copy says nothing of who checked a Citation", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Chapter 2" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Sales rose 12%." },
          citationNode({ id: "report", name: "Annual report", contentHash: "a" }, "Sales", 1, {
            id: "sales",
          }),
        ],
      },
    ]);
    addSignOff(client.doc, {
      id: "mark",
      target: { kind: "citation", id: "sales" },
      at: "2026-12-01T09:00:00.000Z",
      contentHash: "before-it-changed",
      deletedAt: null,
      name: "Ada",
    });
    await client.settled();
    const footnotes = async (cleanCopy: boolean) =>
      partsOf((await core.exportMind(mind.id, { format: "docx", cleanCopy })).data)(
        "word/footnotes.xml",
      );
    expect(await footnotes(false)).toContain("Checked by Ada before it changed");
    expect(await footnotes(true)).toContain("Annual report");
    expect(await footnotes(true)).not.toContain("Checked by");
    core.close();
  });

  test("a clean copy of someone else's file is refused", async () => {
    const { core, mindId } = await chapter("someone-else");
    await expect(core.exportMind(mindId, { format: "docx", cleanCopy: true })).rejects.toThrow(
      /came from someone else/,
    );
    core.close();
  });

  // protects=a clean copy leaves the choices kept for other exports as they were; fails_when=its unmarked AI text or its Citations' place is saved as the User's choice
  test("a clean copy changes none of the choices kept for other exports", async () => {
    const { core, mindId } = await remarkedNote();
    const before = (await core.getSettings()).user.exportOptions;
    const { cleanCopy } = await saved(
      core.saveMindExport(mindId, { format: "docx", markAiText: true, cleanCopy: true }),
    );
    expect(cleanCopy).toEqual({ changesBy: [], suggestedLeftOut: 0 });
    expect((await core.getSettings()).user.exportOptions).toEqual(before);
    core.close();
  });
});
