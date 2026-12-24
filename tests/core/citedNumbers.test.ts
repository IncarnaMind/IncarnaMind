/**
 * A sentence that cites by number is checked with the entry of its own reference list that the
 * number stands for (#5143), also when Zotero, EndNote or Word itself wrote the list.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { checkedSentences } from "../../src/core/answers/checks/sentences";
import {
  listBlocksOf as coreListBlocksOf,
  referenceList,
} from "../../src/core/referenceChecks/list";
import { listBlocksOf } from "../../src/renderer/src/editor/referenceBlocks";
import { numbersCited } from "../../src/shared/citedNumbers";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { checkedFilesCore, countsOf } from "../helpers/checkedFiles";
import {
  citedBy,
  contentsControl,
  fieldOver,
  LIST_FIELDS,
  listControl,
} from "../helpers/citationFields";
import { writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, heading, note, readMind, writeMind } from "../helpers/minds";
import { clause, numberedWord } from "../helpers/numberedWord";
import { called } from "../helpers/ownRunShared";
import { paragraph, run, table, wordFile } from "../helpers/word";

const DRAFTS = [
  {
    language: "en",
    facts:
      "Ferry use fell by 14% in Harwich after the fare rose, and the harbour desk closed early.",
    claim: "Ferry use fell by 14% after the fare rose",
    title: "References",
    list: [
      "Okafor, C., & Lind, M. (2021). Ferry fares and commuters. Harbour Studies, 14(2), 101–104.",
      "Brandt, J. (2019). A winter of higher fares. Coast Review, 8(1), 12–15.",
      "Sato, H., & Whitfield, D. (2020). Weekly timetables by phone. Coast Review, 9(1), 33–36.",
    ],
  },
  {
    language: "zh-CN",
    facts: "票价上涨后，哈里奇的渡轮乘客减少了14%，港口服务台提前关门。",
    claim: "票价上涨后，渡轮乘客减少了14%",
    title: "参考文献",
    list: [
      "张伟, 李静. 渡轮票价与通勤者[J]. 港口研究, 2021(2): 21-24.",
      "吴芳. 票价上涨后的冬天[J]. 海岸评论, 2019(1): 12-15.",
      "陈晨, 周涛. 手机上的每周时刻表[J]. 海岸评论, 2020(3): 33-36.",
    ],
  },
] as const;
type Draft = (typeof DRAFTS)[number];

const supported = () => "supported";
const numbered = (list: readonly string[]) => list.map((entry, at) => `[${at + 1}] ${entry}`);
const draftOf = ({ claim, title }: Draft, cited: string, list: string) =>
  wordFile({
    body: [
      paragraph(`${run(claim)}${cited}${run(".")}`),
      paragraph(title, { style: "Heading1" }),
      list,
    ].join(""),
  });

describe("a check on the User's own AI", () => {
  beforeAll(buildAgentShim, 60_000);

  it.each(
    DRAFTS.flatMap((draft) =>
      Object.entries(LIST_FIELDS).map(([program, field]) => ({ ...draft, program, field })),
    ),
  )(
    "reads a list $program wrote: gives the entry a number means and asks about each ($language)",
    async ({ program, field, ...draft }) => {
      const { core, files, checked, asked } = await checkedFilesCore(draft.facts, supported);
      const list = fieldOver(field, [...numbered(draft.list), ""]);
      const { check } = await checked(
        await writeSourceFile(
          files,
          "Draft.docx",
          draftOf(
            draft as Draft,
            citedBy("ADDIN CITE", "[2]"),
            program === "Word" ? listControl(`${paragraph("References")}${list}`) : list,
          ),
        ),
      );
      expect(asked.numbers).toEqual({ 2: draft.list[1] });
      expect(asked.how[0]).toContain("`citedNumbers`");
      expect(asked.references).toEqual(program === "Word" ? [] : numbered(draft.list));
      const sent = referenceList(check.blocks).map(({ text }) => text);
      expect(sent).toEqual(numbered(draft.list));
      const kept = coreListBlocksOf(check.blocks).filter((block) => block.kept);
      expect(listBlocksOf(readMind(check)).filter((block) => block.kept)).toEqual(kept);
      await core.close();
    },
    60_000,
  );

  it.each(DRAFTS)(
    "opens out a range, reads raised figures, and the numbers Word draws ($language)",
    async (draft) => {
      const { core, files, checked, asked } = await checkedFilesCore(draft.facts, supported);
      const raised = run("1–3", { vertical: "superscript" });
      await checked(
        await writeSourceFile(
          files,
          "Draft.docx",
          numberedWord([
            paragraph(`${run(`${draft.claim}.`)}${raised}`),
            paragraph(draft.title, { style: "Heading1" }),
            ...draft.list.map((entry) => clause(entry, 1)),
          ]),
        ),
      );
      expect(asked.numbers).toEqual({ 1: draft.list[0], 2: draft.list[1], 3: draft.list[2] });
      await core.close();
    },
    60_000,
  );

  it("says nothing where the numbers start again in each chapter, nor of authors and years", async () => {
    const { core, files, checked, asked } = await checkedFilesCore(DRAFTS[0].facts, supported);
    const { claim, title, list } = DRAFTS[0];
    const chapter = (entries: readonly string[]) => [
      paragraph(`${claim} [1].`),
      paragraph(title, { style: "Heading1" }),
      ...numbered(entries).map((entry) => paragraph(entry)),
    ];
    const word = (body: readonly string[]) => wordFile({ body: body.join("") });
    await checked(
      await writeSourceFile(
        files,
        "Thesis.docx",
        word([...chapter(list.slice(0, 2)), ...chapter(list.slice(1))]),
      ),
    );
    await checked(
      await writeSourceFile(
        files,
        "Review.docx",
        word([
          paragraph(`${claim} (Brandt, 2019).`),
          paragraph(title, { style: "Heading1" }),
          ...list.map((entry) => paragraph(entry)),
        ]),
      ),
    );
    expect(asked.numbers).toEqual({});
    expect(asked.how.some((how) => how.includes("citedNumbers"))).toBe(false);
    await core.close();
  }, 60_000);

  it("reads no line of a table of contents as an entry, whichever way Word keeps it", async () => {
    const { core, files, checked, asked } = await checkedFilesCore(DRAFTS[0].facts, supported);
    const { claim, title, list } = DRAFTS[0];
    const contents = fieldOver('TOC \\o "1-3" \\h', [
      "1 Ferries in 2021",
      "2 Results",
      "References",
    ]);
    const { check } = await checked(
      await writeSourceFile(
        files,
        "Draft.docx",
        wordFile({
          body: [
            contents,
            contentsControl(contents),
            paragraph(`${claim} [2].`),
            paragraph(title, { style: "Heading1" }),
            fieldOver(LIST_FIELDS.Zotero, numbered(list)),
          ].join(""),
        }),
      ),
    );
    expect(asked.references).toEqual(numbered(list));
    expect(referenceList(check.blocks).map(({ text }) => text)).toEqual(numbered(list));
    expect(asked.numbers).toEqual({ 2: list[1] });
    await core.close();
  }, 60_000);

  it.each(DRAFTS)(
    "asks for a new check of a Note's sentence once its number means another paper ($language)",
    async ({ facts, claim, title, list }) => {
      const { core, coast, press, asked } = await checkedFilesCore(facts, supported);
      const mind = await core.createMind({ title: "Ferry", folderId: coast.id });
      const client = await connectToMind(core, mind.id);
      const sentence = `${claim} [2].`;
      writeMind(client, [
        note(sentence),
        heading(1, title),
        ...numbered(list).map((entry) => note(entry)),
      ]);
      await client.settled();
      await press({ kind: "note", mindId: mind.id });
      expect(asked.numbers).toEqual({ 2: list[1] });
      const rechecks = async () => (await countsOf(core, client, mind.id, coast.id)).health.recheck;
      expect(await rechecks()).toEqual([]);

      const change = (at: number, words: string) =>
        editMind(client, (blocks) => blocks.map((each, k) => (k === at ? note(words) : each)));
      change(4, `[3] ${list[0]}`);
      expect(await rechecks()).toEqual([]);
      change(3, `[2] ${list[2]}`);
      expect(await rechecks()).toHaveLength(1);
      asked.sentences.length = 0;
      await press({ kind: "note", mindId: mind.id });
      expect(asked.sentences).toContain(sentence);
      expect(asked.numbers[2]).toBe(list[2]);
      await core.close();
    },
    60_000,
  );

  it("sends no entry the User left out of what a model is sent", async () => {
    const { facts, claim, title, list } = DRAFTS[0];
    const { core, coast, press, asked } = await checkedFilesCore(facts, supported);
    const mind = await core.createMind({ title: "Ferry", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      note(`${claim} [1][2].`),
      heading(1, title),
      ...numbered(list).map((entry, at) => note(entry, { off: at === 1 })),
    ]);
    await client.settled();
    await press({ kind: "note", mindId: mind.id });
    expect(asked.numbers).toEqual({ 1: list[0] });
    await core.close();
  }, 60_000);

  it("keeps what the numbers of a whole row stood for, whichever cell cites them", async () => {
    const { facts, title, list } = DRAFTS[0];
    const { core, files, checked, asked } = await checkedFilesCore(facts, supported);
    const { check } = await checked(
      await writeSourceFile(
        files,
        "Table.docx",
        wordFile({
          body: [
            table([
              ["Port", "Change in use", "Reported by"],
              ["Harwich", "fell by 14%", "Brandt [2]"],
            ]),
            paragraph(title, { style: "Heading1" }),
            ...numbered(list).map((entry) => paragraph(entry)),
          ].join(""),
        }),
      ),
    );
    expect(asked.numbers).toEqual({ 2: list[1] });
    const row = checkedSentences(check.blocks).find(({ sentence }) => sentence === "Harwich");
    expect(row?.check.judgedWith?.numbers).toEqual(expect.any(String));
    await core.close();
  }, 60_000);

  it("gives a connected AI those of the Note it checks in chat", async () => {
    const { core, coast } = await checkedFilesCore(DRAFTS[1].facts, supported);
    const { claim, title, list } = DRAFTS[1];
    const { launch } = await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [coast.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const made = await called(agent, "create_mind", {
      title: "渡轮",
      folderId: coast.id,
      markdown: [`${claim}[2]。`, `## ${title}`, ...numbered(list)].join("\n\n"),
    });
    const { mindId } = made.given as { mindId?: string };
    const { given } = await called(agent, "check_mind_yourself", { mindId });
    expect(given.citedNumbers).toEqual([{ number: 2, entry: list[1] }]);
    await agent.close();
    await core.close();
  }, 60_000);
});

describe("the numbers a sentence cites", () => {
  it.each([
    ["Use fell by 9% [14].", [14]],
    ["Use fell in most trials [3, 5–7].", [3, 5, 6, 7]],
    ["Use fell [3]–[5], [9].", [3, 4, 5, 9]],
    ["Use fell [12, p. 47].", [12]],
    ["Use fell [1][2], [3] [4].", [1, 2, 3, 4]],
    ["Use fell in the winter.¹⁹⁹⁹", []],
    ["用电量下降8.6%［2］。", [2]],
    ["多项研究【4-6】和[1，3]。", [1, 3, 4, 5, 6]],
    ["Use fell by 9%.³", [3]],
    ["Use fell in Leeds²,⁵⁻⁷ and Bremen.", [2, 5, 6, 7]],
    ["张伟等² 发现，用电量下降。", [2]],
    ["A flat of 40 m², or 300 square metres².", []],
    ["The model fits well (R² = 0.9), 10² homes.", []],
    ["The fall was 5% (95% CI [2, 8]).", []],
    ["Scores were scaled to [0, 1].", []],
    ["Okafor and Lind [2021] found it in 1,204 homes (3).", []],
  ])("%s", (text, numbers) => {
    expect(numbersCited(text)).toEqual(numbers);
  });
});
