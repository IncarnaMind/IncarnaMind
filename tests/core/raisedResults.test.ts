/**
 * A result stands only for the words its check was asked about, raised digits as such (#5040): one
 * given for 102 says nothing of 10², nor the other way round, to the core and to the window alike.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { createFileChecks } from "../../src/core/answers/checks/fileChecks";
import { markedSentences, updateCheck } from "../../src/core/answers/checks/sentences";
import { openDatabase } from "../../src/core/storage";
import { checkedFilesCore, checkingCore, countsOf, resultsIn } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { paragraph, run, table, wordFile } from "../helpers/word";

const WORDS = {
  en: {
    before: "The tank held 10",
    after: " litres of water.",
    other: "The harbour has 42 moorings.",
    head: ["Tank", "Litres"],
    row: "North tank",
    facts: "The tank held 102 litres of water. The harbour has 42 moorings.",
    fix: { asked: "10² litres", right: "102 litres" },
    corrected: "Now: The tank held 10² litres of water.\nWrite: The tank held 102 litres of water.",
  },
  "zh-CN": {
    before: "储罐存有10",
    after: "升水。",
    other: "港口共有42个泊位。",
    head: ["储罐", "升"],
    row: "北侧储罐",
    facts: "储罐存有102升水。港口共有42个泊位。",
    fix: { asked: "10²升水", right: "102升水" },
    corrected: "原文：储罐存有10²升水。\n改为：储罐存有102升水。",
  },
} as const;

/** Sets the 2 after a Note's `nth` "10" raised, or plain, as the superscript button does. */
function setRaised(client: MindClient, nth: number, raised: boolean) {
  const texts: Y.XmlText[] = [];
  const walk = (node: unknown) => {
    if (node instanceof Y.XmlText) texts.push(node);
    else if (node instanceof Y.XmlFragment) for (const each of node.toArray()) walk(each);
  };
  walk(client.blocks);
  const wordsOf = (text: Y.XmlText) =>
    (text.toDelta() as { insert: unknown }[])
      .map(({ insert }) => (typeof insert === "string" ? insert : "\uFFFC"))
      .join("");
  const text = texts.filter((each) => wordsOf(each).includes("102"))[nth];
  if (!text) throw new Error("The Note doesn't hold 102 there.");
  text.format(wordsOf(text).indexOf("102") + 2, 1, { superscript: raised ? {} : null });
}

describe.each(["en", "zh-CN"] as const)("a result on a raised digit, %s", (language) => {
  const words = WORDS[language];
  const setup = async (raised: boolean) => {
    const files = await checkedFilesCore(words.facts, () => "supported");
    await files.core.updateSettings({ user: { language } });
    const two = run("2", raised ? { vertical: "superscript" } : {});
    const checked = await files.checked(
      await writeSourceFile(
        files.files,
        "Report.docx",
        wordFile({
          body: [
            paragraph(`${run(words.before)}${two}${run(words.after)}`),
            paragraph(words.other),
            table([[...words.head], [words.row, paragraph(`${run("10")}${two}`)]]),
          ].join(""),
        }),
      ),
    );
    return { ...files, ...checked };
  };
  const said = (raised: boolean) => `${words.before}${raised ? "²" : "2"}${words.after}`;

  // protects=a result given for one reading never stands for the other, in a sentence and in a table row, and Check pressed again asks about the words as they are now and nothing else (#5040); fails_when=102 set raised, or 10² set plain, keeps its Supported, or a sentence nobody touched is asked again
  test.each([
    { from: false, to: true },
    { from: true, to: false },
  ])("asked with the 2 raised $from, read again once it is $to", async ({ from, to }) => {
    const { core, document, coast, asked, press } = await setup(from);
    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const client = await connectToMind(core, made.mind.id);
    const health = async () => (await countsOf(core, client, made.mind.id, coast.id)).health;
    expect(await health()).toMatchObject({ toCheck: [], recheck: [] });

    asked.sentences.length = 0;
    setRaised(client, 0, to);
    expect((await health()).recheck).toHaveLength(1);
    await press({ kind: "note", mindId: made.mind.id });
    expect(asked.sentences).toEqual([said(to)]);
    expect(await health()).toMatchObject({ toCheck: [], recheck: [] });

    // Back as it was: the new result isn't about these words either.
    setRaised(client, 0, from);
    expect((await health()).recheck).toHaveLength(1);
    setRaised(client, 0, to);
    expect((await health()).recheck).toEqual([]);

    asked.sentences.length = 0;
    setRaised(client, 1, to);
    await client.settled();
    await press({ kind: "note", mindId: made.mind.id });
    expect(asked.sentences).toEqual([words.row, to ? "10²" : "102"]);
    expect(await health()).toMatchObject({ toCheck: [], recheck: [] });
  });

  // protects=a result written before results kept their raised digits was asked about "102", so on 10² it needs a new check, in a file and in a Note, while every other result stands (#5040); fails_when=the card shows "10²" over a verdict that was given for "102", or the other results are asked again
  test("a result from before is asked again, and only on such a sentence", async () => {
    const { core, dataDir, document, check, coast } = await setup(true);
    expect(resultsIn(check).flatMap(({ check: { raised } }) => raised ?? [])).toEqual([said(true)]);
    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    await core.close();

    const db = openDatabase(join(dataDir, "incarnamind.db"));
    const stored = { db, now: () => new Date().toISOString(), newId: () => randomUUID() };
    const asBefore = (blocks: Y.XmlFragment) => {
      for (const { check: result } of markedSentences(blocks)) {
        updateCheck(blocks, result.id, ({ raised: _raised, ...old }) => old);
      }
    };
    createFileChecks(stored).content.edit(check.targetId, asBefore);
    db.close();

    const again = await checkingCore(() => "supported", dataDir);
    const note = await connectToMind(again.core, made.mind.id);
    asBefore(note.blocks);
    for (const [client, targetId, item] of [
      [note, made.mind.id, { kind: "note", mindId: made.mind.id }],
      [
        await connectToFileCheck(again.core, document.id),
        check.targetId,
        { kind: "file", documentId: document.id },
      ],
    ] as const) {
      const health = async () => (await countsOf(again.core, client, targetId, coast.id)).health;
      expect((await health()).recheck).toHaveLength(1);
      again.asked.sentences.length = 0;
      await again.press(item);
      expect(again.asked.sentences).toEqual([said(true)]);
      expect(await health()).toMatchObject({ toCheck: [], recheck: [] });
    }
  });

  // protects=a correction the AI gives in the words it was asked, a raised digit among them, stands in the file's corrections as the whole corrected sentence (#5040); fails_when=it is dropped because the file's text holds the power as plain digits
  test("a correction to a power is in the file's corrections", async () => {
    const files = await checkedFilesCore(words.facts, (text) =>
      text.includes(words.fix.asked)
        ? {
            verdict: "contradicted",
            change: { replace: words.fix.asked, with: words.fix.right },
          }
        : "supported",
    );
    await files.core.updateSettings({ user: { language } });
    const { document } = await files.checked(
      await writeSourceFile(
        files.files,
        "Report.docx",
        wordFile({
          body: paragraph(
            `${run(words.before)}${run("2", { vertical: "superscript" })}${run(words.after)}`,
          ),
        }),
      ),
    );
    const check = await connectToFileCheck(files.core, document.id);
    expect(resultsIn(check)[0]?.check.change).toEqual({
      replace: words.fix.asked,
      with: words.fix.right,
    });
    expect((await files.core.fileCorrections(check.targetId)).text).toContain(words.corrected);
  });
});
