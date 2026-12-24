import { describe, expect, test } from "vitest";
import type { SentenceChecksExported } from "../../src/core/api";
import {
  checkComments,
  commentsHint,
  earlierCommentsPart,
  fileCommentsHint,
  fileCommentsPart,
  hasCheckComments,
  leftInFilesLine,
  myCommentsPart,
  rewrittenLine,
  stillTracked,
  suggestedLeftOut,
  trackedChanges,
  unmarkedChecks,
} from "../../src/renderer/src/exportChecks";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const t =
  (language: "en" | "zh-CN") =>
  (key: MessageKey, params?: MessageParams): string =>
    translate(language, key, params);

const checks = (
  counts: Partial<Omit<SentenceChecksExported, "commented">>,
  commented: boolean,
): SentenceChecksExported => ({
  contradicted: 0,
  notFound: 0,
  unsupported: 0,
  needsRecheck: 0,
  comments: 0,
  ...counts,
  commented,
});

describe("The line after saving, for what a file says of its checked sentences", () => {
  test("a Word file says how many check comments it holds, one or more, in English and Chinese", () => {
    const two = checks({ contradicted: 1, notFound: 1, comments: 2 }, true);
    expect(checkComments(two, t("en"))).toBe("2 check comments");
    expect(checkComments(two, t("zh-CN"))).toBe("2 条核对批注");
    const one = checks({ unsupported: 1, comments: 1 }, true);
    expect(checkComments(one, t("en"))).toBe("1 check comment");
    expect(checkComments(one, t("zh-CN"))).toBe("1 条核对批注");
  });

  test("the part is absent when no comment was written", () => {
    expect(checkComments(checks({}, true), t("en"))).toBeNull();
    expect(checkComments(checks({}, true), t("zh-CN"))).toBeNull();
    expect(checkComments(checks({ contradicted: 2 }, false), t("en"))).toBeNull();
  });

  // protects=Change offers the check comments of the User's own Word file whenever it holds some, or was written without the ones it would hold (#900); fails_when=a file holding check comments has no way to leave them out, or a file with nothing to comment on is asked about
  test("Change asks about check comments when a file holds some or went out without them", () => {
    expect(hasCheckComments(checks({ notFound: 1, comments: 1 }, true))).toBe(true);
    expect(hasCheckComments(checks({ notFound: 1 }, false))).toBe(true);
    expect(hasCheckComments(checks({}, true))).toBe(false);
    expect(hasCheckComments(checks({}, false))).toBe(false);
  });

  test("someone else's Word file written without them says they are off while a claim needs a look, in English and Chinese (#110)", () => {
    const off = checks({ unsupported: 1, needsRecheck: 1 }, false);
    expect(checkComments(off, t("en"), true)).toBe("Check comments off");
    expect(checkComments(off, t("zh-CN"), true)).toBe("未添加核对批注");
    expect(checkComments(checks({}, false), t("en"), true)).toBeNull();
    const on = checks({ contradicted: 1, unsupported: 1, comments: 2 }, true);
    expect(checkComments(on, t("en"), true)).toBe("2 check comments");
    expect(checkComments(on, t("zh-CN"), true)).toBe("2 条核对批注");
  });

  test("the User's own comments in a Word file are counted, or said left out with the way to include them, in English and Chinese (#328)", () => {
    expect(myCommentsPart(3, true, t("en"))).toBe("with 3 comments");
    expect(myCommentsPart(3, true, t("zh-CN"))).toBe("含 3 条批注");
    expect(myCommentsPart(1, true, t("en"))).toBe("with 1 comment");
    expect(myCommentsPart(1, true, t("zh-CN"))).toBe("含 1 条批注");
    expect(myCommentsPart(3, false, t("en"))).toBe("Your 3 comments were left out");
    expect(myCommentsPart(3, false, t("zh-CN"))).toBe("你的 3 条批注未包含");
    expect(myCommentsPart(1, false, t("en"))).toBe("Your comment was left out");
    expect(myCommentsPart(1, false, t("zh-CN"))).toBe("你的 1 条批注未包含");
    expect(myCommentsPart(0, true, t("en"))).toBeNull();
    expect(t("en")("export.myComments.include")).toBe("Include them");
    expect(t("zh-CN")("export.myComments.include")).toBe("包含");
    expect(t("en")("export.includeMyComments")).toBe("Include my comments");
    expect(t("zh-CN")("export.includeMyComments")).toBe("包含我的批注");
    // The fold the cards go into, in both languages, with 批注 and never 评论 (#328).
    expect(t("en")("comments.fold", { count: 3 })).toBe("Comments (3)");
    expect(t("zh-CN")("comments.fold", { count: 3 })).toBe("批注（3）");
  });

  test("comments already in the original Word file are disclosed in Export options and on the Saved line, in English and Chinese (#3821)", () => {
    expect(fileCommentsHint(0, t("en"))).toBeNull();
    expect(fileCommentsHint(0, t("zh-CN"))).toBeNull();
    expect(fileCommentsHint(1, t("en"))).toBe(
      "1 comment from the Word file stays in the exported file.",
    );
    expect(fileCommentsHint(1, t("zh-CN"))).toBe("原 Word 文件中的 1 条批注会保留在导出文件中。");
    expect(fileCommentsHint(3, t("en"))).toBe(
      "3 comments from the Word file stay in the exported file.",
    );
    expect(fileCommentsHint(3, t("zh-CN"))).toBe("原 Word 文件中的 3 条批注会保留在导出文件中。");

    expect(fileCommentsPart(0, t("en"))).toBeNull();
    expect(fileCommentsPart(0, t("zh-CN"))).toBeNull();
    expect(fileCommentsPart(1, t("en"))).toBe("Kept 1 comment from the Word file");
    expect(fileCommentsPart(1, t("zh-CN"))).toBe("已保留原文件中的 1 条批注");
    expect(fileCommentsPart(3, t("en"))).toBe("Kept 3 comments from the Word file");
    expect(fileCommentsPart(3, t("zh-CN"))).toBe("已保留原文件中的 3 条批注");
  });

  test("the undo line of a file written again says what changed in it, one or more, in English and Chinese (#110)", () => {
    const name = "Harbour report.docx";
    expect(rewrittenLine(t("en"), true, 2, name)).toBe(
      "Added 2 check comments to “Harbour report.docx”",
    );
    expect(rewrittenLine(t("zh-CN"), true, 2, name)).toBe(
      "已在“Harbour report.docx”中添加 2 条核对批注",
    );
    expect(rewrittenLine(t("en"), true, 1, name)).toBe(
      "Added 1 check comment to “Harbour report.docx”",
    );
    expect(rewrittenLine(t("zh-CN"), true, 1, name)).toBe(
      "已在“Harbour report.docx”中添加 1 条核对批注",
    );
    expect(rewrittenLine(t("en"), false, 0, name)).toBe(
      "Removed the check comments from “Harbour report.docx”",
    );
    expect(rewrittenLine(t("zh-CN"), false, 0, name)).toBe(
      "已从“Harbour report.docx”中移除核对批注",
    );
  });

  test("comments added to a copy, as the file changed after it was saved, say so with the count, one or more, in English and Chinese (#110)", () => {
    const copy = "Harbour report 2.docx";
    const changed = "Harbour report.docx";
    expect(rewrittenLine(t("en"), true, 2, copy, changed)).toBe(
      "Added 2 check comments to a copy, “Harbour report 2.docx”: “Harbour report.docx” changed after saving",
    );
    expect(rewrittenLine(t("en"), true, 1, copy, changed)).toBe(
      "Added 1 check comment to a copy, “Harbour report 2.docx”: “Harbour report.docx” changed after saving",
    );
    expect(rewrittenLine(t("zh-CN"), true, 2, copy, changed)).toBe(
      "已在副本“Harbour report 2.docx”中添加 2 条核对批注，因为“Harbour report.docx”保存后有改动",
    );
    expect(rewrittenLine(t("zh-CN"), true, 1, copy, changed)).toBe(
      "已在副本“Harbour report 2.docx”中添加 1 条核对批注，因为“Harbour report.docx”保存后有改动",
    );
  });

  test("Change asks with what the comments give away, in English and Chinese", () => {
    expect(t("en")("export.checkComments.ask")).toBe(
      "Comment on what needs a look? Comments quote your Documents and name them.",
    );
    expect(t("zh-CN")("export.checkComments.ask")).toBe(
      "为需要留意的说法添加批注？批注会引用你的文档原文并写出文档名。",
    );
  });

  test("the switch's hint says what its comments give away only for someone else's file, while it is on", () => {
    expect(t("en")(commentsHint(true))).toBe("Comments quote your Documents and name them");
    expect(t("zh-CN")(commentsHint(true))).toBe("批注会引用你的文档原文并写出文档名");
    const covers = "Contradicted, Unsupported, Not found, Quote not found or Needs re-check";
    expect(t("en")(commentsHint(false))).toBe(covers);
    expect(t("en")(commentsHint(null))).toBe(covers);
    expect(t("zh-CN")(commentsHint(null))).toBe(
      "与文档矛盾、无依据、未找到、未找到引文或需重新核对",
    );
  });

  test("say Not found for the sentences that went out unmarked, apart from Unsupported", () => {
    expect(unmarkedChecks(checks({ notFound: 1 }, false), t("en"))).toBe(
      "1 Not found sentence went out unmarked",
    );
    expect(unmarkedChecks(checks({ notFound: 2 }, false), t("zh-CN"))).toBe(
      "有 2 句未找到，导出时没有标记",
    );
  });

  test("sentences that went out with no comment are a warning, not a count", () => {
    const two = checks({ contradicted: 2 }, false);
    expect(checkComments(two, t("en"))).toBeNull();
    expect(unmarkedChecks(two, t("en"))).toBe("2 Contradicted sentences went out unmarked");
    expect(unmarkedChecks(two, t("zh-CN"))).toBe("有 2 句与文档矛盾，导出时没有标记");
    expect(unmarkedChecks(checks({ contradicted: 1 }, false), t("en"))).toBe(
      "1 Contradicted sentence went out unmarked",
    );
  });

  test("every failed check is counted in the warning, and the noun agrees with the last count", () => {
    const mixed = checks({ contradicted: 2, unsupported: 1 }, false);
    expect(unmarkedChecks(mixed, t("en"))).toBe(
      "2 Contradicted and 1 Unsupported sentence went out unmarked",
    );
    expect(unmarkedChecks(mixed, t("zh-CN"))).toBe("有 2 句与文档矛盾、1 句无依据，导出时没有标记");
    expect(unmarkedChecks(checks({ contradicted: 1, needsRecheck: 2 }, false), t("en"))).toBe(
      "1 Contradicted and 2 Needs re-check sentences went out unmarked",
    );
  });

  test("a file that holds them as comments warns of nothing, and one with none says nothing", () => {
    expect(unmarkedChecks(checks({ contradicted: 2 }, true), t("en"))).toBeNull();
    expect(unmarkedChecks(checks({}, false), t("en"))).toBeNull();
  });

  test("the changes waiting that went in as tracked changes are counted when there are any", () => {
    expect(trackedChanges(3, t("en"))).toBe("3 changes waiting, as tracked changes");
    expect(trackedChanges(3, t("zh-CN"))).toBe("3 处待确认修改，已作为修订");
    expect(trackedChanges(1, t("en"))).toBe("1 change waiting, as tracked changes");
    expect(trackedChanges(1, t("zh-CN"))).toBe("1 处待确认修改，已作为修订");
    expect(trackedChanges(0, t("en"))).toBeNull();
  });
});

