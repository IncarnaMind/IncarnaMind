import type { JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { expect, test } from "vitest";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { ANALYSIS_TABLE_NODE, MIND_SETTINGS_FIELD } from "../../src/core/api";
import { checkAgainOffer, readLess } from "../../src/renderer/src/editor/checkCardStage";
import { sentencesToCheck } from "../../src/renderer/src/editor/healthCounts";
import { analysisCaptionTitle } from "../../src/shared/analysisCaption";
import { installFigureRuns } from "../../src/shared/figureRuns";
import { CHECK_READS, mindCheckOf, writeMindCheck } from "../../src/shared/mindCheck";
import { checkGenerate, checkReply, listedSentences } from "../helpers/checks";
import { sortReply } from "../helpers/claimSentences";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";

const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (id: string, value: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [text(value)],
});
const CAPTION = { id: "run-1", table: { result: "sales" } };
const GENERATED = "Sales by region";
const CAPTION_ZH = { id: "run-zh", table: { result: "sales" } };
const GENERATED_ZH = "各地区销售";
const short = ["Churn halved.", "停航。"];
const blanks = ["Annual revenue fell: ____", "月租金额上涨：____"];
const captions = ["Revenue has fallen", "运费显著下降"];
const forms = ["甲方（盖章）：", "Signature: ____", "签订日期：  年  月  日"];
const harmless = ["Thanks!", "Next steps"];

