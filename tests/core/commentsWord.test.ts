/**
 * Comments on a Mind's text and Word (#328): a file's comments, replies and
 * resolved state import onto their words; the export writes them back as
 * Word's own, with replies as threads and resolved ones done; and a comment
 * made here goes into a file imported from Word, or into a new one, with its
 * range on its words.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { convertToPdf, findLibreOffice } from "../../eval/word/libreoffice";
import type { Core } from "../../src/core";
import { MIND_COMMENTS_FIELD } from "../../src/core/api";
import { readWordComments } from "../../src/core/documents/formats/docxComments";
import { ExtractionError } from "../../src/core/documents/formats/errors";
import { MAX_PART_BYTES, openPackage } from "../../src/core/documents/formats/zip";
import { mindCommentsOf } from "../../src/shared/mindComments";
import { wordFileOf, wordImportProgressOf } from "../../src/shared/wordFiles";
import { createTempDataFolder, startCore } from "../helpers/core";
import { checkWellFormed, unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, readMind, writeMind } from "../helpers/minds";
import { commented, paragraph, run, type WordFileInput, wordFile } from "../helpers/word";

const W15 = "http://schemas.microsoft.com/office/word/2012/wordml";
const W16CID = "http://schemas.microsoft.com/office/word/2016/wordml/cid";
const W16CEX = "http://schemas.microsoft.com/office/word/2018/wordml/cex";
const EXTENDED_REL = "http://schemas.microsoft.com/office/2011/relationships/commentsExtended";
const IDS_REL = "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds";
const EXTENSIBLE_REL =
  "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible";
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const ROOT_PARA = "1A2B3C4D";
const REPLY_PARA = "1A2B3C4E";
const OPEN_PARA = "1A2B3C4F";

/** A Word file whose first paragraph carries a resolved comment with a reply, its second an open one. */
function commentedFile(): Buffer {
  // Word's own layout for a reply: the parent's range starts first, then the reply's, and the
  // reply's ends last, so the reply's words are the parent's (#328).
  const words = run("Revenue grew 12%.");
  const replyRange =
    '<w:commentRangeStart w:id="0"/><w:commentRangeStart w:id="1"/>' +
    words +
    '<w:commentRangeEnd w:id="0"/>' +
    '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r>' +
    '<w:commentRangeEnd w:id="1"/>' +
    '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="1"/></w:r>';
  const open = commented(2, "Luis Ortega", "Looks right.", run("Costs fell 3%."));
  const comments = [
    `<w:comment w:id="0" w:author="Dana Kim" w:date="2026-10-02T09:00:00"><w:p w14:paraId="${ROOT_PARA}"><w:r><w:annotationRef/></w:r>${run("Check this number.")}</w:p></w:comment>`,
    `<w:comment w:id="1" w:author="Dana Kim" w:date="2026-10-02T10:00:00Z"><w:p w14:paraId="${REPLY_PARA}"><w:r><w:annotationRef/></w:r>${run("Fixed it.")}</w:p></w:comment>`,
    `<w:comment w:id="2" w:author="Luis Ortega" w:date="2026-10-02T11:00:00Z"><w:p w14:paraId="${OPEN_PARA}"><w:r><w:annotationRef/></w:r>${run("Looks right.")}</w:p></w:comment>`,
  ].join("");
  const extended =
    `${DECLARATION}<w15:commentsEx xmlns:w15="${W15}">` +
    `<w15:commentEx w15:paraId="${ROOT_PARA}" w15:done="1"/>` +
    `<w15:commentEx w15:paraId="${REPLY_PARA}" w15:paraIdParent="${ROOT_PARA}"/>` +
    `<w15:commentEx w15:paraId="${OPEN_PARA}"/>` +
    "</w15:commentsEx>";
  const input: WordFileInput = {
    body: `${paragraph(`${replyRange}${run(" The rest.")}`)}${paragraph(open.inline)}`,
    comments,
    rels: `<Relationship Id="rIdCommentsExtended" Type="${EXTENDED_REL}" Target="commentsExtended.xml"/>`,
    parts: [{ name: "word/commentsExtended.xml", data: extended }],
  };
  return wordFile(input);
}

