/**
 * Lines broken by hand, in Markdown, a Note and a text file, as a check reads them (#5021): a
 * sentence is asked about whole, what stands on its own line is, and what was checked or cited
 * before stays.
 */
import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";
import { markedSentences, updateChecks } from "../../src/core/answers/checks/sentences";
import { textBlocks } from "../../src/core/proposals/write";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { keepCheckAsView } from "../../src/shared/claimParts";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, resultsIn } from "../helpers/checkedFiles";
import { queryDatabase } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { leaveAsCheckedBefore, plainText, reopenedOn } from "../helpers/earlierChecks";
import { connectToFileCheck, type FileCheckClient } from "../helpers/fileChecks";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

beforeAll(buildAgentShim, 60_000);

const WORDS = {
  en: {
    fact: "The harbour has two owners.",
    wrapped: [
      "The harbour opened its second pier in May 2024 after two years of",
      "work, and the city paid for all of it. Traffic rose by 12% in the",
      "first year.",
    ],
    sentences: [
      "The harbour opened its second pier in May 2024 after two years of work, and the city paid for all of it.",
      "Traffic rose by 12% in the first year.",
    ],
    pieces: [
      "The harbour opened its second pier in May 2024 after two years of",
      "work, and the city paid for all of it.",
      "Traffic rose by 12% in the",
      "first year.",
    ],
    title: "Harbour report for 2024",
    items: ["- The north pier has 12 berths", "- The south pier has 9 berths"],
    named: "Owner: the city holds 60% of it",
    rows: [
      "North pier      1,200 metres      May 2024",
      "South pier      1,350 metres      June 2024",
    ],
    edit: ["12%", "14%"],
    narrow: {
      next: "The ferry sails every day.",
      item: ["- Children under 12 still travel", "  free on every line,", "  at any hour"],
      lines: ["The ferry is old. It carried", "Ada and 40 others."],
    },
  },
  "zh-CN": {
    fact: "港口有两位业主。",
    wrapped: [
      "港口的第二座码头经过两年施工于二〇二四年五月正式启用，全部费用由市",
      "政府承担。启用后的第一年里，港口的货运量比上一年增长了12%，其中集装",
      "箱占一半。",
    ],
    sentences: [
      "港口的第二座码头经过两年施工于二〇二四年五月正式启用，全部费用由市政府承担。",
      "启用后的第一年里，港口的货运量比上一年增长了12%，其中集装箱占一半。",
    ],
    pieces: [
      "港口的第二座码头经过两年施工于二〇二四年五月正式启用，全部费用由市",
      "政府承担。",
      "启用后的第一年里，港口的货运量比上一年增长了12%，其中集装",
      "箱占一半。",
    ],
    title: "二〇二四年港口报告",
    items: ["- 北码头有12个泊位", "- 南码头有9个泊位"],
    named: "业主：市政府持有60%的股份",
    rows: ["北码头      1,200米      2024年5月", "南码头      1,350米      2024年6月"],
    edit: ["12%", "14%"],
    narrow: {
      next: "渡轮每天开航。",
      item: ["- 十二岁以下的儿童仍可免费", "  乘坐所有线路，", "  不限时间"],
      lines: [
        "感谢您的来信。2025年渡轮共运送乘客218,600人次，比上一年",
        "增长12%。末班船23:40发船。",
      ],
    },
  },
} as const;

const paragraphsOf = (client: MindClient | FileCheckClient) =>
  textBlocks(client.blocks).map(({ element }) => element.toArray().map(plainText).join(""));

const saidBy = (client: MindClient | FileCheckClient) =>
  resultsIn(client).map(({ sentence }) => sentence);

/** Every result kept as written by a person. */
const keepAll = (client: MindClient | FileCheckClient) =>
  updateChecks(
    client.blocks,
    new Set(markedSentences(client.blocks).map(({ check }) => check.id)),
    (check) => keepCheckAsView(check),
  );

const isKept = ({ check }: ReturnType<typeof resultsIn>[number]) =>
  JSON.stringify(check).includes('"kept":true');

const keptBy = (client: MindClient | FileCheckClient) =>
  resultsIn(client)
    .filter(isKept)
    .map(({ sentence }) => sentence);

const passagesOf = (dataDir: string, documentId: string) =>
  queryDatabase<{ id: string; text: string }>(
    dataDir,
    "SELECT id, text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position",
    [documentId],
  );

