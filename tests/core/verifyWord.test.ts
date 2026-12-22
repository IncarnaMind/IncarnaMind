/**
 * A Word file someone else wrote, checked (#110, #4170): one press reads its text into the check
 * kept with its version, finds its claims and checks them against the User's Documents, the file
 * and its copies never evidence; exporting it back to Word writes each failed sentence's result as
 * a Word comment on the original file's text.
 */
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { inspectPackage } from "../../eval/word/corpus";
import type { Core } from "../../src/core";
import { openWordPackage, reviewOf } from "../../src/core/documents/formats/docxPackage";
import { COMMENTS_CONTENT_TYPE, COMMENTS_RELATIONSHIP } from "../../src/core/exports/wordml";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { verificationOf } from "../../src/shared/verification";
import { shownPassages } from "../helpers/citations";
import { addAndProcess } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { appResult, checkFile, type FileCheckClient } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";
import {
  CONTRADICTED,
  DANA,
  DIFFERS,
  NOT_FOUND,
  SUPPORTED,
  setUpWordVerify as setUp,
  THEIRS_ADDED,
  UNCOMMENTED_REPORT,
} from "../helpers/verifiedWord";
import { paragraph, table, tracked, wordFile } from "../helpers/word";

const textOf = (xml: string) =>
  [...xml.matchAll(/<w:(?:t|delText)[^>]*>([^<]*)<\/w:(?:t|delText)>/g)].map((m) => m[1]).join("");

/** Exports a checked Word file with results as comments, and parses each written Word comment. */
async function exportedWord(core: Core, targetId: string) {
  const result = await core.exportMind(targetId, { format: "docx", commentFailedChecks: true });
  const files = unzip(result.data);
  const part = (name: string) => files.get(name)?.toString("utf8") ?? "";
  const document = part("word/document.xml");
  const comments = [
    ...part("word/comments.xml").matchAll(
      /<w:comment w:id="(\d+)" w:author="([^"]*)"[^>]*>([\s\S]*?)<\/w:comment>/g,
    ),
  ].map(([, id, author, body]) => {
    const range = document.match(
      new RegExp(
        `<w:commentRangeStart w:id="${id}"/>([\\s\\S]*?)<w:commentRangeEnd w:id="${id}"/>(<w:r><w:rPr><w:rStyle w:val="[^"]+"/></w:rPr><w:commentReference w:id="${id}"/></w:r>)?`,
      ),
    );
    return {
      author,
      comment: textOf(body ?? ""),
      on: textOf(range?.[1] ?? ""),
      marked: Boolean(range?.[2]),
    };
  });
  return { result, files, part, document, comments };
}

/** Each claim's sentence and its mark's state, as the file's tab shows it now. */
async function shownChecks(core: Core, client: FileCheckClient) {
  await client.settled();
  const versions = new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash]));
  return claimSpans(readMind(client), null).map((span) => [
    span.sentence.text,
    claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId: null,
      scope: null,
    }).state,
  ]);
}

/** Adds the file to the Library and presses its Check. */
async function checked(core: Core, path: string) {
  const [document] = await addAndProcess(core, [path]);
  if (!document) throw new Error(`${path} wasn't added.`);
  const { start, client } = await checkFile(core, document.id);
  if (!client) throw new Error(`The file's check wasn't made: ${JSON.stringify(start)}`);
  return { documentId: document.id, result: appResult(start), client };
}