/** Two comments whose words cross, one on red text, then three on the same words (#2585). */
function overlappingFile(): Buffer {
  const reference = (id: number) =>
    `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${id}"/></w:r>`;
  const red = (text: string) =>
    `<w:r><w:rPr><w:color w:val="C00000"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const crossing =
    `<w:commentRangeStart w:id="0"/>${run("Revenue grew ")}` +
    `<w:commentRangeStart w:id="1"/>${red("12% in May")}` +
    `<w:commentRangeEnd w:id="0"/>${reference(0)}` +
    `${run(" and June.")}<w:commentRangeEnd w:id="1"/>${reference(1)}${run(" The rest.")}`;
  const stacked =
    '<w:commentRangeStart w:id="2"/><w:commentRangeStart w:id="3"/><w:commentRangeStart w:id="4"/>' +
    run("Costs fell 3%.") +
    [2, 3, 4].map((id) => `<w:commentRangeEnd w:id="${id}"/>${reference(id)}`).join("");
  const comment = (id: number, author: string, text: string) =>
    `<w:comment w:id="${id}" w:author="${author}" w:date="2026-10-02T0${id}:00:00Z"><w:p><w:r><w:annotationRef/></w:r>${run(text)}</w:p></w:comment>`;
  return wordFile({
    body: `${paragraph(crossing)}${paragraph(stacked)}`,
    comments: [
      comment(0, "Dana Kim", "Which year?"),
      comment(1, "Luis Ortega", "Say June's figure."),
      comment(2, "Dana Kim", "Check this number."),
      comment(3, "Luis Ortega", "Agreed."),
      comment(4, "Priya Raman", "Source?"),
    ].join(""),
  });
}

async function importFile(
  core: Core,
  bytes: Buffer,
  origin: "someone-else" | "own" = "someone-else",
) {
  const folder = await createTempDataFolder();
  const path = join(folder, "Comments.docx");
  await writeFileSync(path, bytes);
  const result = await core.importWordFile({ path, origin });
  if (!result.ok) throw new Error(`Refused: ${result.refusal}`);
  const client = await connectToMind(core, result.mind.id);
  await new Promise<void>((resolve) => {
    const check = () => {
      if (wordFileOf(client.doc) && wordImportProgressOf(client.doc) === null) {
        client.doc.off("update", check);
        resolve();
      }
    };
    client.doc.on("update", check);
    check();
  });
  return { mindId: result.mind.id, client };
}

/** The text a comment's mark is on, in the Mind's Blocks. */
function wordsOf(client: MindClient, id: string): string {
  const words: string[] = [];
  const visit = (node: JSONContent) => {
    if (
      node.type === "text" &&
      (node.marks ?? []).some((mark) => mark.type === "comment" && mark.attrs?.id === id)
    ) {
      words.push(node.text ?? "");
    }
    for (const each of node.content ?? []) visit(each);
  };
  visit({ type: "doc", content: readMind(client).toJSON().content as JSONContent[] });
  return words.join("");
}

describe("comments in Word, in and out (#328)", () => {
  test("a file's comments, replies and resolved state import onto the same text, with their authors and dates", async () => {
    const core = startCore(await createTempDataFolder());
    const { client } = await importFile(core, commentedFile());
    const comments = mindCommentsOf(client.doc);
    expect(
      comments.map((comment) => ({
        author: comment.author,
        createdAt: comment.createdAt,
        text: comment.text,
        resolved: comment.resolvedAt !== null,
        replies: comment.replies.map((reply) => [reply.author, reply.text]),
      })),
    ).toEqual([
      {
        author: "Dana Kim",
        // No zone in the file: read as UTC, not as this computer's time.
        createdAt: "2026-10-02T09:00:00.000Z",
        text: "Check this number.",
        resolved: true,
        replies: [["Dana Kim", "Fixed it."]],
      },
      {
        author: "Luis Ortega",
        createdAt: "2026-10-02T11:00:00.000Z",
        text: "Looks right.",
        resolved: false,
        replies: [],
      },
    ]);
    expect(wordsOf(client, comments[0]?.id as string)).toBe("Revenue grew 12%.");
    expect(wordsOf(client, comments[1]?.id as string)).toBe("Costs fell 3%.");
    // A reply's range names the thread, not a second mark on the same words.
    expect(wordsOf(client, comments[0]?.replies[0]?.id as string)).toBe("");
    expect(comments[0]?.replies).toHaveLength(1);
    core.close();
  });

  // protects=a Word comment on one point, at a paragraph's end or with no range comes in on the words of the paragraph it stands in (#328); fails_when=it comes in on no words, which the list shows as Text removed and the export leaves out
  test("a comment on one point, at a paragraph's end, or with no range comes in on its paragraph's words", async () => {
    const core = startCore(await createTempDataFolder());
    const reference = (id: number) =>
      `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${id}"/></w:r>`;
    const point = (id: number) =>
      `<w:commentRangeStart w:id="${id}"/><w:commentRangeEnd w:id="${id}"/>${reference(id)}`;
    const note = (id: number, text: string) =>
      `<w:comment w:id="${id}" w:author="Dana Kim" w:date="2026-10-02T09:00:00Z"><w:p><w:r><w:annotationRef/></w:r>${run(text)}</w:p></w:comment>`;
    const { mindId, client } = await importFile(
      core,
      wordFile({
        body:
          paragraph(`${run("Rent is due ")}${point(0)}${run("on the first.")}`) +
          paragraph(`${run("The deposit is two months.")}${reference(1)}`) +
          paragraph(`${run("Pets are allowed.")}${point(2)}`) +
          paragraph(commented(3, "Dana Kim", "Which pets?", run("Cats only.")).inline),
        comments: [
          note(0, "Which first?"),
          note(1, "Too much."),
          note(2, "Since when?"),
          note(3, "Which pets?"),
        ].join(""),
      }),
    );
    expect(
      mindCommentsOf(client.doc).map((comment) => [comment.text, wordsOf(client, comment.id)]),
    ).toEqual([
      ["Which first?", "Rent is due on the first."],
      ["Too much.", "The deposit is two months."],
      ["Since when?", "Pets are allowed."],
      ["Which pets?", "Cats only."],
    ]);
    const result = await core.exportMind(mindId, { format: "docx" });
    expect(result.word?.notKept).toEqual([]);
    core.close();
  });

  // protects=the note an export puts on AI text ("Written by IncarnaMind", in English or Chinese) doesn't come back on import as a comment, while a person's comments and replies do (#328); fails_when=the app's note comes back as a comment over the AI text
  test.each(["en", "zh-CN"] as const)(
    "IncarnaMind's note on AI text doesn't come back as a comment (%s)",
    async (language) => {
      const core = startCore(await createTempDataFolder());
      await core.updateSettings({ user: { language } });
      const { mindId, client } = await importFile(core, commentedFile());
      editMind(client, (blocks) => [
        ...blocks,
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Rent rises with inflation.", marks: [{ type: "generated" }] },
          ],
        },
      ]);
      await client.settled();
      const result = await core.exportMind(mindId, { format: "docx", markAiText: true });
      const comments = unzip(result.data).get("word/comments.xml")?.toString("utf8") ?? "";
      expect(comments).toContain('w:author="IncarnaMind"');

      const again = await importFile(core, Buffer.from(result.data));
      expect(
        mindCommentsOf(again.client.doc).map((comment) => [
          comment.author,
          comment.text,
          comment.replies.map((reply) => reply.text),
          wordsOf(again.client, comment.id),
        ]),
      ).toEqual([
        ["Dana Kim", "Check this number.", ["Fixed it."], "Revenue grew 12%."],
        ["Luis Ortega", "Looks right.", [], "Costs fell 3%."],
      ]);
      core.close();
    },
  );

  test("comments whose words overlap each keep their own words: in the editor, after an edit, and back in Word (#2585)", async () => {
    const core = startCore(await createTempDataFolder());
    const { mindId, client } = await importFile(core, overlappingFile());
    const threads = (each: MindClient) =>
      mindCommentsOf(each.doc).map((comment) => [comment.author, comment.text, comment.replies]);
    const expected = [
      ["Dana Kim", "Which year?", []],
      ["Luis Ortega", "Say June's figure.", []],
      ["Dana Kim", "Check this number.", []],
      ["Luis Ortega", "Agreed.", []],
      ["Priya Raman", "Source?", []],
    ];
    // `readMind` reads the Note as the editor does, and checks it as the editor's schema does.
    const words = (each: MindClient) =>
      mindCommentsOf(each.doc).map((comment) => wordsOf(each, comment.id));
    const everyComment = [
      "Revenue grew 12% in May",
      "12% in May and June.",
      "Costs fell 3%.",
      "Costs fell 3%.",
      "Costs fell 3%.",
    ];
    expect(threads(client)).toEqual(expected);
    expect(words(client)).toEqual(everyComment);

    // An edit writes the paragraph back from the editor, as typing does.
    writeMind(
      client,
      ((readMind(client).toJSON().content ?? []) as JSONContent[]).map((block, at) =>
        at === 0
          ? { ...block, content: [...(block.content ?? []), { type: "text", text: " Later." }] }
          : block,
      ),
    );
    await client.settled();
    expect(words(client)).toEqual(everyComment);

    const result = await core.exportMind(mindId, { format: "docx" });
    expect(result.word?.notKept).toEqual([]);
    const files = unzip(result.data);
    checkWellFormed(files.get("word/document.xml")?.toString("utf8") ?? "");
    checkWellFormed(files.get("word/comments.xml")?.toString("utf8") ?? "");
    const again = await importFile(core, Buffer.from(result.data));
    expect(threads(again.client)).toEqual(expected);
    expect(words(again.client)).toEqual(everyComment);
    core.close();
  });

  test("exporting it back keeps the comments, the replies and the resolved state, and the package opens in LibreOffice", async () => {
    const core = startCore(await createTempDataFolder());
    const { mindId } = await importFile(core, commentedFile());
    const result = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    expect(result.word?.notKept).toEqual([]);
    const files = unzip(result.data);
    const comments = files.get("word/comments.xml")?.toString("utf8") ?? "";
    const extended = files.get("word/commentsExtended.xml")?.toString("utf8") ?? "";
    const rels = files.get("word/_rels/document.xml.rels")?.toString("utf8") ?? "";
    checkWellFormed(comments);
    checkWellFormed(extended);
    expect(comments).toContain('w:author="Dana Kim"');
    expect(comments).toContain("Check this number.");
    expect(comments).toContain("Fixed it.");
    expect(comments).toContain('w:author="Luis Ortega"');
    expect(extended).toContain(`w15:paraId="${ROOT_PARA}" w15:done="1"`);
    expect(extended).toContain(`w15:paraId="${REPLY_PARA}" w15:paraIdParent="${ROOT_PARA}"`);
    expect(extended).toContain(`w15:paraId="${OPEN_PARA}"`);
    expect(rels).toContain(EXTENDED_REL);

    // The file it wrote reads back as the Mind does: comments, reply and resolved state.
    const again = await importFile(core, Buffer.from(result.data));
    const commentsAgain = mindCommentsOf(again.client.doc);
    expect(
      commentsAgain.map((comment) => [
        comment.text,
        comment.resolvedAt !== null,
        comment.replies.map((reply) => reply.text),
      ]),
    ).toEqual([
      ["Check this number.", true, ["Fixed it."]],
      ["Looks right.", false, []],
    ]);

    // Word's repair prompt: LibreOffice opens it headless where it is installed (CI); skipped elsewhere.
    const soffice = findLibreOffice();
    if (soffice) {
      const folder = mkdtempSync(join(tmpdir(), "incarnamind-comments-"));
      try {
        const path = join(folder, "Comments.docx");
        writeFileSync(path, result.data);
        const opened = await convertToPdf(soffice, path);
        expect(opened.opened, opened.problem).toBe(true);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }
    core.close();
  }, 120_000);

  test("a comment made on an imported file goes back into it, with its range on its words", async () => {
    const core = startCore(await createTempDataFolder());
    const { mindId, client } = await importFile(core, commentedFile());
    const id = "a-comment-made-here";
    // The words after the file's own comment, which carry no comment mark yet.
    writeMind(client, [
      ...((readMind(client).toJSON().content ?? []) as JSONContent[]).map((block, at) =>
        at === 0
          ? {
              ...block,
              content: (block.content ?? []).map((node) =>
                node.type === "text" && !(node.marks ?? []).some((mark) => mark.type === "comment")
                  ? { ...node, marks: [...(node.marks ?? []), { type: "comment", attrs: { id } }] }
                  : node,
              ),
            }
          : block,
      ),
    ]);
    client.doc.getMap(MIND_COMMENTS_FIELD).set(id, {
      id,
      author: null,
      createdAt: "2026-10-03T09:00:00Z",
      text: "Make this clearer.",
      resolvedAt: null,
      replies: [],
    });
    await client.settled();
    // The file is someone else's: the User asks for their comment to go into it.
    const result = await core.exportMind(mindId, {
      format: "docx",
      trackChanges: true,
      includeMyComments: true,
    });
    expect(result.word?.notKept).toEqual([]);
    const files = unzip(result.data);
    const comments = files.get("word/comments.xml")?.toString("utf8") ?? "";
    const document = files.get("word/document.xml")?.toString("utf8") ?? "";
    const extended = files.get("word/commentsExtended.xml")?.toString("utf8") ?? "";
    checkWellFormed(comments);
    checkWellFormed(extended);
    expect(comments).toContain("Make this clearer.");
    expect(comments).toContain('w:author="Priya Raman"');
    // Its range is around the commented words, and its mark follows them.
    const start = document.indexOf("The rest.");
    expect(start).toBeGreaterThan(0);
    expect(document.slice(0, start)).toMatch(/<w:commentRangeStart w:id="\d+"\/>/);
    expect(document).toMatch(/<w:commentRangeEnd w:id="\d+"\/>/);
    expect(comments).toContain("Make this clearer.");
    expect([...extended.matchAll(/<w15:commentEx /g)]).toHaveLength(4);
    core.close();
  });

  test("someone else's file leaves the User's comments out unless asked, and keeps the file's own", async () => {
    const core = startCore(await createTempDataFolder());
    const { mindId, client } = await importFile(core, commentedFile());
    const id = "my-comment";
    const blocks = (readMind(client).toJSON().content ?? []) as JSONContent[];
    writeMind(
      client,
      blocks.map((block, at) =>
        at === 0
          ? {
              ...block,
              content: (block.content ?? []).map((node) =>
                node.type === "text" && node.text === " The rest."
                  ? { ...node, marks: [...(node.marks ?? []), { type: "comment", attrs: { id } }] }
                  : node,
              ),
            }
          : block,
      ),
    );
    const map = client.doc.getMap(MIND_COMMENTS_FIELD);
    map.set(id, {
      id,
      author: null,
      createdAt: "2026-10-03T09:00:00Z",
      text: "My own note to self.",
      resolvedAt: null,
      replies: [],
    });
    const root = mindCommentsOf(client.doc)[0];
    const held = root ? (map.get(root.id) as Record<string, unknown>) : undefined;
    map.set(root?.id as string, {
      ...held,
      replies: [
        ...((held?.replies as unknown[]) ?? []),
        {
          id: "my-reply",
          author: null,
          createdAt: "2026-10-03T10:00:00Z",
          text: "My reply to Dana.",
        },
        {
          id: "assistant-reply",
          author: "IncarnaMind",
          createdAt: "2026-10-03T10:01:00Z",
          text: "Answered in the text.",
        },
      ],
    });
    await client.settled();

    const left = await core.exportMind(mindId, { format: "docx" });
    expect(left.myComments).toBe(2);
    expect(left.myCommentsLeftOut).toBe(2);
    expect(left.myCommentsOptional).toBe(2);
    expect(left.fromSomeoneElse).toBe(true);
    expect(left.fileComments).toBe(3);
    const without = unzip(left.data).get("word/comments.xml")?.toString("utf8") ?? "";
    expect(without).not.toContain("My own note to self.");
    expect(without).not.toContain("My reply to Dana.");
    expect(without).not.toContain("Answered in the text.");
    // The file's own comments and replies always go back.
    expect(without).toContain("Check this number.");
    expect(without).toContain("Fixed it.");

    const asked = await core.exportMind(mindId, { format: "docx", includeMyComments: true });
    expect(asked.myComments).toBe(2);
    expect(asked.myCommentsLeftOut).toBe(0);
    expect(asked.fileComments).toBe(3);
    const with_ = unzip(asked.data).get("word/comments.xml")?.toString("utf8") ?? "";
    expect(with_).toContain("My own note to self.");
    expect(with_).toContain("My reply to Dana.");
    expect(with_).toContain("Answered in the text.");
    core.close();
  });

  test("a reply made here on a file's comment goes back with its own range beside the comment's", async () => {
    const core = startCore(await createTempDataFolder());
    const { mindId, client } = await importFile(core, commentedFile());
    const root = mindCommentsOf(client.doc)[0];
    const reply = {
      id: "reply-made-here",
      author: null,
      createdAt: "2026-10-03T12:00:00Z",
      text: "Confirmed against the ledger.",
    };
    const map = client.doc.getMap(MIND_COMMENTS_FIELD);
    const held = root ? (map.get(root.id) as Record<string, unknown>) : undefined;
    expect(held).toBeDefined();
    map.set(root?.id as string, {
      ...held,
      replies: [...((held?.replies as unknown[]) ?? []), reply],
    });
    await client.settled();
    const result = await core.exportMind(mindId, {
      format: "docx",
      trackChanges: true,
      includeMyComments: true,
    });
    expect(result.word?.notKept).toEqual([]);
    const files = unzip(result.data);
    const comments = files.get("word/comments.xml")?.toString("utf8") ?? "";
    const document = files.get("word/document.xml")?.toString("utf8") ?? "";
    const extended = files.get("word/commentsExtended.xml")?.toString("utf8") ?? "";
    checkWellFormed(document);
    checkWellFormed(comments);
    checkWellFormed(extended);
    expect(comments).toContain("Confirmed against the ledger.");
    // The file's own comments and their reply keep their ids; the new reply gets its own range and mark.
    const replyId = [
      ...comments.matchAll(/<w:comment w:id="(\d+)"[^>]*>([\s\S]*?)<\/w:comment>/g),
    ].find((each) => (each[2] ?? "").includes("Confirmed against the ledger."))?.[1];
    if (replyId === undefined) throw new Error("The new reply has no comment in the file.");
    expect(replyId).not.toMatch(/^[012]$/);
    expect(document).toContain(`<w:commentRangeStart w:id="${replyId}"/>`);
    expect(document).toContain(`<w:commentRangeEnd w:id="${replyId}"/>`);
    expect(document).toContain(`<w:commentReference w:id="${replyId}"/>`);
    // Its range is on the parent's words, and its paragraph says which comment it answers.
    const start = document.indexOf("Revenue grew 12%.");
    expect(document.slice(0, start)).toContain(`<w:commentRangeStart w:id="${replyId}"/>`);
    expect(extended).toContain(`w15:paraIdParent="${ROOT_PARA}"`);
    core.close();
  });

  test("a comment made here whose words are deleted is reported, even when tracking keeps the deleted paragraph", async () => {
    const core = startCore(await createTempDataFolder());
    const { mindId, client } = await importFile(core, commentedFile());
    const id = "comment-on-later-words";
    const blocks = (readMind(client).toJSON().content ?? []) as JSONContent[];
    const marked = blocks.map((block, at) =>
      at === 0
        ? {
            ...block,
            content: (block.content ?? []).map((node) =>
              node.type === "text" && node.text === " The rest."
                ? { ...node, marks: [...(node.marks ?? []), { type: "comment", attrs: { id } }] }
                : node,
            ),
          }
        : block,
    );
    writeMind(client, marked);
    client.doc.getMap(MIND_COMMENTS_FIELD).set(id, {
      id,
      author: null,
      createdAt: "2026-10-03T09:00:00Z",
      text: "Cut this.",
      resolvedAt: null,
      replies: [],
    });
    await client.settled();
    // Then the words go altogether, as deleting them with tracking off would leave the Mind.
    writeMind(
      client,
      marked.map((block, at) =>
        at === 0
          ? {
              ...block,
              content: (block.content ?? []).filter((node) => node.text !== " The rest."),
            }
          : block,
      ),
    );
    await client.settled();
    const result = await core.exportMind(mindId, {
      format: "docx",
      trackChanges: true,
      includeMyComments: true,
    });
    expect(result.word?.notKept).toMatchObject([{ kind: "comment", text: "Cut this." }]);
    core.close();
  });

  test("an empty comment's text is never written, and leaves no reference in the file", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Empty comment" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Draft.", marks: [{ type: "comment", attrs: { id: "empty" } }] },
        ],
      },
    ]);
    client.doc.getMap(MIND_COMMENTS_FIELD).set("empty", {
      id: "empty",
      author: null,
      createdAt: "2026-10-03T09:00:00Z",
      text: "   ",
      resolvedAt: null,
      replies: [],
    });
    await client.settled();
    const result = await core.exportMind(mind.id, { format: "docx", includeMyComments: true });
    const files = unzip(result.data);
    const document = files.get("word/document.xml")?.toString("utf8") ?? "";
    const comments = files.get("word/comments.xml")?.toString("utf8") ?? "";
    checkWellFormed(document);
    if (comments) checkWellFormed(comments);
    expect(document).toContain("Draft.");
    expect(document).not.toMatch(/<w:commentRange(?:Start|End) /);
    expect(document).not.toContain("<w:commentReference");
    expect(comments).not.toContain("<w:comment ");
    expect(files.has("word/commentsExtended.xml")).toBe(false);
    expect(result.word?.notKept ?? []).toEqual([]);
    core.close();
  });

  test("a file's comment with no author is the file's, not the User's (#328)", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Their comment" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Mine.", marks: [{ type: "comment", attrs: { id: "u" } }] },
          { type: "text", text: " " },
          {
            type: "text",
            text: "The file's.",
            marks: [{ type: "comment", attrs: { id: "i" } }],
          },
        ],
      },
    ]);
    const map = client.doc.getMap(MIND_COMMENTS_FIELD);
    map.set("u", {
      id: "u",
      author: null,
      createdAt: "2026-10-03T09:00:00Z",
      text: "Mine.",
      resolvedAt: null,
      replies: [],
    });
    map.set("i", {
      id: "i",
      author: null,
      createdAt: "2026-10-02T09:00:00Z",
      text: "The file's.",
      resolvedAt: null,
      replies: [],
      word: { id: 5, paraId: "1A2B3C4D" },
    });
    await client.settled();
    const result = await core.exportMind(mind.id, { format: "docx", includeMyComments: false });
    expect(result.myComments).toBe(1);
    expect(result.myCommentsLeftOut).toBe(1);
    const comments = unzip(result.data).get("word/comments.xml")?.toString("utf8") ?? "";
    expect(comments).toContain("The file's.");
    expect(comments).not.toContain("Mine.");
    core.close();
  });

  test("a new Mind's comments export as Word comments, with a reply linked to its comment", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Comments" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "The figure is 12%.",
            marks: [{ type: "comment", attrs: { id: "c1" } }],
          },
        ],
      },
    ]);
    // A comment whose words were deleted has no range: the file doesn't get a dangling comment.
    client.doc.getMap(MIND_COMMENTS_FIELD).set("c2", {
      id: "c2",
      author: null,
      createdAt: "2026-10-03T11:00:00Z",
      text: "This comment has no words.",
      resolvedAt: null,
      replies: [],
    });
    client.doc.getMap(MIND_COMMENTS_FIELD).set("c1", {
      id: "c1",
      author: null,
      createdAt: "2026-10-03T09:00:00Z",
      text: "Is this the audited figure?",
      resolvedAt: null,
      replies: [
        {
          id: "r1",
          author: null,
          createdAt: "2026-10-03T10:00:00Z",
          text: "Yes, audited.",
        },
      ],
    });
    await client.settled();

    const result = await core.exportMind(mind.id, { format: "docx", includeMyComments: true });
    expect(result.myComments).toBe(2);
    expect(result.myCommentsLeftOut).toBe(0);
    expect(result.fromSomeoneElse).toBe(false);
    expect(result.fileComments).toBe(0);
    // The comment with no words left is said before saving, as an imported file's is.
    expect(result.word?.notKept).toMatchObject([
      { kind: "comment", author: null, text: "This comment has no words." },
    ]);
    const files = unzip(result.data);
    const document = files.get("word/document.xml")?.toString("utf8") ?? "";
    const comments = files.get("word/comments.xml")?.toString("utf8") ?? "";
    const extended = files.get("word/commentsExtended.xml")?.toString("utf8") ?? "";
    checkWellFormed(document);
    checkWellFormed(comments);
    checkWellFormed(extended);
    const range = document.match(/<w:commentRangeStart w:id="(\d+)"\/>/)?.[1];
    expect(range).toBeDefined();
    expect(document).toContain(`<w:commentRangeStart w:id="${range}"/>`);
    expect(document).toMatch(new RegExp(`<w:commentRangeEnd w:id="${range}"/>`));
    expect(document).toMatch(new RegExp(`<w:commentReference w:id="${range}"/>`));
    expect(comments).toContain("Is this the audited figure?");
    expect(comments).toContain("Yes, audited.");
    expect(comments).not.toContain("This comment has no words.");
    // A new comment's date is UTC, as Word writes it (#328).
    expect(comments).toMatch(/w:date="\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z"/);
    // The reply has a range and reference of its own around the comment's words (#328).
    const replyId = [
      ...comments.matchAll(/<w:comment w:id="(\d+)"[^>]*>([\s\S]*?)<\/w:comment>/g),
    ].find((each) => (each[2] ?? "").includes("Yes, audited."))?.[1];
    if (replyId === undefined) throw new Error("The reply has no comment in the file.");
    expect(document).toContain(`<w:commentRangeStart w:id="${replyId}"/>`);
    expect(document).toContain(`<w:commentRangeEnd w:id="${replyId}"/>`);
    expect(document).toContain(`<w:commentReference w:id="${replyId}"/>`);
    const types = files.get("[Content_Types].xml")?.toString("utf8") ?? "";
    expect(types).toContain("wordprocessingml.comments+xml");
    expect(types).toContain("wordprocessingml.commentsExtended+xml");
    // Two comments, the reply linked to its parent through their paragraph ids.
    const paraIds = [...extended.matchAll(/w15:paraId="([^"]+)"/g)].map((each) => each[1]);
    expect(paraIds).toHaveLength(2);
    expect(extended).toContain(`w15:paraIdParent="${paraIds[0]}"`);
    expect(comments).toMatch(/mc:Ignorable="[^"]*\bw14\b/);
    expect(extended).toMatch(/mc:Ignorable="[^"]*\bw15\b/);
    core.close();
  });

  test.each(["someone-else", "own"] as const)(
    "export preview and Word export count fileComments and keep the original comments in the .docx (%s, #3821)",
    async (origin) => {
      const core = startCore(await createTempDataFolder());
      const peopleRel = "http://schemas.microsoft.com/office/2011/relationships/people";
      const peopleXml =
        `${DECLARATION}<w15:people xmlns:w15="${W15}">` +
        `<w15:person w15:author="Maren Lind"><w15:presenceInfo w15:providerId="None" w15:userId="ML"/></w15:person>` +
        "</w15:people>";
      const comment = commented(
        0,
        "Maren Lind",
        "Check against the signed schedule.",
        run("Revenue was $4.2M."),
      );
      const source = wordFile({
        body: paragraph(comment.inline),
        comments: comment.comment,
        rels: `<Relationship Id="rIdPeople" Type="${peopleRel}" Target="people.xml"/>`,
        parts: [{ name: "word/people.xml", data: peopleXml }],
      });
      const { mindId } = await importFile(core, source, origin);

      const preview = await core.previewMindExport(mindId, { format: "source-pack" });
      expect(preview.fileComments).toBe(1);
      expect(preview.myComments).toBe(0);

      const exported = await core.exportMind(mindId, {
        format: "docx",
        includeMyComments: false,
      });
      expect(exported.fileComments).toBe(1);
      expect(exported.myComments).toBe(0);
      const files = unzip(exported.data);
      const commentsXml = files.get("word/comments.xml")?.toString("utf8") ?? "";
      const peopleOut = files.get("word/people.xml")?.toString("utf8") ?? "";
      expect(commentsXml).toContain('w:author="Maren Lind"');
      expect(commentsXml).toContain("Check against the signed schedule.");
      expect(peopleOut).toContain('w15:author="Maren Lind"');
      core.close();
    },
  );

  // protects=a Word-written .docx fixture with comments, replies (including chained and mixed-case paraIdParent), a resolved thread, multi-paragraph comment, and commentsIds/commentsExtensible round-trips through import and export with every thread, author, UTC date, resolved state, and OOXML invariant intact (#328); fails_when=replies flatten or drop, resolved state or UTC dates change, paraIds collide, or mc:Ignorable/commentsExtended invariants break
  test("Word fixture with comments, replies and a resolved comment round-trips cleanly through import and export (#328)", async () => {
    const fixturePath = join(
      process.cwd(),
      "tests/fixtures/comments/word-comments-round-trip.docx",
    );
    const fixtureBytes = readFileSync(fixturePath);
    const core = startCore(await createTempDataFolder());
    const { mindId, client } = await importFile(core, fixtureBytes);

    const summarize = (each: MindClient) =>
      mindCommentsOf(each.doc).map((c) => ({
        author: c.author,
        createdAt: c.createdAt,
        text: c.text,
        resolved: c.resolvedAt !== null,
        words: wordsOf(each, c.id),
        replies: c.replies.map((r) => ({
          author: r.author,
          createdAt: r.createdAt,
          text: r.text,
        })),
      }));

    const expectedInitial = [
      {
        author: "Maren Solberg",
        createdAt: "2026-09-14T08:15:00.000Z",
        text: "Verify this weekly count against the autumn log.",
        resolved: true,
        words: "140 vessels a week",
        replies: [
          {
            author: "Kenji Sato",
            createdAt: "2026-09-14T09:40:00.000Z",
            text: "Checked against the October log: 140 is right.",
          },
          {
            author: "Maren Solberg",
            createdAt: "2026-09-14T10:05:00.000Z",
            text: "Thanks, marking resolved.",
          },
        ],
      },
      {
        author: "Tessa Lind",
        // w:date had no timezone ("2026-09-15T14:20:00"), while commentsExtensible.xml carries dateUtc.
        createdAt: "2026-09-15T12:20:00.000Z",
        text: "Confirm the contractor window before publishing.",
        resolved: false,
        words: "early November",
        replies: [
          {
            author: "Kenji Sato",
            createdAt: "2026-09-15T16:05:00.000Z",
            text: "Contractor confirmed 4-12 November.",
          },
        ],
      },
      {
        author: "Tessa Lind",
        createdAt: "2026-09-16T07:30:00.000Z",
        text: "Add sensor calibration date.\nRequired by the annual audit.",
        resolved: false,
        words: "normal salinity readings",
        replies: [],
      },
    ];
    expect(summarize(client)).toEqual(expectedInitial);

    const assertValidCommentPackage = (bytes: Uint8Array) => {
      const files = unzip(bytes);
      const docXml = files.get("word/document.xml")?.toString("utf8") ?? "";
      const commentsXml = files.get("word/comments.xml")?.toString("utf8") ?? "";
      const extXml = files.get("word/commentsExtended.xml")?.toString("utf8") ?? "";
      const relsXml = files.get("word/_rels/document.xml.rels")?.toString("utf8") ?? "";
      const typesXml = files.get("[Content_Types].xml")?.toString("utf8") ?? "";
      checkWellFormed(docXml);
      checkWellFormed(commentsXml);
      checkWellFormed(extXml);
      checkWellFormed(relsXml);
      checkWellFormed(typesXml);

      // Word requires mc:Ignorable to list extension namespaces (w14 on comments, w15 on commentsExtended).
      expect(commentsXml).toMatch(/mc:Ignorable="[^"]*\bw14\b/);
      expect(extXml).toMatch(/mc:Ignorable="[^"]*\bw15\b/);
      expect(relsXml).toContain(EXTENDED_REL);
      expect(typesXml).toContain("wordprocessingml.comments+xml");
      expect(typesXml).toContain("wordprocessingml.commentsExtended+xml");

      // Every w:comment has a unique w:id, matching rangeStart/rangeEnd/reference in document.xml,
      // and a unique valid 8-hex-digit (< 0x80000000) w14:paraId on its last paragraph.
      const commentIds = [...commentsXml.matchAll(/<w:comment\b[^>]*\bw:id="(\d+)"/g)].map(
        (m) => m[1] as string,
      );
      expect(new Set(commentIds).size).toBe(commentIds.length);
      for (const cid of commentIds) {
        expect(docXml).toContain(`<w:commentRangeStart w:id="${cid}"/>`);
        expect(docXml).toContain(`<w:commentRangeEnd w:id="${cid}"/>`);
        expect(docXml).toContain(`<w:commentReference w:id="${cid}"/>`);
      }

      const lastParaIds = [
        ...commentsXml.matchAll(/<w:comment\b[^>]*>([\s\S]*?)<\/w:comment>/g),
      ].map((m) => {
        const body = m[1] ?? "";
        const ids = [...body.matchAll(/\bw14:paraId="([0-9A-Fa-f]{8})"/g)].map(
          (p) => p[1] as string,
        );
        return ids.at(-1) ?? "";
      });
      expect(lastParaIds.every((id) => /^[0-7][0-9A-Fa-f]{7}$/.test(id))).toBe(true);
      const paraIdUpper = new Set(lastParaIds.map((id) => id.toUpperCase()));
      expect(paraIdUpper.size).toBe(lastParaIds.length);

      // Every commentEx entry in commentsExtended.xml links valid existing paraIds (no orphans).
      const extEntries = [...extXml.matchAll(/<w15:commentEx\b([^>]*)\/>/g)].map((m) => {
        const attrs = m[1] ?? "";
        return {
          paraId: attrs.match(/\bw15:paraId="([^"]+)"/)?.[1] ?? "",
          parentParaId: attrs.match(/\bw15:paraIdParent="([^"]+)"/)?.[1] ?? null,
          done: attrs.match(/\bw15:done="([^"]+)"/)?.[1] ?? null,
        };
      });
      expect(new Set(extEntries.map((e) => e.paraId.toUpperCase())).size).toBe(extEntries.length);
      for (const entry of extEntries) {
        expect(paraIdUpper.has(entry.paraId.toUpperCase())).toBe(true);
        if (entry.parentParaId) {
          expect(paraIdUpper.has(entry.parentParaId.toUpperCase())).toBe(true);
        }
      }
      return { files, docXml, commentsXml, extXml, extEntries };
    };

    // 1. Export back untouched: comments, replies, resolved state, and Word 365 parts stay intact.
    const untouched = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    expect(untouched.word?.notKept).toEqual([]);
    expect(untouched.word?.unknownParts).toEqual([]);
    const check1 = assertValidCommentPackage(untouched.data);
    expect(check1.files.has("word/commentsIds.xml")).toBe(true);
    expect(check1.files.has("word/commentsExtensible.xml")).toBe(true);
    expect(check1.extEntries).toEqual([
      { paraId: "10000000", parentParaId: null, done: "1" },
      { paraId: "2A3B4C5D", parentParaId: "10000000", done: "0" },
      { paraId: "2A3B4C5E", parentParaId: "2a3b4c5d", done: "0" },
      { paraId: "3C4D5E6F", parentParaId: null, done: "0" },
      { paraId: "3C4D5E70", parentParaId: "3C4D5E6F", done: "0" },
      { paraId: "4D5E6F70", parentParaId: null, done: "0" },
    ]);
    expect(check1.extXml).toBe(
      unzip(fixtureBytes).get("word/commentsExtended.xml")?.toString("utf8"),
    );
    const reimported1 = await importFile(core, Buffer.from(untouched.data));
    expect(summarize(reimported1.client)).toEqual(expectedInitial);

    // 2. Toggle resolved states, add a reply to the 10000000 thread (must not collide!), and add a new comment.
    const map = client.doc.getMap(MIND_COMMENTS_FIELD);
    const currentThreads = mindCommentsOf(client.doc);
    const [thread0, thread1] = currentThreads;
    if (!thread0 || !thread1) throw new Error("Expected imported threads");
    map.set(thread0.id, {
      ...(map.get(thread0.id) as Record<string, unknown>),
      resolvedAt: null,
      replies: [
        ...thread0.replies,
        {
          id: "reply-on-10000000",
          author: null,
          createdAt: "2026-09-17T11:30:00+02:00",
          text: "Reopening to re-check December numbers.",
        },
      ],
    });
    map.set(thread1.id, {
      ...(map.get(thread1.id) as Record<string, unknown>),
      resolvedAt: "2026-09-17T12:00:00.000Z",
    });
    const newCommentId = "added-here-comment";
    const blocks = (readMind(client).toJSON().content ?? []) as JSONContent[];
    writeMind(
      client,
      blocks.map((block, idx) =>
        idx === 2
          ? {
              ...block,
              content: (block.content ?? []).map((node) =>
                node.type === "text" && node.text === " across the outer channel."
                  ? {
                      ...node,
                      marks: [
                        ...(node.marks ?? []),
                        { type: "comment", attrs: { id: newCommentId } },
                      ],
                    }
                  : node,
              ),
            }
          : block,
      ),
    );
    map.set(newCommentId, {
      id: newCommentId,
      author: null,
      createdAt: "2026-09-17T13:15:00Z",
      text: "Include outer buoy id.",
      resolvedAt: null,
      replies: [],
    });
    await client.settled();

    const edited = await core.exportMind(mindId, {
      format: "docx",
      trackChanges: true,
      includeMyComments: true,
    });
    expect(edited.word?.notKept).toEqual([]);
    expect(edited.word?.unknownParts).toEqual([]);
    const check2 = assertValidCommentPackage(edited.data);
    expect(check2.extEntries).toHaveLength(8);
    expect(check2.extEntries.find((e) => e.paraId === "10000000")?.done).toBe("0");
    expect(check2.extEntries.find((e) => e.paraId === "3C4D5E6F")?.done).toBe("1");
    // New reply's date with +02:00 offset must be written as exact UTC (09:30:00Z).
    expect(check2.commentsXml).toContain('w:date="2026-09-17T09:30:00Z"');
    const reimported2 = await importFile(core, Buffer.from(edited.data));
    const afterEdit = summarize(reimported2.client);
    expect(afterEdit[0]?.resolved).toBe(false);
    expect(afterEdit[0]?.replies.at(-1)).toEqual({
      author: "Priya Raman",
      createdAt: "2026-09-17T09:30:00.000Z",
      text: "Reopening to re-check December numbers.",
    });
    expect(afterEdit[1]?.resolved).toBe(true);
    expect(afterEdit[3]).toMatchObject({
      author: "Priya Raman",
      createdAt: "2026-09-17T13:15:00.000Z",
      text: "Include outer buoy id.",
      resolved: false,
      words: " across the outer channel.",
    });

    core.close();
  });

  test.each([
    { initial: "w15", expected: ["w15", "w14"] },
    { initial: "w14 w15", expected: ["w14", "w15"] },
  ])(
    "adding a comment extends a single-quoted spaced mc:Ignorable ($initial) without adding a second attribute",
    async ({ initial, expected }) => {
      const core = startCore(await createTempDataFolder());
      const existing = commented(0, "Dana Kim", "Existing note.", run("Revenue grew 12%."));
      const commentsXml =
        `${DECLARATION}<w:comments ` +
        'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
        `mc:Ignorable = '${initial}'>` +
        `${existing.comment}</w:comments>`;
      const source = wordFile({
        body: paragraph(`${existing.inline}${run(" The rest.")}`),
        rels: '<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>',
        parts: [{ name: "word/comments.xml", data: commentsXml }],
      });
      const { mindId, client } = await importFile(core, source);
      const id = "added-comment";
      const blocks = (readMind(client).toJSON().content ?? []) as JSONContent[];
      writeMind(
        client,
        blocks.map((block, at) =>
          at === 0
            ? {
                ...block,
                content: (block.content ?? []).map((node) =>
                  node.type === "text" && node.text === " The rest."
                    ? {
                        ...node,
                        marks: [...(node.marks ?? []), { type: "comment", attrs: { id } }],
                      }
                    : node,
                ),
              }
            : block,
        ),
      );
      client.doc.getMap(MIND_COMMENTS_FIELD).set(id, {
        id,
        author: null,
        createdAt: "2026-10-03T09:00:00Z",
        text: "Check the rest.",
        resolvedAt: null,
        replies: [],
      });
      await client.settled();

      const exported = await core.exportMind(mindId, {
        format: "docx",
        includeMyComments: true,
      });
      const outComments = unzip(exported.data).get("word/comments.xml")?.toString("utf8") ?? "";
      checkWellFormed(outComments);
      expect(outComments).toContain("Check the rest.");
      expect([...outComments.matchAll(/\bmc:Ignorable\s*=/g)]).toHaveLength(1);
      const match = outComments.match(/\smc:Ignorable\s*=\s*(?:"([^"]*)"|'([^']*)')/);
      const value = match?.[1] ?? match?.[2] ?? "";
      expect(value.trim().split(/\s+/)).toEqual(expected);
      core.close();
    },
  );

  test("a blank root comment with a text reply exports both linked in commentsExtended, while an all-blank thread is skipped", async () => {
    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "Blank root with reply" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Draft.",
            marks: [{ type: "comment", attrs: { id: "blank-with-reply" } }],
          },
          { type: "text", text: " " },
          {
            type: "text",
            text: "Other.",
            marks: [{ type: "comment", attrs: { id: "all-blank" } }],
          },
        ],
      },
    ]);
    const map = client.doc.getMap(MIND_COMMENTS_FIELD);
    map.set("blank-with-reply", {
      id: "blank-with-reply",
      author: null,
      createdAt: "2026-10-03T09:00:00Z",
      text: "   ",
      resolvedAt: null,
      replies: [
        {
          id: "reply-text",
          author: null,
          createdAt: "2026-10-03T10:00:00Z",
          text: "Follow-up note.",
        },
        {
          id: "reply-blank",
          author: null,
          createdAt: "2026-10-03T10:05:00Z",
          text: "  ",
        },
      ],
    });
    map.set("all-blank", {
      id: "all-blank",
      author: null,
      createdAt: "2026-10-03T11:00:00Z",
      text: "  ",
      resolvedAt: null,
      replies: [
        {
          id: "all-blank-reply",
          author: null,
          createdAt: "2026-10-03T11:05:00Z",
          text: "   ",
        },
      ],
    });
    await client.settled();

    const result = await core.exportMind(mind.id, { format: "docx", includeMyComments: true });
    const files = unzip(result.data);
    const document = files.get("word/document.xml")?.toString("utf8") ?? "";
    const comments = files.get("word/comments.xml")?.toString("utf8") ?? "";
    const extended = files.get("word/commentsExtended.xml")?.toString("utf8") ?? "";
    checkWellFormed(document);
    checkWellFormed(comments);
    checkWellFormed(extended);

    const parsed = [
      ...comments.matchAll(/<w:comment w:id="(\d+)"[^>]*>([\s\S]*?)<\/w:comment>/g),
    ].map((m) => ({
      id: m[1] as string,
      body: m[2] ?? "",
      paraId: (m[2] ?? "").match(/\bw14:paraId="([0-9A-Fa-f]{8})"/)?.[1] ?? "",
    }));
    expect(parsed).toHaveLength(2);
    const [rootComment, replyComment] = parsed;
    if (!rootComment || !replyComment) throw new Error("Expected root and reply comments");
    expect(rootComment.body).not.toContain("<w:t");
    expect(replyComment.body).toContain("Follow-up note.");
    expect(rootComment.paraId).toMatch(/^[0-7][0-9A-Fa-f]{7}$/);
    expect(replyComment.paraId).toMatch(/^[0-7][0-9A-Fa-f]{7}$/);

    for (const cid of [rootComment.id, replyComment.id]) {
      expect(document).toContain(`<w:commentRangeStart w:id="${cid}"/>`);
      expect(document).toContain(`<w:commentRangeEnd w:id="${cid}"/>`);
      expect(document).toContain(`<w:commentReference w:id="${cid}"/>`);
    }

    const extEntries = [...extended.matchAll(/<w15:commentEx\b([^>]*)\/>/g)].map((m) => {
      const attrs = m[1] ?? "";
      return {
        paraId: attrs.match(/\bw15:paraId="([^"]+)"/)?.[1] ?? "",
        parentParaId: attrs.match(/\bw15:paraIdParent="([^"]+)"/)?.[1] ?? null,
      };
    });
    expect(extEntries).toEqual([
      { paraId: rootComment.paraId, parentParaId: null },
      { paraId: replyComment.paraId, parentParaId: rootComment.paraId },
    ]);

    const reimported = await importFile(core, Buffer.from(result.data));
    const threads = mindCommentsOf(reimported.client.doc);
    expect(threads).toHaveLength(1);
    expect(threads[0]?.text).toBe("");
    expect(threads[0]?.replies.map((r) => r.text)).toEqual(["Follow-up note."]);
    core.close();
  });

  test("a damaged, malformed, or over-part-limit Word 365 timestamp sidecar is skipped while archive size limits stay in force (#4812)", async () => {
    const corruptZipEntryPayload = (zip: Buffer, entryName: string): Buffer => {
      const copy = Buffer.from(zip);
      const nameBytes = Buffer.from(entryName, "utf8");
      for (let at = 0; at + 30 + nameBytes.length <= copy.length; at++) {
        if (copy.readUInt32LE(at) !== 0x04034b50) continue;
        const nameLen = copy.readUInt16LE(at + 26);
        const extraLen = copy.readUInt16LE(at + 28);
        if (nameLen !== nameBytes.length) continue;
        if (!copy.subarray(at + 30, at + 30 + nameLen).equals(nameBytes)) continue;
        const compSize = copy.readUInt32LE(at + 18);
        const dataStart = at + 30 + nameLen + extraLen;
        for (let i = 0; i < compSize; i++) {
          copy[dataStart + i] = (copy[dataStart + i] ?? 0) ^ 0xff;
        }
        return copy;
      }
      throw new Error(`Entry ${entryName} not found in zip.`);
    };

    const makeDocx = (idsData: string | Buffer, extensibleData: string | Buffer) => {
      const words = run("Quarterly revenue.");
      const range =
        `<w:commentRangeStart w:id="0"/>${words}<w:commentRangeEnd w:id="0"/>` +
        '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r>';
      const comments =
        `<w:comment w:id="0" w:author="Dana Kim" w:date="2026-09-15T14:20:00">` +
        `<w:p w14:paraId="${ROOT_PARA}"><w:r><w:annotationRef/></w:r>${run("Check Q3.")}</w:p>` +
        "</w:comment>";
      return wordFile({
        body: paragraph(range),
        comments,
        rels:
          `<Relationship Id="rIdIds" Type="${IDS_REL}" Target="commentsIds.xml"/>` +
          `<Relationship Id="rIdExtensible" Type="${EXTENSIBLE_REL}" Target="commentsExtensible.xml"/>`,
        parts: [
          { name: "word/commentsIds.xml", data: idsData },
          { name: "word/commentsExtensible.xml", data: extensibleData },
        ],
      });
    };

    const validIds =
      `${DECLARATION}<w16cid:commentsIds xmlns:w16cid="${W16CID}">` +
      `<w16cid:commentId w16cid:paraId="${ROOT_PARA}" w16cid:durableId="11111111"/>` +
      "</w16cid:commentsIds>";
    const validExtensible =
      `${DECLARATION}<w16cex:commentsExtensible xmlns:w16cex="${W16CEX}">` +
      '<w16cex:commentExtensible w16cex:durableId="11111111" w16cex:dateUtc="2026-09-15T12:20:00Z"/>' +
      "</w16cex:commentsExtensible>";

    const cases: { name: string; bytes: Buffer }[] = [
      {
        name: "malformed XML in commentsExtensible.xml",
        bytes: makeDocx(validIds, `${DECLARATION}<w16cex:commentsExtensible broken`),
      },
      {
        name: "corrupt deflate stream in commentsIds.xml",
        bytes: corruptZipEntryPayload(makeDocx(validIds, validExtensible), "word/commentsIds.xml"),
      },
      {
        name: "oversized commentsExtensible.xml over MAX_PART_BYTES",
        bytes: makeDocx(validIds, Buffer.alloc(MAX_PART_BYTES + 1024, 0x20)),
      },
    ];

    const core = startCore(await createTempDataFolder());
    for (const item of cases) {
      const folder = await createTempDataFolder();
      const filePath = join(folder, "damaged-sidecar.docx");
      writeFileSync(filePath, item.bytes);

      const preview = await core.checkWordFile(filePath);
      expect(preview.refusal, item.name).toBeNull();
      expect(preview.comments, item.name).toBe(1);

      const { mindId, client } = await importFile(core, item.bytes);
      const threads = mindCommentsOf(client.doc);
      expect(threads, item.name).toHaveLength(1);
      expect(threads[0]?.text, item.name).toBe("Check Q3.");
      // Keeps the main part's w:date when the optional UTC sidecar cannot be read.
      expect(threads[0]?.createdAt, item.name).toBe("2026-09-15T14:20:00.000Z");

      const exported = await core.exportMind(mindId, { format: "docx", trackChanges: true });
      const outComments = (await openPackage(exported.data).readText("word/comments.xml")) ?? "";
      checkWellFormed(outComments);
      expect(outComments, item.name).toContain("Check Q3.");
    }

    // Archive-wide inflated-size limit errors (not PartTooLargeError) must still be re-thrown.
    await expect(
      readWordComments(
        async (suffix) => {
          if (suffix === "/commentsIds") {
            throw new ExtractionError("too-large", "Archive inflated past 1024 MB.");
          }
          return undefined;
        },
        () => "",
      ),
    ).rejects.toThrow(ExtractionError);

    core.close();
  });

  test("a long reply chain imports in linear time with all replies attached to the root (#4812)", async () => {
    const replyCount = 2_500;
    const hexId = (n: number) => (0x10000000 + n).toString(16).toUpperCase().padStart(8, "0");
    const commentXmls: string[] = [];
    const extXmls: string[] = [];
    // Place replies in reverse order (deepest child first) so an unmemoized walk does O(N^2) work.
    for (let i = replyCount; i >= 0; i--) {
      const paraId = hexId(i);
      commentXmls.push(
        `<w:comment w:id="${i}" w:author="Dana Kim" w:date="2026-10-02T09:00:00Z">` +
          `<w:p w14:paraId="${paraId}"><w:r><w:annotationRef/></w:r>${run(`Msg ${i}`)}</w:p>` +
          "</w:comment>",
      );
      if (i === 0) {
        extXmls.push(`<w15:commentEx w15:paraId="${paraId}" w15:done="0"/>`);
      } else {
        extXmls.push(
          `<w15:commentEx w15:paraId="${paraId}" w15:paraIdParent="${hexId(i - 1)}" w15:done="0"/>`,
        );
      }
    }
    // Also add a 2-node parent cycle to confirm cyclic links stay top-level without looping.
    const cycleA = hexId(replyCount + 1);
    const cycleB = hexId(replyCount + 2);
    commentXmls.push(
      `<w:comment w:id="${replyCount + 1}" w:author="Dana Kim" w:date="2026-10-02T09:00:00Z"><w:p w14:paraId="${cycleA}"><w:r><w:annotationRef/></w:r>${run("Cycle A")}</w:p></w:comment>`,
      `<w:comment w:id="${replyCount + 2}" w:author="Dana Kim" w:date="2026-10-02T09:00:00Z"><w:p w14:paraId="${cycleB}"><w:r><w:annotationRef/></w:r>${run("Cycle B")}</w:p></w:comment>`,
    );
    extXmls.push(
      `<w15:commentEx w15:paraId="${cycleA}" w15:paraIdParent="${cycleB}" w15:done="0"/>`,
      `<w15:commentEx w15:paraId="${cycleB}" w15:paraIdParent="${cycleA}" w15:done="0"/>`,
    );
    const range =
      `<w:commentRangeStart w:id="0"/>${run("Long thread.")}<w:commentRangeEnd w:id="0"/>` +
      '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r>';
    const source = wordFile({
      body: paragraph(range),
      comments: commentXmls.join(""),
      rels: `<Relationship Id="rIdCommentsExtended" Type="${EXTENDED_REL}" Target="commentsExtended.xml"/>`,
      parts: [
        {
          name: "word/commentsExtended.xml",
          data: `${DECLARATION}<w15:commentsEx xmlns:w15="${W15}">${extXmls.join("")}</w15:commentsEx>`,
        },
      ],
    });

    const core = startCore(await createTempDataFolder());
    const { client } = await importFile(core, source);
    const threads = mindCommentsOf(client.doc);
    const root = threads.find((t) => t.text === "Msg 0");
    expect(root).toBeDefined();
    expect(root?.replies).toHaveLength(replyCount);
    expect(root?.replies[0]?.text).toBe(`Msg ${replyCount}`);
    expect(root?.replies.at(-1)?.text).toBe("Msg 1");
    expect(threads.some((t) => t.text === "Cycle A")).toBe(true);
    expect(threads.some((t) => t.text === "Cycle B")).toBe(true);
    core.close();
  });

  test("an unedited export keeps Word's reply-to-reply links byte-for-byte unchanged, and edits keep existing reply links (#4812)", async () => {
    const words = run("Harbour figures.");
    const range =
      '<w:commentRangeStart w:id="0"/><w:commentRangeStart w:id="1"/><w:commentRangeStart w:id="2"/>' +
      words +
      '<w:commentRangeEnd w:id="0"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r>' +
      '<w:commentRangeEnd w:id="1"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="1"/></w:r>' +
      '<w:commentRangeEnd w:id="2"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="2"/></w:r>';
    const comments = [
      `<w:comment w:id="0" w:author="Dana Kim" w:date="2026-10-02T09:00:00Z"><w:p w14:paraId="10000000"><w:r><w:annotationRef/></w:r>${run("Root.")}</w:p></w:comment>`,
      `<w:comment w:id="1" w:author="Luis Ortega" w:date="2026-10-02T10:00:00Z"><w:p w14:paraId="2A3B4C5D"><w:r><w:annotationRef/></w:r>${run("Reply 1.")}</w:p></w:comment>`,
      `<w:comment w:id="2" w:author="Dana Kim" w:date="2026-10-02T11:00:00Z"><w:p w14:paraId="2A3B4C5E"><w:r><w:annotationRef/></w:r>${run("Reply to reply 1.")}</w:p></w:comment>`,
    ].join("");
    const extendedXml =
      `${DECLARATION}<w15:commentsEx xmlns:w15="${W15}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w15">` +
      '<w15:commentEx w15:paraId="10000000" w15:done="0"/>' +
      '<w15:commentEx w15:paraId="2A3B4C5D" w15:paraIdParent="10000000" w15:done="0"/>' +
      '<w15:commentEx w15:paraId="2A3B4C5E" w15:paraIdParent="2A3B4C5D" w15:done="0"/>' +
      "</w15:commentsEx>";
    const source = wordFile({
      body: paragraph(range),
      comments,
      rels: `<Relationship Id="rIdCommentsExtended" Type="${EXTENDED_REL}" Target="commentsExtended.xml"/>`,
      parts: [{ name: "word/commentsExtended.xml", data: extendedXml }],
    });

    const core = startCore(await createTempDataFolder());
    const { mindId, client } = await importFile(core, source);

    // 1. Unedited export must leave commentsExtended.xml (and every part in the package) byte-for-byte identical.
    const untouched = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    const before = unzip(source);
    const after = unzip(untouched.data);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [name, data] of before) {
      expect(after.get(name)?.equals(data), name).toBe(true);
    }
    expect(after.get("word/commentsExtended.xml")?.toString("utf8")).toBe(extendedXml);

    // 2. Resolving the thread updates w15:done on the root while keeping 2A3B4C5E linked to 2A3B4C5D.
    const map = client.doc.getMap(MIND_COMMENTS_FIELD);
    const thread = mindCommentsOf(client.doc)[0];
    if (!thread) throw new Error("Expected imported thread");
    map.set(thread.id, {
      ...(map.get(thread.id) as Record<string, unknown>),
      resolvedAt: "2026-10-03T09:00:00Z",
    });
    await client.settled();

    const edited = await core.exportMind(mindId, { format: "docx", trackChanges: true });
    const editedExt = unzip(edited.data).get("word/commentsExtended.xml")?.toString("utf8") ?? "";
    checkWellFormed(editedExt);
    expect(editedExt).toContain('w15:paraId="10000000" w15:done="1"');
    expect(editedExt).toContain('w15:paraId="2A3B4C5E" w15:paraIdParent="2A3B4C5D"');
    core.close();
  });

  test("an unusable UTC date in commentsExtensible.xml falls back to the usable local Word date instead of import time (#4812)", async () => {
    const range =
      `<w:commentRangeStart w:id="0"/>${run("First.")}<w:commentRangeEnd w:id="0"/>` +
      '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r>' +
      `<w:commentRangeStart w:id="1"/>${run(" Second.")}<w:commentRangeEnd w:id="1"/>` +
      '<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="1"/></w:r>';
    const comments = [
      `<w:comment w:id="0" w:author="Dana Kim" w:date="2026-09-15T14:20:00"><w:p w14:paraId="${ROOT_PARA}"><w:r><w:annotationRef/></w:r>${run("Broken UTC.")}</w:p></w:comment>`,
      `<w:comment w:id="1" w:author="Luis Ortega" w:date="2026-09-16T08:30:00"><w:p w14:paraId="${OPEN_PARA}"><w:r><w:annotationRef/></w:r>${run("Good UTC.")}</w:p></w:comment>`,
    ].join("");
    const idsXml =
      `${DECLARATION}<w16cid:commentsIds xmlns:w16cid="${W16CID}">` +
      `<w16cid:commentId w16cid:paraId="${ROOT_PARA}" w16cid:durableId="11111111"/>` +
      `<w16cid:commentId w16cid:paraId="${OPEN_PARA}" w16cid:durableId="22222222"/>` +
      "</w16cid:commentsIds>";
    const extensibleXml =
      `${DECLARATION}<w16cex:commentsExtensible xmlns:w16cex="${W16CEX}">` +
      '<w16cex:commentExtensible w16cex:durableId="11111111" w16cex:dateUtc="not-a-valid-date"/>' +
      '<w16cex:commentExtensible w16cex:durableId="22222222" w16cex:dateUtc="2026-09-16T06:30:00Z"/>' +
      "</w16cex:commentsExtensible>";
    const extendedXml =
      `${DECLARATION}<w15:commentsEx xmlns:w15="${W15}">` +
      `<w15:commentEx w15:paraId="${ROOT_PARA}" w15:done="1"/>` +
      `<w15:commentEx w15:paraId="${OPEN_PARA}" w15:done="0"/>` +
      "</w15:commentsEx>";
    const source = wordFile({
      body: paragraph(range),
      comments,
      rels:
        `<Relationship Id="rIdCommentsExtended" Type="${EXTENDED_REL}" Target="commentsExtended.xml"/>` +
        `<Relationship Id="rIdIds" Type="${IDS_REL}" Target="commentsIds.xml"/>` +
        `<Relationship Id="rIdExtensible" Type="${EXTENSIBLE_REL}" Target="commentsExtensible.xml"/>`,
      parts: [
        { name: "word/commentsExtended.xml", data: extendedXml },
        { name: "word/commentsIds.xml", data: idsXml },
        { name: "word/commentsExtensible.xml", data: extensibleXml },
      ],
    });

    const core = startCore(await createTempDataFolder());
    const { client } = await importFile(core, source);
    const threads = mindCommentsOf(client.doc);
    expect(threads).toHaveLength(2);
    expect(threads[0]?.createdAt).toBe("2026-09-15T14:20:00.000Z");
    expect(threads[0]?.resolvedAt).toBe("2026-09-15T14:20:00.000Z");
    expect(threads[1]?.createdAt).toBe("2026-09-16T06:30:00.000Z");
    core.close();
  });

  test("patch-exporting a reply added to a Word thread with a reply-to-reply places its range end and reference after the thread's last ones (#4812)", async () => {
    const words = run("Harbour figures.");
    const range =
      '<w:commentRangeStart w:id="0"/><w:commentRangeStart w:id="1"/><w:commentRangeStart w:id="2"/>' +
      words +
      '<w:commentRangeEnd w:id="0"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r>' +
      '<w:commentRangeEnd w:id="1"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="1"/></w:r>' +
      '<w:commentRangeEnd w:id="2"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="2"/></w:r>';
    const comments = [
      `<w:comment w:id="0" w:author="Dana Kim" w:date="2026-10-02T09:00:00Z"><w:p w14:paraId="10000000"><w:r><w:annotationRef/></w:r>${run("Root.")}</w:p></w:comment>`,
      `<w:comment w:id="1" w:author="Luis Ortega" w:date="2026-10-02T10:00:00Z"><w:p w14:paraId="2A3B4C5D"><w:r><w:annotationRef/></w:r>${run("Reply 1.")}</w:p></w:comment>`,
      `<w:comment w:id="2" w:author="Dana Kim" w:date="2026-10-02T11:00:00Z"><w:p w14:paraId="2A3B4C5E"><w:r><w:annotationRef/></w:r>${run("Reply to reply 1.")}</w:p></w:comment>`,
    ].join("");
    const extendedXml =
      `${DECLARATION}<w15:commentsEx xmlns:w15="${W15}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w15">` +
      '<w15:commentEx w15:paraId="10000000" w15:done="0"/>' +
      '<w15:commentEx w15:paraId="2A3B4C5D" w15:paraIdParent="10000000" w15:done="0"/>' +
      '<w15:commentEx w15:paraId="2A3B4C5E" w15:paraIdParent="2A3B4C5D" w15:done="0"/>' +
      "</w15:commentsEx>";
    const source = wordFile({
      body: paragraph(range),
      comments,
      rels: `<Relationship Id="rIdCommentsExtended" Type="${EXTENDED_REL}" Target="commentsExtended.xml"/>`,
      parts: [{ name: "word/commentsExtended.xml", data: extendedXml }],
    });

    const core = startCore(await createTempDataFolder());
    const { mindId, client } = await importFile(core, source);
    const map = client.doc.getMap(MIND_COMMENTS_FIELD);
    const thread = mindCommentsOf(client.doc)[0];
    if (!thread) throw new Error("Expected imported thread");
    map.set(thread.id, {
      ...(map.get(thread.id) as Record<string, unknown>),
      replies: [
        ...thread.replies,
        {
          id: "added-reply-1",
          author: null,
          createdAt: "2026-10-03T09:00:00Z",
          text: "Added in the Note.",
        },
        {
          id: "added-reply-2",
          author: null,
          createdAt: "2026-10-03T09:05:00Z",
          text: "Second reply in the Note.",
        },
      ],
    });
    await client.settled();

    const exported = await core.exportMind(mindId, {
      format: "docx",
      trackChanges: true,
      includeMyComments: true,
    });
    const files = unzip(exported.data);
    const docXml = files.get("word/document.xml")?.toString("utf8") ?? "";
    const commentsXml = files.get("word/comments.xml")?.toString("utf8") ?? "";
    const extXml = files.get("word/commentsExtended.xml")?.toString("utf8") ?? "";
    checkWellFormed(docXml);
    checkWellFormed(commentsXml);
    checkWellFormed(extXml);

    const idByText = (needle: string) =>
      [...commentsXml.matchAll(/<w:comment w:id="(\d+)"[^>]*>([\s\S]*?)<\/w:comment>/g)].find(
        (each) => (each[2] ?? "").includes(needle),
      )?.[1];
    const reply1Id = idByText("Added in the Note.");
    const reply2Id = idByText("Second reply in the Note.");
    if (!reply1Id || !reply2Id) throw new Error("Added replies missing from comments.xml");

    const starts = [...docXml.matchAll(/<w:commentRangeStart w:id="(\d+)"\/>/g)].map((m) => m[1]);
    const ends = [...docXml.matchAll(/<w:commentRangeEnd w:id="(\d+)"\/>/g)].map((m) => m[1]);
    const refs = [...docXml.matchAll(/<w:commentReference w:id="(\d+)"\/>/g)].map((m) => m[1]);
    expect(starts).toEqual(["0", "1", "2", reply1Id, reply2Id]);
    expect(ends).toEqual(["0", "1", "2", reply1Id, reply2Id]);
    expect(refs).toEqual(["0", "1", "2", reply1Id, reply2Id]);

    // Specifically, the new reply's range end must come after the last existing comment's reference.
    const lastExistingRef = docXml.indexOf('<w:commentReference w:id="2"/>');
    const firstNewEnd = docXml.indexOf(`<w:commentRangeEnd w:id="${reply1Id}"/>`);
    const firstNewRef = docXml.indexOf(`<w:commentReference w:id="${reply1Id}"/>`);
    expect(lastExistingRef).toBeGreaterThan(-1);
    expect(firstNewEnd).toBeGreaterThan(lastExistingRef);
    expect(firstNewRef).toBeGreaterThan(firstNewEnd);

    // Existing reply-to-reply link stays intact while both new replies link to the root.
    expect(extXml).toContain('w15:paraId="2A3B4C5E" w15:paraIdParent="2A3B4C5D"');
    expect([...extXml.matchAll(/w15:paraIdParent="10000000"/g)]).toHaveLength(3);
    core.close();
  });
});
