/**
 * What the User left out of what a model is given, with "Include your text in Question context"
 * off, looked for in every request the app's own checks send (ADR-0022): each kind of Block holds a
 * word of its own, beside sentences and figures that are checked.
 */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, it, onTestFinished } from "vitest";
import type { Core, Document } from "../../src/core";
import { everySentence } from "../../src/core/answers/checks/sentences";
import { createTableCache, tableClaim } from "../../src/core/answers/checks/verifyTables";
import type { CalculatedFigure } from "../../src/core/api";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { checkGenerate, checkReply } from "../helpers/checks";
import { sortReply } from "../helpers/claimSentences";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, writeMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";

const LEFT_OUT = {
  heading: "Zephyrhead",
  caption: "Zephyrcaption",
  cell: "Zephyrcell",
  row: "Zephyrrow",
  table: "Zephyrtable",
  item: "Zephyritem",
  paragraph: "Zephyrpara",
};
const secretsIn = (sent: string) =>
  Object.entries(LEFT_OUT).flatMap(([kind, word]) => (sent.includes(word) ? [kind] : []));

const WORDS = [
  {
    language: "en",
    source: "The library had 214,300 visits in 2025, 120 of them in spring and 340 in summer.",
    cited: "The library had 214,300 visits in 2025.",
    heading: `Visits counted by ${LEFT_OUT.heading}`,
    caption: `Table 1. Visits by season, counted by ${LEFT_OUT.caption}`,
    seasons: ["Season", "Visits", `Summer ${LEFT_OUT.cell}`],
    spring: ["Spring", "120", "340"],
    row: [`Autumn ${LEFT_OUT.row}`, "88", "3"],
    rooms: ["Room", `Hall ${LEFT_OUT.table}`, "56"],
    lead: `What ${LEFT_OUT.item} asked for:`,
    item: "The hall seats 340 people.",
    noted: `The survey by ${LEFT_OUT.paragraph} ran in spring.`,
    reached: "It covered 9 branches.",
    footnote: "The survey reached 640 people.",
  },
  {
    language: "zh-CN",
    source: "2025年图书馆共接待读者214,300人次，其中春季120人次，夏季340人次。",
    cited: "2025年图书馆共接待读者214,300人次。",
    heading: `${LEFT_OUT.heading}统计的人次`,
    caption: `表1 各季节人次，由${LEFT_OUT.caption}统计`,
    seasons: ["季节", "人次", `夏季${LEFT_OUT.cell}`],
    spring: ["春季", "120", "340"],
    row: [`秋季${LEFT_OUT.row}`, "88", "3"],
    rooms: ["房间", `大厅${LEFT_OUT.table}`, "56"],
    lead: `${LEFT_OUT.item}提出的要求：`,
    item: "大厅可容纳340人。",
    noted: `${LEFT_OUT.paragraph}的调查在春季进行。`,
    reached: "调查涉及9家分馆。",
    footnote: "调查共覆盖640人。",
  },
] as const;
type Words = (typeof WORDS)[number];

const text = (value: string): JSONContent => ({ type: "text", text: value });
const block = (type: string, id: string, content: JSONContent[], attrs = {}): JSONContent => ({
  type,
  attrs: { id, ...attrs },
  content,
});
const OFF = { includeInContext: false };
const citationOf = (document: Document, quote: string) => ({
  passageId: "passage-1",
  documentId: document.id,
  documentName: document.name,
  contentHash: document.contentHash,
  pageFrom: null,
  pageTo: null,
  location: null,
  quote,
  check: "found" as const,
  checkReason: null,
});

/** A figure the app works out from the 340 the Document gives. */
const workedOut = (document: Document, { source }: Words): JSONContent => {
  const unit = { kind: "plain" } as const;
  const figure: CalculatedFigure = {
    label: "340",
    formula: "summer",
    inputs: [
      {
        name: "summer",
        label: "340",
        citation: citationOf(document, source),
        number: {
          chars: "340",
          at: source.indexOf("340"),
          value: 340,
          scale: 1,
          scaleWord: null,
          unit,
          decimals: 0,
          approximate: false,
          reading: null,
        },
        cell: null,
        unitStatement: null,
      },
    ],
    value: 340,
    unit,
    approximate: false,
    shown: "340",
    show: { language: "en", as: "number", decimals: 0, scale: null },
    literals: [],
    engine: FORMULA_VERSION,
    written: null,
  };
  return calculatedFigureNode(figure, "worked-out") as JSONContent;
};