test("a Note offers short lines, statements before blanks and typed table captions", async () => {
  const asked: string[] = [];
  const model = scriptedModel((call) => checkReply(call, {}), {
    generate: (call) => {
      if (call.question === "find-claims") {
        asked.push(...listedSentences(call.prompt).map((x) => x.text));
        return {
          text: sortReply(call.prompt, (line) => (harmless.includes(line) ? "no" : "claim")),
        };
      }
      return checkGenerate({})(call);
    },
  });
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createTempDataFolder();
  await addAndProcess(core, [
    await writeSourceFile(sources, "Evidence.md", "The contract and revenue rose."),
  ]);
  const mind = await core.createMind({ title: "Report" });
  const client = await connectToMind(core, mind.id);
  const blocks: JSONContent[] = [...short, ...blanks, ...forms, ...harmless].map((line, i) =>
    paragraph(`p-${i}`, line),
  );
  blocks.push({
    type: "paragraph",
    attrs: { id: "generated-caption" },
    content: [text(GENERATED), { type: ANALYSIS_TABLE_NODE, attrs: { analysisTable: CAPTION } }],
  });
  blocks.push({
    type: "paragraph",
    attrs: { id: "generated-caption-zh" },
    content: [
      text(GENERATED_ZH),
      { type: ANALYSIS_TABLE_NODE, attrs: { analysisTable: CAPTION_ZH } },
    ],
  });
  for (const [i, line] of captions.entries())
    blocks.push({
      type: "paragraph",
      attrs: { id: `caption-${i}` },
      content: [text(line), { type: ANALYSIS_TABLE_NODE, attrs: { analysisTable: CAPTION } }],
    });
  installFigureRuns(client.doc, [
    {
      id: "run-1",
      title: "Sales",
      language: "python",
      code: "",
      inputs: [],
      versions: null,
      codeSha256: "code",
      ranAt: "2026-12-01T00:00:00.000Z",
      values: [],
      tables: [
        {
          key: { result: "sales" },
          label: GENERATED,
          table: { columns: ["Region"], rows: [["North"]], rowCount: 1, columnCount: 1 },
          columns: [],
        },
      ],
    },
    {
      id: "run-zh",
      title: "销售",
      language: "python",
      code: "",
      inputs: [],
      versions: null,
      codeSha256: "code",
      ranAt: "2026-12-01T00:00:00.000Z",
      values: [],
      tables: [
        {
          key: { result: "sales" },
          label: GENERATED_ZH,
          table: { columns: ["地区"], rows: [["北"]], rowCount: 1, columnCount: 1 },
          columns: [],
        },
      ],
    },
  ]);
  writeMind(client, blocks);
  await client.settled();
  const toCheck = sentencesToCheck(
    EditorState.create({ doc: readMind(client) }),
    new Set(),
    undefined,
    [],
    false,
    (attrs) => analysisCaptionTitle(client.doc, attrs),
  ).map((x) => x.text);
  const result = await core.checkMind({ mindId: mind.id, requestId: "audit", mode: "all" });
  await client.settled();
  const marked = markedSentences(client.blocks).map((x) => x.check.text);
  const after = sentencesToCheck(
    EditorState.create({ doc: readMind(client) }),
    new Set(mindCheckOf(client.doc)?.skipped ?? []),
    undefined,
    [],
    false,
    (attrs) => analysisCaptionTitle(client.doc, attrs),
  ).map((x) => x.text);
  const { readdir, readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const out = await createTempDataFolder();
  await core.setOutputLocation(out);
  await core.saveCheckRecord(mind.id);
  const csv = (await readdir(out)).find((x) => x.endsWith(".csv"));
  const record = csv ? await readFile(join(out, csv), "utf8") : "";
  expect(result.kind).toBe("checked");
  for (const words of [...short, ...blanks, ...captions]) {
    expect
      .soft(
        asked.some((line) => line.includes(words)),
        words,
      )
      .toBe(true);
    expect
      .soft(
        toCheck.some((line) => line.includes(words)),
        words,
      )
      .toBe(true);
    expect
      .soft(
        marked.some((line) => line.includes(words)),
        words,
      )
      .toBe(true);
    expect.soft(record.includes(words), words).toBe(true);
  }
  expect.soft(asked.some((line) => line.includes(GENERATED))).toBe(false);
  expect.soft(toCheck.some((line) => line.includes(GENERATED))).toBe(false);
  expect.soft(asked.some((line) => line.includes(GENERATED_ZH))).toBe(false);
  expect.soft(toCheck.some((line) => line.includes(GENERATED_ZH))).toBe(false);
  for (const words of harmless) {
    expect.soft(asked).toContain(words);
    expect.soft(marked).not.toContain(words);
    expect.soft(after).not.toContain(words);
    expect.soft(record).not.toContain(words);
  }
  for (const words of forms) {
    expect.soft(asked).not.toContain(words);
    expect.soft(marked).not.toContain(words);
  }
}, 120_000);

test("an older whole check offers the rest instead of calling it new", async () => {
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(
      scriptedModel(() => ({ text: "" }), { generate: checkGenerate({}) }),
    ).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const source = await createTempDataFolder();
  await addAndProcess(core, [
    await writeSourceFile(source, "Evidence.md", "The contract expired."),
  ]);
  const mind = await core.createMind({ title: "Report" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [paragraph("short", "Churn halved.")]);
  writeMindCheck(client.doc.getMap(MIND_SETTINGS_FIELD), {
    at: "2026-12-01T00:00:00.000Z",
    sentences: 0,
    stop: null,
    skipped: [],
    unexamined: [],
    reads: 1,
  });
  await client.settled();
  const old = mindCheckOf(client.doc);
  expect(CHECK_READS).toBeGreaterThan(1);
  expect(readLess(old)).toBe(true);
  expect(await core.planMindCheck(mind.id, "changed")).toMatchObject({
    kind: "ready",
    sentences: 1,
  });
  expect(checkAgainOffer({ kind: "done", at: "2026-12-01T00:00:00.000Z" }, false, 1, old)).toBe(
    "rest",
  );
}, 120_000);

test.each([
  ["en", "Revenue fell in 2025"],
  ["zh-CN", "2025年收入下降"],
])(
  "a factual repeated PDF header with a page number is offered at least once (%s)",
  async (language, claim) => {
    const { writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { buildPdf } = await import("../helpers/pdf");
    const asked: string[] = [];
    const model = scriptedModel((call) => checkReply(call, {}), {
      generate: (call) => {
        if (call.question === "find-claims") {
          asked.push(...listedSentences(call.prompt).map((x) => x.text));
          return { text: sortReply(call.prompt, () => "claim") };
        }
        return checkGenerate({})(call);
      },
    });
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const path = join(sources, "Report.pdf");
    await writeFile(
      path,
      buildPdf(
        [1, 2, 3].map((n) =>
          language === "en"
            ? { lines: [`${claim} | Page ${n}`, `The harbour had ${40 + n} vessels.`] }
            : {
                placed: [
                  { text: `${claim} | 第${n}页`, x: 72, y: 760, size: 9 },
                  { text: `港口有${40 + n}艘船。`, x: 72, y: 720, size: 11 },
                ],
              },
        ),
      ),
    );
    const [, file] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Evidence.md",
        "Revenue rose in 2025. The harbour had 42 vessels.",
      ),
      path,
    ]);
    if (!file) throw Error("Missing report");
    const result = await core.checkItem({
      item: { kind: "file", documentId: file.id, contentHash: file.contentHash },
    });
    const { connectToFileCheck } = await import("../helpers/fileChecks");
    const { verificationOf } = await import("../../src/shared/verification");
    const read = await connectToFileCheck(core, file.id, file.contentHash);
    expect(result.kind).toBe("app");
    expect(verificationOf(read.doc)?.unread).toMatchObject({ pages: [], pictures: [], places: [] });
    const header = asked.filter((x) => x.includes(claim));
    expect(header).toEqual([claim]);
  },
  120_000,
);

