/**
 * A checked file is never its own source (#5070): no Tool of its check gives its words out, and an
 * answer resting on them is asked again, then not checked. The runner stands in for the User's AI.
 */
import { beforeAll, describe, expect, test } from "vitest";
import type { Core, Document } from "../../src/core";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import {
  type Agent,
  called,
  citeOf,
  mindIdOf,
  type RunRequest,
  runner,
} from "../helpers/ownRunShared";
import { paragraph, wordFile } from "../helpers/word";

type Language = "en" | "zh";

interface Case {
  contract: string;
  draft: string;
  /** Each sentence of the contract, and the words of another file it rests on. */
  terms: readonly (readonly [string, string])[];
  /** Clauses the contract shares with its draft alone. */
  clauses: readonly string[];
  changed: string;
  query: string;
  phrase: string;
  refused: RegExp;
  leftOut: RegExp;
}

const CASES: Record<Language, Case> = {
  zh: {
    contract: "预约系统开发合同（定稿）",
    draft: "预约系统开发合同（初稿）",
    terms: [
      [
        "合同总价为人民币 486,000 元，含全部税费。",
        "我公司确认成交，成交金额为人民币 486,000 元。",
      ],
      [
        "乙方应当在合同签订后九十日内完成系统上线。",
        "成交单位须于签约之日起九十日内完成系统上线。",
      ],
      ["甲方收到发票后 15 个工作日内付款。", "采购人在收到发票后 15 个工作日内支付款项。"],
      ["质量保证期为 24 个月，自验收合格之日起算。", "质量保证期自验收合格之日起不少于 24 个月。"],
    ],
    clauses: [
      "乙方应当指派一名项目经理负责日常联系，更换项目经理须提前十日书面通知甲方。",
      "双方对履行本合同过程中知悉的对方商业秘密负有保密义务，合同终止后继续有效。",
      "因不可抗力不能履行合同的一方应当及时通知对方，并在合理期限内提供证明。",
      "本合同争议由双方协商解决，协商不成的，向甲方所在地人民法院提起诉讼。",
    ],
    changed: "乙方应当每周提交一次书面进度报告。",
    query: "合同总价 486,000 元",
    phrase: "15 个工作日内",
    refused: /不能给自己作依据/,
    leftOut: /不参与这次核对/,
  },
  en: {
    contract: "Booking System Contract final",
    draft: "Booking System Contract first draft",
    terms: [
      [
        "The total price is 486,000 pounds including tax.",
        "We accept your offer of 486,000 pounds.",
      ],
      [
        "The Supplier shall go live within 90 days of signing.",
        "The system goes live no later than 90 days after signing.",
      ],
      [
        "The Client pays within 15 working days of an invoice.",
        "Buyers settle an invoice within 15 working days.",
      ],
      [
        "The warranty lasts 24 months from acceptance.",
        "Every warranty runs for 24 months or more.",
      ],
    ],
    clauses: [
      "The Supplier shall name one project manager and give ten days of notice before replacing them.",
      "Each party shall keep the other party's confidential information secret after this contract ends.",
      "A party prevented by an event beyond its control shall tell the other party without delay.",
      "The parties shall try to settle any dispute between them before either of them goes to court.",
    ],
    changed: "The Supplier shall send a written progress report every week.",
    query: "total price 486,000 pounds",
    phrase: "within 15 working days",
    refused: /can’t support itself/,
    leftOut: /is left out of this check/,
  },
};

const LANGUAGES: readonly Language[] = ["zh", "en"];

const word = (lines: readonly string[]) =>
  wordFile({ body: lines.map((line) => paragraph(line)).join("") });

type Act = (agent: Agent, request: RunRequest, world: World) => Promise<void>;

interface World {
  core: Core;
  contract: Document;
  draft: Document;
  award: Document;
  frame: Document;
  /** What a conversation read of each before the check, with the handles it cites them by. */
  read: ReadonlyMap<string, { text: string; passageId: string }>;
}

