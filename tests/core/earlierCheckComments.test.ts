/**
 * The comments a check's export left in a Word file, when that file comes back (#5011): recognised
 * by IncarnaMind's name and the exact form of their words together, out of the text until asked
 * for, and taken out of the file when it is exported again. A person's comment never is.
 */
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, test } from "vitest";
import type { MindComment } from "../../src/core/api";
import { earlierCheckCommentIds } from "../../src/core/documents/formats/docxEarlierComments";
import { withoutSources } from "../../src/core/exports/commentsTell";
import { exportLabels } from "../../src/core/exports/labels";
import { LANGUAGES, type Language } from "../../src/core/language";
import type { FailedSentence, Footnote } from "../../src/core/mindText";
import { isEarlierCheckComment } from "../../src/shared/checkComments";
import { EARLIER_COMMENT_WORDS } from "../../src/shared/earlierCommentWords";
import { translate } from "../../src/shared/i18n";
import { unreadInWord } from "../../src/shared/unreadWords";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { createTempDataFolder, startCore } from "../helpers/core";
import { writeSourceFile } from "../helpers/documents";
import { checkWellFormed, unzip } from "../helpers/docx";
import { readMind } from "../helpers/minds";
import { commented, paragraph, run, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

beforeAll(buildAgentShim, 60_000);

const PASSAGE = { quote: "Revenue was 5.2 million.", source: "Q2 report.docx, p. 4" };
const PARTS = { covered: "the amount", uncovered: "the date (2026)" };
const UNSUPPORTED = {
  id: "s",
  check: "unsupported",
  named: null,
  quoted: null,
  scope: null,
  nearest: null,
  covers: null,
  citations: null,
  notFound: false,
  reason: null,
  unconfirmed: false,
} as const;

/** Each way a sentence's comment is worded, beside its reasons and places. */
const SENTENCES: readonly FailedSentence[] = [
  { id: "s", check: "contradicted", says: "4.2 million", worked: null, quoted: PASSAGE },
  { id: "s", check: "contradicted", says: null, worked: null, quoted: null },
  {
    id: "s",
    check: "contradicted",
    says: null,
    worked: { stated: "12%", shown: "9%", relation: "at least" },
    quoted: { quote: null, source: "Q2 report.docx" },
  },
  UNSUPPORTED,
  { ...UNSUPPORTED, quoted: PASSAGE },
  { ...UNSUPPORTED, reason: "No passage gives a date.", inNote: "See the annex." },
  { ...UNSUPPORTED, notFound: true },
  {
    ...UNSUPPORTED,
    quoted: PASSAGE,
    change: {
      sentence: "Sales rose 12% in 2025.",
      change: { replace: "12%", with: "8%" },
    },
  },
  { ...UNSUPPORTED, nearest: PASSAGE },
  { ...UNSUPPORTED, covers: { ...PARTS, ...PASSAGE } },
  { ...UNSUPPORTED, citations: { count: 1, ...PARTS } },
  { ...UNSUPPORTED, unconfirmed: true, reason: "The dates differ." },
  { ...UNSUPPORTED, named: { word: "overstated", why: null } },
  {
    ...UNSUPPORTED,
    named: {
      word: "partly-supported",
      why: { reason: null, covered: "the amount", uncovered: "the date" },
    },
    quoted: PASSAGE,
  },
  { id: "s", check: "sums", sums: [{ column: "", says: "118", adds: "120", differs: true }] },
  {
    ...UNSUPPORTED,
    named: { word: "doesnt-add-up", why: null },
    sums: [
      { column: "2025", says: "118", adds: "120", differs: true },
      { column: "2026", says: "140", adds: "140" },
    ],
  },
  { id: "s", check: "own-workings" },
  { id: "s", check: "needs-recheck", why: "edited" },
  { id: "s", check: "needs-recheck", why: "library" },
  { id: "s", check: "needs-recheck", why: "scope" },
  { id: "s", check: "cited-case-unchecked", unsupported: true },
  {
    id: "s",
    check: "record-cites",
    recordCites: [
      {
        raw: "R. 12",
        outcome: "partly",
        source: "Record.pdf, p. 12",
        passage: "The meeting was in May.",
        covered: null,
        uncovered: null,
        candidates: [],
        nearby: null,
      },
    ],
  },
];

const failed = (check: NonNullable<Footnote["failed"]>["check"], quote: string | null) =>
  ({ source: "Q2 report.docx, p. 4", failed: { check, quote, verdict: null } }) as Footnote;

const said = (text: string, more: Partial<MindComment> = {}): MindComment => ({
  id: "word-comment-1",
  author: "IncarnaMind",
  createdAt: "2026-12-01T09:00:00.000Z",
  text,
  resolvedAt: null,
  replies: [],
  word: { id: 1, paraId: null },
  ...more,
});

const everyComment = (language: Language): string[] => {
  const labels = exportLabels(language);
  const unread = unreadInWord(
    { places: [{ kind: "textBox", at: 0, words: "Unread" }], pictures: 1, sentences: 0 },
    (key, params) => translate(language, key, params),
    language,
  );
  return [
    ...SENTENCES.map((each) => labels.failedSentence(each)),
    labels.failedCheck(failed("not-found", "Revenue was 6 million.")),
    labels.failedCheck(failed("not-found", null)),
    labels.failedCheck(failed("contradicted", null)),
    labels.failedCheck(failed("unsupported", null)),
    unread ?? "",
    ...[1, 1200].map(
      (sentences) =>
        unreadInWord(
          { places: [], pictures: 0, sentences },
          (key, params) => translate(language, key, params),
          language,
        ) ?? "",
    ),
  ];
};

describe("Whether a file's comment is from an earlier check", () => {
  test.each(LANGUAGES)("each comment an export writes about a check is one (%s)", (language) => {
    for (const text of everyComment(language)) {
      expect([text, isEarlierCheckComment(said(text))]).toEqual([text, true]);
    }
  });

  // protects=whoever gets the file reads no "your Documents", "your Citation" or "I", which mean the sender (#5017); fails_when=a check comment speaks to the User who made the file
  test.each(LANGUAGES)("no comment speaks to the User who made the file (%s)", (language) => {
    for (const text of everyComment(language)) expect(text).not.toMatch(/\b(?:your?|I)\b|你/iu);
  });

  // protects=#110: a comment sent back without quotes and names holds neither, nor the AI's reason; fails_when=any form of a check's comment still says what a Document says or its name
  test.each(LANGUAGES)("without sources, no comment quotes or names one (%s)", (language) => {
    const { failedSentence } = exportLabels(language);
    for (const each of SENTENCES) {
      const text = failedSentence(withoutSources(each));
      expect(text).not.toBe("");
      expect(text).not.toMatch(
        /Q2 report|Record\.pdf|5\.2 million|4\.2 million|the amount|the date|9%|gives a date|dates differ|in May/u,
      );
      expect([text, isEarlierCheckComment(said(text))]).toEqual([text, true]);
    }
  });

  // protects=files saved before the comments were reworded still have their check comments taken out (#5017); fails_when=an old wording is read as a person's comment
  test("each comment an earlier version wrote is still one", () => {
    const words: Record<string, string> = {
      scope: "All Documents",
      count: "2",
      quote: PASSAGE.quote,
      source: PASSAGE.source,
      shown: "9%",
      stated: "at least 12%",
      ...PARTS,
    };
    for (const template of Object.values(EARLIER_COMMENT_WORDS).flat()) {
      const text = template.replace(/\{(\w+)\}/gu, (_, name: string) => words[name] ?? "");
      expect([text, isEarlierCheckComment(said(text))]).toEqual([text, true]);
    }
    const placed =
      "Unsupported by your Documents (“Revenue was 5.2 million.”, Q2 report.docx, p. 4)";
    expect(isEarlierCheckComment(said(placed))).toBe(true);
    expect(isEarlierCheckComment(said("I didn’t find this in “Acme”."))).toBe(false);
  });

  test("a person's words, an answered or resolved one, and one made in the Note aren't", () => {
    const text = exportLabels("en").failedSentence(UNSUPPORTED);
    const reply = {
      id: "r",
      author: "Dana Kim",
      createdAt: "2026-12-01T10:00:00.000Z",
      text: "Fixed.",
    };
    for (const comment of [
      said(text, { author: "Dana Kim" }),
      said(text, { author: null }),
      said(text, { replies: [reply] }),
      said(text, { resolvedAt: "2026-12-01T10:00:00.000Z" }),
      said("Please shorten this paragraph."),
      said("Contradicted? I don’t think so."),
      said("Unsupported claims go in the annex."),
      said(translate("en", "export.comment.aiText")),
      said(translate("zh-CN", "export.comment.aiText")),
      said("请缩短这一段。"),
      said("无依据的说法请放进附件。"),
    ]) {
      expect([comment.text, isEarlierCheckComment(comment)]).toEqual([comment.text, false]);
    }
    const { word: _, ...made } = said(text);
    expect(isEarlierCheckComment(made)).toBe(false);
  });
});

const REL = "http://schemas.microsoft.com/office";
const XMLNS = "http://schemas.microsoft.com/office/word";
const DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/**
 * A file a check's comments went into and a person worked on in Word 365 since: comments 0 and 1
 * are the check's; 2 is the check's, answered; 4 is Dana Kim's own.
 */
function returnedFile(language: Language): Buffer {
  const labels = exportLabels(language);
  const [contradicted, unsupported] = [SENTENCES[0], SENTENCES[4]].map((each) =>
    labels.failedSentence(each as FailedSentence),
  );
  const parts = [
    commented(0, "IncarnaMind", contradicted ?? "", run("Revenue was 4.2 million.")),
    commented(1, "IncarnaMind", unsupported ?? "", run("Costs fell 3%.")),
    commented(2, "IncarnaMind", unsupported ?? "", run("Margins rose.")),
    commented(3, "Dana Kim", "We have the source.", ""),
    commented(4, "Dana Kim", "Please confirm.", run("Hiring stays flat.")),
  ];
  const paraId = (id: number) => `1A2B3C4${id}`;
  const comments = parts
    .map(({ comment }, id) => comment.replace("<w:p>", `<w:p w14:paraId="${paraId(id)}">`))
    .join("");
  const each = (write: (id: number) => string) => [0, 1, 2, 3, 4].map(write).join("");
  return wordFile({
    body: [parts[0], parts[1], `${parts[2]?.inline}${parts[3]?.inline}`, parts[4]]
      .map((part) => paragraph(typeof part === "string" ? part : (part?.inline ?? "")))
      .join(""),
    comments,
    rels: [
      ["Extended", "2011/relationships/commentsExtended"],
      ["Ids", "2016/09/relationships/commentsIds"],
      ["Extensible", "2018/08/relationships/commentsExtensible"],
    ]
      .map(
        ([name, type]) =>
          `<Relationship Id="rIdComments${name}" Type="${REL}/${type}" Target="comments${name}.xml"/>`,
      )
      .join(""),
    parts: [
      {
        name: "word/commentsExtended.xml",
        data: `${DECLARATION}<w15:commentsEx xmlns:w15="${XMLNS}/2012/wordml">${each(
          (id) =>
            `<w15:commentEx w15:paraId="${paraId(id)}"${id === 3 ? ` w15:paraIdParent="${paraId(2)}"` : ""} w15:done="0"/>`,
        )}</w15:commentsEx>`,
      },
      {
        name: "word/commentsIds.xml",
        data: `${DECLARATION}<w16cid:commentsIds xmlns:w16cid="${XMLNS}/2016/wordml/cid">${each(
          (id) =>
            `<w16cid:commentId w16cid:paraId="${paraId(id)}" w16cid:durableId="2C0000${id}0"/>`,
        )}</w16cid:commentsIds>`,
      },
      {
        name: "word/commentsExtensible.xml",
        data: `${DECLARATION}<w16cex:commentsExtensible xmlns:w16cex="${XMLNS}/2018/wordml/cex">${each(
          (id) =>
            `<w16cex:commentExtensible w16cex:durableId="2C0000${id}0" w16cex:dateUtc="2026-12-01T09:00:0${id}Z"/>`,
        )}</w16cex:commentsExtensible>`,
      },
    ],
  });
}

const textOf = (node: JSONContent): string =>
  node.type === "text" ? (node.text ?? "") : (node.content ?? []).map(textOf).join("");

test.each(LANGUAGES)(
  "an export back into the file takes them out of every part that names them, with or without comments (%s)",
  async (language) => {
    const bytes = returnedFile(language);
    expect(await earlierCheckCommentIds(bytes)).toEqual(new Set(["0", "1"]));

    const core = startCore(await createTempDataFolder());
    const { mindId, client } = await importWordBytes(core, await createTempDataFolder(), bytes, {
      origin: "own",
    });
    for (const commentFailedChecks of [false, true]) {
      const exported = await core.exportMind(mindId, { format: "docx", commentFailedChecks });
      expect(exported.earlierCheckComments).toBe(2);
      expect(exported.fileComments).toBe(3);
      expect(exported.word?.notKept).toEqual([]);
      const files = unzip(Buffer.from(exported.data));
      const part = (name: string) => files.get(`word/${name}.xml`)?.toString("utf8") ?? "";
      const ids = (name: string, pattern: RegExp) =>
        [...part(name).matchAll(pattern)].map((match) => match[1]);
      for (const mark of ["commentRangeStart", "commentRangeEnd", "commentReference"]) {
        expect(ids("document", new RegExp(`<w:${mark} w:id="(\\d+)"`, "g"))).toEqual([
          "2",
          "3",
          "4",
        ]);
      }
      expect(ids("comments", /<w:comment w:id="(\d+)"/g)).toEqual(["2", "3", "4"]);
      expect(ids("commentsExtended", /w15:paraId="1A2B3C4(\d)"/g)).toEqual(["2", "3", "4"]);
      expect(ids("commentsIds", /w16cid:paraId="1A2B3C4(\d)"/g)).toEqual(["2", "3", "4"]);
      expect(ids("commentsExtensible", /w16cex:durableId="2C0000(\d)0"/g)).toEqual(["2", "3", "4"]);
      for (const [name, data] of files) {
        if (name.endsWith(".xml")) checkWellFormed(data.toString("utf8"));
      }
      expect(ids("document", /<w:t[^>]*>([^<]*)<\/w:t>/g)).toEqual([
        "Revenue was 4.2 million.",
        "Costs fell 3%.",
        "Margins rose.",
        "Hiring stays flat.",
      ]);
    }
    expect(textOf({ type: "doc", content: readMind(client).toJSON().content })).toContain(
      "Revenue was 4.2 million.",
    );
  },
);

test("one the User answers in the Note stays in the file, with the answer", async () => {
  const core = startCore(await createTempDataFolder());
  const { mindId, client } = await importWordBytes(
    core,
    await createTempDataFolder(),
    returnedFile("en"),
    { origin: "own" },
  );
  const comments = client.doc.getMap<MindComment>("comments");
  const first = comments.get("word-comment-0");
  if (!first) throw new Error("No comment.");
  comments.set("word-comment-0", {
    ...first,
    replies: [
      { id: "mine", author: null, createdAt: "2026-12-02T09:00:00.000Z", text: "Now 5.2." },
    ],
  });
  await client.settled();
  const exported = await core.exportMind(mindId, { format: "docx" });
  expect(exported.earlierCheckComments).toBe(1);
  const xml = unzip(Buffer.from(exported.data)).get("word/comments.xml")?.toString("utf8") ?? "";
  expect(xml).toContain('w:id="0"');
  expect(xml).toContain("Now 5.2.");
  expect(xml).not.toContain('<w:comment w:id="1"');
});

test("the file's own check takes them out of the copy it exports", async () => {
  const sentence = "Revenue was 4.2 million.";
  const { core, files, checked } = await checkedFilesCore(sentence, () => "contradicted");
  const { check } = await checked(await writeSourceFile(files, "Report.docx", returnedFile("en")));
  const exported = await core.exportMind(check.targetId, {
    format: "docx",
    commentFailedChecks: true,
  });
  expect(exported.earlierCheckComments).toBe(2);
  const xml = unzip(Buffer.from(exported.data)).get("word/comments.xml")?.toString("utf8") ?? "";
  expect(xml).not.toContain('<w:comment w:id="0"');
  expect(xml).not.toContain('<w:comment w:id="1"');
  expect(xml).toContain('<w:comment w:id="2"');
});