test.each([
  ["Budget.docx", "Annual report", "Budget.docx", false],
  ["Budget.docx", "Annual report", "Budget.docx | Page 2", false],
  ["Budget.docx", "Research — Findings", "Research — Findings | Page 2", false],
  ["Budget.docx", "Research — Findings", "Research — Findings — Page 2", false],
  ["Budget.docx", "Research — Findings", "Research — Findings | 2026-12-27", false],
  ["Budget.docx", "Research — Findings", "Research — Findings | Confidential | Page 2", true],
])(
  "a Word footer is classified against its whole title and file name: %s, %s, %s",
  async (name, title, footer, unread) => {
    const { writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const word = await import("../helpers/word");
    const core = startCore(await createTempDataFolder());
    const sources = await createTempDataFolder();
    const path = join(sources, name);
    await writeFile(
      path,
      word.wordFile({
        body: word.paragraph(title, { style: "Title" }) + word.paragraph("The harbour is open."),
        footers: { rIdF1: word.paragraph(footer) },
        sectPr: '<w:footerReference w:type="default" r:id="rIdF1"/>',
      }),
    );
    const [file] = await addAndProcess(core, [path]);
    expect(Boolean(file?.unreadParts?.footers)).toBe(unread);
    await core.close();
  },
  120_000,
);

test.each([
  ["en", "The contract expires in June."],
  ["zh-CN", "合同将在六月到期。"],
])(
  "a factual Word footer is checked or reported unread (%s)",
  async (language, claim) => {
    const { writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const word = await import("../helpers/word");
    const asked: string[] = [];
    const model = scriptedModel((call) => checkReply(call, {}), {
      generate: (call) => {
        if (call.question === "find-claims") {
          asked.push(...listedSentences(call.prompt).map((x) => x.text));
          return { text: sortReply(call.prompt, () => "claim") };
        }
        return checkGenerate({})(call);
      },
    });
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const path = join(sources, "Footer.docx");
    await writeFile(
      path,
      word.wordFile({
        body: word.paragraph("The harbour is open."),
        footers: { rIdF1: word.paragraph(claim) },
        sectPr: '<w:footerReference w:type="default" r:id="rIdF1"/>',
      }),
    );
    const [, file] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Evidence.md",
        "The harbour is open. The contract expires in July.",
      ),
      path,
    ]);
    if (!file) throw Error("Missing document");
    await core.updateSettings({ user: { language: language as "en" | "zh-CN" } });
    const result = await core.checkItem({
      item: { kind: "file", documentId: file.id, contentHash: file.contentHash },
    });
    const { connectToFileCheck } = await import("../helpers/fileChecks");
    const { unreadOfChecked } = await import("../../src/core/answers/checks/unreadPlaces");
    const read = await connectToFileCheck(core, file.id, file.contentHash);
    const left = unreadOfChecked(read.blocks);
    expect(result.kind).toBe("app");
    expect(
      asked.some((x) => x.includes(claim)) || left.places.some((x) => /footer/i.test(x.kind)),
    ).toBe(true);
    const { unreadPlaceWords } = await import("../../src/shared/unreadWords");
    const { translate } = await import("../../src/shared/i18n");
    const placeWords = unreadPlaceWords(
      left.places,
      (key, params) => translate(language as "en" | "zh-CN", key, params),
      language as "en" | "zh-CN",
    );
    expect(placeWords).toBe(language === "en" ? "page footers" : "页脚");
    const { readdir, readFile } = await import("node:fs/promises");
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    await core.saveCheckRecord(read.targetId);
    const csv = (await readdir(out)).find((x) => x.endsWith(".csv"));
    const record = csv ? await readFile(join(out, csv), "utf8") : "";
    expect(record).toContain(placeWords);
  },
  120_000,
);

