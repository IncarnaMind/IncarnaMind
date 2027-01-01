/** A form written as lines: each short answer is checked, counted and kept with its own question. */
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  isChoice,
  questionBeside,
  questionGiven,
  questionNow,
  withSigns,
} from "../../src/core/answers/checks/formLines";
import { INCLUDE_IN_CONTEXT_ATTRIBUTE, MIND_CONTENT_FIELD } from "../../src/core/api";
import { INLINE_NODE } from "../../src/shared/sentences";
import { checkedFilesCore, countsOf, resultsIn } from "../helpers/checkedFiles";
import { addAndProcess, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, writeMind } from "../helpers/minds";
import { clause, numberedWord } from "../helpers/numberedWord";
import { paragraph, table, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

test("leaving a question out keeps its local digest while hiding it from the request", () => {
  const doc = new Y.Doc();
  try {
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    const question = "What is the private total? ";
    text.insert(0, `${question}12.`);
    paragraph.insert(0, [text]);
    doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [paragraph]);
    const answer = { element: paragraph, from: question.length, text: "12." };
    const before = questionGiven(answer);
    expect(before.question).toBeDefined();
    paragraph.setAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE, false as unknown as string);
    expect(questionGiven(answer)).toEqual(before);
    expect(questionBeside(answer, false)).not.toContain(question.trim());
  } finally {
    doc.destroy();
  }
});

const FORM = {
  en: {
    facts:
      "Customer data is encrypted at rest. Staff may not work alone on client sites. Clients are told of a breach within 24 hours.",
    encrypted: "1. Is customer data encrypted at rest?",
    alone: "2. Is lone working permitted on client sites? (Yes or No)",
    hours: "3. Hours within which clients are told of a breach:",
    canteen: "4. Is there a canteen?",
    yes: "Yes",
  },
  "zh-CN": {
    facts: "客户数据均加密存储。员工不得在客户现场单独作业。发生泄露后24小时内通知客户。",
    encrypted: "1、客户数据是否加密存储？",
    alone: "2、是否允许员工在客户现场单独作业？（是或否）",
    hours: "3、发生泄露后多少小时内通知客户：",
    canteen: "4、是否设有食堂？",
    yes: "是",
  },
} as const;

