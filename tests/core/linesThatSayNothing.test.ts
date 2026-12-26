/**
 * What a file's check never asks (#5023): the header and footer of a two-page PDF, a contract's
 * blank date and seal. And a browser's PDF is shown in its own words: 比, where the file says ⽐.
 */
import { expect, test } from "vitest";
import { documentBlocks } from "../../src/core/answers/checks/documentBlocks";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { checkingModel, type Plan } from "../helpers/checks";
import { chinesePdf } from "../helpers/chromiumPdf";
import { sortReply } from "../helpers/claimSentences";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { appResult, checkFile } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import { paragraph, table, wordFile } from "../helpers/word";

/** Every sentence a check of the file asks about. */
async function askedOf(name: string, bytes: Uint8Array): Promise<string[]> {
  const asked: string[] = [];
  const model = scriptedModel(() => ({ text: "" }), {
    generate: (call) => ({
      text: sortReply(call.prompt, (text) => {
        asked.push(text);
        return "no";
      }),
    }),
  });
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createSourceFolder();
  const added = await addAndProcess(core, [
    await writeSourceFile(sources, "Source.md", "A source."),
    await writeSourceFile(sources, name, bytes),
  ]);
  const file = added.at(-1);
  if (!file) throw new Error("The file wasn't added.");
  await checkFile(core, file.id);
  await core.close();
  return asked;
}

const twoPages = (first: readonly string[], second: readonly string[]) =>
  askedOf("Notice.pdf", buildPdf([{ lines: first }, { lines: second }]));

const fivePages = (pages: readonly (readonly string[])[], chinese = false) =>
  askedOf(
    "Report.pdf",
    buildPdf(
      pages.map((lines) =>
        chinese
          ? {
              // Real header and footer sit apart in smaller type so CJK line-wrap joining keeps them separate.
              placed: lines.map((text, at) => ({
                text,
                x: 72,
                y: at === 0 ? 760 : at === lines.length - 1 ? 48 : 700 - (at - 1) * 14,
                size: at === 0 || at === lines.length - 1 ? 9 : 11,
              })),
            }
          : { lines },
      ),
    ),
  );

test("two pages' header and footer aren't asked, and each page's own words are", async () => {
  const asked = await twoPages(
    ["Harbour Office | Notice 18 | 1", "Cargo rose to 28 million tonnes.", "Page 1 of 2"],
    ["Harbour Office | Notice 18 | 2", "Delays fell to two days.", "Page 2 of 2"],
  );
  expect(asked).toEqual(["Cargo rose to 28 million tonnes.", "Delays fell to two days."]);
});

test("a line two pages repeat without their numbers is asked once, as it may state something", async () => {
  const asked = await twoPages(
    ["Demand is recovering in the north", "Cargo rose to 28 million tonnes."],
    ["Demand is recovering in the north", "Delays fell to two days."],
  );
  expect(asked).toEqual([
    "Demand is recovering in the north",
    "Cargo rose to 28 million tonnes.",
    "Delays fell to two days.",
  ]);
});