test("says how many of an earlier check's comments an export took out", () => {
  expect(earlierCommentsPart(undefined, t("en"))).toBeNull();
  expect(earlierCommentsPart(1, t("en"))).toBe("Took out 1 comment from an earlier check");
  expect(earlierCommentsPart(5, t("en"))).toBe("Took out 5 comments from an earlier check");
  expect(earlierCommentsPart(5, t("zh-CN"))).toBe("已移除之前核对留下的 5 条批注");
});

describe("The changes a clean copy leaves tracked", () => {
  // protects=a clean copy's line names whose changes are still tracked in it, one or more people, in English and Chinese; fails_when=a changed file goes out as clean without the line saying so
  test("are named with who made them, and nothing is said when there are none", () => {
    const said = (count: number, by: string[]) =>
      (["en", "zh-CN"] as const).map((language) => stillTracked(count, by, t(language)));
    expect(said(0, [])).toEqual([null, null]);
    expect(said(1, ["Priya"])).toEqual([
      "1 change by Priya is still tracked",
      "Priya 的 1 处修改仍显示为修订",
    ]);
    expect(said(3, ["Priya", "Dana"])).toEqual([
      "3 changes by Priya and Dana are still tracked",
      "Priya 和 Dana 的 3 处修改仍显示为修订",
    ]);
    expect(said(5, ["Priya", "Dana", "Sam"])).toEqual([
      "5 changes by Priya and 2 others are still tracked",
      "Priya 等 3 人的 5 处修改仍显示为修订",
    ]);
    expect(said(2, [""])).toEqual([
      "2 changes in the file are still tracked",
      "文件中有 2 处修改仍显示为修订",
    ]);
  });

  // protects=a clean copy's line says the AI's waiting changes aren't in the file; fails_when=they are left out without a word, or it speaks when there are none
  test("are told apart from the suggested changes that were left out", () => {
    const said = (count: number) =>
      (["en", "zh-CN"] as const).map((language) => suggestedLeftOut(count, t(language)));
    expect([0, 1, 2].map(said)).toEqual([
      [null, null],
      ["1 suggested change wasn’t included", "有 1 处建议的修订未包含"],
      ["2 suggested changes weren’t included", "有 2 处建议的修订未包含"],
    ]);
  });
});

// protects=an old figure still in the files of several Notes is said with every file to open (#5062); fails_when=a file or its folder goes unnamed, or several figures are said to be in each file
test.each([
  [
    "en",
    "4.2 million is still in “Clients › Lease.docx” and “Plan.docx”. Change it in Word.",
    "Old figures are still in “Clients › Lease.docx” and “Plan.docx”. Change them in Word.",
  ],
  [
    "zh-CN",
    "“Clients › Lease.docx”和“Plan.docx”里仍是 4.2 million，请在 Word 中修改。",
    "“Clients › Lease.docx”和“Plan.docx”里仍有改正前的数字，请在 Word 中修改。",
  ],
] as const)("old figures in the files of several Notes (%s)", (language, one, several) => {
  const files = [["Clients", "Lease.docx"], ["Plan.docx"]];
  const said = (figures: string[]) => leftInFilesLine({ figures, files }, t(language), language);
  expect(said(["4.2 million"])).toBe(one);
  expect(said(["4.2 million", "6%"])).toBe(several);
});