test.each([
  ["en", "Annual report", "Budget"],
  ["zh-CN", "年度报告", "预算"],
])(
  "Word page numbers, dates, titles and file names are not unread footers (%s)",
  async (_language, title, name) => {
    const { writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const word = await import("../helpers/word");
    const core = startCore(await createTempDataFolder());
    const sources = await createTempDataFolder();
    for (const [index, footer] of [
      "Page 2",
      "2026-12-27",
      `${title} | Page 2`,
      name,
      "12月3日",
      "3 December",
    ].entries()) {
      const path = join(sources, `${name}${index === 3 ? "" : index}.docx`);
      await writeFile(
        path,
        word.wordFile({
          body: word.paragraph(title, { style: "Title" }) + word.paragraph("The harbour is open."),
          footers: { rIdF1: word.paragraph(footer) },
          sectPr: '<w:footerReference w:type="default" r:id="rIdF1"/>',
        }),
      );
      const [file] = await addAndProcess(core, [path]);
      expect(file?.unreadParts?.footers, footer).toBeUndefined();
    }
  },
  120_000,
);

test.each([
  ["file name", "Harbour review"],
  ["document title", "Maritime bulletin"],
  ["inferred statement", "Revenue fell in 2025"],
  ["different signed title", "12%"],
])(
  "a PDF running header is checked appropriately for %s",
  async (_kind, title) => {
    const { writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { buildPdf } = await import("../helpers/pdf");
    const asked: string[] = [];
    const model = scriptedModel((call) => checkReply(call, {}), {
      generate: (call) => {
        if (call.question === "find-claims") {
          asked.push(...listedSentences(call.prompt).map((x) => x.text));
          return { text: sortReply(call.prompt, () => "claim") };
        }
        return checkGenerate({})(call);
      },
    });
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const sources = await createTempDataFolder();
    const path = join(sources, "Harbour review.pdf");
    await writeFile(
      path,
      buildPdf(
        [1, 2, 3].map((n) =>
          _kind === "inferred statement"
            ? {
                placed: [
                  { text: title, x: 72, y: 760, size: 20 },
                  { text: `Page ${n}`, x: 72, y: 740, size: 9 },
                  { text: `The harbour had ${40 + n} vessels.`, x: 72, y: 700, size: 11 },
                ],
              }
            : { lines: [`${title} | Page ${n}`, `The harbour had ${40 + n} vessels.`] },
        ),
        _kind === "document title" || _kind === "different signed title"
          ? { info: { Title: _kind === "different signed title" ? "-12%" : title } }
          : {},
      ),
    );
    const [, file] = await addAndProcess(core, [
      await writeSourceFile(sources, "Evidence.md", "The harbour had 42 vessels."),
      path,
    ]);
    if (!file) throw Error("Missing report");
    await core.checkItem({
      item: { kind: "file", documentId: file.id, contentHash: file.contentHash },
    });
    expect(asked.some((x) => x.includes(title))).toBe(
      _kind === "inferred statement" || _kind === "different signed title",
    );
  },
  120_000,
);
