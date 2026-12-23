/**
 * The number typed before a heading or a line is no sentence (#4957): it isn't asked about, and a
 * result an earlier check left on it is dropped, while those on the line's words stay.
 */
import { beforeAll, expect, test } from "vitest";
import { markedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import { textBlocks } from "../../src/core/proposals/write";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, countsOf, resultsIn } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { readMind } from "../helpers/minds";
import { paragraph, run, wordFile } from "../helpers/word";

beforeAll(buildAgentShim, 60_000);

const LINES = {
  en: { fact: "Revenue rose.", number: "1.", line: "Costs fell by 3% in May." },
  "zh-CN": { fact: "收入上升。", number: "2.1.", line: "五月成本下降了 3%。" },
};

test.each(["en", "zh-CN"] as const)(
  "a result stays on the line's words, and none on its number (%s)",
  async (language) => {
    const { fact, number, line } = LINES[language];
    const { core, files, coast, checked, asked } = await checkedFilesCore(fact, () => "not found");
    const path = await writeSourceFile(
      files,
      "Report.docx",
      wordFile({ body: paragraph(run(`${number} ${line}`)) }),
    );
    const { check } = await checked(path);
    expect(asked.sentences).toEqual([line]);
    const results = resultsIn(check);
    expect(results.map(({ sentence }) => sentence)).toEqual([line]);
    const counts = await countsOf(core, check, check.targetId, coast.id);

    const [marked] = markedSentences(check.blocks);
    const [block] = textBlocks(check.blocks);
    if (!marked || !block) throw new Error("The line has no result.");
    check.doc.transact(() =>
      markSentence(block.element, 0, number.length, { ...marked.check, id: "on-the-number" }),
    );
    await check.settled();

    expect(resultsIn(check)).toEqual(results);
    expect(await countsOf(core, check, check.targetId, coast.id)).toEqual(counts);
    expect(claimSpans(readMind(check), null).map(({ sentence }) => sentence.text)).toEqual([line]);
  },
);