describe.each(["en", "zh-CN"] as const)("a form written as lines, %s", (language) => {
  const { facts, encrypted, alone, hours, canteen, yes } = FORM[language];
  const NOTE = [encrypted, yes, alone, yes, hours, "24", `${canteen} ${yes}`];
  const file = (lines: readonly string[]) =>
    wordFile({ body: lines.map((line) => paragraph(line)).join("") });
  const setUp = async () => {
    const answers: string[] = [];
    const used = await checkedFilesCore(facts, (text, _n, above) => {
      if ((text !== yes && text !== "24") || above === "") return "nothing to check";
      answers.push(`${above.split("\n").at(-1)} ${text}`);
      if (above.endsWith(encrypted)) return "nothing to check";
      if (above.endsWith(canteen)) return "not found";
      return above.endsWith(alone) ? "contradicted" : "supported";
    });
    return { ...used, answers };
  };

  // protects=each answer of a file is asked with its question, and one found to have nothing to check leaves no other out; fails_when=a bare "Yes" is judged without its question, or every other "Yes" is passed over unasked
  test("asks about every answer with its question, and keeps each its own result", async () => {
    const { core, files, checked, answers, press } = await setUp();
    const { document, folderId } = await checked(
      await writeSourceFile(files, "Form.docx", file(NOTE)),
    );
    expect(answers).toEqual([
      `${encrypted} ${yes}`,
      `${alone} ${yes}`,
      `${hours} 24`,
      `${canteen} ${yes}`,
    ]);
    const states = async () => {
      const client = await connectToFileCheck(core, document.id);
      const { health } = await countsOf(core, client, client.targetId, folderId);
      expect([health.unexamined, health.recheck]).toEqual([[], []]);
      return resultsIn(client).map(({ sentence, check }) => [sentence, check.state]);
    };
    const kept = [
      [yes, "contradicted"],
      ["24", "supported"],
      [yes, "unsupported"],
    ];
    expect(await states()).toEqual(kept);

    // The next version has the questions in another order: an answer's result goes with its question.
    const [draft] = await addAndProcess(core, [
      await writeSourceFile(
        files,
        "Form v2.docx",
        file([`${canteen} ${yes}`, hours, "24", encrypted, yes, alone, yes]),
      ),
    ]);
    if (!draft) throw new Error("The draft wasn't added.");
    await core.makeNewVersion({ documentId: document.id, addedId: draft.id });
    await waitForProcessing(core, [document.id]);
    await press({ kind: "file", documentId: document.id });
    expect(await states()).toEqual(kept.toReversed());
    await core.close();
  }, 60_000);

  // protects=in a Note, a result on an answer stands for the question it was given with; fails_when=the User changes the question and the old "Supported" stays on the answer
  test("asks again about an answer in a Note once its question reads otherwise", async () => {
    const { core, coast, press, answers } = await setUp();
    const mind = await core.createMind({ title: "Form", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      NOTE.map((line) => note(line)),
    );
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    const health = async () => (await countsOf(core, client, mind.id, coast.id)).health;
    expect(answers).toHaveLength(4);
    expect([(await health()).unexamined, (await health()).recheck]).toEqual([[], []]);

    const other = hours.replace(/clients|客户/u, "X");
    editMind(client, (blocks) => blocks.map((each, at) => (at === 4 ? note(other) : each)));
    await client.settled();
    expect((await health()).recheck).toHaveLength(1);
    // An answer left out is asked about again as well once its question changes.
    editMind(client, (blocks) => blocks.map((each, at) => (at === 0 ? note(canteen) : each)));
    await client.settled();
    answers.length = 0;
    await press({ kind: "note", mindId: mind.id });
    expect(answers).toEqual([`${canteen} ${yes}`, `${other} 24`]);
    await core.close();
  }, 60_000);
});

const W14 = 'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
/** Word's box to tick, and one whose sign is a symbol of a font, which has no text. */
const box = (on: boolean, symbol = false) =>
  `<w:sdt><w:sdtPr><w14:checkbox ${W14}><w14:checked w14:val="${on ? 1 : 0}"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r>${symbol ? `<w:sym w:font="Wingdings" w:char="${on ? "F0FE" : "F0A8"}"/>` : `<w:t>${on ? "☒" : "☐"}</w:t>`}</w:r></w:sdtContent></w:sdt>`;
const legacyBox = (on: boolean) =>
  `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox><w:sizeAuto/><w:default w:val="0"/>${on ? "<w:checked/>" : ""}</w:checkBox></w:ffData></w:fldChar></w:r><w:r><w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

describe("a box to tick in a Word form", () => {
  const { facts, encrypted, alone } = FORM.en;
  const { encrypted: stored, yes } = FORM["zh-CN"];
  const form = (on: boolean) =>
    wordFile({
      body: [
        paragraph(encrypted),
        paragraph(`${box(on)}${run(" Yes  ")}${box(!on)}${run(" No")}`),
        paragraph(stored),
        paragraph(`${legacyBox(on)}${run(` ${yes}  `)}${legacyBox(!on)}${run(" 否")}`),
        paragraph("Legal form:"),
        paragraph(`${box(!on, true)}${run(" Sole trader")}`),
        paragraph(`${box(on, true)}${run(" Limited company")}`),
        table([
          ["Question", "Answer"],
          [alone, `${box(!on)}${run(" Yes  ")}${box(on)}${run(" No")}`],
        ]),
      ].join(""),
    });

  // protects=the AI is told which box is ticked, and a result stands only while it is; fails_when="Yes No" is judged with no word of the ticks, or a result stays once the other box is ticked
  test("is told to the check as the sign it shows, and asked about again once it changes", async () => {
    const above = new Map<string, string>();
    const { core, files, checked, press } = await checkedFilesCore(facts, (text, _n, lines) => {
      if (/[☒☐]/u.test(text + lines) && !text.startsWith("Question")) above.set(text, lines);
      return "supported";
    });
    const { document } = await checked(await writeSourceFile(files, "Form.docx", form(true)));
    expect(Object.fromEntries(above)).toEqual({
      "☒ Yes  ☐ No": encrypted,
      "☒ 是  ☐ 否": stored,
      "Sole trader": "Legal form:\n☐ Sole trader",
      "Limited company": "Legal form:\n☒ Limited company",
      [`${alone} — ☐ Yes  ☒ No`]: expect.stringMatching(/Sole trader$/u),
    });

    above.clear();
    await press({ kind: "file", documentId: document.id });
    expect(above.size).toBe(0);

    const [draft] = await addAndProcess(core, [
      await writeSourceFile(files, "Form v2.docx", form(false)),
    ]);
    if (!draft) throw new Error("The draft wasn't added.");
    await core.makeNewVersion({ documentId: document.id, addedId: draft.id });
    await waitForProcessing(core, [document.id]);
    await press({ kind: "file", documentId: document.id });
    expect(above.get("☐ Yes  ☒ No")).toBe(encrypted);
    expect(above.size).toBe(5);

    // As a source it says the same.
    const found = await core.searchPassages("Limited company", { mode: "keyword" });
    expect(JSON.stringify(found)).toContain("☐ Limited company");
    await core.close();
  }, 60_000);

  // protects=a wrong tick is never "corrected" by writing over the word beside it; fails_when=the file says "☒ No ☐ No" once the change is accepted
  test("isn't corrected by other words beside it", async () => {
    const { core, files, checked } = await checkedFilesCore(facts, (text) => ({
      verdict: "contradicted",
      change: /vans/u.test(text)
        ? { replace: "12 vans", with: "14 vans" }
        : text.startsWith(alone)
          ? { replace: "☒ Yes  ☐ No", with: "☐ Yes  ☒ No" }
          : { replace: "Yes", with: "No" },
    }));
    const choice = `${box(true)}${run(" Yes  ")}${box(false)}${run(" No")}`;
    const body = [
      paragraph(encrypted),
      paragraph(choice),
      paragraph(`${box(true)}${run(" We run 12 vans.")}`),
      table([[alone, choice]]),
    ];
    const { check } = await checked(
      await writeSourceFile(files, "Form.docx", wordFile({ body: body.join("") })),
    );
    expect(
      resultsIn(check).flatMap(({ check: { text, change } }) => (change ? [[text, change]] : [])),
    ).toEqual([["We run 12 vans.", { replace: "12 vans", with: "14 vans" }]]);
    await core.close();
  }, 60_000);
});

describe("the question of an answer", () => {
  const of = (lines: readonly string[]) => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment("prosemirror");
    writeMind(
      { doc, blocks },
      lines.map((line) => note(line)),
    );
    const element = blocks.get(lines.length - 1) as Y.XmlElement;
    return { element, from: 0, text: lines.at(-1) ?? "" };
  };

  test("is no part of a result that recorded none, or of a sentence that isn't an answer", () => {
    const yes = of(["Is it insured?", "Yes"]);
    const given = questionGiven(yes);
    expect(given.question).toBeTruthy();
    expect(questionNow(given, yes)).toEqual(given);
    expect(questionNow(given, of(["Yes"]))).toEqual({ question: "none" });
    expect(questionNow({ frame: "f" }, yes)).toEqual({});
    expect(questionGiven(of(["The ferry runs daily.", "Yes"]))).toEqual({});
  });

  // protects=a question numbered by Word itself is told as well; fails_when=only a number typed into the text, or a question mark, makes one
  test("may be an item whose number Word draws", async () => {
    const above: string[] = [];
    const { core, files, checked } = await checkedFilesCore(FORM.en.facts, (text, _n, lines) => {
      if (text === "£5m") above.push(lines);
      return "nothing to check";
    });
    const body = [clause("Sum insured", 1), paragraph("£5m")];
    await checked(await writeSourceFile(files, "Form.docx", numberedWord(body)));
    expect(above).toEqual(["Sum insured"]);
    await core.close();
  }, 60_000);

  // protects=ADR-0022: a left-out cell in a table row never attaches its tick boxes, signs or choices to a neighbour cell, while keeping its own line; fails_when=boxesOf, withSigns or isChoice reads a left-out sibling cell
  test("never attaches a left-out table cell's tick box, signs or choices to its neighbour", async () => {
    const secret = "Confidential settlement clause 4.2M";
    const seenAbove: string[] = [];
    const { core, files, coast, press } = await checkedFilesCore(
      FORM.en.facts,
      (text, _n, lines) => {
        if (text === "Yes") seenAbove.push(lines);
        return "supported";
      },
    );
    try {
      const formBytes = wordFile({
        body: table([
          ["Notes", "Choices", "Confirmed"],
          [
            `${box(true)}${run(` ${secret}`)}`,
            `${box(true)}${run(" Yes  ")}${box(false)}${run(" No")}`,
            "Yes",
          ],
        ]),
      });
      const { mindId, client } = await importWordBytes(core, files, formBytes, {
        name: "Questionnaire.docx",
        origin: "own",
      });
      await core.moveToFolder({ mindIds: [mindId], documentIds: [], folderId: coast.id });

      const findParagraph = (needle: string) =>
        [...client.blocks.createTreeWalker(() => true)].find(
          (each): each is Y.XmlElement =>
            each instanceof Y.XmlElement &&
            each.nodeName === "paragraph" &&
            each.toString().includes(needle),
        );
      const tickPara = findParagraph(secret);
      const choicePara = findParagraph(" No");
      const yesPara = findParagraph(">Yes<");
      if (!tickPara || !choicePara || !yesPara) throw new Error("Missing row paragraphs.");

      // Check once while every cell is included so an earlier result stands on the box.
      await press({ kind: "note", mindId });
      expect(seenAbove.join("\n")).toContain(secret);

      // Leave the tick-box and choices cells out of AI context.
      client.doc.transact(() => {
        tickPara.setAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE, false as unknown as string);
        choicePara.setAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE, false as unknown as string);
      });
      await client.settled();

      // Unit contract: neighbour sees no left-out boxes/signs/choices; left-out cell keeps its own line.
      expect(questionBeside({ element: yesPara, from: 0, text: "Yes" }, false)).not.toContain(
        secret,
      );
      expect(withSigns(yesPara, `${INLINE_NODE} ${secret}`)).not.toContain("☒");
      expect(isChoice(yesPara, "Yes")).toBe(false);
      expect(questionBeside({ element: tickPara, from: 0, text: secret }, false)).toContain(
        `☒ ${secret}`,
      );

      // Earlier result beside the now left-out box asks for a new check and rechecks without leaking it.
      const { health } = await countsOf(core, client, mindId, coast.id);
      expect(health.recheck.length).toBeGreaterThan(0);

      seenAbove.length = 0;
      await press({ kind: "note", mindId });
      expect(seenAbove.join("\n")).not.toContain(secret);
      expect(seenAbove.join("\n")).not.toContain("☒ Yes");
    } finally {
      await core.close();
    }
  }, 60_000);
});
