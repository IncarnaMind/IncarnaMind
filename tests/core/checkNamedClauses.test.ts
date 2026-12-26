/**
 * A sentence that names a clause of its own text is checked with what stands there now (#5090): a
 * clause put into a contract's second version gives those after it another number.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  clausesNamed,
  clausesNow,
  clausesOfBlock,
} from "../../src/core/answers/checks/namedClauses";
import { checkedSentences } from "../../src/core/answers/checks/sentences";
import { readClaimCheck } from "../../src/shared/claimChecks";
import { countingCheckOf } from "../../src/shared/markKeys";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { checkedFilesCore, countsOf } from "../helpers/checkedFiles";
import { checkingModel, isCheckRun } from "../helpers/checks";
import { setUpWithDocuments } from "../helpers/citations";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { checkFile } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { editMind, heading, note, readMind, writeMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";
import { clause, numberedWord } from "../helpers/numberedWord";
import { called } from "../helpers/ownRunShared";
import { paragraph, table, tracked, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

const CONTRACTS = [
  {
    language: "en",
    first: [
      "1. Services. The Supplier runs the ferry desk.",
      "2. Fees. Fees are due within 30 days.",
      "3. Confidentiality. Each party keeps the other's papers secret.",
      "4. Notices. Notices are sent by post.",
      "5. Survival. Clauses 3 and 4 continue after this agreement ends.",
    ],
    added: "2. Subcontractors. The Supplier may use subcontractors.",
    names: ["Ferry agreement", "Ferry agreement v2"],
    drawn: ["Services", "Fees", "Confidentiality", "Notices"],
    drawnClaim: "Clause 3 continues after this agreement ends.",
    drawnClause: "3. Confidentiality",
    list: 1,
  },
  {
    language: "zh-CN",
    first: [
      "第一条 服务。供应商负责渡轮服务台。",
      "第二条 费用。费用应在30天内支付。",
      "第三条 保密。双方应对对方的文件保密。",
      "第四条 通知。通知以邮寄方式发出。",
      "第五条 存续。第三条和第四条在本协议终止后继续有效。",
    ],
    added: "第二条 分包。供应商可以使用分包商。",
    names: ["渡轮协议", "渡轮协议 修订稿"],
    drawn: ["服务", "费用", "保密", "通知"],
    drawnClaim: "第三条在本协议终止后继续有效。",
    drawnClause: "第三条 保密",
    list: 2,
  },
] as const;

const SURVIVAL = CONTRACTS[0].first[4].replace("5. Survival. ", "");
const FACTS = "The ferry desk, its fees and its papers. 渡轮服务台的费用和文件。";
const supported = () => "supported";
const word = (lines: readonly string[]) =>
  wordFile({ body: lines.map((l) => paragraph(l)).join("") });
/** The sentences that were given a clause, each with those it was given. */
const given = (clauses: Record<string, string[] | undefined>) =>
  Object.values(clauses).filter((each) => each !== undefined);

/** A contract with a clause put in as its second, those after it renumbered as a person does. */
const renumbered = ({ first, added, language }: (typeof CONTRACTS)[number]) => {
  const one = (at: number) => (language === "en" ? `${at + 1}. ` : `第${"一二三四五六"[at]}条 `);
  const later = [first[0], added, ...first.slice(1)];
  return later.map((line, at) => `${one(at)}${line.replace(/^\S+\s/u, "")}`);
};