describe("Check a Word file someone else wrote", () => {
  test("its claims are found and checked, kept with the file, and no Note is made", async () => {
    const { core, report } = await setUp();
    const { result, client } = await checked(core, report);

    expect(result).toMatchObject({ kind: "checked" });
    const shown = await shownChecks(core, client);
    expect(shown).toEqual(
      expect.arrayContaining([
        [SUPPORTED, "supported"],
        [CONTRADICTED, "contradicted"],
        [DIFFERS, "unsupported"],
      ]),
    );
    expect(await core.listMinds()).toEqual([]);
  });

  test("a long file is whole in its check, so a claim at its end is found", async () => {
    const { core, report } = await setUp();
    const filler = Array.from({ length: 450 }, (_, at) => paragraph(`Line ${at + 1}.`));
    await writeFile(report, wordFile({ body: [...filler, paragraph(CONTRADICTED)].join("") }));
    const { client } = await checked(core, report);

    expect(verificationOf(client.doc)?.claims?.map((claim) => claim.text)).toContain(CONTRADICTED);
    expect(await shownChecks(core, client)).toContainEqual([CONTRADICTED, "contradicted"]);
  });

  test("the file, a copy elsewhere and a copy under another name are left out of its evidence; ordinary search still finds them", async () => {
    const calls: ModelCall[] = [];
    const { core, sources, report } = await setUp(calls);
    await mkdir(join(sources, "Received"), { recursive: true });
    const copies = [
      join(sources, "Received", "Harbour report.docx"),
      join(sources, "Harbour report (from Dana).docx"),
    ];
    for (const copy of copies) await copyFile(report, copy);
    const added = await addAndProcess(core, copies);
    const { documentId } = await checked(core, report);

    const searched = calls.flatMap((call) =>
      call.results
        .filter((result) => result.tool === "search_documents")
        .flatMap((result) => shownPassages(result.text).map((passage) => passage.document)),
    );
    expect(searched.length).toBeGreaterThan(0);
    expect(new Set(searched)).toEqual(new Set(["Tides"]));
    const ids = new Set([documentId, ...added.map((document) => document.id)]);
    const found = await core.searchPassages("When was the harbour wall raised?");
    expect(found.some((each) => ids.has(each.documentId))).toBe(true);
  });
});