/** The contract beside the two files it follows and its own first draft, all in one Folder. */
async function setUp(language: Language, act: Act) {
  const { contract, draft, terms, clauses, changed } = CASES[language];
  let world: World | null = null;
  const failed: unknown[] = [];
  const run = runner(async (agent, request) => {
    if (!world) throw new Error("The check began before its files were read.");
    try {
      await act(agent, request, world);
    } catch (error) {
      failed.push(error);
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: run.adapter },
    { modelSetUp: false },
  );
  await core.updateSettings({ user: { language: language === "zh" ? "zh-CN" : "en" } });
  const sources = await createSourceFolder();
  const own = terms.map(([sentence]) => sentence);
  const backs = terms.map(([, source]) => source);
  const documents = await addAndProcess(
    core,
    await Promise.all([
      writeSourceFile(sources, `${contract}.docx`, word([...own, ...clauses, changed])),
      writeSourceFile(sources, `${draft}.docx`, word([...own, ...clauses.slice(2)])),
      writeSourceFile(sources, "Award LJ-0817.md", backs.slice(0, 2).join("\n\n")),
      writeSourceFile(sources, "Framework.md", backs.slice(2).join("\n\n")),
    ]),
  );
  const [first, second, award, frame] = documents;
  if (!first || !second || !award || !frame) throw new Error("Not every file was added.");
  const folder = await core.createLibraryGroup({ name: "Contract", description: "" });
  for (const each of documents) await core.assignDocumentGroup(each.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "The User's AI",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const reader = await connectLegacyAgent(launch);
  const read = new Map<string, { text: string; passageId: string }>();
  for (const { id } of documents) {
    const { text } = await called(reader, "read_passages", { documentId: id, cited: true });
    const { passages } = JSON.parse(text) as { passages: { text: string; passageId: string }[] };
    read.set(id, {
      text: passages.map((each) => each.text).join("\n"),
      passageId: passages[0]?.passageId ?? "",
    });
  }
  world = { core, contract: first, draft: second, award, frame, read };
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const check = async () => {
    const before = ends.length;
    const start = await core.checkItem({ item: { kind: "file", documentId: first.id } });
    expect(start.kind).toBe("own-ai");
    await expect.poll(() => ends.length, { timeout: 60_000 }).toBe(before + 1);
    expect(failed).toEqual([]);
    const client = await connectToFileCheck(core, first.id);
    return new Map(
      claimSpans(readMind(client), null).map(({ check: result }) => [result.text, result]),
    );
  };
  const checkDraft = () =>
    core.checkItem({ item: { kind: "file", documentId: second.id }, pairingId: "none" });
  return { ...world, reader, check, checkDraft };
}

const cite = (world: World, document: Document, words: string): string => {
  const handle = citeOf(world.read.get(document.id)?.text ?? "", words);
  if (!handle) throw new Error(`${document.name} gave no handle before “${words}”.`);
  return handle;
};

type Answer = { verdict: string; cites: string[] } | null;

/**
 * Judges every sentence the run is given with `answer`, null being Not found, and those the report
 * sends back once more with `again`. Returns what each report said.
 */
async function judge(
  agent: Agent,
  request: RunRequest,
  { refused }: Case,
  answer: (sentence: string) => Answer,
  again = answer,
): Promise<string[]> {
  const mindId = mindIdOf(request);
  const reports: string[] = [];
  let { given } = await called(agent, "check_mind_yourself", { mindId });
  while (given.task && given.sentences?.length) {
    const { task, sentences } = given;
    const report = (how: typeof answer, only: (sentence: string) => boolean) =>
      called(agent, "report_check", {
        mindId,
        task,
        results: sentences
          .filter(({ text }) => only(text))
          .map(({ n, text }) => ({
            n,
            explanation: "Read beside it.",
            ...(how(text) ?? { verdict: "not found", cites: [] }),
          })),
      });
    let call = await report(answer, () => true);
    reports.push(call.text);
    if (refused.test(call.text)) {
      call = await report(again, (sentence) => answer(sentence) !== null);
      reports.push(call.text);
    }
    given = call.given;
  }
  return reports;
}

const LONG = 180_000;

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

describe("a checked file is never its own source (#5070)", () => {
  // protects=nothing the check's Tools return holds a word of the file being checked, whichever way it is asked for; fails_when=one Tool, or one way of naming the file, gives its text or a handle for it
  test.each(LANGUAGES)(
    "no Tool of its check gives its words out (%s)",
    async (language) => {
      const { terms, query, phrase, leftOut } = CASES[language];
      const own = terms.map(([sentence]) => sentence);
      const said: Record<string, { text: string; refused: boolean }> = {};
      const world = await setUp(language, async (agent, request, { contract, read }) => {
        const passageId = read.get(contract.id)?.passageId ?? "";
        const tries: Record<string, [string, Record<string, unknown>]> = {
          search: ["search", { query, cited: true }],
          itsOwnWords: ["search", { query: own[0], cited: true }],
          phrases: ["search", { phrases: [phrase] }],
          byId: ["read_passages", { documentId: contract.id, cited: true }],
          byName: ["read_passages", { documentId: contract.name }],
          together: ["read_passages", { documentIds: [contract.id] }],
          passage: ["read_passages", { passageId, around: 2 }],
          passages: ["read_passages", { passageIds: [passageId] }],
          cite: ["cite", { citations: [{ passageId, quote: own[0] }] }],
        };
        await called(agent, "check_mind_yourself", { mindId: mindIdOf(request) });
        for (const [name, [tool, args]] of Object.entries(tries)) {
          said[name] = await called(agent, tool, args);
        }
      });
      await world.checkDraft();
      await world.check();

      for (const name of ["search", "itsOwnWords", "phrases"]) {
        expect(said[name]?.refused, `${name}: ${said[name]?.text}`).toBe(false);
        expect(said[name]?.text).toMatch(/Award|Framework/);
        expect(said[name]?.text).not.toContain(world.contract.id);
        for (const sentence of own) expect(said[name]?.text).not.toContain(sentence);
      }
      for (const name of ["byId", "byName", "together", "passage", "passages", "cite"]) {
        expect(said[name]?.text, name).toMatch(leftOut);
        for (const sentence of own.slice(1)) expect(said[name]?.text).not.toContain(sentence);
      }

      const after = await called(world.reader, "read_passages", { documentId: world.contract.id });
      expect(after.text).toContain(own[0]);
    },
    LONG,
  );

  // protects=an answer whose only Citations are the checked file's own lines is refused in plain words and answered again from the other files; fails_when=its Citations are dropped and the sentence is Not found, or it stays Supported by itself
  test.each(LANGUAGES)(
    "an answer that cites only the file itself is asked again, and answered from the others (%s)",
    async (language) => {
      const { terms, refused } = CASES[language];
      const reports: string[] = [];
      const world = await setUp(language, async (agent, request, at) => {
        const resting = (on: (term: number) => [Document, string]) => (sentence: string) => {
          const term = terms.findIndex(([own]) => own === sentence);
          return term < 0 ? null : { verdict: "supported", cites: [cite(at, ...on(term))] };
        };
        reports.push(
          ...(await judge(
            agent,
            request,
            CASES[language],
            resting((term) => [at.contract, terms[term]?.[0] ?? ""]),
            resting((term) => [term < 2 ? at.award : at.frame, terms[term]?.[1] ?? ""]),
          )),
        );
      });
      const marks = await world.check();

      expect(reports[0]).toMatch(refused);
      terms.forEach(([sentence, source], n) => {
        expect(marks.get(sentence)).toMatchObject({
          state: "supported",
          evidence: { documentId: (n < 2 ? world.award : world.frame).id, quote: source },
        });
      });
    },
    LONG,
  );

  // protects=a verdict given for a source and the file itself together never stands on the source alone, and one given that way twice is Not checked and says why; fails_when=the file's Citation is dropped and the rest kept as Supported, or the sentence ends with no reason
  test.each(LANGUAGES)(
    "a source and the file itself together are refused, and Not checked the second time (%s)",
    async (language) => {
      const { terms } = CASES[language];
      const [first] = terms;
      if (!first) throw new Error("No terms.");
      const [sentence, source] = first;
      const world = await setUp(language, async (agent, request, at) => {
        await judge(agent, request, CASES[language], (each) =>
          each === sentence
            ? {
                verdict: "supported",
                cites: [cite(at, at.award, source), cite(at, at.contract, sentence)],
              }
            : null,
        );
      });
      const marks = await world.check();
      expect(marks.get(sentence)).toMatchObject({
        state: "not-checked",
        reason: "cites-itself",
        excluded: [],
      });
    },
    LONG,
  );

  // protects=a draft the User checked before is left out of the check's Tools and answers as the file is, until they press Count it; fails_when=its words come back from a search, back a sentence, or stay refused once counted
  test.each(LANGUAGES)(
    "an earlier draft the User checked is no source either, until they count it (%s)",
    async (language) => {
      const { terms, refused, query } = CASES[language];
      const [first] = terms;
      if (!first) throw new Error("No terms.");
      const [sentence] = first;
      const found: string[] = [];
      const reports: string[] = [];
      const world = await setUp(language, async (agent, request, at) => {
        await called(agent, "check_mind_yourself", { mindId: mindIdOf(request) });
        found.push((await called(agent, "search", { query, cited: true })).text);
        const said = await judge(agent, request, CASES[language], (each) =>
          each === sentence
            ? { verdict: "supported", cites: [cite(at, at.draft, sentence)] }
            : null,
        );
        reports.push(...said);
      });
      await world.checkDraft();
      expect((await world.check()).get(sentence)).toMatchObject({
        state: "not-checked",
        reason: "cites-itself",
        excluded: [{ documentId: world.draft.id, reason: "shared-text" }],
      });
      expect(found[0]).not.toContain(world.draft.id);
      expect(reports[0]).toMatch(refused);

      await world.core.setCountedAsEvidence(world.draft.id, true);
      expect((await world.check()).get(sentence)).toMatchObject({
        state: "supported",
        evidence: { documentId: world.draft.id },
      });
      expect(found.at(-1)).toContain(world.draft.id);
    },
    LONG,
  );
});