/** A table whose cells are their row's id and their column: "spring-1". `off`: the cells left out. */
const table = (
  rows: Record<string, readonly string[]>,
  {
    off = [],
    cites,
    figure,
    attrs = {},
  }: { off?: string[]; cites?: JSONContent; figure?: JSONContent; attrs?: object } = {},
): JSONContent => ({
  type: "table",
  attrs: { id: randomUUID(), ...attrs },
  content: Object.entries(rows).map(([row, cells], at) => ({
    type: "tableRow",
    content: cells.map((words, column) => {
      const id = `${row}-${column}`;
      return {
        type: at === 0 ? "tableHeader" : "tableCell",
        content: [
          block(
            "paragraph",
            id,
            [
              figure && id === "spring-2" ? figure : text(words),
              ...(cites && at > 0 && column > 0 ? [cites] : []),
            ],
            off.includes(id) ? OFF : {},
          ),
        ],
      };
    }),
  })),
});

const noteOf = (words: Words, source: Document): JSONContent[] => {
  const cites = { type: "citation", attrs: citationOf(source, words.source) };
  const row = words.row.map((_, column) => `row-${column}`);
  return [
    block("heading", "heading", [text(words.heading)], { level: 2, ...OFF }),
    block("paragraph", "cited", [text(words.cited), cites]),
    block("paragraph", "caption", [text(words.caption)], OFF),
    table(
      { seasons: words.seasons, spring: words.spring, row: words.row },
      { off: ["seasons-2", ...row], cites, figure: workedOut(source, words) },
    ),
    table({ rooms: words.rooms, hall: words.rooms }, { attrs: OFF }),
    {
      type: "bulletList",
      attrs: { id: "list" },
      content: [
        {
          type: "listItem",
          content: [
            block("paragraph", "lead", [text(words.lead)], OFF),
            {
              type: "bulletList",
              attrs: { id: "inner" },
              content: [
                {
                  type: "listItem",
                  content: [block("paragraph", "item", [text(words.item), cites])],
                },
              ],
            },
          ],
        },
      ],
    },
    block(
      "paragraph",
      "noted",
      [
        text(words.noted),
        block("footnote", "footnote", [text(words.footnote)]),
        text(words.reached),
        cites,
      ],
      OFF,
    ),
  ];
};

const allOn = (node: JSONContent): JSONContent => ({
  ...node,
  ...(node.attrs && "includeInContext" in node.attrs
    ? { attrs: { ...node.attrs, includeInContext: null } }
    : {}),
  ...(node.content && { content: node.content.map(allOn) }),
});

/** A host of a decision model that is never sure, so each sentence goes on to the AI model too. */
async function decisionHost(sent: string[]) {
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (body) sent.push(body);
    const { model, questions = {} } = body
      ? (JSON.parse(body) as { model?: string; questions?: object })
      : {};
    const noul = (question: string) => (question === "S" ? 0.95 : question === "LIB" ? 0.02 : 0.4);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        data: [],
        model,
        answers: Object.fromEntries(
          Object.keys(questions).map((each) => [each, { type: "noul", noul: noul(each) }]),
        ),
        usage: { input_tokens: 10, output_tokens: 0 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function setUp(words: Words) {
  const decided: string[] = [];
  const model = scriptedModel((call) => checkReply(call, {}), {
    generate: (call) =>
      call.question === "find-claims" ? { text: sortReply(call.prompt) } : checkGenerate({})(call),
  });
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
    keychain: createMemoryKeychain(),
    decisionOrigins: { openrouter: await decisionHost(decided) },
  });
  core.on("consent.requested", ({ requestId }) => void core.respondToConsent(requestId, true));
  await core.updateSettings({ user: { language: words.language } });
  const provider = await core.saveChatProvider({
    kind: "openrouter",
    apiKey: "sk-or-test",
    modelId: "anthropic/claude-haiku-5.5",
  });
  if (provider.service) await core.allowDataFlow("checks", provider.service.id);
  await core.updateSettings({
    device: { checkDecisionModel: { host: "openrouter", modelId: "perplexity/pplx-decider-v1.2" } },
  });
  const folder = await createTempDataFolder();
  const [source, other] = await addAndProcess(core, [
    await writeSourceFile(folder, "Library.md", words.source),
    await writeSourceFile(folder, "Survey.md", `${words.footnote} ${words.item}`),
  ]);
  if (!source || !other) throw new Error("The Documents weren't added.");
  const { id: folderId } = await core.createLibraryGroup({ name: "Library", description: "" });
  await core.moveToFolder({ documentIds: [source.id, other.id], folderId });
  const { id: mindId } = await core.createMind({ title: "Visits", folderId });
  const client = await connectToMind(core, mindId);
  writeMind(client, noteOf(words, source));
  await client.settled();
  /** What `check` sent to any model. */
  const sentBy = async (check: () => Promise<unknown>) => {
    const from = [model.doStreamCalls.length, model.doGenerateCalls.length, decided.length];
    await check();
    return [
      ...model.doStreamCalls.slice(from[0]).map(({ prompt }) => JSON.stringify(prompt)),
      ...model.doGenerateCalls.slice(from[1]).map(({ prompt }) => JSON.stringify(prompt)),
      ...decided.slice(from[2]),
    ];
  };
  return { core, mindId, client, sentBy };
}