describe("Word export of a checked Word file with results as comments", () => {
  test("writes IncarnaMind's comments in English on each failed sentence, keeps the original comments and tracked changes, and leaves supported ones uncommented", async () => {
    const { core, report, sources } = await setUp();
    const { client } = await checked(core, report);

    const { comments, result, part, document } = await exportedWord(core, client.targetId);

    expect(comments.filter((each) => each.author === "IncarnaMind")).toEqual([
      {
        author: "IncarnaMind",
        comment:
          "Contradicted: Tides says harbours publish them every year, not every week (“Harbours publish the times of high water every year.”, Tides, p. 1)",
        on: CONTRADICTED,
        marked: true,
      },
      {
        author: "IncarnaMind",
        comment:
          "Unsupported by your Documents (“The harbour wall was raised in 1984.”, Tides, p. 2)",
        on: DIFFERS,
        marked: true,
      },
      {
        author: "IncarnaMind",
        comment: "Not found: I didn’t find this in “All Documents”.",
        on: NOT_FOUND,
        marked: true,
      },
      {
        author: "IncarnaMind",
        comment: "Check didn’t read these places in this file: 1 sentence with a tracked change.",
        on: "Harbour report",
        marked: true,
      },
    ]);
    expect(result.sentenceChecks).toEqual({
      contradicted: 1,
      notFound: 1,
      unsupported: 1,
      needsRecheck: 0,
      commented: true,
      comments: 3,
    });
    expect(part("word/comments.xml")).toContain(DANA.comment);
    expect(comments.find((each) => each.author === "Dana Kim")).toEqual({
      author: "Dana Kim",
      comment: "Please confirm the source.",
      on: NOT_FOUND,
      marked: true,
    });
    expect(document).toContain(tracked("ins", 3, "Priya Nair", THEIRS_ADDED));
    const authors = new Set(
      [...document.matchAll(/<w:(?:ins|del) [^>]*w:author="([^"]+)"/g)].map((m) => m[1]),
    );
    expect(authors).toEqual(new Set(["Priya Nair"]));

    // Saving through saveMindExport writes the commented .docx to the Output location.
    const out = join(sources, "Exports");
    await mkdir(out);
    await core.setOutputLocation(out);
    const saved = await core.saveMindExport(client.targetId, {
      format: "docx",
      commentFailedChecks: true,
    });
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") throw new Error(saved.status);
    const savedXml = unzip(await readFile(saved.file.path))
      .get("word/comments.xml")
      ?.toString("utf8");
    expect(savedXml).toContain("Contradicted: Tides says");
    expect(savedXml).toContain("Unsupported by your Documents (“The harbour wall");
    expect(savedXml).toContain("Not found: I didn’t find this in “All Documents”.");
  });

  test("in Simplified Chinese the Word comments follow the check's Chinese wording", async () => {
    const { core, report } = await setUp(undefined, "zh-CN");
    const { client } = await checked(core, report);

    const { comments, result } = await exportedWord(core, client.targetId);

    expect(
      comments.filter((each) => each.author === "IncarnaMind").map((each) => each.comment),
    ).toEqual([
      "与文档矛盾：Tides 写的是港口每年公布一次高潮时间，不是每周（“Harbours publish the times of high water every year.”，Tides，第 1 页）",
      "无依据（“The harbour wall was raised in 1984.”，Tides，第 2 页）",
      "未找到：未在“全部文档”中找到。",
      "核对没有读取这个文件中的以下内容：1 个含修订的句子。",
    ]);
    expect(result.sentenceChecks.comments).toBe(3);
  });

  test.each([
    { case: "with comments of its own", bytes: null },
    { case: "with none", bytes: UNCOMMENTED_REPORT },
  ])(
    "a file $case produces a valid .docx package whose comment ranges match and reopens cleanly",
    async ({ bytes }) => {
      const { core, report } = await setUp();
      if (bytes) await writeFile(report, bytes);
      const { client } = await checked(core, report);

      const { result, part, document } = await exportedWord(core, client.targetId);

      expect((await inspectPackage(result.data)).problems).toEqual([]);
      expect(part("word/_rels/document.xml.rels")).toMatch(
        new RegExp(`Type="${COMMENTS_RELATIONSHIP}" Target="comments.xml"`),
      );
      expect(part("[Content_Types].xml")).toContain(
        `<Override PartName="/word/comments.xml" ContentType="${COMMENTS_CONTENT_TYPE}"/>`,
      );
      const starts = [...document.matchAll(/<w:commentRangeStart w:id="(\d+)"\/>/g)].map(
        (m) => m[1],
      );
      const written = [...part("word/comments.xml").matchAll(/<w:comment w:id="(\d+)"/g)].map(
        (m) => m[1],
      );
      expect(starts.sort()).toEqual(written.sort());
      for (const id of starts) {
        expect(document).toContain(`<w:commentRangeEnd w:id="${id}"/>`);
        expect(document).toContain(`<w:commentReference w:id="${id}"/>`);
      }
      const review = await reviewOf(await openWordPackage(result.data));
      expect(review.comments).toBe(written.length);
      expect(review.authors).toContain("IncarnaMind");
    },
  );

  test("a table row checked as one claim gets one comment over the whole row", async () => {
    const ROW = "1990 — The harbour wall was raised";
    const { core, report } = await setUp(undefined, "en", {
      [ROW]: { verdict: "unsupported", quote: "The harbour wall was raised in 1984." },
    });
    await writeFile(
      report,
      wordFile({
        body:
          paragraph("Harbour works", { style: "Heading1" }) +
          table([
            ["Year", "Event"],
            ["1990", "The harbour wall was raised"],
          ]),
      }),
    );
    const { client } = await checked(core, report);

    const { comments } = await exportedWord(core, client.targetId);

    expect(comments).toEqual([
      {
        author: "IncarnaMind",
        comment:
          "Unsupported by your Documents (“The harbour wall was raised in 1984.”, Tides, p. 2)",
        on: "1990The harbour wall was raised",
        marked: true,
      },
    ]);
  });
});