describe.each(["en", "zh-CN"] as const)("lines broken by hand (%s)", (language) => {
  const { fact, wrapped, sentences, pieces, title, items, named, rows, edit, narrow } =
    WORDS[language];
  const answer = () => "not found";
  const space = language === "en" ? " " : "";

  test("in a Markdown file, a sentence is asked about whole and the file's text stays", async () => {
    const { files, checked, asked } = await checkedFilesCore(fact, answer);
    const text = [`# ${title}`, "", ...wrapped, "", ...items].join("\n");
    const { check } = await checked(await writeSourceFile(files, "Report.md", text));
    expect(asked.sentences.filter((each) => each !== title)).toEqual([
      ...sentences,
      ...items.map((item) => item.slice(2)),
    ]);
    const paragraph = readMind(check).child(1);
    const stored = paragraph.textBetween(0, paragraph.content.size, "", (node) =>
      node.type.name === "hardBreak" ? "\n" : "",
    );
    expect(stored).toBe(wrapped.join("\n"));
  });

  test("in a Note, results of an earlier check stay until the User edits their words", async () => {
    const { core, coast, press, asked } = await checkedFilesCore(fact, answer);
    const mind = await core.createMind({ title: "Harbour", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(wrapped.join("\n"))]);
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    expect(asked.sentences).toEqual(sentences);
    expect(claimSpans(readMind(client), null).map(({ sentence }) => sentence.text)).toEqual(
      sentences,
    );

    leaveAsCheckedBefore(client);
    keepAll(client);
    await client.settled();
    expect(keptBy(client)).toEqual(pieces);
    asked.sentences.length = 0;
    await press({ kind: "note", mindId: mind.id });
    expect(asked.sentences).toEqual([]);
    expect(keptBy(client)).toEqual(pieces);
  });

  test("in a text file, what stands on its own line is asked about on its own", async () => {
    const { files, checked, asked } = await checkedFilesCore(fact, answer);
    const text = [title, "", ...wrapped, ...items, named, "", ...rows].join("\n");
    const { check } = await checked(await writeSourceFile(files, "Report.txt", text));
    expect(paragraphsOf(check)).toEqual([title, wrapped.join(space), ...items, named, ...rows]);
    expect(asked.sentences).toEqual(expect.arrayContaining([...sentences]));
    expect(asked.sentences.some((each) => each !== title && each.includes(title))).toBe(false);
  });

  test("in a text file, an item's indented lines and a narrow paragraph's two are asked about whole (#5028)", async () => {
    const { files, checked } = await checkedFilesCore(fact, answer);
    const [first, second] = narrow.lines;
    const text = [title, narrow.next, "", ...narrow.item, items[1], "", first, second].join("\n");
    const { check } = await checked(await writeSourceFile(files, "Mail.txt", text));
    expect(paragraphsOf(check)).toEqual([
      title,
      narrow.next,
      narrow.item.map((line) => line.trim()).join(space),
      items[1],
      ...(language === "en" ? [first, second] : [`${first}${second}`]),
    ]);
  });

  test("in a Markdown file, an item's indented lines are asked about whole (#5028)", async () => {
    const { files, checked, asked } = await checkedFilesCore(fact, answer);
    const text = [`# ${title}`, "", ...narrow.item, items[1], "", narrow.next].join("\n");
    await checked(await writeSourceFile(files, "Mail.md", text));
    expect(asked.sentences.filter((each) => each !== title)).toEqual([
      narrow.item.map((line) => line.trim().replace(/^- /, "")).join(space),
      items[1].slice(2),
      narrow.next,
    ]);
  });

  test("in a long text file, a sentence over two blocks of lines is asked about once", async () => {
    const { files, checked, asked } = await checkedFilesCore(fact, answer);
    const short = Array.from({ length: 24 }, (_, n) => [`${title} ${n + 1}`, ""]).flat();
    const text = [...short, "", ...wrapped].join("\n");
    const { check } = await checked(await writeSourceFile(files, "Log.txt", text));
    expect(paragraphsOf(check).join("\n")).toContain(sentences[0]);
    expect(asked.sentences.filter((each) => each === sentences[0])).toHaveLength(1);
    expect(asked.sentences.filter((each) => each === sentences[1])).toHaveLength(1);
  });

  test("a text file read and checked before stays, and only what its next version changes is asked about", async () => {
    const { files, checked, core, dataDir, coast } = await checkedFilesCore(fact, answer);
    const text = [title, "", ...wrapped, "", named].join("\n");
    const path = await writeSourceFile(files, "Report.txt", text);
    const { check, document } = await checked(path);
    const passages = passagesOf(dataDir, document.id);
    const [cited] = passages;
    if (!cited) throw new Error("The file has no Passage.");
    const joined = [title, wrapped.join(space)].join(space);
    leaveAsCheckedBefore(check, { paragraphs: [joined, named] });
    keepAll(check);
    const before = saidBy(check);
    core.close();

    const again = await reopenedOn(dataDir, check, answer);
    const item = { kind: "file", documentId: document.id } as const;
    expect(passagesOf(dataDir, document.id)).toEqual(passages);
    expect(
      await again.core.recheckCitation({
        mindId: null,
        documentId: document.id,
        pageFrom: 1,
        pageTo: 1,
        quote: wrapped.join("\n"),
      }),
    ).toMatchObject({ check: "found" });
    const client = await connectToFileCheck(again.core, document.id);
    expect(keptBy(client)).toEqual(before);
    await again.press(item);
    expect(again.asked.sentences).toEqual([]);
    expect(paragraphsOf(client)).toEqual([joined, named]);

    await writeFile(path, text.replace(edit[0], edit[1]));
    const [next] = await addAndProcess(again.core, [path]);
    if (!next) throw new Error("The next version wasn't added.");
    await again.core.assignDocumentGroup(next.id, coast.id);
    await again.press({ kind: "file", documentId: next.id });
    const nextCheck = await connectToFileCheck(again.core, next.id);
    expect(paragraphsOf(nextCheck)).toHaveLength(3);
    expect(keptBy(nextCheck)).toEqual([named]);
    expect(again.asked.sentences).not.toContain(named);
    expect(again.asked.sentences).toContain(sentences[1]?.replace(edit[0], edit[1]));
  });
});