test.each([
  {
    of: "a running line that gives a figure is asked once",
    first: ["Profit up 12% — 1 —", "Cargo rose to 28 million tonnes."],
    second: ["Profit up 12% — 2 —", "Delays fell to two days."],
    keeps: ["Profit up 12% — 1 —"],
  },
  {
    of: "lines alike but for a number that isn't set apart as the page's",
    first: ["Phase 1 is complete", "Cargo rose to 28 million tonnes."],
    second: ["Phase 2 is complete", "Delays fell to two days."],
    keeps: ["Phase 1 is complete", "Phase 2 is complete"],
  },
  {
    of: "lines alike but for a page they speak of",
    first: ["The statement on page 1 is false", "Cargo rose to 28 million tonnes."],
    second: ["The statement on page 2 is false", "Delays fell to two days."],
    keeps: ["The statement on page 1 is false", "The statement on page 2 is false"],
  },
  {
    of: "lines alike but for a page they end on",
    first: ["The repairs are listed on page 1", "Cargo rose to 28 million tonnes."],
    second: ["The repairs are listed on page 2", "Delays fell to two days."],
    keeps: ["The repairs are listed on page 1", "The repairs are listed on page 2"],
  },
  {
    of: "lines alike but for a minus sign",
    first: ["Operating margin was -12%", "Cargo rose to 28 million tonnes."],
    second: ["Operating margin was 12%", "Delays fell to two days."],
    keeps: ["Operating margin was -12%", "Operating margin was 12%"],
  },
  {
    of: "lines alike but for a minus sign before a currency",
    first: ["Net profit was -$12 million", "Cargo rose to 28 million tonnes."],
    second: ["Net profit was $12 million", "Delays fell to two days."],
    keeps: ["Net profit was -$12 million", "Net profit was $12 million"],
  },
  {
    of: "lines alike but for a number a wide gap sets apart, as a table's row is",
    first: ["Cranes out of use    1", "Cargo rose to 28 million tonnes."],
    second: ["Cranes out of use    2", "Delays fell to two days."],
    keeps: ["Cranes out of use 1", "Cranes out of use 2"],
  },
  {
    of: "a header with its page of two after its words isn't asked",
    first: ["Harbour Office notice Page 1 of 2", "Cargo rose to 28 million tonnes."],
    second: ["Harbour Office notice Page 2 of 2", "Delays fell to two days."],
    keeps: [],
  },
  {
    of: "a short answer under two questions",
    first: ["Were there any injuries in the third quarter?", "None"],
    second: ["Were there any late deliveries in the third quarter?", "None"],
    keeps: ["None", "None"],
  },
])("two pages: $of", async ({ first, second, keeps }) => {
  const asked = await twoPages(first, second);
  if (keeps.length === 0) expect(asked).toHaveLength(2);
  for (const line of new Set(keeps))
    expect(asked.filter((each) => each.replace(/\s+/gu, " ").includes(line))).toHaveLength(
      keeps.filter((each) => each === line).length,
    );
});

const FIVE_EN_BODY = [
  "Cargo rose to 28 million tonnes.",
  "Delays fell to two days.",
  "Dredging finished ahead of schedule.",
  "Pilot launches switched to hybrid fuel.",
  "Winter storage capacity doubled.",
] as const;

const FIVE_ZH_BODY = [
  "今年港口吞吐量达到二千八百万吨。",
  "船舶平均候泊时间缩短至两天。",
  "航道疏浚工程提前完工。",
  "引航艇全部更换为混合动力。",
  "冬季仓储能力较去年翻了一番。",
] as const;

// protects=on a five-page PDF, running headers and footers that carry the page's own number and no figure aren't asked, in English and Chinese; fails_when=runningLines on 3+ pages returns "first" for page-numbered running lines found via readOnce.
test.each([
  {
    of: "English header with Page N of 5 and footer with version and date",
    chinese: false,
    pages: FIVE_EN_BODY.map((line, at) => [
      `Harbour Office Annual Report Page ${at + 1} of 5`,
      line,
      `Version 2.3 | 14 March 2026 | ${at + 1}`,
    ]),
    body: [...FIVE_EN_BODY],
  },
  {
    of: "English header with pipe-separated page number",
    chinese: false,
    pages: FIVE_EN_BODY.map((line, at) => [`Harbour Office | Notice 18 | ${at + 1}`, line]),
    body: [...FIVE_EN_BODY],
  },
  {
    of: "Chinese header with 第N页 共5页 and footer with — N —",
    chinese: true,
    pages: FIVE_ZH_BODY.map((line, at) => [
      `临江港务局年度报告 第${at + 1}页 共5页`,
      line,
      `临江港务局通告 — ${at + 1} —`,
    ]),
    body: [...FIVE_ZH_BODY],
  },
])("five pages: $of", async ({ pages, body, chinese }) => {
  expect(await fivePages(pages, chinese)).toEqual(body);
});