describe("a Check on the User's own AI", () => {
  beforeAll(buildAgentShim, 60_000);

  it.each(CONTRACTS)(
    "asks again about the unchanged words once other clauses have those numbers ($language)",
    async (contract) => {
      const { first, names } = contract;
      const { core, files, checked, press, asked } = await checkedFilesCore(FACTS, supported);
      const { document } = await checked(
        await writeSourceFile(files, `${names[0]}.docx`, word(first)),
      );
      expect(given(asked.clauses)).toEqual([[first[2], first[3]]]);
      expect(asked.how[0]).toContain("`clauses`");

      const second = renumbered(contract);
      const [draft] = await addAndProcess(core, [
        await writeSourceFile(files, `${names[1]}.docx`, word(second)),
      ]);
      if (!draft) throw new Error("The draft wasn't added.");
      await core.makeNewVersion({ documentId: document.id, addedId: draft.id });
      await waitForProcessing(core, [document.id]);
      asked.clauses = {};
      await press({ kind: "file", documentId: document.id });
      expect(given(asked.clauses)).toEqual([[second[2], second[3]]]);
      await core.close();
    },
    60_000,
  );

  it.each(CONTRACTS)(
    "gives the number Word draws, and asks again once another clause has it ($language)",
    async ({ list, drawn, drawnClaim, drawnClause, names }) => {
      const { core, files, checked, press, asked } = await checkedFilesCore(FACTS, supported);
      const file = (clauses: readonly string[]) =>
        numberedWord([
          ...clauses.map((text) => clause(text, list, 0, "Heading1")),
          paragraph(drawnClaim),
        ]);
      const { document } = await checked(
        await writeSourceFile(files, `${names[0]}.docx`, file(drawn)),
      );
      expect(asked.clauses[drawnClaim]).toEqual([drawnClause]);

      const [draft] = await addAndProcess(core, [
        await writeSourceFile(
          files,
          `${names[1]}.docx`,
          file([drawn[0], "Pets", ...drawn.slice(1)]),
        ),
      ]);
      if (!draft) throw new Error("The draft wasn't added.");
      await core.makeNewVersion({ documentId: document.id, addedId: draft.id });
      await waitForProcessing(core, [document.id]);
      asked.clauses = {};
      await press({ kind: "file", documentId: document.id });
      expect(asked.clauses[drawnClaim]).toEqual([drawnClause.replace(drawn[2], drawn[1])]);
      await core.close();
    },
    60_000,
  );

  it.each(CONTRACTS)(
    "gives those a table's row names, and its result stands until they change ($language)",
    async (contract) => {
      const { first, names } = contract;
      const { core, files, checked, press, asked } = await checkedFilesCore(FACTS, supported);
      const file = (lines: readonly string[]) => {
        const [, words = ""] = /^\S+ (.*)$/u.exec(first[4]) ?? [];
        const row = [names[0], words.replace("Survival. ", "")];
        return wordFile({
          body: [...lines.map((l) => paragraph(l)), table([["A", "B"], row])].join(""),
        });
      };
      const { document, check, folderId } = await checked(
        await writeSourceFile(files, `${names[0]}.docx`, file(first.slice(0, 4))),
      );
      expect(given(asked.clauses)).toEqual([[first[2], first[3]]]);
      const { health } = await countsOf(core, check, check.targetId, folderId);
      expect(health.recheck).toEqual([]);

      const second = renumbered(contract).slice(0, 5);
      const [draft] = await addAndProcess(core, [
        await writeSourceFile(files, `${names[1]}.docx`, file(second)),
      ]);
      if (!draft) throw new Error("The draft wasn't added.");
      await core.makeNewVersion({ documentId: document.id, addedId: draft.id });
      await waitForProcessing(core, [document.id]);
      asked.clauses = {};
      await press({ kind: "file", documentId: document.id });
      expect(given(asked.clauses)).toEqual([[second[2], second[3]]]);
      await core.close();
    },
    60_000,
  );

  it("gives those of pasted text, and never a deletion", async () => {
    const { core, coast, files, checked, press, asked } = await checkedFilesCore(FACTS, supported);
    const [contract] = CONTRACTS;
    const pasted = await core.saveTextAsDocument({
      name: "Pasted text",
      text: contract.first.join("\n\n"),
      mindId: null,
      conversationId: null,
    });
    await core.assignDocumentGroup(pasted.id, coast.id);
    await waitForProcessing(core, [pasted.id]);
    await press({ kind: "file", documentId: pasted.id });
    expect(given(asked.clauses)).toEqual([[contract.first[2], contract.first[3]]]);

    asked.clauses = {};
    await checked(
      await writeSourceFile(
        files,
        "Tracked.docx",
        wordFile({
          body: [
            paragraph(
              `<w:r><w:t>1. Fees are 40 pounds</w:t></w:r>${tracked("del", 1, "Ada", " or 90")}`,
            ),
            paragraph("The fee in clause 1 is due in May."),
          ].join(""),
        }),
      ),
    );
    expect(given(asked.clauses)).toEqual([["1. Fees are 40 pounds"]]);
    await core.close();
  }, 60_000);

  it("gives those of a Note, and says a result needs a new check once a clause it names changes", async () => {
    const { core, coast, press, asked } = await checkedFilesCore(FACTS, supported);
    const [contract] = CONTRACTS;
    const mind = await core.createMind({ title: "Ferry", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      contract.first.map((line) => note(line)),
    );
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    expect(given(asked.clauses)).toEqual([[contract.first[2], contract.first[3]]]);

    const changed = "3. Subcontractors. The Supplier may use subcontractors.";
    editMind(client, (blocks) => blocks.map((each, at) => (at === 2 ? note(changed) : each)));
    await client.settled();
    asked.sentences.length = 0;
    const { health } = await countsOf(core, client, mind.id, coast.id);
    expect(health.recheck).toHaveLength(1);
    await press({ kind: "note", mindId: mind.id });
    expect(asked.sentences.at(-1)).toBe(SURVIVAL);
    expect(asked.clauses[SURVIVAL]).toEqual([changed, contract.first[3]]);

    asked.clauses = {};
    asked.textEnds.length = 0;
    const blockId = String(readMind(client).child(4).attrs.id);
    await core.checkSentences({
      requestId: randomUUID(),
      mindId: mind.id,
      action: "check-against-documents",
      from: { blockId, offset: 20 },
      to: { blockId, offset: 25 },
    });
    expect(asked.clauses).toEqual({ [SURVIVAL]: [changed, contract.first[3]] });
    expect(asked.textEnds).toEqual([undefined]);
    await core.close();
  }, 60_000);

  // protects=a sentence checked while its named clause is absent is offered for a new check only when that clause appears; fails_when=adding the named clause leaves the old verdict standing, or another clause changes it.
  it("asks again when a missing named clause is added, but not for another clause", async () => {
    const { core, coast, press } = await checkedFilesCore("Fees are due in May.", supported);
    const mind = await core.createMind({ title: "Agreement", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Under clause 3, fees are due in May.")]);
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    expect(checkedSentences(client.blocks)[0]?.check.judgedWith?.clauses).toBe("none");
    expect((await countsOf(core, client, mind.id, coast.id)).health.recheck).toHaveLength(0);
    editMind(client, (blocks) => [...blocks, note("4. Fees are due in April.")]);
    await client.settled();
    expect((await countsOf(core, client, mind.id, coast.id)).health.recheck).toHaveLength(0);
    editMind(client, (blocks) => [...blocks, note("3. Fees are due in June.")]);
    await client.settled();
    expect((await countsOf(core, client, mind.id, coast.id)).health.recheck).toHaveLength(1);
    await core.close();
  }, 60_000);

  // protects=an older result without a clause record stays as it was when a clause is added; fails_when=an update makes that old result ask for a new check.
  it("keeps an older result with no clause record when a named clause is added", async () => {
    const { core, coast, press } = await checkedFilesCore("Fees are due in May.", supported);
    const mind = await core.createMind({ title: "Agreement", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Under clause 3, fees are due in May.")]);
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    client.doc.transact(() => {
      const paragraph = client.blocks.get(0);
      const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
      if (!(text instanceof Y.XmlText)) throw new Error("The Note has no sentence.");
      let offset = 0;
      for (const run of text.toDelta() as {
        insert: unknown;
        attributes?: Record<string, unknown>;
      }[]) {
        const length = typeof run.insert === "string" ? run.insert.length : 1;
        const key = countingCheckOf(run.attributes)?.key;
        const check = key ? readClaimCheck(run.attributes?.[key]) : null;
        if (key && check?.judgedWith) {
          const { clauses: _clauses, ...judgedWith } = check.judgedWith;
          text.format(offset, length, { [key]: { ...check, judgedWith } });
        }
        offset += length;
      }
    });
    await client.settled();
    expect(checkedSentences(client.blocks)[0]?.check.judgedWith?.clauses).toBeUndefined();
    editMind(client, (blocks) => [...blocks, note("3. Fees are due in June.")]);
    await client.settled();
    expect((await countsOf(core, client, mind.id, coast.id)).health.recheck).toHaveLength(0);
    await core.close();
  }, 60_000);

  // protects=a sentence naming no clause carries no clause record; fails_when=an unrelated clause becomes part of what its result stands on.
  it("records no clause for a sentence that names none", async () => {
    const { core, coast, press } = await checkedFilesCore("Fees are due in May.", supported);
    const mind = await core.createMind({ title: "Agreement", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Fees are due in May.")]);
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    expect(checkedSentences(client.blocks)[0]?.check.judgedWith?.clauses).toBeUndefined();
    await core.close();
  }, 60_000);

  it("gives a connected AI's own check those of the Note it wrote", async () => {
    const { core, coast } = await checkedFilesCore(FACTS, supported);
    const { launch } = await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [coast.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const { first } = CONTRACTS[1];
    const made = await called(agent, "create_mind", {
      title: "渡轮协议",
      folderId: coast.id,
      markdown: first.join("\n\n"),
    });
    const { mindId } = made.given as { mindId?: string };
    const { given: task } = await called(agent, "check_mind_yourself", { mindId });
    expect(task.sentences?.flatMap(({ clauses }) => (clauses ? [clauses] : []))).toEqual([
      [first[2], first[3]],
    ]);
    await agent.close();
    await core.close();
  }, 60_000);

  it("takes no list's item for a clause in a Note whose headings lost the numbers Word drew", async () => {
    const { core, coast, files, press, asked } = await checkedFilesCore(FACTS, supported);
    const steps = ["Berths are booked.", "Lamps are lit.", "Ropes are checked."];
    const items = steps.map((text) => clause(text, 1));
    const claim = CONTRACTS[0].drawnClaim;
    const imported = async (name: string, body: string[]) => {
      const { mindId } = await importWordBytes(core, files, numberedWord(body), {
        name,
        origin: "own",
        folderId: coast.id,
      });
      asked.clauses = {};
      await press({ kind: "note", mindId });
      return asked.clauses[claim];
    };
    const headings = CONTRACTS[0].drawn.map((text) => clause(text, 2, 0, "Heading1"));
    expect(await imported("Steps.docx", [...items, paragraph(claim)])).toEqual([`3. ${steps[2]}`]);
    expect(await imported("Agreement.docx", [...headings, ...items, paragraph(claim)])).toBe(
      undefined,
    );
    await core.close();
  }, 60_000);

  it("says nothing of clauses to a check whose sentences name none", async () => {
    const { core, files, checked, asked } = await checkedFilesCore(FACTS, supported);
    await checked(await writeSourceFile(files, "Fees.docx", word(CONTRACTS[0].first.slice(0, 4))));
    expect(given(asked.clauses)).toEqual([]);
    expect(asked.how[0]).not.toContain("`clauses`");
    await core.close();
  }, 60_000);
});

describe("a check with IncarnaMind's own model", () => {
  const [contract] = CONTRACTS;
  const blocks = () => [heading(1, "Ferry"), ...contract.first.map((line) => note(line))];

  const PLANS = { [SURVIVAL]: {}, "Fees are due within 30 days.": {} };

  async function start(plans: Parameters<typeof checkingModel>[0] = PLANS) {
    const calls: ModelCall[] = [];
    const { core, client, mind } = await setUpWithDocuments(checkingModel(plans, calls), [
      { name: "Ferry.md", contents: FACTS },
    ]);
    const written = blocks();
    writeMind(client, written);
    await client.settled();
    const promptOf = (words: string) =>
      calls.find((call) => isCheckRun(call) && call.prompt.includes(`${words}\n</sentence>`))
        ?.prompt;
    return { core, client, mind, promptOf, last: written.at(-1)?.attrs?.id as string };
  }
  const toldIn = (prompt = "") => /<clauses>\n([\s\S]*?)\n<\/clauses>/u.exec(prompt)?.[1];

  it("is given them in a check of the whole Note", async () => {
    const { core, mind, promptOf } = await start();
    await core.checkMind({ requestId: randomUUID(), mindId: mind.id, mode: "all" });
    expect(toldIn(promptOf("continue after this agreement ends."))).toBe(
      `${contract.first[2]}\n${contract.first[3]}`,
    );
    expect(promptOf("Fees are due within 30 days.")).not.toContain("clauses>");
  }, 60_000);

  it("is given those a file's table row names, and its result stands", async () => {
    const words = SURVIVAL;
    const { core, promptOf } = await start({ [`Survival — ${words}`]: {} });
    const { id: folderId } = await core.createLibraryGroup({ name: "Coast", description: "" });
    const [file] = await addAndProcess(core, [
      await writeSourceFile(
        await createSourceFolder(),
        "Agreement.docx",
        wordFile({
          body: [
            ...contract.first.slice(0, 4).map((line) => paragraph(line)),
            table([["Survival", words]]),
          ].join(""),
        }),
      ),
    ]);
    if (!file) throw new Error("The file wasn't added.");
    for (const { id } of await core.listDocuments()) await core.assignDocumentGroup(id, folderId);
    const { client } = await checkFile(core, file.id);
    if (!client) throw new Error("The file wasn't checked.");
    expect(toldIn(promptOf(words))).toBe(`${contract.first[2]}\n${contract.first[3]}`);
    const { health } = await countsOf(core, client, client.targetId, folderId);
    expect(health.recheck).toEqual([]);
  }, 60_000);

  it("is given them, and not how the Note begins and ends, in a check of one sentence", async () => {
    const { core, mind, promptOf, last } = await start();
    await core.checkSentences({
      requestId: randomUUID(),
      mindId: mind.id,
      action: "check-against-documents",
      from: { blockId: last, offset: 20 },
      to: { blockId: last, offset: 25 },
    });
    const prompt = promptOf("continue after this agreement ends.");
    expect(toldIn(prompt)).toBe(`${contract.first[2]}\n${contract.first[3]}`);
    expect(prompt).not.toContain("text-ends>");
  }, 60_000);

  it("asks for a new check when a clause was changed while the sentence's check ran", async () => {
    const reached = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const { core, client, mind, last } = await start({
      [SURVIVAL]: {
        reply: {
          text: "Verdict: unsupported\nEvidence: []",
          pause: { after: 3, until: go.promise, reached: reached.resolve },
        },
      },
    });
    const running = core.checkSentences({
      requestId: randomUUID(),
      mindId: mind.id,
      action: "check-against-documents",
      from: { blockId: last, offset: 20 },
      to: { blockId: last, offset: 25 },
    });
    await reached.promise;
    const changed = note("3. Subcontractors. The Supplier may use subcontractors.");
    editMind(client, (written) => written.map((each, at) => (at === 3 ? changed : each)));
    await client.settled();
    go.resolve();
    await running;
    const { health } = await countsOf(core, client, mind.id, String(mind.folderId));
    expect(health.recheck).toHaveLength(1);
  }, 60_000);
});

describe("the clauses a sentence is given", () => {
  // protects=a result judged on a whole row notices its previously absent clause once added even when the first cell names none; fails_when=the first cell's empty digest hides the new clause.
  it("notices a clause added to a whole row", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment("prosemirror");
    const row = "Fees Under clause 3, payable in May.";
    writeMind({ doc, blocks }, [note("Fees"), note("Under clause 3, payable in May.")]);
    expect(clausesNow({ clauses: "none" }, blocks, "Fees", () => row).clauses).toBe("none");
    writeMind({ doc, blocks }, [
      note("Fees"),
      note("Under clause 3, payable in May."),
      note("3. Fees are due in June."),
    ]);
    expect(clausesNow({ clauses: "none" }, blocks, "Fees", () => row).clauses).not.toBe("none");
    doc.destroy();
  });
  const at = (sentence: string, blocks: JSONContent[]) => {
    const doc = new Y.Doc();
    const client = { doc, blocks: doc.getXmlFragment("prosemirror") };
    writeMind(client, [...blocks, note(sentence)]);
    return clausesNamed(client.blocks, sentence);
  };
  const list = (attrs: Record<string, unknown>, ...items: string[]): JSONContent => ({
    type: "orderedList",
    attrs,
    content: items.map((text) => ({ type: "listItem", content: [note(text)] })),
  });

  it("are read from the numbers a Note's lists draw", () => {
    expect(at("Clause 2 applies.", [list({}, "Berths", "Lamps")])).toEqual(["2. Lamps"]);
    expect(at("第二条适用。", [list({ numbering: "chinese" }, "泊位", "灯具")])).toEqual([
      "二、 灯具",
    ]);
  });

  it("are none for a number the text doesn't have, has twice, or gives another document", () => {
    const text = [note("4. Fees. Paid monthly."), note("5. Term. One year.")];
    expect(at("Clause 6 applies.", text)).toEqual([]);
    expect(at("Clause 4 applies.", [...text, note("4. Pets. None.")])).toEqual([]);
    expect(at("Clause 4 of the framework contract applies.", text)).toEqual([]);
    expect(at("Clause 5 applies.", text)).toEqual(["5. Term. One year."]);
  });

  it("are the clause, not its line of the contents", () => {
    expect(
      at("Clause 4 applies.", [note("4. Fees ........ 7"), note("4. Fees. Paid monthly.")]),
    ).toEqual(["4. Fees. Paid monthly."]);
  });

  it("go on to the next line where a number stands alone", () => {
    expect(at("第四条适用。", [note("第四条"), note("双方应当保密。")])).toEqual([
      "第四条 双方应当保密。",
    ]);
  });

  it("are five at most, each cut between words", () => {
    const long = Array.from({ length: 8 }, (_, n) => note(`${n + 1}. ${"harbour ".repeat(40)}`));
    const told = at("Clauses 1 to 8 apply.", long);
    expect(told).toHaveLength(5);
    for (const each of told) {
      expect(each.length).toBeLessThanOrEqual(151);
      expect(each).toMatch(/harbour…$/u);
    }
  });

  it("tell a report from an older one by every clause its Block names, past the five of a sentence", () => {
    const client = { doc: new Y.Doc() };
    const blocks = client.doc.getXmlFragment("prosemirror");
    const numbers = [1, 2, 3, 4, 5, 6];
    writeMind({ ...client, blocks }, [
      ...numbers.map((n) => note(`${n}. Term ${n}.`)),
      note(numbers.map((n) => `Clause ${n} applies.`).join(" ")),
    ]);
    const named = blocks.get(6) as Y.XmlElement;
    expect(clausesOfBlock(named).clauses).toEqual(numbers.map((n) => `${n}. Term ${n}.`));
  });

  it("are those of the sentence's own tab", () => {
    const tab = (title: string): JSONContent => ({
      type: "noteTab",
      attrs: { id: randomUUID(), title },
    });
    expect(
      at("Clause 1 applies.", [tab("Old"), note("1. Pets."), tab("New"), note("1. Fees are due.")]),
    ).toEqual(["1. Fees are due."]);
  });

  it("never include what the check doesn't read, nor the sentence's own clause", () => {
    expect(at("Clause 1 applies.", [note("1. Private fees.", { off: true })])).toEqual([]);
    expect(at("8. Under clause 8 nothing is due.", [])).toEqual([]);
  });
});