type Check = (core: Core, mindId: string, requestId: string) => Promise<unknown>;
/** The words of a Block that the User selects and has checked. */
const selected =
  (
    blockId: string,
    words: string,
    {
      from = 0,
      action = "check-against-documents",
    }: Partial<{ from: number; action: Parameters<Core["checkSentences"]>[0]["action"] }> = {},
  ): Check =>
  (core, mindId, requestId) =>
    core.checkSentences({
      requestId,
      mindId,
      action,
      from: { blockId, offset: from },
      to: { blockId, offset: from + words.length },
    });

const checksOf = (words: Words): Record<string, Check> => {
  const from = words.noted.length + 1;
  return {
    "the whole Note": (core, mindId, requestId) =>
      core.checkMind({ requestId, mindId, mode: "all" }),
    "the whole Note for contradictions": (core, mindId, requestId) =>
      core.checkContradictions({ requestId, mindId }),
    "a cell": selected("spring-1", words.spring[1]),
    "a figure worked out in a cell": (core, mindId, requestId) =>
      core.checkMind({ requestId, mindId, mode: "all", figureIds: ["worked-out"] }),
    "a cell of a row left out": selected("row-1", words.row[1]),
    "a cell of a table left out": selected("hall-2", words.rooms[2]),
    "a list's item": selected("item", words.item),
    "a sentence of a paragraph left out": selected("noted", words.reached, { from }),
    "its contradictions": selected("noted", words.reached, { from, action: "contradiction-watch" }),
    "a footnote of it": selected("footnote", words.footnote),
  };
};

const EVERY = Object.keys(LEFT_OUT);
/** Whose words each check sends while every switch is on, so that a check that sends none is seen. */
const SENT_WHEN_ON: Record<string, string[]> = {
  "the whole Note": EVERY,
  "the whole Note for contradictions": ["paragraph"],
  "a cell": ["heading", "caption", "cell"],
  "a figure worked out in a cell": EVERY,
  "a cell of a row left out": ["heading", "caption", "cell", "row"],
  "a cell of a table left out": ["heading", "table"],
  "a list's item": ["heading", "item"],
  "a sentence of a paragraph left out": ["heading", "item", "paragraph"],
  "its contradictions": ["paragraph"],
  "a footnote of it": ["heading", "item", "paragraph"],
};

describe.each(WORDS)("Blocks left out of what a model is given ($language)", (words) => {
  // protects=ADR-0022: no check sends the app's model or its decision model a word of a heading, a caption, a cell, a row, a table, a list's line or a paragraph the User left out, whether it checks the whole Note or words the User selected beside or in one, and with the switches on it sends them; fails_when=a request holds one of the words, or a check sends none of them with the switches on; no_claim=what a connected AI is given (leftOutOfAi.test.ts)
  it("are in no request of any check", async () => {
    const { core, mindId, client, sentBy } = await setUp(words);
    const checks = Object.entries(checksOf(words));
    const sentNow = async (run: string) => {
      const found: Record<string, string[]> = {};
      for (const [name, check] of checks) {
        const sent = await sentBy(() => check(core, mindId, `${name} ${run}`));
        expect(sent, name).not.toEqual([]);
        found[name] = secretsIn(sent.join("\n"));
      }
      return found;
    };
    expect(await sentNow("off")).toEqual(Object.fromEntries(checks.map(([name]) => [name, []])));
    expect(await core.planMindCheck(mindId, "changed")).toMatchObject({ kind: "unchanged" });
    editMind(client, (blocks) => blocks.map(allOn));
    await client.settled();
    expect(await sentNow("on")).toEqual(SENT_WHEN_ON);
  }, 120_000);

  // protects=ADR-0022: a row asked whole, as a file's check asks it, is asked without the cells, headings and caption the User left out, while a result it got before is still known by its whole words; fails_when=the row's claim or context holds them, or the reading its result stands on changes
  it("are in no row asked whole", async () => {
    const { client } = await setUp(words);
    const row = everySentence(client.blocks, { headings: true }).find(
      ({ blockId }) => blockId === "spring-0",
    );
    if (!row) throw new Error("The row's first cell wasn't read.");
    const whole = (isGiven: boolean) =>
      JSON.stringify(tableClaim(row, undefined, createTableCache(isGiven)));
    expect(secretsIn(whole(true))).toEqual([]);
    expect(whole(true)).toContain(words.spring[1]);
    expect(secretsIn(whole(false))).toEqual(["caption", "cell"]);
  }, 120_000);
});