// protects=on a five-page PDF, running lines with a figure, titles without a page number, and body lines whose number isn't set apart as the page's are still asked, and cross-page sentences stay whole; fails_when=suppressing page-numbered running lines drops figures, titles, non-page numbers, or cuts sentences across pages.
test("five pages keep figure running lines, titles without page numbers, unseparated numbers, and cross-page sentences", async () => {
  const figureAsked = await fivePages(
    FIVE_EN_BODY.map((line, at) => [`Profit up 12% | ${at + 1}`, line]),
  );
  expect(figureAsked).toEqual(["Profit up 12% | 1", ...FIVE_EN_BODY]);

  const titleAsked = await fivePages(
    FIVE_EN_BODY.map((line) => ["Demand is recovering in the north", line]),
  );
  expect(titleAsked).toEqual(["Demand is recovering in the north", ...FIVE_EN_BODY]);

  const phaseAsked = await fivePages(
    FIVE_EN_BODY.map((line, at) => [`Phase ${at + 1} is complete`, line]),
  );
  expect(phaseAsked).toEqual(["Phase 1 is complete", ...FIVE_EN_BODY]);

  const crossPage = await fivePages([
    [
      "Harbour Office Annual Report Page 1 of 5",
      "The harbour expansion finished ahead of schedule because the dredging contractors worked",
      "Version 2.3 | 14 March 2026 | 1",
    ],
    [
      "Harbour Office Annual Report Page 2 of 5",
      "through the winter storms without delay.",
      "Version 2.3 | 14 March 2026 | 2",
    ],
    [
      "Harbour Office Annual Report Page 3 of 5",
      FIVE_EN_BODY[2],
      "Version 2.3 | 14 March 2026 | 3",
    ],
    [
      "Harbour Office Annual Report Page 4 of 5",
      FIVE_EN_BODY[3],
      "Version 2.3 | 14 March 2026 | 4",
    ],
    [
      "Harbour Office Annual Report Page 5 of 5",
      FIVE_EN_BODY[4],
      "Version 2.3 | 14 March 2026 | 5",
    ],
  ]);
  expect(crossPage).toEqual([
    "The harbour expansion finished ahead of schedule because the dredging contractors worked through the winter storms without delay.",
    FIVE_EN_BODY[2],
    FIVE_EN_BODY[3],
    FIVE_EN_BODY[4],
  ]);
});

// protects=running lines detected through stands (without boilerplate label.running) follow the same page-number and figure rule on 3+ pages; fails_when=stands path still emits page-numbered running lines as first.
test("five unstripped pages via stands drop page-numbered running lines and keep figure lines and plain titles once", () => {
  const textOf = (blocks: ReturnType<typeof documentBlocks>) =>
    blocks.map((block) =>
      (block.node.content ?? [])
        .map((child) => ("text" in child && typeof child.text === "string" ? child.text : ""))
        .join(""),
    );
  const pagesOf = (make: (body: string, page: number) => readonly string[]) =>
    FIVE_EN_BODY.map((line, at) => ({
      page: at + 1,
      kind: "page" as const,
      label: null,
      text: make(line, at + 1).join("\n"),
    }));

  const pageNumbered = documentBlocks(
    pagesOf((line, page) => [
      `Harbour Office | Notice 18 | ${page}`,
      line,
      `临江港务局年度报告 第${page}页 共5页`,
    ]),
    new Map(),
    [],
  );
  expect(textOf(pageNumbered)).toEqual([...FIVE_EN_BODY]);

  const withFigure = documentBlocks(
    pagesOf((line, page) => [`Profit up 12% | ${page}`, line]),
    new Map(),
    [],
  );
  expect(textOf(withFigure)).toEqual(["Profit up 12% | 1", ...FIVE_EN_BODY]);

  const plainTitle = documentBlocks(
    pagesOf((line) => ["Demand is recovering in the north", line]),
    new Map(),
    [],
  );
  expect(textOf(plainTitle)).toEqual(["Demand is recovering in the north", ...FIVE_EN_BODY]);

  const unseparatedNumber = documentBlocks(
    pagesOf((line, page) => [`Phase ${page} is complete`, line]),
    new Map(),
    [],
  );
  expect(textOf(unseparatedNumber)).toEqual(["Phase 1 is complete", ...FIVE_EN_BODY]);
});

test("a contract's blank date and seal aren't asked, and the same lines filled in are", async () => {
  const signed = (party: string, date: string) =>
    wordFile({
      body: [
        paragraph("保密期限为本合同终止后3年。"),
        paragraph("（以下无正文）"),
        table([
          [`甲方（盖章）：${party}`, `乙方（盖章）：${party}`],
          [`签订日期：${date}`, `签订日期：${date}`],
        ]),
      ].join(""),
    });
  expect(await askedOf("合同.docx", signed("", "    年  月  日"))).toEqual([
    "保密期限为本合同终止后3年。",
  ]);
  const filled = await askedOf("合同.docx", signed("临江港务公司", "2026年8月17日"));
  expect(filled.join("\n")).toContain("甲方（盖章）：临江港务公司");
  expect(filled.join("\n")).toContain("签订日期：2026年8月17日");
});

test("a browser's PDF is shown and quoted in ideographs, whether it is checked or its source", async () => {
  const claim = "货值比上月增加一成。";
  const source = "本月货值为五亿元，比上月增加一成。";
  const radicals = (text: string) => text.replaceAll("比", "⽐").replaceAll("月", "⽉");
  const plan: Plan = { verdict: "supported", quote: source, says: "比上月增加一成。" };
  const calls: ModelCall[] = [];
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(
      checkingModel(
        { [claim]: { ...plan, quote: radicals(source) }, [radicals(claim)]: plan },
        calls,
      ),
    ).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createSourceFolder();
  const pdf = (text: string) => chinesePdf(radicals(text), "AAAAAA+PingFangSC-Regular");
  const [, report] = await addAndProcess(core, [
    await writeSourceFile(sources, "通报.pdf", pdf(source)),
    await writeSourceFile(sources, "报告.pdf", pdf(claim)),
  ]);
  if (!report) throw new Error("The PDFs weren't added.");
  const { start, client } = await checkFile(core, report.id);
  expect(appResult(start)).toMatchObject({ kind: "checked" });
  if (!client) throw new Error("The report has no check.");
  await client.settled();
  const [checked] = claimSpans(readMind(client), null);
  expect(checked).toMatchObject({ sentence: { text: claim }, check: { state: "supported" } });
  const evidence = checked?.check.evidence;
  if (!evidence?.quote || !evidence.documentId) throw new Error("The result quotes nothing.");
  expect(
    await core.readableQuote({
      documentId: evidence.documentId,
      contentHash: evidence.contentHash ?? null,
      pageFrom: 1,
      pageTo: 1,
      quote: evidence.quote,
    }),
  ).toBe(source);
  await core.close();
});

test("the comment in the checked Word file quotes a browser's PDF in ideographs", async () => {
  const claim = "货值比上月减少一成。";
  const source = "本月货值为五亿元，比上月增加一成。";
  const radicals = (text: string) => text.replaceAll("比", "⽐").replaceAll("月", "⽉");
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(
      checkingModel({
        [claim]: { verdict: "contradicted", quote: radicals(source), says: "来源写的是增加。" },
      }),
    ).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createSourceFolder();
  const [, report] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "通报.pdf",
      chinesePdf(radicals(source), "AAAAAA+PingFangSC-Regular"),
    ),
    await writeSourceFile(sources, "报告.docx", wordFile({ body: paragraph(claim) })),
  ]);
  if (!report) throw new Error("The files weren't added.");
  const { start, client } = await checkFile(core, report.id);
  expect(appResult(start)).toMatchObject({ kind: "checked" });
  if (!client || start.kind !== "app") throw new Error("The report has no check.");
  await client.settled();
  const { data } = await core.exportMind(start.targetId, {
    format: "docx",
    commentFailedChecks: true,
  });
  const comments = unzip(data).get("word/comments.xml")?.toString("utf8") ?? "";
  expect(comments).toContain(source);
  expect(comments).not.toMatch(/[\u2e80-\u2fdf]/u);
  await core.close();
});
