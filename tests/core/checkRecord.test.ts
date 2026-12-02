import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  type CheckRecordFormat,
  type CitationCheck,
  type ClaimCheckAttributes,
  type Document,
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  type RecordCiteResult,
} from "../../src/core";
import {
  createFirstReading,
  type DecisionReader,
} from "../../src/core/answers/checks/decisionFirst";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { translatorFor } from "../../src/core/checkRecord/labels";
import { readRecord } from "../../src/core/checkRecord/read";
import { setProposal } from "../../src/core/proposals/write";
import { resolveCapabilities } from "../../src/core/providers/capabilities";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { checkWithParts, partWithResult, pendingPart } from "../../src/shared/claimParts";
import { emptyFigureFinding } from "../../src/shared/figureChecks";
import { readFigures } from "../../src/shared/figures";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { LIBRARY_FACTS } from "../../src/shared/libraryFacts";
import { addSignOff, citationSignOffBasis } from "../../src/shared/signOffs";
import { setTextOrigin } from "../../src/shared/textOrigins";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel, type Plan } from "../helpers/checks";
import { shownPassages } from "../helpers/citations";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { parseCsv, recordRows } from "../helpers/csv";
import { addAndProcess, linkAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";
import { fakePrinter } from "../helpers/printer";

/*
 * The check record (#738), as the User gets it: a PDF to file with the work and a CSV for their
 * own records, listing each checked sentence and each Citation with its result, the Document
 * version, the model and the time, and whose text it is. The fixture Mind holds one of each
 * result and each kind of text, so a row that goes missing or wrong fails.
 */

const NOW = "2026-10-16T09:00:00.000Z";
const CHECKED = "2026-10-15T14:20:00.000Z";
const QUOTE = "Spring tides happen at new moon.";

const text = (value: string, ...marks: { type: string; attrs?: object }[]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length > 0 && { marks }),
});
const paragraph = (id: string, ...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content,
});

function citation(document: Document, check: CitationCheck): JSONContent {
  return {
    type: "citation",
    attrs: {
      passageId: "passage-1",
      documentId: document.id,
      documentName: "Tides",
      contentHash: document.contentHash,
      pageFrom: 1,
      pageTo: 1,
      quote: QUOTE,
      check,
      checkReason: check === "not-found" ? "quote-not-on-pages" : null,
    },
  };
}

type Model = { providerId: string; modelId: string };

function checked(
  document: Document,
  sentence: string,
  state: ClaimCheckAttributes["state"],
  model: Model,
  overrides: Partial<ClaimCheckAttributes> = {},
): ClaimCheckAttributes {
  const found = state === "supported" || state === "contradicted";
  return {
    id: randomUUID(),
    request: "request-1",
    action: "find-support",
    state,
    reason: state === "not-checked" ? "refused" : null,
    detail: null,
    ...model,
    text: sentence,
    evidence: found
      ? {
          passageId: "passage-1",
          documentId: document.id,
          documentName: "Tides",
          contentHash: document.contentHash,
          pageFrom: 1,
          pageTo: 1,
          location: null,
          quote: QUOTE,
          check: "found",
          checkReason: null,
        }
      : null,
    says: found ? "Tides says spring tides happen at new moon." : null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: true },
    versions: [{ documentId: document.id, contentHash: document.contentHash }],
    excluded: [],
    checkedAt: CHECKED,
    ...overrides,
  };
}

/** One parsed CSV row, by the header's names. */
type Row = Record<string, string>;

async function setUp(options: { printer?: ReturnType<typeof fakePrinter>["printer"] } = {}) {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const out = await createTempDataFolder();
  const core = startCore(dataDir, { now: manualClock(NOW).now, ...options });
  const file = await writeSourceFile(sources, "Tides.txt", QUOTE);
  const [tides] = await addAndProcess(core, [file]);
  if (!tides) throw new Error("Tides was not added.");
  const local = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const haiku = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-ant-test",
    modelId: "claude-haiku-5-5",
  });
  const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
  await core.setOutputLocation(out);
  const mind = await core.createMind({ title: "Harbour notes", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  return {
    core,
    mind,
    client,
    tides,
    file,
    out,
    folderId: folder.id,
    localModel: { providerId: local.id, modelId: "local-model" },
    haikuModel: { providerId: haiku.id, modelId: "claude-haiku-5-5" },
  };
}

type Setup = Awaited<ReturnType<typeof setUp>>;

/** A Mind with every result and every kind of text. */
async function writeNotes({ core, mind, client, tides, folderId, localModel, haikuModel }: Setup) {
  const [own, ai, theirs, mixed] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const sentences = [
    ["Spring tides come at new moon.", "supported"],
    ["Penguins nest on the harbour cliffs.", "unsupported"],
    ["Nobody would say.", "not-checked"],
  ] as const;
  writeMind(client, [
    paragraph(
      own,
      ...sentences.flatMap(([sentence, state]) => [
        text(sentence, {
          type: "claimCheck",
          attrs: checked(tides, sentence, state, localModel, {
            scope: { folderId, widened: false },
          }),
        }),
        text(" "),
      ]),
      text("Fog rolls in from the sea.", {
        type: "claimCheck",
        attrs: checked(tides, "Fog rolls in from the sea.", "unsupported", localModel, {
          scope: { folderId, widened: false },
          unsupported: {
            reason: "Tides says nothing about fog.",
            covered: null,
            uncovered: null,
            found: true,
          },
        }),
      }),
    ),
    paragraph(
      ai,
      text("The Moon pulls the sea", { type: GENERATED_MARK }),
      citation(tides, "found"),
      text("."),
    ),
    {
      type: "answer",
      attrs: { id: randomUUID(), status: "done", generatedMarks: true, ...haikuModel },
      content: [
        paragraph(randomUUID(), text("The tides follow the Moon."), citation(tides, "not-found")),
      ],
    },
    paragraph(
      theirs,
      text("Their report says tides follow the Moon.", {
        type: "claimCheck",
        attrs: checked(
          tides,
          "Their report says tides follow the Moon.",
          "contradicted",
          haikuModel,
        ),
      }),
    ),
    paragraph(mixed, text("I read it in the harbour office"), citation(tides, "found"), text(".")),
  ]);
  await client.settled();
  setTextOrigin(client.doc, [theirs], "imported");
  await client.settled();
  await core.recordAiUse([
    { mindId: mind.id, kind: "answer-added", characters: 24, blockIds: [ai], ...localModel },
  ]);
}

const RECORD_SENTENCE = "The cited record supports only part of this claim.";
const RECORD_PASSAGE = 'Supported <img src=x onerror=alert(1)> & "quoted" text.';

function recordCites(document: Document): RecordCiteResult[] {
  const source = (page: number, passage: string) => ({
    documentId: document.id,
    documentName: "Stored Tides",
    contentHash: document.contentHash,
    location: { kind: "page", from: page, to: page } as const,
    pageFrom: page,
    pageTo: page,
    passage,
  });
  return [
    {
      raw: "Smith Dep. 45:3–12",
      from: 0,
      to: 17,
      outcome: "supported",
      ...source(45, RECORD_PASSAGE),
      location: {
        kind: "page",
        from: 45,
        to: 45,
        printed: { from: "45", to: "45" },
        lines: { from: 3, to: 12 },
      },
    },
    {
      raw: "Ex. 7 at 3",
      outcome: "partly",
      ...source(3, "The first part is on the cited page."),
      covered: "The first part",
      uncovered: "The second part",
    },
    {
      raw: "ECF No. 41 at 5",
      outcome: "choose",
      ...source(5, "The passage in the resolved candidate."),
      candidates: [
        { id: document.id, name: "Stored Tides" },
        { id: "candidate-not-live", name: "<Candidate & Co>" },
      ],
    },
    {
      raw: "Dkt. 41 at 6",
      outcome: "not-found",
      ...source(6, '=HYPERLINK("https://example.invalid"), said "them",\nand more.'),
      nearby: {
        location: {
          kind: "page",
          from: 47,
          to: 47,
          printed: { from: "47", to: "47" },
          lines: { from: 5, to: 9 },
        },
        pageFrom: 47,
        pageTo: 47,
        passage: "The point appears nearby instead.",
      },
    },
  ];
}

async function writeRecordCites(setup: Setup) {
  writeMind(setup.client, [
    paragraph(
      randomUUID(),
      text(RECORD_SENTENCE, {
        type: "claimCheck",
        attrs: checked(setup.tides, RECORD_SENTENCE, "supported", setup.localModel, {
          recordCites: recordCites(setup.tides),
        }),
      }),
    ),
  ]);
  await setup.client.settled();
}

async function saveRecord(
  { core, mind, out }: Pick<Setup, "core" | "mind" | "out">,
  format: CheckRecordFormat,
) {
  const saved = await core.saveCheckRecord(mind.id);
  if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
  const name = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.${format}`;
  return { name, path: join(out, name), files: readdirSync(out).sort(), saved };
}

const recordCiteRowsOf = (csv: string, heading = "Record cites ("): Row[] => {
  const table = parseCsv(csv);
  const at = table.findIndex((each) => each[0]?.startsWith(heading));
  const [header = [], ...rows] = table.slice(at + 1);
  return rows.map((each) => Object.fromEntries(header.map((name, i) => [name, each[i] ?? ""])));
};

const summaryOf = (csv: string): Map<string, string> =>
  new Map(
    parseCsv(csv)
      .slice(1, 8)
      .map(([name = "", value = ""]) => [name, value]),
  );

describe("The check record as CSV", () => {
  test("lists each checked sentence and each Citation with its result, the Document version, model, time and text", async () => {
    const setup = await setUp();
    await writeNotes(setup);

    const saved = await saveRecord(setup, "csv");

    expect(saved.name).toBe("Check record – Harbour notes.csv");
    const csv = readFileSync(saved.path, "utf8");
    expect(csv.startsWith("\uFEFF")).toBe(true);
    const rows = recordRows(csv);
    const sha256 = createHash("sha256").update(readFileSync(setup.file)).digest("hex");
    const size = statSync(setup.file).size;
    const tidesVersion = {
      Document: "Tides",
      File: basename(setup.file),
      "Size (bytes)": String(size),
      "SHA-256": sha256,
      Location: "p. 1",
      Quote: QUOTE,
    };
    const local = { Model: "local-model", Service: "On this computer" };
    const haiku = { Model: "Claude Haiku 5.5", Service: "Anthropic" };
    const incarnaMind = { Model: "IncarnaMind", Service: "On this computer" };
    const none = {
      Document: "",
      File: "",
      "Size (bytes)": "",
      "SHA-256": "",
      Location: "",
      Quote: "",
    };

    expect(
      rows.map((row) => ({
        Kind: row.Kind,
        Sentence: row.Sentence,
        Result: row.Result,
        Text: row.Text,
        Document: row.Document,
        File: row.File,
        "Size (bytes)": row["Size (bytes)"],
        "SHA-256": row["SHA-256"],
        Location: row.Location,
        Quote: row.Quote,
        Model: row.Model,
        Service: row.Service,
        Checked: row["Checked (UTC)"],
      })),
    ).toEqual([
      {
        Kind: "Sentence",
        Sentence: "Spring tides come at new moon.",
        Result: "Supported",
        Text: "Your text",
        ...tidesVersion,
        ...local,
        Checked: CHECKED,
      },
      {
        Kind: "Sentence",
        Sentence: "Penguins nest on the harbour cliffs.",
        Result: "Not found",
        Text: "Your text",
        ...none,
        ...local,
        Checked: CHECKED,
      },
      {
        Kind: "Sentence",
        Sentence: "Nobody would say.",
        Result: "Not checked",
        Text: "Your text",
        ...none,
        Model: "",
        Service: "",
        Checked: "",
      },
      {
        Kind: "Sentence",
        Sentence: "Fog rolls in from the sea.",
        Result: "Unsupported",
        Text: "Your text",
        ...none,
        ...local,
        Checked: CHECKED,
      },
      {
        Kind: "Sentence",
        Sentence: "Their report says tides follow the Moon.",
        Result: "Contradicted",
        Text: "Someone else’s text",
        ...tidesVersion,
        ...haiku,
        Checked: CHECKED,
      },
      {
        Kind: "Citation",
        Sentence: "The Moon pulls the sea.",
        Result: "Quote found",
        Text: "AI text",
        ...tidesVersion,
        ...incarnaMind,
        Checked: "",
      },
      {
        Kind: "Citation",
        Sentence: "The tides follow the Moon.",
        Result: "Quote not found",
        Text: "AI text",
        ...tidesVersion,
        ...incarnaMind,
        Checked: "",
      },
      {
        Kind: "Citation",
        Sentence: "I read it in the harbour office.",
        Result: "Quote found",
        Text: "Your text",
        ...tidesVersion,
        ...incarnaMind,
        Checked: "",
      },
    ]);
    // Supported rows omit "What it says" even on older marks that stored one; every other verdict keeps its reason.
    expect(rows[0]?.["What it says"]).toBe("");
    expect(rows[2]?.["What it says"]).toBe("The model declined to check it.");
    expect(rows[3]?.["What it says"]).toBe("Tides says nothing about fog.");
    expect(rows[4]?.["What it says"]).toBe("Tides says spring tides happen at new moon.");
  });

  test("starts with the summary: the Mind, the date, the Folder, Local mode, the models and the counts", async () => {
    const setup = await setUp();
    await writeNotes(setup);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    const summary = summaryOf(csv);
    expect(parseCsv(csv)[0]).toEqual(["Check record: Harbour notes"]);
    expect(summary.get("Exported (UTC)")).toBe(NOW);
    expect(summary.get("Documents searched")).toBe("Harbours; All Documents");
    expect(summary.get("“Keep everything on this computer” when exported")).toBe("Off");
    expect(summary.get("Models")).toBe(
      "Claude Haiku 5.5 (Anthropic), 1 sentence check; local-model (On this computer), 3 sentence checks",
    );
    expect(summary.get("Sentences")).toBe(
      "Supported 1; Not found 1; Not checked 1; Unsupported 1; Contradicted 1",
    );
    expect(summary.get("Citations")).toBe("Quote found 2; Quote not found 1");

    await setup.core.setLocalOnly(true);
    const on = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    expect(summaryOf(on).get("“Keep everything on this computer” when exported")).toBe("On");
  });

  test("a Mind nothing was checked in says nothing was searched and no model was used, and still has its header", async () => {
    const { core, out } = await setUp();
    const mind = await core.createMind({ title: "Empty" });

    const saved = await core.saveCheckRecord(mind.id);

    expect(saved.status).toBe("saved");
    const csv = readFileSync(`${out}/Check record – Empty.csv`, "utf8");
    expect(summaryOf(csv).get("Documents searched")).toBe("None");
    expect(summaryOf(csv).get("Models")).toBe("None");
    expect(recordRows(csv)).toEqual([]);
    expect(parseCsv(csv).some((row) => row[0] === "Kind" && row[1] === "Sentence")).toBe(true);
  });

  test("a quote that starts like a formula can't run in a spreadsheet, and commas, quotes and line breaks stay in their cell", async () => {
    const setup = await setUp();
    const { client, tides, localModel } = setup;
    const sentence = '=HYPERLINK("http://example.invalid"), said "them",\nand more.';
    writeMind(client, [
      paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(tides, sentence, "unsupported", localModel),
        }),
      ),
    ]);
    await client.settled();

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    const [row] = recordRows(csv);
    expect(row?.Sentence).toBe(
      `'${'=HYPERLINK("http://example.invalid"), said "them", and more.'}`,
    );
  });

  test("an outside agent's bracket is listed as it reads, without the word joiner the Note keeps (#352)", async () => {
    const setup = await setUp();
    const { client, tides, localModel } = setup;
    const sentence = "Spring tides come at new moon [\u2060sic].";
    writeMind(client, [
      paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(tides, sentence, "supported", localModel),
        }),
      ),
    ]);
    await client.settled();

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(recordRows(csv).map((row) => row.Sentence)).toEqual([
      "Spring tides come at new moon [sic].",
    ]);
    expect(csv).not.toContain("\u2060");
  });

  test("a quote a PDF's line end cut at a hyphen is listed as whole words", async () => {
    const setup = await setUp();
    const sources = await createTempDataFolder();
    const [harbour] = (await addAndProcess(setup.core, [
      await writeSourceFile(
        sources,
        "Harbour.txt",
        "The committee will review the case for the exist-\nence of tides near the pier.",
      ),
    ])) as [Document];
    writeMind(setup.client, [
      paragraph(
        randomUUID(),
        text("The committee will review the case"),
        {
          type: "citation",
          attrs: {
            passageId: "passage-2",
            documentId: harbour.id,
            documentName: "Harbour",
            contentHash: harbour.contentHash,
            pageFrom: 1,
            pageTo: 1,
            quote: "The committee will review the case for the exist-",
            check: "found",
            checkReason: null,
          },
        },
        text("."),
      ),
    ]);
    await setup.client.settled();

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(recordRows(csv).map((row) => row.Quote)).toEqual([
      "The committee will review the case for the existence",
    ]);
  });

  test("in Chinese, the summary, headings, results and file name are Chinese", async () => {
    const setup = await setUp();
    await writeNotes(setup);
    await setup.core.updateSettings({ user: { language: "zh-CN" } });

    const saved = await saveRecord(setup, "csv");

    expect(saved.name).toBe("核对记录 – Harbour notes.csv");
    const csv = readFileSync(saved.path, "utf8");
    expect(parseCsv(csv)[0]).toEqual(["核对记录：Harbour notes"]);
    const summary = summaryOf(csv);
    expect(summary.get("导出时间（UTC）")).toBe(NOW);
    expect(summary.get("搜索范围")).toBe("Harbours; 全部文档");
    expect(summary.get("AI 模型")).toBe(
      "Claude Haiku 5.5（Anthropic），1 次句子核对; local-model（在这台电脑上），3 次句子核对",
    );
    expect(summary.get("导出时“所有内容都留在这台电脑上”")).toBe("未开启");
    const [first] = recordRows(csv);
    const citationRow = recordRows(csv).find((row) => row.类型 === "引用");
    // Not found is its own result, apart from Unsupported, in Chinese too.
    expect(
      recordRows(csv)
        .filter((row) => row.类型 === "句子")
        .map((row) => row.核对结果),
    ).toEqual(["有依据", "未找到", "未核对", "无依据", "与文档矛盾"]);
    expect(first).toMatchObject({
      类型: "句子",
      核对结果: "有依据",
      文字来源: "你写的文字",
      文档: "Tides",
      位置: "第 1 页",
      服务: "在这台电脑上",
    });
    expect(citationRow).toMatchObject({
      类型: "引用",
      核对结果: "找到引文",
      文字来源: "AI 生成的文字",
      模型: "IncarnaMind",
      服务: "在这台电脑上",
    });
  });

  test("lists every record cite in raw order in its own table, with its source, page lines, partial parts and nearby suggestion", async () => {
    const setup = await setUp();
    await writeRecordCites(setup);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    const summary = summaryOf(csv);
    expect(summary.get("Sentences")).toBe("Supported 1");
    expect(summary.get("Citations")).toBe("None");
    expect(summary.get("Record cites")).toBe(
      "Supported 1; Partly 1; Choose a Document 1; Not found 1",
    );
    expect(summary.get("Models")).toBe("local-model (On this computer), 1 sentence check");
    expect(summary.get("Documents searched")).toBe("All Documents");
    expect(recordRows(csv)).toHaveLength(1);

    const rows = recordCiteRowsOf(csv);
    expect(rows.map((row) => [row["Record cite"], row.Result])).toEqual([
      ["Smith Dep. 45:3–12", "Supported"],
      ["Ex. 7 at 3", "Partly"],
      ["ECF No. 41 at 5", "Choose a Document"],
      ["Dkt. 41 at 6", "Not found"],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        Sentence: RECORD_SENTENCE,
        Text: "Your text",
        Document: "Tides",
        File: basename(setup.file),
        "SHA-256": setup.tides.contentHash,
        Model: "local-model",
        Service: "On this computer",
        "Checked (UTC)": CHECKED,
      });
    }
    expect(rows[0]).toMatchObject({
      Location: "p. 45 · lines 3–12",
      Passage: RECORD_PASSAGE,
      Covered: "",
      Uncovered: "",
      "Documents to choose from": "",
      "Nearby Location": "",
      "Passage nearby": "",
    });
    expect(rows[1]).toMatchObject({
      Location: "p. 3",
      Passage: "The first part is on the cited page.",
      Covered: "The first part",
      Uncovered: "The second part",
    });
    expect(rows[2]).toMatchObject({
      Location: "p. 5",
      Passage: "The passage in the resolved candidate.",
      "Documents to choose from": "Tides; <Candidate & Co>",
    });
    expect(rows[3]).toMatchObject({
      Location: "p. 6",
      "Nearby Location": "p. 47 · lines 5–9",
      "Passage nearby": "The point appears nearby instead.",
    });
    expect(rows[3]?.Passage).toBe(
      `'=HYPERLINK("https://example.invalid"), said "them",\nand more.`,
    );
  });

  test("translates the record-cite heading, columns, outcomes and page lines into Chinese without changing the existing counts", async () => {
    const setup = await setUp();
    await writeRecordCites(setup);
    await setup.core.updateSettings({ user: { language: "zh-CN" } });

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    const summary = summaryOf(csv);
    expect(summary.get("句子")).toBe("有依据 1");
    expect(summary.get("引用")).toBe("无");
    expect(summary.get("记录引用")).toBe("有依据 1; 部分有依据 1; 选择文档 1; 未找到 1");
    expect(summary.get("AI 模型")).toBe("local-model（在这台电脑上），1 次句子核对");
    const rows = recordCiteRowsOf(csv, "记录引用（");
    expect(rows.map((row) => row.核对结果)).toEqual(["有依据", "部分有依据", "选择文档", "未找到"]);
    expect(rows[0]).toMatchObject({
      记录引用: "Smith Dep. 45:3–12",
      位置: "第 45 页 · 第 3–12 行",
      段落: RECORD_PASSAGE,
      "核对时间（UTC）": CHECKED,
    });
    expect(rows[1]).toMatchObject({
      有依据的部分: "The first part",
      无依据的部分: "The second part",
    });
    expect(rows[3]).toMatchObject({
      附近位置: "第 47 页 · 第 5–9 行",
      附近段落: "The point appears nearby instead.",
    });
  });
});

describe("A person's own check in the check record", () => {
  // protects=a Citation the User marked Checked by me is listed with their name and when, apart from IncarnaMind's result, and as changed once its sentence changes (#1933); fails_when=the column is empty, says "you", or still says checked after the edit; no_claim=the PDF's layout.
  test("lists who checked a Citation and when, beside IncarnaMind's result, and that it changed since", async () => {
    const setup = await setUp();
    const { client, tides } = setup;
    const cited = { ...citation(tides, "found") };
    cited.attrs = { ...cited.attrs, id: "citation-1" };
    const write = (words: string) =>
      writeMind(client, [paragraph("own", text(words), cited, text("."))]);
    write("The Moon pulls the sea");
    await client.settled();
    addSignOff(client.doc, {
      id: randomUUID(),
      target: { kind: "citation", id: "citation-1" },
      at: "2026-10-16T08:30:00.000Z",
      contentHash: citationSignOffBasis("The Moon pulls the sea\uFFFC.", {
        documentId: tides.id,
        contentHash: tides.contentHash,
        quote: QUOTE,
      }),
      deletedAt: null,
      name: "Ada Lovelace",
      personId: "person-1",
    });
    await client.settled();

    const personOf = async () => {
      const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
      return recordRows(csv).find((row) => row.Kind === "Citation")?.["Checked by a person"];
    };
    expect(await personOf()).toBe("Ada Lovelace · 2026-10-16T08:30:00.000Z");

    write("The Moon pulls every sea");
    await client.settled();
    expect(await personOf()).toBe("Ada Lovelace · 2026-10-16T08:30:00.000Z · changed since");
  });
});

describe("#1933's acceptance: ten Citations, six marked, one edited, then sent", () => {
  // protects=#1933's acceptance criterion, with the edited mark kept as changed: of six Citations the User marked, the one whose sentence was edited shows as changed since, the record lists IncarnaMind's result for all ten and five checked by the person, and History keeps the Note as it was sent; fails_when=a count or the sent version is wrong; no_claim=the Word file's contents.
  test("the record lists five checked by the person, one changed since, every result, and History the export", async () => {
    const setup = await setUp();
    const { core, client, tides, mind, out } = setup;
    const lines = Array.from({ length: 10 }, (_, index) => `Line ${index + 1} cites the tides`);
    const write = (edited: number | null) =>
      writeMind(
        client,
        lines.map((line, index) =>
          paragraph(
            `p${index}`,
            text(index === edited ? `${line} again` : line),
            {
              ...citation(tides, "found"),
              attrs: { ...citation(tides, "found").attrs, id: `c${index}` },
            },
            text("."),
          ),
        ),
      );
    write(null);
    await client.settled();
    for (const index of [0, 1, 2, 3, 4, 5]) {
      addSignOff(client.doc, {
        id: randomUUID(),
        target: { kind: "citation", id: `c${index}` },
        at: "2026-10-16T08:30:00.000Z",
        contentHash: citationSignOffBasis(`${lines[index]}\uFFFC.`, {
          documentId: tides.id,
          contentHash: tides.contentHash,
          quote: QUOTE,
        }),
        deletedAt: null,
        name: "Ada Lovelace",
        personId: "person-1",
      });
    }
    await client.settled();
    write(2);
    await client.settled();
    const sent = await core.saveMindExport(mind.id, { format: "docx" });
    if (sent.status !== "saved") throw new Error(`Not saved: ${sent.status}`);

    const rows = recordRows(
      readFileSync((await saveRecord({ core, mind, out }, "csv")).path, "utf8"),
    ).filter((row) => row.Kind === "Citation");
    expect(rows).toHaveLength(10);
    expect(rows.every((row) => row.Result === "Quote found")).toBe(true);
    const people = rows.map((row) => row["Checked by a person"]);
    expect(
      people.filter((each) => each === "Ada Lovelace · 2026-10-16T08:30:00.000Z"),
    ).toHaveLength(5);
    expect(people.filter((each) => each?.endsWith("changed since"))).toHaveLength(1);
    expect(people.filter((each) => each === "")).toHaveLength(4);
    const { checkpoints } = await core.listCheckpoints(mind.id);
    expect(checkpoints.find((each) => each.reason === "export")?.file).toBe(sent.file.name);
  });
});

describe("What the check record can't know", () => {
  const sentence = "Spring tides come at new moon.";
  async function checkedBy(setup: Setup, model: Model) {
    writeMind(setup.client, [
      paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(setup.tides, sentence, "supported", model, {
            scope: { folderId: setup.folderId, widened: false },
          }),
        }),
      ),
    ]);
    await setup.client.settled();
  }

  test("a model whose provider was removed since says its service isn't recorded, not that it ran on this computer", async () => {
    const setup = await setUp();
    await checkedBy(setup, setup.haikuModel);
    await setup.core.deleteChatProvider(setup.haikuModel.providerId);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(recordRows(csv).map((row) => [row.Model, row.Service])).toEqual([
      ["Claude Haiku 5.5", "Not recorded"],
    ]);
    expect(summaryOf(csv).get("Models")).toBe("Claude Haiku 5.5 (Not recorded), 1 sentence check");

    await setup.core.updateSettings({ user: { language: "zh-CN" } });
    const zh = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    expect(recordRows(zh).map((row) => [row.模型, row.服务])).toEqual([
      ["Claude Haiku 5.5", "未记录"],
    ]);
  });

  test("a check whose mark names no model says so", async () => {
    const setup = await setUp();
    await checkedBy(setup, { providerId: "", modelId: "" });

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(recordRows(csv).map((row) => [row.Model, row.Service, row["Checked (UTC)"]])).toEqual([
      ["Not recorded", "", CHECKED],
    ]);
    expect(summaryOf(csv).get("Models")).toBe("Not recorded, 1 sentence check");
  });

  test("a Document deleted since says so where its file and size would be, and its hash stays", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await checkedBy(setup, setup.localModel);
    await setup.core.deleteDocument(setup.tides.id);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    await saveRecord(setup, "pdf");

    const [row] = recordRows(csv);
    expect(row).toMatchObject({
      Document: "Tides",
      File: "Document deleted",
      "Size (bytes)": "",
      "SHA-256": setup.tides.contentHash,
    });
    expect(printed[0]?.body).toContain("File</span> Document deleted ·");

    await setup.core.updateSettings({ user: { language: "zh-CN" } });
    const zh = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    expect(recordRows(zh)[0]?.文件).toBe("文档已删除");
  });

  test("a record cite uses a live name only for the same stable Document id, never another Document with the same content", async () => {
    const setup = await setUp();
    const sources = await createTempDataFolder();
    const [copy] = await addAndProcess(setup.core, [
      await writeSourceFile(sources, "Copy.txt", QUOTE),
    ]);
    if (!copy) throw new Error("The same-content copy was not added.");
    expect(copy.contentHash).toBe(setup.tides.contentHash);
    await writeRecordCites(setup);
    await setup.core.renameDocument(setup.tides.id, "Live Tides");

    const live = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(recordCiteRowsOf(live).map((row) => row.Document)).toEqual([
      "Live Tides",
      "Live Tides",
      "Live Tides",
      "Live Tides",
    ]);

    await setup.core.deleteDocument(setup.tides.id);
    const deleted = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    const rows = recordCiteRowsOf(deleted);
    expect(rows.map((row) => row.Document)).toEqual([
      "Stored Tides",
      "Stored Tides",
      "Stored Tides",
      "Stored Tides",
    ]);
    expect(rows.map((row) => row.File)).toEqual([
      "Document deleted",
      "Document deleted",
      "Document deleted",
      "Document deleted",
    ]);
    expect(rows.some((row) => row.Document === "Copy" || row.File === "Copy.txt")).toBe(false);
  });

  test("the Documents searched are the ones the checks searched: a Folder, everything, a Folder since deleted, or the Mind's chosen scope, a Linked folder's included", async () => {
    const setup = await setUp();
    const own = { folderId: setup.folderId, widened: false };
    const gone = await setup.core.createLibraryGroup({ name: "Old harbours", description: "" });
    const notes = join(await createTempDataFolder(), "Notes");
    await writeSourceFile(notes, "Holiday.md", "# Holiday\n\nLeave is 25 days.\n");
    await linkAndProcess(setup.core, notes);
    const linked = (await setup.core.listFolders()).find((folder) => folder.name === "Notes");
    if (!linked) throw new Error("The Linked folder has no Folder.");
    const chosen = (scope: Partial<{ folderIds: string[]; documentIds: string[] }>) => ({
      folderId: setup.folderId,
      widened: false,
      chosen: { folderIds: [], tagIds: [], documentIds: [], ...scope },
    });
    const checks = [
      ["Spring tides come at new moon.", own],
      ["Neap tides are weaker.", { folderId: null, widened: true }],
      ["Tidal ranges differ between harbours.", { folderId: gone.id, widened: false }],
      ["High water comes later each day.", chosen({ documentIds: [setup.tides.id] })],
      ["Leave is 25 days.", chosen({ folderIds: [linked.id] })],
    ] as const;
    writeMind(setup.client, [
      paragraph(
        randomUUID(),
        ...checks.flatMap(([sentence, scope]) => [
          text(sentence, {
            type: "claimCheck",
            attrs: checked(setup.tides, sentence, "supported", setup.localModel, { scope }),
          }),
          text(" "),
        ]),
      ),
    ]);
    await setup.client.settled();
    await setup.core.deleteLibraryGroup(gone.id);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    expect(summaryOf(csv).get("Documents searched")).toBe(
      "Harbours; All Documents; A deleted Folder; Tides; Notes",
    );
  });

  test("times are in UTC in both formats, with the year", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await checkedBy(setup, setup.localModel);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    await saveRecord(setup, "pdf");

    expect(recordRows(csv)[0]?.["Checked (UTC)"]).toBe(CHECKED);
    expect(printed[0]?.body).toContain("15 Oct 2026, 14:20 UTC");
  });
});

describe("The check record as PDF", () => {
  test("is printed with the summary, each item and a footer saying what it is", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeNotes(setup);
    await setup.core.setLocalOnly(true);

    const saved = await saveRecord(setup, "pdf");

    expect(saved.name).toBe("Check record – Harbour notes.pdf");
    expect(readFileSync(saved.path, "utf8")).toBe("%PDF-stand-in");
    const [document] = printed;
    expect(document).toMatchObject({
      language: "en",
      title: "Check record – Harbour notes",
      notes: [],
      footer:
        "This record lists what IncarnaMind checked and how. “Quote found” means the quoted words are on that page; it doesn’t mean they support the sentence.",
    });
    const body = document?.body ?? "";
    const sha256 = createHash("sha256").update(readFileSync(setup.file)).digest("hex");
    expect(body).toContain("Check record: Harbour notes");
    expect(body).toContain("16 Oct 2026, 09:00 UTC");
    expect(body).toContain("<div>Harbours</div><div>All Documents</div>");
    expect(body).toContain(
      '<th scope="row">“Keep everything on this computer” when exported</th><td><div>On</div></td>',
    );
    expect(body).toContain(
      "<div>Claude Haiku 5.5 (Anthropic), 1 sentence check</div><div>local-model (On this computer), 3 sentence checks</div>",
    );
    expect(body).toContain("Sentences checked against the Documents (5)");
    expect(body).toContain("Citations (3)");
    for (const sentence of [
      "Spring tides come at new moon.",
      "Penguins nest on the harbour cliffs.",
      "Their report says tides follow the Moon.",
    ]) {
      expect(body).toContain(sentence);
    }
    expect(body).toContain(
      "Checked by</span> Claude Haiku 5.5 (Anthropic) · 15 Oct 2026, 14:20 UTC",
    );
    expect(body).toContain("Checked by</span> IncarnaMind (On this computer)</p>");
    expect(body).toContain(
      `<code class="record-hash">${sha256.slice(0, 4)}…${sha256.slice(-4)}</code>`,
    );
    expect(body).not.toContain(sha256);
    expect(body).toContain("Contradicted</b> · Sentence · Someone else’s text");
    expect(body).toContain("Quote not found</b> · Citation · AI text");
    expect(body.match(/class="record-shape"/g)).toHaveLength(8);
  });

  test("shows the Mind's words as text: markup in a sentence or a quote is escaped", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const sentence = "<img src=x onerror=alert(1)> is not a picture.";
    writeMind(setup.client, [
      paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(setup.tides, sentence, "supported", setup.localModel),
        }),
      ),
    ]);
    await setup.client.settled();

    await saveRecord(setup, "pdf");

    const body = printed[0]?.body ?? "";
    expect(body).not.toContain("<img");
    expect(body).toContain("&lt;img src=x onerror=alert(1)&gt; is not a picture.");
  });

  test("lists record cites as their own PDF items, escapes their text, keeps full hashes and separates nearby evidence", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeRecordCites(setup);

    await saveRecord(setup, "pdf");

    const body = printed[0]?.body ?? "";
    expect(body).toContain("Sentences checked against the Documents (1)");
    expect(body).toContain("Citations (0)");
    expect(body).toContain("Record cites (4)");
    expect(body).toContain("Supported 1 · Partly 1 · Choose a Document 1 · Not found 1");
    expect(body).toContain(setup.tides.contentHash);
    expect(body).not.toContain("<img");
    expect(body).toContain(
      "Supported &lt;img src=x onerror=alert(1)&gt; &amp; &quot;quoted&quot; text.",
    );
    expect(body).toContain("Partly</b> · Record cite · Your text");
    expect(body).toContain("Choose a Document</b> · Record cite · Your text");
    expect(body).toContain("Not found</b> · Record cite · Your text");
    expect(body).toContain("Covered</span> The first part");
    expect(body).toContain("Uncovered</span> The second part");
    expect(body).toContain("Documents to choose from</span> Tides, &lt;Candidate &amp; Co&gt;");
    expect(body).toContain("Nearby Location</span> p. 47 · lines 5–9");
    expect(body).toContain("Passage nearby</span> “The point appears nearby instead.”");
    expect(body).toContain("p. 45 · lines 3–12");
    expect(body.match(/class="record-shape"/g)).toHaveLength(5);
    expect(body.match(/15 Oct 2026, 14:20 UTC/g)).toHaveLength(5);
    const rawOrder = ["Smith Dep. 45:3–12", "Ex. 7 at 3", "ECF No. 41 at 5", "Dkt. 41 at 6"];
    const positions = rawOrder.map((raw) => body.indexOf(raw));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  test("in Chinese, the PDF's record-cite words, outcomes and page lines are Chinese", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeRecordCites(setup);
    await setup.core.updateSettings({ user: { language: "zh-CN" } });

    await saveRecord(setup, "pdf");

    const body = printed[0]?.body ?? "";
    expect(body).toContain("记录引用（4）");
    expect(body).toContain("有依据 1 · 部分有依据 1 · 选择文档 1 · 未找到 1");
    expect(body).toContain("部分有依据</b> · 记录引用 · 你写的文字");
    expect(body).toContain("选择文档</b> · 记录引用 · 你写的文字");
    expect(body).toContain("未找到</b> · 记录引用 · 你写的文字");
    expect(body).toContain("第 45 页 · 第 3–12 行");
    expect(body).toContain("附近位置</span> 第 47 页 · 第 5–9 行");
    expect(body).toContain("有依据的部分</span> The first part");
    expect(body).toContain("无依据的部分</span> The second part");
  });

  test("in Chinese, the PDF's words and footer are Chinese", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeNotes(setup);
    await setup.core.updateSettings({ user: { language: "zh-CN" } });

    await saveRecord(setup, "pdf");

    expect(printed[0]).toMatchObject({
      language: "zh-CN",
      title: "核对记录 – Harbour notes",
      footer:
        "本记录列出 IncarnaMind 核对了什么、怎样核对。“找到引文”只说明引文的文字在那一页上，不说明它支持这句话。",
    });
    expect(printed[0]?.body).toContain("核对记录：Harbour notes");
    expect(printed[0]?.body).toContain("对照文档核对的句子（5）");
    expect(printed[0]?.body).toContain("核对方式</span> IncarnaMind（在这台电脑上）</p>");
    expect(printed[0]?.body).toContain("2026年10月15日 14:20 UTC");
  });

  test("a sentence no check ran for lists no model and no time", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeNotes(setup);

    await saveRecord(setup, "pdf");

    const body = printed[0]?.body ?? "";
    const refused = body.slice(body.indexOf("Nobody would say."));
    expect(refused.slice(0, refused.indexOf("</div>"))).not.toContain("Checked by");
  });
});

describe("Saving a check record", () => {
  test("writes the PDF and the CSV side by side under one name, and says so in one result", async () => {
    const { printer } = fakePrinter();
    const setup = await setUp({ printer });
    await writeNotes(setup);

    const saved = await setup.core.saveCheckRecord(setup.mind.id);

    expect(saved).toMatchObject({
      status: "saved",
      file: { name: "Check record – Harbour notes.pdf", defaulted: false },
      withCsv: true,
      failures: [],
    });
    expect(readdirSync(setup.out).sort()).toEqual([
      "Check record – Harbour notes.csv",
      "Check record – Harbour notes.pdf",
    ]);

    const second = await setup.core.saveCheckRecord(setup.mind.id);
    expect(second).toMatchObject({ file: { name: "Check record – Harbour notes 2.pdf" } });
    expect(readdirSync(setup.out).sort()).toEqual([
      "Check record – Harbour notes 2.csv",
      "Check record – Harbour notes 2.pdf",
      "Check record – Harbour notes.csv",
      "Check record – Harbour notes.pdf",
    ]);
  });

  test("a copy with no printer, or a printer that fails, keeps the CSV and says the PDF wasn't saved and why", async () => {
    const bare = await setUp();

    const without = await bare.core.saveCheckRecord(bare.mind.id);

    expect(without).toMatchObject({
      status: "saved",
      file: { name: "Check record – Harbour notes.csv" },
      withCsv: false,
      failures: [
        {
          format: "pdf",
          message: "This copy of IncarnaMind can’t make PDFs.",
          wording: { key: "error.checkRecord.noPdf" },
        },
      ],
    });
    expect(readdirSync(bare.out)).toEqual(["Check record – Harbour notes.csv"]);

    const broken = await setUp({
      printer: {
        print: async () => {
          throw new Error("The PDF took too long to lay out.");
        },
      },
    });
    const failed = await broken.core.saveCheckRecord(broken.mind.id);
    expect(failed).toMatchObject({
      withCsv: false,
      failures: [
        {
          format: "pdf",
          message: "Couldn’t lay out the PDF.",
          wording: { key: "error.pdf.notLaidOut" },
        },
      ],
    });
    expect(readdirSync(broken.out)).toEqual(["Check record – Harbour notes.csv"]);
  });

  test("a Mind that isn't there is refused, and the Mind it is of is left as it was", async () => {
    const setup = await setUp({ printer: fakePrinter().printer });
    await writeNotes(setup);
    const before = (await setup.core.openMind(setup.mind.id)).state;

    await setup.core.saveCheckRecord(setup.mind.id);
    await expect(setup.core.saveCheckRecord(randomUUID())).rejects.toThrow();

    expect((await setup.core.openMind(setup.mind.id)).state).toEqual(before);
  });
});

test.each(["paragraph", "blockquote"])(
  "waiting %s Citations and part receipts stay out of the check record until accepted",
  async (kind) => {
    const setup = await setUp();
    const { client, tides, localModel } = setup;
    const words = "The Moon pulls the sea.";
    const check = checked(tides, words, "supported", localModel);
    if (!check.evidence) throw new Error("Missing receipt fixture.");
    check.parts = [
      {
        ...pendingPart({ span: { start: 0, end: words.length }, kind: "fact" }),
        verdict: "supported",
        evidence: [{ ...check.evidence, id: "waiting-receipt" }],
      },
    ];
    const inline = citation(tides, "found");
    const waiting = paragraph(
      "waiting",
      text(words.slice(0, -1), { type: "claimCheck", attrs: check }),
      { ...inline, attrs: { ...inline.attrs, id: "waiting-inline" } },
      text(".", { type: "claimCheck", attrs: check }),
    );
    writeMind(client, [
      kind === "blockquote" ? { type: kind, content: [waiting] } : waiting,
      paragraph(
        "accepted",
        text("Accepted "),
        { ...inline, attrs: { ...inline.attrs, id: "accepted-inline" } },
        text("."),
      ),
    ]);
    const top = client.blocks.toArray()[0];
    if (!(top instanceof Y.XmlElement)) throw new Error("Missing proposed block.");
    setProposal(top, { id: "change", request: "request", kind: "insert" });
    await client.settled();
    const citations = async () =>
      recordRows(readFileSync((await saveRecord(setup, "csv")).path, "utf8")).filter(
        (row) => row.Kind === "Citation",
      );
    const visible = await citations();
    expect(visible).toHaveLength(1);
    expect(visible[0]?.Sentence).toContain("Accepted");
    top.removeAttribute(PROPOSAL_ATTRIBUTE);
    await client.settled();
    const accepted = await citations();
    expect(accepted).toHaveLength(3);
    expect(accepted.filter((row) => row.Sentence === words)).toHaveLength(2);
  },
);

describe("A sentence whose parts were judged on different models", () => {
  const SPLIT = "Spring tides come at new moon and neap tides at half moon.";
  const FIRST = "Spring tides come at new moon";
  const LATER = "2026-10-15T15:05:00.000Z";

  async function writeSplit(setup: Setup) {
    const sentence = checked(setup.tides, SPLIT, "supported", setup.haikuModel, {
      checkedAt: LATER,
    });
    const judged = (start: number, end: number, by: Model, at: string) => ({
      ...pendingPart({ span: { start, end }, kind: "fact" }),
      verdict: "supported" as const,
      evidence: sentence.evidence ? [sentence.evidence] : [],
      decidingEvidence: 0,
      ...by,
      checkedAt: at,
    });
    writeMind(setup.client, [
      paragraph(
        randomUUID(),
        text(SPLIT, {
          type: "claimCheck",
          attrs: {
            ...sentence,
            parts: [
              judged(0, FIRST.length, setup.localModel, CHECKED),
              judged(FIRST.length + 5, SPLIT.length - 1, setup.haikuModel, LATER),
            ],
          },
        }),
      ),
    ]);
    await setup.client.settled();
  }

  // protects=the record keeps each part's own model and time, oldest first, where a sentence's parts were judged on different models, and counts the sentence once for each model (#1667); fails_when=the record names only the sentence's latest model and time; no_claim=how parts come to differ, which the check's own tests show.
  test("the CSV lists each part's model, service and time, in the same order", async () => {
    const setup = await setUp();
    await writeSplit(setup);

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");

    const row = recordRows(csv).find((each) => each.Sentence === SPLIT);
    expect(row).toMatchObject({
      Model: "local-model; Claude Haiku 5.5",
      Service: "On this computer; Anthropic",
      "Checked (UTC)": `${CHECKED}; ${LATER}`,
    });
    expect(summaryOf(csv).get("Models")).toBe(
      "Claude Haiku 5.5 (Anthropic), 1 sentence check; local-model (On this computer), 1 sentence check",
    );
  });

  test.each([
    [
      "en",
      "Checked by</span> local-model (On this computer) · 15 Oct 2026, 14:20 UTC</p>",
      "Checked by</span> Claude Haiku 5.5 (Anthropic) · 15 Oct 2026, 15:05 UTC</p>",
    ],
    [
      "zh-CN",
      "核对方式</span> local-model（在这台电脑上） · 2026年10月15日 14:20 UTC</p>",
      "核对方式</span> Claude Haiku 5.5（Anthropic） · 2026年10月15日 15:05 UTC</p>",
    ],
  ] as const)(
    "the PDF names each part's checker with its own time (%s)",
    async (language, first, second) => {
      const { printed, printer } = fakePrinter();
      const setup = await setUp({ printer });
      await writeSplit(setup);
      await setup.core.updateSettings({ user: { language } });

      await saveRecord(setup, "pdf");

      const body = printed[0]?.body ?? "";
      expect(body).toContain(first);
      expect(body).toContain(second);
      expect(body.indexOf(first)).toBeLessThan(body.indexOf(second));
    },
  );
});

// protects=readRecord strips says, evidence, judgedOn and toCite whenever a mark is stale for an outside reader (`reach != null`), even when the deciding evidence is an in-scope Document (#2525); fails_when=staleForReach stops clearing prior explanation or evidence for an agent reader
test("readRecord strips prior explanation and evidence when a check is stale for an outside reader", async () => {
  const setup = await setUp();
  const { client, tides, localModel } = setup;
  const sentence = "Spring tides come at new moon across 2 Documents.";
  const evidence = {
    passageId: "passage-1",
    documentId: tides.id,
    documentName: "Tides",
    contentHash: tides.contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: null,
    quote: QUOTE,
    check: "found" as const,
    checkReason: null,
  };
  const mark: ClaimCheckAttributes = {
    ...checked(tides, sentence, "supported", localModel),
    says: "Tides says spring tides come at new moon, and the Library holds 2 Documents.",
    evidence,
    versions: [
      { documentId: tides.id, contentHash: tides.contentHash },
      { documentId: LIBRARY_FACTS, contentHash: "old-library-version" },
    ],
    parts: [
      {
        ...pendingPart({ span: { start: 0, end: sentence.length }, kind: "fact" }),
        verdict: "supported",
        says: "Tides says spring tides come at new moon.",
        evidence: [evidence],
        decidingEvidence: 0,
        versions: [
          { documentId: tides.id, contentHash: tides.contentHash },
          { documentId: LIBRARY_FACTS, contentHash: "old-library-version" },
        ],
      },
    ],
  };
  writeMind(client, [paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark }))]);
  await client.settled();

  const docs = await setup.core.listDocuments();
  const read = (reach: ReadonlySet<string> | null, libraryVersion: string | null) =>
    readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId: setup.folderId,
      title: "",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach,
      libraryVersion,
    });

  // For an outside reader whose Library version moved on (or is absent), explanation and evidence are stripped.
  for (const version of ["new-library-version", null]) {
    const [item] = read(new Set([tides.id]), version).sentences;
    expect(item).toMatchObject({
      result: "needsRecheck",
      says: null,
      evidence: null,
      judgedOn: null,
      toCite: null,
    });
  }

  // For the User (`reach: null`), the same version mismatch still flags needsRecheck while keeping the record's prior evidence.
  const [forUser] = read(null, "new-library-version").sentences;
  expect(forUser?.result).toBe("needsRecheck");
  expect(forUser?.says).toContain("Tides says");
});

describe("Per-sentence check record across outside and app checks (#3973)", () => {
  const TIDE_A = "Spring tides happen at new moon and raise harbour levels by 2.4 metres.";
  const TIDE_B = "Neap tides occur at quarter moon and raise levels by 0.9 metres.";

  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=every verdict from an outside check (report_check) and from the app's own check (checkSentences) exports its card verdict word (Overstated, Partly supported, Not found, Writer's own view, Contradicted, Supported, Not checked), its Passage(s) including further Passages, and its reason for every verdict except Supported (which hides "What it says" even on older marks), in both CSV and rendered HTML, in English and Chinese (#3973); fails_when=unsupported/overstated/partly-supported/own-view marks drop their reason or Passage, Supported shows "What it says", Not checked drops its reason, or further Passages are omitted.
  test("exports every verdict from an outside check and the app's own check cell by cell in CSV and PDF", async () => {
    const { printed, printer } = fakePrinter();
    const sources = await createTempDataFolder();
    const out = await createTempDataFolder();

    const appSupported = "Spring tides happen at new moon.";
    const appOverstated = "Spring tides flood every berth by 2.4 metres.";
    const appPartly = "Spring tides happen at new moon and stop ferries.";
    const appNotFound = "Dolphins swim past the breakwater daily.";
    const appContradicted = "Neap tides raise harbour levels by 5 metres.";
    const appOwnView = "The harbour board should dredge the north basin.";
    const appNotChecked = "Winter gales arrive without warning.";

    const plans: Record<string, Plan> = {
      [appSupported]: {
        verdict: "supported",
        quote: TIDE_A,
        says: "Tides A states spring tides happen at new moon.",
      },
      [appOverstated]: {
        verdict: "overstated",
        quote: TIDE_A,
        says: "Tides A says levels rise by 2.4 metres, not that every berth floods.",
      },
      [appPartly]: {
        verdict: "partly supported",
        quote: TIDE_A,
        says: "Tides A states new moon spring tides, but does not mention stopping ferries.",
      },
      [appNotFound]: {
        verdict: "not found",
        says: "No Document mentions dolphins by the breakwater.",
      },
      [appContradicted]: {
        verdict: "contradicted",
        quote: TIDE_B,
        says: "Tides B states neap tides raise levels by 0.9 metres, not 5 metres.",
      },
      [appOwnView]: {
        verdict: "own view",
        quote: TIDE_A,
        says: "A recommendation; Tides A notes the 2.4-metre tidal rise.",
      },
      [appNotChecked]: { reply: { text: "Unable to decide." } },
    };

    const { core } = await startAgentsCore(checkingModel(plans), {
      now: manualClock(NOW).now,
      printer,
    });
    const fileA = await writeSourceFile(sources, "TidesA.txt", TIDE_A);
    const fileB = await writeSourceFile(sources, "TidesB.txt", TIDE_B);
    const [docA, docB] = (await addAndProcess(core, [fileA, fileB])) as [Document, Document];
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing default local provider");
    const appModelId = "local-model";
    const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
    await core.assignDocumentGroup(docA.id, folder.id);
    await core.assignDocumentGroup(docB.id, folder.id);
    await core.setOutputLocation(out);
    await core.setAgentsEnabled(true);

    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      const res = (await agent.callTool({ name, arguments: args })) as {
        isError?: boolean;
        structuredContent?: unknown;
        content?: { text?: string }[];
      };
      expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
      return res.structuredContent as T;
    };

    const cite = async (docId: string, quote: string): Promise<string> => {
      const read = await call<{ passages: { passageId: string }[] }>("read_passages", {
        documentId: docId,
      });
      const passageId = read.passages[0]?.passageId;
      if (!passageId) throw new Error("Missing passage");
      const minted = await call<{ citations: { cite: string | null }[] }>("cite", {
        citations: [{ passageId, quote }],
      });
      const token = minted.citations[0]?.cite;
      if (!token) throw new Error(`Could not cite ${quote}`);
      return token;
    };

    const citeA = await cite(docA.id, TIDE_A);
    const citeB = await cite(docB.id, TIDE_B);

    const outSupported = "Spring tides raise harbour levels by 2.4 metres.";
    const outOverstated = "Both spring and neap tides raise harbour levels above 3 metres.";
    const outPartly = "Neap tides occur at quarter moon and cancel night crossings.";
    const outNotFound = "Seals rest on the outer beacon in July.";
    const outContradicted = "Neap tides raise harbour levels by 9 metres.";
    const outOwnView = "Passengers should expect wider swings at spring tides than at neap tides.";
    const outLibrary = "Your Library holds only weather reports from 2024.";

    const created = await call<{ mindId: string }>("create_mind", {
      title: "All verdicts",
      folderId: folder.id,
      markdown: [
        `${outSupported} ${citeA}`,
        `${outOverstated} ${citeA} ${citeB}`,
        `${outPartly} ${citeB}`,
        outNotFound,
        `${outContradicted} ${citeB}`,
        `${outOwnView} ${citeA} ${citeB}`,
        outLibrary,
      ].join("\n\n"),
    });

    const task = await call<{ task: string; sentences: { n: number; text: string }[] }>(
      "check_mind_yourself",
      { mindId: created.mindId },
    );
    const numOf = (sentence: string) => {
      const found = task.sentences.find((each) => each.text.includes(sentence));
      if (!found) throw new Error(`Missing sentence in task: ${sentence}`);
      return found.n;
    };
    await call("report_check", {
      mindId: created.mindId,
      task: task.task,
      results: [
        {
          n: numOf(outSupported),
          verdict: "supported",
          cites: [citeA],
          explanation: "TidesA states spring tides raise levels by 2.4 metres.",
        },
        {
          n: numOf(outOverstated),
          verdict: "overstated",
          cites: [citeA, citeB],
          otherwise: [citeA, citeB],
          explanation:
            "TidesA gives 2.4 metres and TidesB gives 0.9 metres, neither above 3 metres.",
        },
        {
          n: numOf(outPartly),
          verdict: "partly supported",
          cites: [citeB],
          explanation:
            "TidesB states quarter moon neap tides, but says nothing about night crossings.",
        },
        {
          n: numOf(outNotFound),
          verdict: "not found",
          cites: [],
          explanation: "Neither Document mentions seals on the outer beacon.",
        },
        {
          n: numOf(outContradicted),
          verdict: "contradicted",
          cites: [citeB],
          otherwise: [citeB],
          explanation: "TidesB states 0.9 metres, not 9 metres.",
        },
        {
          n: numOf(outOwnView),
          verdict: "own view",
          cites: [citeA, citeB],
          explanation: "Guidance for passengers drawing on the 2.4 m and 0.9 m tidal rises.",
        },
        {
          n: numOf(outLibrary),
          verdict: "library unsettled",
          cites: [],
          explanation: "Library lists do not show what the Documents cover.",
        },
      ],
    });

    // Append sentences checked by the app's own check on the same Note.
    const client = await connectToMind(core, created.mindId);
    const appSentences = [
      appSupported,
      appOverstated,
      appPartly,
      appNotFound,
      appContradicted,
      appOwnView,
      appNotChecked,
    ];
    const startBlock = client.blocks.length;
    client.doc.transact(() => {
      for (const sentence of appSentences) {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute("id", randomUUID());
        const t = new Y.XmlText();
        t.insert(0, sentence);
        p.insert(0, [t]);
        client.blocks.insert(client.blocks.length, [p]);
      }
    });
    await client.settled();

    const blockIds = client.blocks
      .toArray()
      .slice(startBlock)
      .map((node) => (node instanceof Y.XmlElement ? String(node.getAttribute("id")) : ""));
    const checkRes = await core.checkSentences({
      requestId: randomUUID(),
      mindId: created.mindId,
      from: { blockId: blockIds[0] ?? "", offset: 0 },
      to: { blockId: blockIds.at(-1) ?? "", offset: (appSentences.at(-1) ?? "").length },
      action: "check-against-documents",
      model: { providerId: provider.id, modelId: appModelId },
    });
    expect(checkRes.kind).toBe("checked");

    // Verify check_mind returns overstated & partly-supported with reason and Passage, and does not leak unquoted says.
    const mindChecked = await call<{
      claims: {
        sentence: string;
        result: string;
        says: string | null;
        document: string | null;
        quote: string | null;
      }[];
    }>("check_mind", { mindId: created.mindId });
    const claimFor = (sentence: string) =>
      mindChecked.claims.find((each) => each.sentence === sentence);
    expect(claimFor(outOverstated)).toMatchObject({
      result: "overstated",
      says: "TidesA gives 2.4 metres and TidesB gives 0.9 metres, neither above 3 metres.",
      document: "TidesA",
      quote: TIDE_A,
    });
    expect(claimFor(outPartly)).toMatchObject({
      result: "partly-supported",
      says: "TidesB states quarter moon neap tides, but says nothing about night crossings.",
      document: "TidesB",
      quote: TIDE_B,
    });
    expect(claimFor(outNotFound)).toMatchObject({
      result: "not-found",
      says: null,
      document: null,
      quote: null,
    });
    expect(claimFor(appOverstated)).toMatchObject({
      result: "overstated",
      says: "Tides A says levels rise by 2.4 metres, not that every berth floods.",
      document: "TidesA",
      quote: TIDE_A,
    });

    // Export CSV + PDF in English and assert cell by cell.
    const saved = await core.saveCheckRecord(created.mindId);
    expect(saved.status).toBe("saved");
    const csv = readFileSync(join(out, "Check record – All verdicts.csv"), "utf8");
    const allCsvRows = recordRows(csv);
    const rows = allCsvRows.filter((row) => row.Kind === "Sentence");
    const rowFor = (sentence: string) => rows.find((row) => row.Sentence === sentence);
    const rowsFor = (sentence: string) =>
      allCsvRows.filter(
        (row) => row.Sentence === sentence && (row.Kind === "Sentence" || row.Kind === "Passage"),
      );

    // Every Kind=Sentence row matches the summary counts at the top (further Passages never double-count).
    const summarySentenceCount = (summaryOf(csv).get("Sentences") ?? "")
      .split("; ")
      .reduce((total, entry) => total + Number(entry.split(" ").at(-1) ?? 0), 0);
    expect(rows).toHaveLength(summarySentenceCount);
    const overNum = rowFor(outOverstated)?.["Sentence number"];
    expect(Number(overNum)).toBeGreaterThan(0);

    const sizeA = String(statSync(fileA).size);
    const sizeB = String(statSync(fileB).size);
    const shaA = createHash("sha256").update(readFileSync(fileA)).digest("hex");
    const shaB = createHash("sha256").update(readFileSync(fileB)).digest("hex");

    expect(rowFor(outSupported)).toMatchObject({
      Result: "Supported",
      Document: "TidesA",
      File: basename(fileA),
      "Size (bytes)": sizeA,
      "SHA-256": shaA,
      Quote: TIDE_A,
      "What it says": "",
      Model: "Claude Code",
    });
    expect(rowsFor(outOverstated)).toMatchObject([
      {
        Kind: "Sentence",
        Result: "Overstated",
        Document: "TidesA",
        File: basename(fileA),
        "Size (bytes)": sizeA,
        "SHA-256": shaA,
        Quote: TIDE_A,
        "What it says":
          "TidesA gives 2.4 metres and TidesB gives 0.9 metres, neither above 3 metres.",
        Model: "Claude Code",
        "Sentence number": overNum,
      },
      {
        Kind: "Passage",
        Sentence: outOverstated,
        Result: "",
        Text: "",
        Document: "TidesB",
        File: basename(fileB),
        "Size (bytes)": sizeB,
        "SHA-256": shaB,
        Quote: TIDE_B,
        "What it says": "",
        Model: "",
        Service: "",
        "Checked (UTC)": "",
        "Sentence number": overNum,
      },
    ]);
    expect(rowFor(outPartly)).toMatchObject({
      Result: "Partly supported",
      Document: "TidesB",
      File: basename(fileB),
      "Size (bytes)": sizeB,
      "SHA-256": shaB,
      Quote: TIDE_B,
      "What it says":
        "TidesB states quarter moon neap tides, but says nothing about night crossings.",
      Model: "Claude Code",
    });
    expect(rowFor(outNotFound)).toMatchObject({
      Result: "Not found",
      Document: "",
      Quote: "",
      "What it says": "Neither Document mentions seals on the outer beacon.",
      Model: "Claude Code",
    });
    expect(rowFor(outContradicted)).toMatchObject({
      Result: "Contradicted",
      Document: "TidesB",
      Quote: TIDE_B,
      "What it says": "TidesB states 0.9 metres, not 9 metres.",
      Model: "Claude Code",
    });
    const ownNum = rowFor(outOwnView)?.["Sentence number"];
    expect(rowsFor(outOwnView)).toMatchObject([
      {
        Kind: "Sentence",
        Result: "Writer’s own view",
        Document: "TidesA",
        File: basename(fileA),
        "Size (bytes)": sizeA,
        Quote: TIDE_A,
        "What it says": "Guidance for passengers drawing on the 2.4 m and 0.9 m tidal rises.",
        Model: "Claude Code",
        "Sentence number": ownNum,
      },
      {
        Kind: "Passage",
        Sentence: outOwnView,
        Result: "",
        Text: "",
        Document: "TidesB",
        File: basename(fileB),
        "Size (bytes)": sizeB,
        Quote: TIDE_B,
        "What it says": "",
        Model: "",
        Service: "",
        "Checked (UTC)": "",
        "Sentence number": ownNum,
      },
    ]);
    expect(rowFor(outLibrary)).toMatchObject({
      Result: "Not checked",
      Document: "",
      Quote: "",
      "What it says": "Only your Library’s counts, names and kinds can be checked.",
      Model: "",
    });

    // App's own check rows on the same Note.
    expect(rowFor(appSupported)).toMatchObject({
      Result: "Supported",
      Document: "TidesA",
      Quote: TIDE_A,
      "What it says": "",
      Model: appModelId,
      Service: "On this computer",
    });
    expect(rowFor(appOverstated)).toMatchObject({
      Result: "Overstated",
      Document: "TidesA",
      Quote: TIDE_A,
      "What it says": "Tides A says levels rise by 2.4 metres, not that every berth floods.",
      Model: appModelId,
    });
    expect(rowFor(appPartly)).toMatchObject({
      Result: "Partly supported",
      Document: "TidesA",
      Quote: TIDE_A,
      "What it says":
        "Tides A states new moon spring tides, but does not mention stopping ferries.",
      Model: appModelId,
    });
    expect(rowFor(appNotFound)).toMatchObject({
      Result: "Not found",
      Document: "",
      Quote: "",
      "What it says": "No Document mentions dolphins by the breakwater.",
      Model: appModelId,
    });
    expect(rowFor(appContradicted)).toMatchObject({
      Result: "Contradicted",
      Document: "TidesB",
      Quote: TIDE_B,
      "What it says": "Tides B states neap tides raise levels by 0.9 metres, not 5 metres.",
      Model: appModelId,
    });
    expect(rowFor(appOwnView)).toMatchObject({
      Result: "Writer’s own view",
      Document: "TidesA",
      Quote: TIDE_A,
      "What it says": "A recommendation; Tides A notes the 2.4-metre tidal rise.",
      Model: appModelId,
    });
    expect(rowFor(appNotChecked)).toMatchObject({
      Result: "Not checked",
      Document: "",
      Quote: "",
      "What it says": "The model’s reply couldn’t be read.",
      Model: "",
    });

    // Rendered PDF HTML checks: Supported has no "What it says"; Overstated / multi-Passage / Not checked show all details.
    const body = printed[0]?.body ?? "";
    const blockFor = (sentence: string) => {
      const at = body.indexOf(sentence);
      expect(at, `Missing in PDF HTML: ${sentence}`).toBeGreaterThan(-1);
      return body.slice(at, body.indexOf("</div>", at));
    };
    expect(blockFor(outSupported)).not.toContain("What it says");
    expect(blockFor(appSupported)).not.toContain("What it says");
    expect(blockFor(outOverstated)).toContain("Overstated</b>");
    expect(blockFor(outOverstated)).toContain("TidesA");
    expect(blockFor(outOverstated)).toContain("TidesB");
    expect(blockFor(outOverstated)).toContain(
      "TidesA gives 2.4 metres and TidesB gives 0.9 metres, neither above 3 metres.",
    );
    expect(blockFor(outPartly)).toContain("Partly supported</b>");
    expect(blockFor(outOwnView)).toContain("Writer’s own view</b>");
    expect(blockFor(outOwnView)).toContain(TIDE_B);
    expect(blockFor(outLibrary)).toContain(
      "Only your Library’s counts, names and kinds can be checked.",
    );

    // Chinese labels & reasons match the card strings.
    await core.updateSettings({ user: { language: "zh-CN" } });
    await core.saveCheckRecord(created.mindId);
    const zhCsv = readFileSync(join(out, "核对记录 – All verdicts.csv"), "utf8");
    const zhAll = recordRows(zhCsv);
    const zhRows = zhAll.filter((row) => row.类型 === "句子");
    const zhFor = (sentence: string) => zhRows.find((row) => row.句子 === sentence);
    expect(zhFor(outSupported)?.核对结果).toBe("有依据");
    expect(zhFor(outSupported)?.文档所述).toBe("");
    expect(zhFor(outOverstated)?.核对结果).toBe("夸大");
    const zhOverPassages = zhAll.filter((row) => row.类型 === "段落" && row.句子 === outOverstated);
    expect(zhOverPassages).toMatchObject([
      {
        类型: "段落",
        句子: outOverstated,
        核对结果: "",
        文档: "TidesB",
        文档所述: "",
        模型: "",
        句子序号: zhFor(outOverstated)?.句子序号,
      },
    ]);
    expect(zhFor(outPartly)?.核对结果).toBe("部分有依据");
    expect(zhFor(outNotFound)?.核对结果).toBe("未找到");
    expect(zhFor(outOwnView)?.核对结果).toBe("作者的判断");
    expect(zhFor(outLibrary)?.核对结果).toBe("未核对");
    expect(zhFor(outLibrary)?.文档所述).toBe("只能核对资料库的数量、名称和类型。");

    await agent.close();
  });

  // protects=every Passage (primary and further Passages) in a check record is gated by reach and walling so a reader never sees a Passage they could not open in the app (#3973); fails_when=moreEvidence leaks a Passage outside reach or inside a walled Folder.
  test("never includes a further Passage outside reach or inside a walled Folder", async () => {
    const setup = await setUp();
    const { client, tides, localModel, folderId } = setup;
    const sources = await createTempDataFolder();
    const [walledDoc] = (await addAndProcess(setup.core, [
      await writeSourceFile(sources, "Secret.txt", "Private harbour revenue was £9 million."),
    ])) as [Document];
    const sentence = "Harbour tides and revenue moved together.";
    const citeOpen = {
      passageId: "p-open",
      documentId: tides.id,
      documentName: "Tides",
      contentHash: tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const citeWalled = {
      passageId: "p-walled",
      documentId: walledDoc.id,
      documentName: "Secret",
      contentHash: walledDoc.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Private harbour revenue was £9 million.",
      check: "found" as const,
      checkReason: null,
    };
    const mark: ClaimCheckAttributes = {
      ...checked(tides, sentence, "unsupported", localModel, {
        scope: { folderId, widened: false },
        evidence: null,
        says: null,
        unsupported: {
          word: "overstated",
          reason: "Documents do not link tides and revenue.",
          covered: null,
          uncovered: null,
          found: true,
          quoted: citeOpen,
        },
        versions: [
          { documentId: tides.id, contentHash: tides.contentHash },
          { documentId: walledDoc.id, contentHash: walledDoc.contentHash },
        ],
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: sentence.length }, kind: "fact" }),
            verdict: "unsupported",
            evidence: [citeOpen, citeWalled],
            restsOnEveryQuote: true,
            unsupported: {
              word: "overstated",
              reason: "Documents do not link tides and revenue.",
              covered: null,
              uncovered: null,
              found: true,
              quoted: citeOpen,
            },
            versions: [
              { documentId: tides.id, contentHash: tides.contentHash },
              { documentId: walledDoc.id, contentHash: walledDoc.contentHash },
            ],
          },
        ],
      }),
    };
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await client.settled();

    const docs = await setup.core.listDocuments();
    // 1. Reader with reach excluding walledDoc: staleForReach clears everything.
    const restricted = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId,
      title: "",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: new Set([tides.id]),
    });
    expect(restricted.sentences[0]).toMatchObject({
      result: "needsRecheck",
      says: null,
      evidence: null,
      judgedOn: null,
    });
    expect(restricted.sentences[0]?.moreEvidence).toBeUndefined();

    // 2. Reader where walledDoc is keptInside another Folder: Tides stays shown, a withheld
    //    Passage row notes the walled Folder, and the stored explanation is withheld.
    const walled = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId,
      title: "",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: null,
      keptInside: (id) => (id === walledDoc.id ? "Private Folder" : null),
    });
    expect(walled.sentences[0]?.evidence?.name).toBe("Tides");
    expect(walled.sentences[0]?.moreEvidence).toEqual([
      {
        name: "Kept inside Private Folder",
        file: null,
        deleted: false,
        size: null,
        sha256: null,
        location: null,
        quote: null,
      },
    ]);
    expect(walled.sentences[0]?.says).toBeNull();
  });

  // protects=older stored claimCheck marks written before parts/unsupported.word existed still export cleanly without error, keeping Contradicted/Not found text intact while hiding "What it says" on Supported marks (#3973); fails_when=missing newer fields crash or change older Contradicted/Not found rows, or an older Supported mark leaks its stored "says" line.
  test("exports older stored marks without newer fields cleanly while hiding What it says on Supported", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, client, tides, localModel, out, mind } = setup;
    const oldSupported = "Spring tides arrive at new moon.";
    const oldContradicted = "Neap tides happen at full moon.";
    const oldNotFound = "Fog closes the outer bar every Friday.";

    writeMind(client, [
      paragraph(
        randomUUID(),
        text(oldSupported, {
          type: "claimCheck",
          attrs: checked(tides, oldSupported, "supported", localModel, {
            says: "Old stored note confirming spring tides.",
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(oldContradicted, {
          type: "claimCheck",
          attrs: checked(tides, oldContradicted, "contradicted", localModel, {
            says: "Tides says spring tides happen at new moon.",
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(oldNotFound, {
          type: "claimCheck",
          attrs: checked(tides, oldNotFound, "unsupported", localModel, {
            evidence: null,
            says: null,
          }),
        }),
      ),
    ]);
    await client.settled();

    const saved = await core.saveCheckRecord(mind.id);
    expect(saved.status).toBe("saved");
    const csv = readFileSync(join(out, "Check record – Harbour notes.csv"), "utf8");
    const rows = recordRows(csv).filter((row) => row.Kind === "Sentence");
    const rowFor = (sentence: string) => rows.find((row) => row.Sentence === sentence);

    expect(rowFor(oldSupported)).toMatchObject({
      Result: "Supported",
      Document: "Tides",
      Quote: QUOTE,
      "What it says": "",
    });
    expect(rowFor(oldContradicted)).toMatchObject({
      Result: "Contradicted",
      Document: "Tides",
      Quote: QUOTE,
      "What it says": "Tides says spring tides happen at new moon.",
    });
    expect(rowFor(oldNotFound)).toMatchObject({
      Result: "Not found",
      Document: "",
      Quote: "",
      "What it says": "",
    });
    const body = printed[0]?.body ?? "";
    expect(body).not.toContain("Old stored note confirming spring tides.");
    expect(body).toContain("Tides says spring tides happen at new moon.");
  });

  // protects=a two-part sentence's head carries the card's own head verdict word from check.unsupported (never borrowing a child part's word), each part exports its own Part row with its own word, reason and Passage, and check_mind returns the head word with a reach-gated parts list (#3973); fails_when=head verdict word is pulled from part B, part reasons cross to the head, or check_mind returns "overstated" at the head instead of parts.
  test("multi-part sentence uses the card's head word and exports each part on its own row and in check_mind", async () => {
    const { printed, printer } = fakePrinter();
    const sources = await createTempDataFolder();
    const out = await createTempDataFolder();
    const { core } = await startAgentsCore(checkingModel({}), {
      now: manualClock(NOW).now,
      printer,
    });
    const file = await writeSourceFile(sources, "Tides.txt", QUOTE);
    const [tides] = (await addAndProcess(core, [file])) as [Document];
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
    await core.assignDocumentGroup(tides.id, folder.id);
    await core.setOutputLocation(out);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      const res = (await agent.callTool({ name, arguments: args })) as {
        isError?: boolean;
        structuredContent?: unknown;
        content?: { text?: string }[];
      };
      expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
      return res.structuredContent as T;
    };

    const partA = "Dolphins pass the breakwater";
    const partB = "spring tides flood every berth";
    const sentence = `${partA} and ${partB}.`;
    const created = await call<{ mindId: string }>("create_mind", {
      title: "Two parts",
      folderId: folder.id,
      markdown: sentence,
    });
    const tidesEvidence = {
      passageId: "p-1",
      documentId: tides.id,
      documentName: "Tides",
      contentHash: tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const mark: ClaimCheckAttributes = {
      ...checked(tides, sentence, "unsupported", localModel, {
        scope: { folderId: folder.id, widened: false },
        evidence: null,
        says: null,
        unsupported: {
          word: "not-found",
          reason: "No Document mentions dolphins.",
          covered: null,
          uncovered: null,
          found: true,
        },
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: partA.length }, kind: "fact" }),
            verdict: "unsupported",
            evidence: [],
            unsupported: {
              word: "not-found",
              reason: "No Document mentions dolphins.",
              covered: null,
              uncovered: null,
            },
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          },
          {
            ...pendingPart({
              span: { start: partA.length + 5, end: sentence.length - 1 },
              kind: "fact",
            }),
            verdict: "unsupported",
            evidence: [tidesEvidence],
            unsupported: {
              word: "overstated",
              reason: "Tides says spring tides happen at new moon, not that every berth floods.",
              covered: null,
              uncovered: null,
              found: true,
            },
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          },
        ],
      }),
    };
    const client = await connectToMind(core, created.mindId);
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await client.settled();

    const saved = await core.saveCheckRecord(created.mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const csvName = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`;
    const csv = readFileSync(join(out, csvName), "utf8");
    const rows = recordRows(csv);
    expect(rows.filter((row) => row.Kind === "Sentence")).toHaveLength(1);
    expect(rows.filter((row) => row.Kind === "Part")).toHaveLength(2);
    expect(rows).toMatchObject([
      {
        Kind: "Sentence",
        Sentence: sentence,
        Result: "Unsupported",
        Document: "",
        Quote: "",
        "What it says": "",
        "Sentence number": "1",
      },
      {
        Kind: "Part",
        Sentence: partA,
        Result: "Not found",
        Document: "",
        Quote: "",
        "What it says": "No Document mentions dolphins.",
        "Sentence number": "1",
      },
      {
        Kind: "Part",
        Sentence: partB,
        Result: "Overstated",
        Document: "Tides",
        Quote: QUOTE,
        "What it says": "Tides says spring tides happen at new moon, not that every berth floods.",
        "Sentence number": "1",
      },
    ]);
    expect(summaryOf(csv).get("Sentences")).toBe("Unsupported 1");

    // A part resting on two Passages writes Kind="Passage" for the second Passage so Part counts stay exact.
    const secondEvidence = {
      ...tidesEvidence,
      passageId: "p-2",
      quote: "Neap tides happen at quarter moon.",
    };
    const twoPassagePartMark: ClaimCheckAttributes = {
      ...mark,
      parts: [
        ...(mark.parts ?? []).slice(0, 1),
        ...(mark.parts?.[1]
          ? [{ ...mark.parts[1], evidence: [tidesEvidence, secondEvidence] }]
          : []),
      ],
    };
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: twoPassagePartMark })),
    ]);
    await client.settled();
    const savedTwo = await core.saveCheckRecord(created.mindId);
    if (savedTwo.status !== "saved") throw new Error(`Not saved: ${savedTwo.status}`);
    const csvTwo = readFileSync(
      join(out, `${savedTwo.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const rowsTwo = recordRows(csvTwo);
    expect(rowsTwo.filter((row) => row.Kind === "Sentence")).toHaveLength(1);
    expect(rowsTwo.filter((row) => row.Kind === "Part")).toHaveLength(2);
    expect(rowsTwo.filter((row) => row.Kind === "Passage")).toMatchObject([
      {
        Kind: "Passage",
        Sentence: partB,
        Result: "",
        Document: "Tides",
        Quote: "Neap tides happen at quarter moon.",
        "What it says": "",
        Model: "",
        "Sentence number": "1",
      },
    ]);

    const body = printed[0]?.body ?? "";
    expect(body).toContain("Unsupported</b> · Sentence");
    expect(body).toContain("Not found</b> · Part");
    expect(body).toContain("Overstated</b> · Part");

    const mindChecked = await call<{
      claims: {
        sentence: string;
        result: string;
        says: string | null;
        document: string | null;
        parts?: { word: string; says: string | null; document: string | null }[];
      }[];
    }>("check_mind", { mindId: created.mindId });
    expect(mindChecked.claims).toEqual([
      expect.objectContaining({
        sentence,
        result: "unsupported",
        says: null,
        document: null,
        parts: [
          { word: "not-found", says: null, document: null },
          {
            word: "overstated",
            says: "Tides says spring tides happen at new moon, not that every berth floods.",
            document: "Tides",
          },
        ],
      }),
    ]);

    await core.updateSettings({ user: { language: "zh-CN" } });
    const zhSaved = await core.saveCheckRecord(created.mindId);
    if (zhSaved.status !== "saved") throw new Error(`Not saved: ${zhSaved.status}`);
    const zhCsv = readFileSync(
      join(out, `${zhSaved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    expect(recordRows(zhCsv).map((row) => [row.类型, row.核对结果, row.句子序号])).toEqual([
      ["句子", "无依据", "1"],
      ["部分", "未找到", "1"],
      ["部分", "夸大", "1"],
      ["段落", "", "1"],
    ]);

    await agent.close();
  });

  // protects=a supported part's workedOut line never crosses to the sentence head, to another unsupported part, or to check_mind (#3973); fails_when=workedOut from part A appears under "What it says" on the head, on part B, or in check_mind.
  test("a supported part's workedOut never crosses to the head or an unsupported part", async () => {
    const { printed, printer } = fakePrinter();
    const sources = await createTempDataFolder();
    const out = await createTempDataFolder();
    const { core } = await startAgentsCore(checkingModel({}), {
      now: manualClock(NOW).now,
      printer,
    });
    const file = await writeSourceFile(sources, "Tides.txt", QUOTE);
    const [tides] = (await addAndProcess(core, [file])) as [Document];
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
    await core.assignDocumentGroup(tides.id, folder.id);
    await core.setOutputLocation(out);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      const res = (await agent.callTool({ name, arguments: args })) as {
        isError?: boolean;
        structuredContent?: unknown;
        content?: { text?: string }[];
      };
      expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
      return res.structuredContent as T;
    };

    const partA = "Spring tides come at new moon";
    const partB = "whales sing in the harbour";
    const sentence = `${partA} and ${partB}.`;
    const created = await call<{ mindId: string }>("create_mind", {
      title: "No cross reason",
      folderId: folder.id,
      markdown: sentence,
    });
    const tidesEvidence = {
      passageId: "p-1",
      documentId: tides.id,
      documentName: "Tides",
      contentHash: tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const mark: ClaimCheckAttributes = {
      ...checked(tides, sentence, "unsupported", localModel, {
        scope: { folderId: folder.id, widened: false },
        evidence: null,
        says: null,
        unsupported: { reason: null, covered: null, uncovered: null, found: true },
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: partA.length }, kind: "fact" }),
            verdict: "supported",
            evidence: [tidesEvidence],
            workedOut: "Working of part A only.",
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          },
          {
            ...pendingPart({
              span: { start: partA.length + 5, end: sentence.length - 1 },
              kind: "fact",
            }),
            verdict: "unsupported",
            evidence: [],
            unsupported: { reason: null, covered: null, uncovered: null, found: true },
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          },
        ],
      }),
    };
    const client = await connectToMind(core, created.mindId);
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await client.settled();

    const saved = await core.saveCheckRecord(created.mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    const csv = readFileSync(
      join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const rows = recordRows(csv);
    expect(rows).toMatchObject([
      { Kind: "Sentence", Sentence: sentence, Result: "Unsupported", "What it says": "" },
      { Kind: "Part", Sentence: partA, Result: "Supported", Document: "Tides", "What it says": "" },
      { Kind: "Part", Sentence: partB, Result: "Unsupported", Document: "", "What it says": "" },
    ]);
    expect(csv).not.toContain("Working of part A only.");
    expect(printed[0]?.body ?? "").not.toContain("Working of part A only.");

    const mindChecked = await call<{
      claims: {
        sentence: string;
        result: string;
        says: string | null;
        parts?: { word: string; says: string | null; document: string | null }[];
      }[];
    }>("check_mind", { mindId: created.mindId });
    expect(mindChecked.claims).toEqual([
      expect.objectContaining({
        sentence,
        result: "unsupported",
        says: null,
        parts: [
          { word: "supported", says: null, document: "Tides" },
          { word: "unsupported", says: null, document: null },
        ],
      }),
    ]);

    await agent.close();
  });

  // protects=multiple Passages under one sentence or part export as separate CSV rows with numeric sizes and lossless fields even when file names and quotes contain "; " (#3973); fails_when=csv.ts joins multiple Passages with "; ".
  test("exports multiple Passages as separate CSV rows without joining on semicolons", async () => {
    const setup = await setUp({ printer: fakePrinter().printer });
    const sources = await createTempDataFolder();
    const gullsQuote = "Gulls nest on the west cliff; terns nest on the spit.";
    const gullsFile = await writeSourceFile(sources, "Gulls; Terns.txt", gullsQuote);
    const [gulls] = (await addAndProcess(setup.core, [gullsFile])) as [Document];
    const sentence = "Seabirds nest around the harbour during spring tides.";
    const citeGulls = {
      passageId: "p-gulls",
      documentId: gulls.id,
      documentName: "Gulls; Terns",
      contentHash: gulls.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: gullsQuote,
      check: "found" as const,
      checkReason: null,
    };
    const citeTides = {
      passageId: "p-tides",
      documentId: setup.tides.id,
      documentName: "Tides",
      contentHash: setup.tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const mark: ClaimCheckAttributes = {
      ...checked(gulls, sentence, "unsupported", setup.localModel, {
        scope: { folderId: setup.folderId, widened: false },
        evidence: null,
        says: null,
        unsupported: {
          word: "overstated",
          reason: "Neither Document links seabird nesting to spring tides.",
          covered: null,
          uncovered: null,
          found: true,
        },
        versions: [
          { documentId: gulls.id, contentHash: gulls.contentHash },
          { documentId: setup.tides.id, contentHash: setup.tides.contentHash },
        ],
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: sentence.length }, kind: "fact" }),
            verdict: "unsupported",
            evidence: [citeGulls, citeTides],
            restsOnEveryQuote: true,
            unsupported: {
              word: "overstated",
              reason: "Neither Document links seabird nesting to spring tides.",
              covered: null,
              uncovered: null,
              found: true,
            },
            versions: [
              { documentId: gulls.id, contentHash: gulls.contentHash },
              { documentId: setup.tides.id, contentHash: setup.tides.contentHash },
            ],
          },
        ],
      }),
    };
    writeMind(setup.client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await setup.client.settled();

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    const rows = recordRows(csv);
    expect(rows.filter((row) => row.Kind === "Sentence")).toHaveLength(1);
    expect(summaryOf(csv).get("Sentences")).toBe("Overstated 1");
    expect(rows).toMatchObject([
      {
        Kind: "Sentence",
        Sentence: sentence,
        Result: "Overstated",
        Document: "Gulls; Terns",
        File: "Gulls; Terns.txt",
        "Size (bytes)": String(statSync(gullsFile).size),
        Quote: gullsQuote,
        "What it says": "Neither Document links seabird nesting to spring tides.",
        Model: "local-model",
        "Sentence number": "1",
      },
      {
        Kind: "Passage",
        Sentence: sentence,
        Result: "",
        Text: "",
        Document: "Tides",
        File: basename(setup.file),
        "Size (bytes)": String(statSync(setup.file).size),
        Quote: QUOTE,
        "What it says": "",
        Model: "",
        Service: "",
        "Checked (UTC)": "",
        "Sentence number": "1",
      },
    ]);
  });

  // protects=needsRecheck (deleted/changed Document) and changed (edited sentence) stay on check.evidence and check.says only with no fallback to part Passages or reasons and no Part rows (#3973); fails_when=stale or edited sentences pull Passages or reasons from parts.
  test("needsRecheck and changed stay on check.evidence and check.says with no fallback or part rows", async () => {
    const setup = await setUp();
    const { client, tides, localModel, folderId } = setup;
    const staleSentence = "Harbour tides flood the pier and close the road.";
    const editedBefore = "Spring tides reach three metres and flood the quay.";
    const editedAfter = "Spring tides reach four metres and flood the quay.";
    const citeTides = {
      passageId: "p-1",
      documentId: tides.id,
      documentName: "Tides",
      contentHash: tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const makeMark = (textValue: string): ClaimCheckAttributes => {
      const splitAt = textValue.indexOf(" and ");
      return {
        ...checked(tides, textValue, "unsupported", localModel, {
          scope: { folderId, widened: false },
          evidence: null,
          says: null,
          unsupported: {
            word: "partly-supported",
            reason: "Old part reason that should not show on stale check.",
            covered: "Spring tides",
            uncovered: "flood the pier",
            found: true,
            quoted: citeTides,
          },
          parts: [
            {
              ...pendingPart({ span: { start: 0, end: splitAt }, kind: "fact" }),
              verdict: "unsupported",
              evidence: [],
              unsupported: {
                word: "partly-supported",
                reason: "Old part reason that should not show on stale check.",
                covered: "Spring tides",
                uncovered: "flood the pier",
                found: true,
                quoted: citeTides,
              },
              versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
            },
            {
              ...pendingPart({
                span: { start: splitAt + 5, end: textValue.length - 1 },
                kind: "fact",
              }),
              verdict: "unsupported",
              evidence: [citeTides],
              unsupported: {
                reason: "Second part reason.",
                covered: null,
                uncovered: null,
                found: true,
              },
              versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
            },
          ],
        }),
      };
    };
    writeMind(client, [
      paragraph(
        randomUUID(),
        text(staleSentence, { type: "claimCheck", attrs: makeMark(staleSentence) }),
      ),
      paragraph(
        randomUUID(),
        text(editedAfter, { type: "claimCheck", attrs: makeMark(editedBefore) }),
      ),
    ]);
    await client.settled();

    // First check the edited sentence while Tides still exists: result is Edited since check with no fallback.
    const beforeDelete = recordRows(readFileSync((await saveRecord(setup, "csv")).path, "utf8"));
    expect(beforeDelete.filter((row) => row.Sentence === editedAfter)).toEqual([
      expect.objectContaining({
        Kind: "Sentence",
        Sentence: editedAfter,
        Result: "Changed since checked",
        Document: "",
        Quote: "",
        "What it says": "",
      }),
    ]);

    // Delete Tides so the unedited sentence becomes Needs re-check: still no fallback and no Part rows.
    await setup.core.deleteDocument(tides.id);
    const afterDelete = recordRows(readFileSync((await saveRecord(setup, "csv")).path, "utf8"));
    expect(afterDelete.filter((row) => row.Kind === "Part")).toEqual([]);
    expect(afterDelete.find((row) => row.Sentence === staleSentence)).toMatchObject({
      Kind: "Sentence",
      Result: "Needs re-check",
      Document: "",
      File: "",
      Quote: "",
      "What it says": "",
    });
  });

  // protects=a Passage reached via fallback on a part with restsOnPassage suppresses its line as a Quote, matching the card (#3973); fails_when=restsOnPassage only suppresses quote on check.evidence.
  test("suppresses quote on a restsOnPassage fallback Passage", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { client, tides, localModel, folderId } = setup;
    const sentence = "The harbour rules require reporting spring tides.";
    const citeTides = {
      passageId: "p-1",
      documentId: tides.id,
      documentName: "Tides",
      contentHash: tides.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const mark: ClaimCheckAttributes = {
      ...checked(tides, sentence, "unsupported", localModel, {
        scope: { folderId, widened: false },
        evidence: null,
        says: null,
        unsupported: {
          word: "overstated",
          reason: "Tides describes spring tides without stating a reporting rule.",
          covered: null,
          uncovered: null,
          found: true,
        },
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: sentence.length }, kind: "fact" }),
            verdict: "unsupported",
            evidence: [citeTides],
            restsOnPassage: true,
            unsupported: {
              word: "overstated",
              reason: "Tides describes spring tides without stating a reporting rule.",
              covered: null,
              uncovered: null,
              found: true,
            },
            versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
          },
        ],
      }),
    };
    writeMind(client, [
      paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
    ]);
    await client.settled();

    const csv = readFileSync((await saveRecord(setup, "csv")).path, "utf8");
    await saveRecord(setup, "pdf");
    expect(recordRows(csv)[0]).toMatchObject({
      Document: "Tides",
      Quote: "",
      "What it says": "Tides describes spring tides without stating a reporting rule.",
    });
    expect(printed[0]?.body ?? "").not.toContain(`“${QUOTE}”`);
  });

  // protects=a walled Passage in the User's own export shows "Kept inside {folder}" rather than reading as if it rested on nothing or leaking the Document, a walled own-view sentence does not falsely claim "The Documents hold nothing on it", and an outside agent sees neither the Document nor the walled folder name (#3973); fails_when=hasPassages is counted after wall hiding, a walled export row is blank, or an outside reader sees the walled folder name.
  test("marks walled Passages as Kept inside their Folder for the User without false own-view text or outside leaks", async () => {
    const setup = await setUp();
    const { client, tides, localModel, folderId } = setup;
    const sources = await createTempDataFolder();
    const [walledDoc] = (await addAndProcess(setup.core, [
      await writeSourceFile(sources, "Secret.txt", "Private harbour revenue was £9 million."),
    ])) as [Document];
    const ownViewSentence = "Harbour fees should rise next year.";
    const supportedSentence = "Harbour revenue was £9 million.";
    const citeWalled = {
      passageId: "p-walled",
      documentId: walledDoc.id,
      documentName: "Secret",
      contentHash: walledDoc.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Private harbour revenue was £9 million.",
      check: "found" as const,
      checkReason: null,
    };
    const ownViewMark: ClaimCheckAttributes = {
      ...checked(walledDoc, ownViewSentence, "unsupported", localModel, {
        scope: { folderId, widened: false },
        evidence: null,
        says: null,
        unsupported: { word: "own-view", reason: null, covered: null, uncovered: null },
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: ownViewSentence.length }, kind: "fact" }),
            verdict: "unsupported",
            evidence: [citeWalled],
            unsupported: { word: "own-view", reason: null, covered: null, uncovered: null },
            versions: [{ documentId: walledDoc.id, contentHash: walledDoc.contentHash }],
          },
        ],
      }),
    };
    const supportedMark: ClaimCheckAttributes = {
      ...checked(walledDoc, supportedSentence, "supported", localModel, {
        scope: { folderId, widened: false },
        evidence: citeWalled,
        says: null,
      }),
    };
    writeMind(client, [
      paragraph(randomUUID(), text(ownViewSentence, { type: "claimCheck", attrs: ownViewMark })),
      paragraph(
        randomUUID(),
        text(supportedSentence, { type: "claimCheck", attrs: supportedMark }),
      ),
    ]);
    await client.settled();

    const docs = await setup.core.listDocuments();
    const readWith = (language: "en" | "zh-CN", reach: ReadonlySet<string> | null) =>
      readRecord({
        fragment: client.blocks,
        language,
        documents: docs,
        kept: [],
        folderId,
        title: "",
        t: translatorFor(language),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
        reach,
        keptInside: (id) => (id === walledDoc.id ? "Private Folder" : null),
      });

    const userEn = readWith("en", null);
    expect(userEn.sentences[0]).toMatchObject({
      result: "ownView",
      says: null,
      judgedOn: null,
      evidence: {
        name: "Kept inside Private Folder",
        file: null,
        deleted: false,
        size: null,
        sha256: null,
        location: null,
        quote: null,
      },
    });
    expect(userEn.sentences[1]).toMatchObject({
      result: "supported",
      judgedOn: null,
      evidence: {
        name: "Kept inside Private Folder",
        file: null,
        deleted: false,
        size: null,
        sha256: null,
        location: null,
        quote: null,
      },
    });

    // When a walled Folder has no name (keptInside returns ""), never print a Document or Folder id.
    const unnamedWall = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId,
      title: "",
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: null,
      keptInside: (id) => (id === walledDoc.id ? "" : null),
    });
    expect(unnamedWall.sentences[1]?.evidence?.name).toBe("Kept inside its Folder");
    expect(unnamedWall.sentences[1]?.evidence?.name).not.toContain(walledDoc.id);
    expect(JSON.stringify(userEn)).not.toContain("Secret");
    expect(JSON.stringify(userEn)).not.toContain("Private harbour revenue");
    expect(JSON.stringify(userEn)).not.toContain("hold nothing on it");

    const userZh = readWith("zh-CN", null);
    expect(userZh.sentences[0]?.evidence?.name).toBe("仅在“Private Folder”内使用");
    expect(userZh.sentences[0]?.says).toBeNull();

    // Outside reader: never leaks Secret OR the walled folder's name.
    const outside = readWith("en", new Set([tides.id]));
    expect(JSON.stringify(outside)).not.toContain("Secret");
    expect(JSON.stringify(outside)).not.toContain("Private Folder");
  });

  // protects=when a wall is added after a check, CSV and PDF exports withhold stored explanations (says/unsupported) for any sentence or part resting on a walled Passage, show "Kept inside …" even beside another open Passage of the same sentence, and also gate deleted citations that resolve by contentHash to a walled Document (#3973); fails_when=a stored explanation quotes a walled Document in CSV or HTML, an open+walled sentence omits the Kept inside Passage row, or a contentHash fallback bypasses the wall.
  test("withholds stored explanations and notes Kept inside in CSV and PDF when a wall is added after the check", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, tides, localModel, out } = setup;
    const sources = await createTempDataFolder();
    const secretContent = "# Secret\n\nPrivate harbour revenue reached 991 million.\n";
    const [secretDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Secret.md", secretContent),
    ]);
    if (!secretDoc) throw new Error("Expected Secret Document");
    const openFolder = await core.createLibraryGroup({ name: "Open Folder", description: "" });
    const privateFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
    });
    await core.assignDocumentGroup(tides.id, openFolder.id);
    await core.assignDocumentGroup(secretDoc.id, privateFolder.id);
    const mind = await core.createMind({ title: "Walled notes", folderId: openFolder.id });
    const client = await connectToMind(core, mind.id);

    const singleWalled = "Harbour revenue doubled last year.";
    const multiPart = "Spring tides arrive monthly, and private revenue doubled.";
    const openAndWalled = "Spring tides and private harbour revenue rose together.";
    const deletedThenReadded = "Archived harbour revenue was audited.";

    const secretCite = {
      documentId: secretDoc.id,
      documentName: secretDoc.name,
      contentHash: secretDoc.contentHash,
      passageId: "p-secret",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Private harbour revenue reached 991 million.",
      check: "found" as const,
      checkReason: null,
    };
    const tidesCite = {
      documentId: tides.id,
      documentName: tides.name,
      contentHash: tides.contentHash,
      passageId: "p-tides",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };

    writeMind(client, [
      paragraph(
        randomUUID(),
        text(singleWalled, {
          type: "claimCheck",
          attrs: checked(secretDoc, singleWalled, "unsupported", localModel, {
            evidence: secretCite,
            says: "WALLED-REVENUE-991 quoted from Secret.",
            unsupported: {
              word: "overstated",
              reason: "WALLED-REVENUE-991 is overstated against Secret.",
              covered: null,
              uncovered: null,
              quoted: secretCite,
            },
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(multiPart, {
          type: "claimCheck",
          attrs: checked(tides, multiPart, "unsupported", localModel, {
            says: "WALLED-PART-992 head summary.",
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: 27 }, kind: "fact" }),
                verdict: "contradicted",
                says: "OPEN-TIDES-EXPLANATION says spring tides happen twice a month.",
                evidence: [tidesCite],
                unsupported: null,
                versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
              },
              {
                ...pendingPart({ span: { start: 33, end: multiPart.length }, kind: "fact" }),
                verdict: "unsupported",
                says: "WALLED-PART-992 quoted from Secret.",
                evidence: [secretCite],
                unsupported: {
                  word: "overstated",
                  reason: "WALLED-PART-992 overstated against Secret.",
                  covered: null,
                  uncovered: null,
                  quoted: secretCite,
                },
                versions: [{ documentId: secretDoc.id, contentHash: secretDoc.contentHash }],
              },
            ],
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(openAndWalled, {
          type: "claimCheck",
          attrs: checked(tides, openAndWalled, "contradicted", localModel, {
            evidence: tidesCite,
            says: "WALLED-BOTH-993 combines Tides with Secret revenue.",
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: openAndWalled.length }, kind: "fact" }),
                verdict: "contradicted",
                says: "WALLED-BOTH-993 part reason from Secret.",
                evidence: [tidesCite, secretCite],
                unsupported: null,
                versions: [
                  { documentId: tides.id, contentHash: tides.contentHash },
                  { documentId: secretDoc.id, contentHash: secretDoc.contentHash },
                ],
              },
            ],
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(deletedThenReadded, {
          type: "claimCheck",
          attrs: checked(secretDoc, deletedThenReadded, "contradicted", localModel, {
            evidence: {
              ...secretCite,
              documentId: "deleted-old-doc-id",
            },
            says: "WALLED-HASH-994 from deleted doc whose contentHash lives in Secret.",
          }),
        }),
      ),
    ]);
    await client.settled();

    // Wall the private folder AFTER the check marks were written.
    await core.updateLibraryGroup(privateFolder.id, {
      name: "Private Folder",
      description: "",
      keepInside: true,
    });

    const saved = await core.saveCheckRecord(mind.id);
    expect(saved.status).toBe("saved");

    const csvText = readFileSync(join(out, "Check record – Walled notes.csv"), "utf8");
    const htmlText = printed.at(-1)?.body ?? "";
    expect(htmlText).not.toBe("");
    const rows = recordRows(csvText);

    for (const secret of [
      "WALLED-REVENUE-991",
      "WALLED-PART-992",
      "WALLED-BOTH-993",
      "WALLED-HASH-994",
      "Secret",
      "Private harbour revenue reached 991 million.",
    ]) {
      expect(csvText).not.toContain(secret);
      expect(htmlText).not.toContain(secret);
    }

    // Single walled sentence: Kept inside in Document, empty What it says.
    const singleRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === singleWalled);
    expect(singleRow?.Document).toBe("Kept inside Private Folder");
    expect(singleRow?.["What it says"]).toBe("");

    // Multi-part sentence: each Part is judged in its own checkClaim session with nothing of a
    // sibling Part's reading in its prompt, so the open Part keeps its own explanation while the
    // walled Part's explanation is withheld (#4050).
    const openPartRow = rows.find(
      (r) => r.Kind === "Part" && r.Sentence?.includes("Spring tides arrive monthly"),
    );
    expect(openPartRow?.Result).toBe("Contradicted");
    expect(openPartRow?.Document).toBe("Tides");
    expect(openPartRow?.["What it says"]).toBe(
      "OPEN-TIDES-EXPLANATION says spring tides happen twice a month.",
    );
    const walledPartRow = rows.find(
      (r) => r.Kind === "Part" && r.Sentence?.includes("private revenue doubled"),
    );
    expect(walledPartRow?.Result).toBe("Overstated");
    expect(walledPartRow?.Document).toBe("Kept inside Private Folder");
    expect(walledPartRow?.["What it says"]).toBe("");

    // Open + walled sentence: shows Tides on the sentence row with empty What it says,
    // plus a Passage row beneath naming Kept inside Private Folder.
    const bothRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === openAndWalled);
    expect(bothRow?.Document).toBe("Tides");
    expect(bothRow?.["What it says"]).toBe("");
    const bothPassageRow = rows.find((r) => r.Kind === "Passage" && r.Sentence === openAndWalled);
    expect(bothPassageRow?.Document).toBe("Kept inside Private Folder");
    expect(bothPassageRow?.["What it says"]).toBe("");

    // Deleted documentId whose contentHash matches walled Secret is also gated.
    const hashRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === deletedThenReadded);
    expect(hashRow?.Document).toBe("Kept inside Private Folder");
    expect(hashRow?.["What it says"]).toBe("");

    // HTML keeps the independent open Part's explanation while showing Kept inside Private Folder
    // and never leaking any walled Part's explanation.
    expect(csvText).toContain("OPEN-TIDES-EXPLANATION");
    expect(htmlText).toContain("OPEN-TIDES-EXPLANATION");
    expect(htmlText).toContain("Kept inside Private Folder");
  });

  // protects=each Part is gated by its own read set (never sibling Parts): a Part that read a walled Document withholds its judge explanation and working line (showing only visible Tides quote for Contradicted), while an independent open Part that read only Tides keeps its own explanation (#3973, #4050); fails_when=walled Part wording leaks or an independent open Part loses its explanation.
  test("gates each part's explanation and working line on its own read set (#3973, #4050)", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, tides, localModel, out } = setup;
    const sources = await createTempDataFolder();
    const [secretGulls] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Secret gulls.md",
        "# Secret gulls\n\nTerns nest on the dunes above the north cove.\n",
      ),
    ]);
    if (!secretGulls) throw new Error("Expected Secret gulls Document");
    const openFolder = await core.createLibraryGroup({ name: "Open Coast", description: "" });
    const walledFolder = await core.createLibraryGroup({ name: "Walled Coast", description: "" });
    await core.assignDocumentGroup(tides.id, openFolder.id);
    await core.assignDocumentGroup(secretGulls.id, walledFolder.id);
    const mind = await core.createMind({ title: "Sibling wall", folderId: openFolder.id });
    const client = await connectToMind(core, mind.id);

    const partAText = "Terns nest on the dunes";
    const partBText = "spring tides rise five metres";
    const sentence = `${partAText}, and ${partBText}.`;
    const workPartAText = "Dune colonies stayed steady";
    const workPartBText = "neap tides rise seven metres";
    const workingSentence = `${workPartAText}, and ${workPartBText}.`;
    const walledDecidingA = "Spring tides arrive monthly";
    const walledDecidingB = "terns nest in winter";
    const walledDecidingSentence = `${walledDecidingA}, and ${walledDecidingB}.`;
    const secretCite = {
      documentId: secretGulls.id,
      documentName: secretGulls.name,
      contentHash: secretGulls.contentHash,
      passageId: "p-gulls",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Terns nest on the dunes above the north cove.",
      check: "found" as const,
      checkReason: null,
    };
    const tidesCite = {
      documentId: tides.id,
      documentName: tides.name,
      contentHash: tides.contentHash,
      passageId: "p-tides",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };

    writeMind(client, [
      paragraph(
        randomUUID(),
        text(sentence, {
          type: "claimCheck",
          attrs: checked(tides, sentence, "contradicted", localModel, {
            evidence: tidesCite,
            says: "Secret gulls says terns nest on the dunes while Tides gives 2.4 m.",
            versions: [
              { documentId: secretGulls.id, contentHash: secretGulls.contentHash },
              { documentId: tides.id, contentHash: tides.contentHash },
            ],
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: partAText.length }, kind: "fact" }),
                verdict: "supported",
                evidence: [secretCite],
                says: "Secret gulls confirms dune nesting.",
                versions: [{ documentId: secretGulls.id, contentHash: secretGulls.contentHash }],
              },
              {
                ...pendingPart({
                  span: { start: partAText.length + 6, end: sentence.length - 1 },
                  kind: "fact",
                }),
                verdict: "contradicted",
                evidence: [tidesCite],
                says: "Secret gulls says terns nest on the dunes, and Tides reports 2.4 m, not 5 m.",
                readBeyondEvidence: [secretGulls.id],
                versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
              },
            ],
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(workingSentence, {
          type: "claimCheck",
          attrs: checked(tides, workingSentence, "contradicted", localModel, {
            evidence: tidesCite,
            says: null,
            versions: [
              { documentId: secretGulls.id, contentHash: secretGulls.contentHash },
              { documentId: tides.id, contentHash: tides.contentHash },
            ],
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: workPartAText.length }, kind: "fact" }),
                verdict: "supported",
                evidence: [secretCite],
                says: "Secret gulls confirms steady colonies.",
                versions: [{ documentId: secretGulls.id, contentHash: secretGulls.contentHash }],
              },
              {
                ...pendingPart({
                  span: { start: workPartAText.length + 6, end: workingSentence.length - 1 },
                  kind: "fact",
                }),
                verdict: "contradicted",
                evidence: [tidesCite],
                says: null,
                workedOut: "SIBLING-WORKING-LINE: 7 - 2.4 = 4.6 from Secret gulls context.",
                readBeyondEvidence: [secretGulls.id],
                versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
              },
            ],
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(walledDecidingSentence, {
          type: "claimCheck",
          attrs: checked(secretGulls, walledDecidingSentence, "contradicted", localModel, {
            evidence: secretCite,
            says: "Secret gulls contradicts winter nesting.",
            versions: [
              { documentId: tides.id, contentHash: tides.contentHash },
              { documentId: secretGulls.id, contentHash: secretGulls.contentHash },
            ],
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: walledDecidingA.length }, kind: "fact" }),
                verdict: "supported",
                evidence: [tidesCite],
                says: "Tides confirms spring tides.",
                versions: [{ documentId: tides.id, contentHash: tides.contentHash }],
              },
              {
                ...pendingPart({
                  span: {
                    start: walledDecidingA.length + 6,
                    end: walledDecidingSentence.length - 1,
                  },
                  kind: "fact",
                }),
                verdict: "contradicted",
                evidence: [secretCite],
                says: "Secret gulls says terns nest on the dunes in spring.",
                versions: [{ documentId: secretGulls.id, contentHash: secretGulls.contentHash }],
              },
            ],
          }),
        }),
      ),
    ]);
    await client.settled();

    await core.updateLibraryGroup(walledFolder.id, {
      name: "Walled Coast",
      description: "",
      keepInside: true,
    });

    const saved = await core.saveCheckRecord(mind.id);
    expect(saved.status).toBe("saved");
    const csvText = readFileSync(join(out, "Check record – Sibling wall.csv"), "utf8");
    const htmlText = printed.at(-1)?.body ?? "";
    expect(htmlText).not.toBe("");

    for (const leaked of [
      "Secret gulls",
      "terns nest on the dunes",
      "SIBLING-WORKING-LINE",
      "Tides reports 2.4 m",
    ]) {
      expect(csvText).not.toContain(leaked);
      expect(htmlText).not.toContain(leaked);
    }

    const rows = recordRows(csvText);
    // Open deciding part keeps its Document and Quote on the Sentence row; walled deciding part shows Kept inside.
    const openHeadRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === sentence);
    expect(openHeadRow).toMatchObject({
      Result: "Contradicted",
      Document: "Tides",
      Quote: QUOTE,
      "What it says": "",
    });
    const walledHeadRow = rows.find(
      (r) => r.Kind === "Sentence" && r.Sentence === walledDecidingSentence,
    );
    expect(walledHeadRow).toMatchObject({
      Result: "Contradicted",
      Document: "Kept inside Walled Coast",
      File: "",
      Quote: "",
      "What it says": "",
    });
    const partARow = rows.find((r) => r.Kind === "Part" && r.Sentence === partAText);
    expect(partARow).toMatchObject({
      Result: "Supported",
      Document: "Kept inside Walled Coast",
      "What it says": "",
    });
    const partBRow = rows.find((r) => r.Kind === "Part" && r.Sentence === partBText);
    expect(partBRow).toMatchObject({
      Result: "Contradicted",
      Document: "Tides",
      Quote: QUOTE,
      "What it says": QUOTE,
    });
    const workPartARow = rows.find((r) => r.Kind === "Part" && r.Sentence === workPartAText);
    expect(workPartARow).toMatchObject({
      Result: "Supported",
      Document: "Kept inside Walled Coast",
      "What it says": "",
    });
    const workPartBRow = rows.find((r) => r.Kind === "Part" && r.Sentence === workPartBText);
    expect(workPartBRow).toMatchObject({
      Result: "Contradicted",
      Document: "Tides",
      Quote: QUOTE,
      "What it says": QUOTE,
    });
    expect(htmlText).toContain("Kept inside Walled Coast");
    expect(htmlText).toContain("Tides");
    // Printed page also carries the deciding part's Document/Quote before the parts list, or Kept inside when walled.
    const openBlockStart = htmlText.indexOf(sentence);
    const openPartsStart = htmlText.indexOf('<ul class="record-parts">', openBlockStart);
    expect(htmlText.slice(openBlockStart, openPartsStart)).toContain("Tides");
    expect(htmlText.slice(openBlockStart, openPartsStart)).toContain(QUOTE);
    const walledBlockStart = htmlText.indexOf(walledDecidingSentence);
    const walledPartsStart = htmlText.indexOf('<ul class="record-parts">', walledBlockStart);
    expect(htmlText.slice(walledBlockStart, walledPartsStart)).toContain(
      "Kept inside Walled Coast",
    );
    expect(htmlText.slice(walledBlockStart, walledPartsStart)).not.toContain("Secret gulls");
  });

  // protects=a stale mark whose visible Document changed since the check, with one Passage walled, exports Needs re-check, withholds the stored explanation, and still emits the Kept inside row in CSV and PDF (#3973); fails_when=a stale mark with a wall stays Contradicted, leaks its stored explanation, or drops the Kept inside row.
  test("stale mark whose Document changed with one Passage walled shows Needs re-check, withholds explanation, and gives Kept inside", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, tides, localModel, out } = setup;
    const sources = await createTempDataFolder();
    const [secretDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Secret.md", "# Secret\n\nPrivate revenue hit 991 million.\n"),
    ]);
    if (!secretDoc) throw new Error("Expected Secret Document");
    const openFolder = await core.createLibraryGroup({ name: "Open Folder", description: "" });
    const privateFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
    });
    await core.assignDocumentGroup(tides.id, openFolder.id);
    await core.assignDocumentGroup(secretDoc.id, privateFolder.id);
    const mind = await core.createMind({ title: "Stale walled", folderId: openFolder.id });
    const client = await connectToMind(core, mind.id);

    const staleSingle = "Spring tides and private revenue rose last year.";
    const staleMulti = "Spring tides reached 4 m and private revenue doubled.";
    const oldTidesHash = "stale-tides-version-hash";
    const tidesCite = {
      documentId: tides.id,
      documentName: tides.name,
      contentHash: oldTidesHash,
      passageId: "p-tides",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE,
      check: "found" as const,
      checkReason: null,
    };
    const secretCite = {
      documentId: secretDoc.id,
      documentName: secretDoc.name,
      contentHash: secretDoc.contentHash,
      passageId: "p-secret",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Private revenue hit 991 million.",
      check: "found" as const,
      checkReason: null,
    };

    writeMind(client, [
      paragraph(
        randomUUID(),
        text(staleSingle, {
          type: "claimCheck",
          attrs: checked(tides, staleSingle, "contradicted", localModel, {
            scope: { folderId: openFolder.id, widened: false },
            evidence: tidesCite,
            says: "STALE-SINGLE-SECRET-991 explanation.",
            versions: [
              { documentId: tides.id, contentHash: oldTidesHash },
              { documentId: secretDoc.id, contentHash: secretDoc.contentHash },
            ],
            unsupported: {
              reason: "STALE-SINGLE-SECRET-991 unsupported.",
              covered: null,
              uncovered: null,
              quoted: secretCite,
            },
          }),
        }),
      ),
      paragraph(
        randomUUID(),
        text(staleMulti, {
          type: "claimCheck",
          attrs: checked(tides, staleMulti, "contradicted", localModel, {
            scope: { folderId: openFolder.id, widened: false },
            evidence: tidesCite,
            says: "STALE-MULTI-SECRET-992 explanation.",
            versions: [
              { documentId: tides.id, contentHash: oldTidesHash },
              { documentId: secretDoc.id, contentHash: secretDoc.contentHash },
            ],
            parts: [
              {
                ...pendingPart({ span: { start: 0, end: 24 }, kind: "fact" }),
                verdict: "contradicted",
                evidence: [tidesCite],
                says: "STALE-MULTI-SECRET-992 part A.",
                versions: [{ documentId: tides.id, contentHash: oldTidesHash }],
              },
              {
                ...pendingPart({ span: { start: 29, end: staleMulti.length - 1 }, kind: "fact" }),
                verdict: "contradicted",
                evidence: [secretCite],
                says: "STALE-MULTI-SECRET-992 part B.",
                versions: [{ documentId: secretDoc.id, contentHash: secretDoc.contentHash }],
              },
            ],
          }),
        }),
      ),
    ]);
    await client.settled();

    await core.updateLibraryGroup(privateFolder.id, {
      name: "Private Folder",
      description: "",
      keepInside: true,
    });

    const saved = await core.saveCheckRecord(mind.id);
    expect(saved.status).toBe("saved");
    const csvText = readFileSync(join(out, "Check record – Stale walled.csv"), "utf8");
    const htmlText = printed.at(-1)?.body ?? "";
    expect(htmlText).not.toBe("");

    for (const leaked of [
      "STALE-SINGLE-SECRET-991",
      "STALE-MULTI-SECRET-992",
      "Secret",
      "Private revenue hit 991 million.",
    ]) {
      expect(csvText).not.toContain(leaked);
      expect(htmlText).not.toContain(leaked);
    }

    const rows = recordRows(csvText);
    for (const sentence of [staleSingle, staleMulti]) {
      const sentenceRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === sentence);
      expect(sentenceRow).toMatchObject({
        Result: "Needs re-check",
        Document: "Tides",
        "What it says": "",
      });
      const keptRow = rows.find(
        (r) =>
          r.Kind === "Passage" &&
          r.Sentence === sentence &&
          r.Document === "Kept inside Private Folder",
      );
      expect(keptRow).toBeDefined();
      expect(keptRow?.["What it says"]).toBe("");
    }
    expect(htmlText).toContain("Needs re-check");
    expect(htmlText).toContain("Kept inside Private Folder");
  });

  // protects=when a Not checked sentence (such as failed) rests on a walled Passage, the User's CSV/PDF withholds the stored detail and shows Kept inside, while readRecord for an outside pairing gives the plain line saying the reason is kept inside a Folder it does not reach without naming the walled Folder or Document (#3973); fails_when=the failure detail or walled Folder leaks, or the pairing gets says=null with no reason.
  test("withholds walled not-checked failure detail in CSV/PDF and gives a pairing a plain kept-inside line", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, tides, localModel, out } = setup;
    const sources = await createTempDataFolder();
    const [secretDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Secret.md", "# Secret\n\nPrivate revenue hit 991 million.\n"),
    ]);
    if (!secretDoc) throw new Error("Expected Secret Document");
    const openFolder = await core.createLibraryGroup({ name: "Open Folder", description: "" });
    const privateFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
    });
    await core.assignDocumentGroup(tides.id, openFolder.id);
    await core.assignDocumentGroup(secretDoc.id, privateFolder.id);
    const mind = await core.createMind({ title: "Not checked walled", folderId: openFolder.id });
    const client = await connectToMind(core, mind.id);

    const failedWalled = "Private revenue audit timed out during the check.";
    const secretCite = {
      documentId: secretDoc.id,
      documentName: secretDoc.name,
      contentHash: secretDoc.contentHash,
      passageId: "p-secret",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Private revenue hit 991 million.",
      check: "found" as const,
      checkReason: null,
    };

    writeMind(client, [
      paragraph(
        randomUUID(),
        text(failedWalled, {
          type: "claimCheck",
          attrs: {
            ...checked(tides, failedWalled, "not-checked", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: secretCite,
              says: null,
              versions: [],
            }),
            reason: "failed",
            detail: "WALLED-FAILED-997 quoting Secret",
          },
        }),
      ),
    ]);
    await client.settled();

    await core.updateLibraryGroup(privateFolder.id, {
      name: "Private Folder",
      description: "",
      keepInside: true,
    });

    const saved = await core.saveCheckRecord(mind.id);
    expect(saved.status).toBe("saved");
    const csvText = readFileSync(join(out, "Check record – Not checked walled.csv"), "utf8");
    const htmlText = printed.at(-1)?.body ?? "";
    expect(htmlText).not.toBe("");
    for (const leaked of [
      "WALLED-FAILED-997",
      "Secret",
      "Private revenue hit 991 million.",
      "The reason is kept inside a Folder this agent",
    ]) {
      expect(csvText).not.toContain(leaked);
      expect(htmlText).not.toContain(leaked);
    }
    const rows = recordRows(csvText);
    const sentenceRow = rows.find((r) => r.Kind === "Sentence" && r.Sentence === failedWalled);
    expect(sentenceRow).toMatchObject({
      Result: "Not checked",
      Document: "Kept inside Private Folder",
      "What it says": "",
    });
    expect(htmlText).toContain("Kept inside Private Folder");

    // Outside pairing read (reach excludes the walled Folder): gets the plain kept-inside line, never the Folder or detail.
    const docs = await core.listDocuments();
    const pairingRecord = readRecord({
      fragment: client.blocks,
      language: "en",
      documents: docs,
      kept: [],
      folderId: openFolder.id,
      title: mind.title,
      t: translatorFor("en"),
      model: () => null,
      readQuote: (attrs) => attrs.quote ?? null,
      personId: null,
      reach: new Set([tides.id]),
      keptInside: (docId) => (docId === secretDoc.id ? "Private Folder" : null),
    });
    const pairingItem = pairingRecord.sentences.find((s) => s.text === failedWalled);
    expect(pairingItem).toMatchObject({
      walledReason: true,
      says: "The reason is kept inside a Folder this agent doesn’t reach.",
      evidence: null,
    });
    const pairingSerialized = JSON.stringify(pairingRecord);
    for (const leaked of ["WALLED-FAILED-997", "Secret", "Private Folder"]) {
      expect(pairingSerialized).not.toContain(leaked);
    }
  });

  // protects=a contradicted Part's workedOut line with no reason text never leaks a figure from an unstored walled Document into CSV, PDF or check_mind, while still showing workedOut when its arithmetic adds up over the Passages the record shows for that Part (#3973); fails_when=a figure from an unstored walled Document appears in CSV, PDF or check_mind, or valid working over shown Passages is dropped.
  test("withholds a Part's working line unless it adds up over the Passages shown for that Part", async () => {
    const { printed, printer } = fakePrinter();
    const sources = await createTempDataFolder();
    const out = await createTempDataFolder();
    const { core } = await startAgentsCore(checkingModel({}), {
      now: manualClock(NOW).now,
      printer,
    });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    await core.setOutputLocation(out);
    const [openA, openC, secretB] = await addAndProcess(core, [
      await writeSourceFile(sources, "OpenA.md", "# Open A\n\nPort A logged 412 sailings.\n"),
      await writeSourceFile(sources, "OpenC.md", "# Open C\n\nPort C logged 388 sailings.\n"),
      await writeSourceFile(
        sources,
        "SecretB.md",
        "# Secret B\n\nPrivate B logged 991 sailings.\n",
      ),
    ]);
    if (!openA || !openC || !secretB) throw new Error("Expected test Documents");
    const openFolder = await core.createLibraryGroup({ name: "Open Folder", description: "" });
    const privateFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(openC.id, openFolder.id);
    await core.assignDocumentGroup(secretB.id, privateFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const createdRes = (await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Worked out wall",
          folderId: openFolder.id,
          markdown: "Initial line.",
        },
      })) as { isError?: boolean; structuredContent?: { mindId: string } };
      expect(createdRes.isError ?? false).toBe(false);
      const mindId = createdRes.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected created mindId");
      const client = await connectToMind(core, mindId);

      const citeOf = (doc: typeof openA, passageId: string, quote: string) => ({
        documentId: doc.id,
        documentName: doc.name,
        contentHash: doc.contentHash,
        passageId,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote,
        check: "found" as const,
        checkReason: null,
      });
      const citeA = citeOf(openA, "p-open-a", "Port A logged 412 sailings.");
      const citeC = citeOf(openC, "p-open-c", "Port C logged 388 sailings.");

      const soleLeaked = "Combined traffic across ports reached 1,500 sailings.";
      const multiPartA = "Port A logged 412 sailings";
      const multiPartB = "combined traffic reached 1,500 sailings";
      const multiLeaked = `${multiPartA} and ${multiPartB}.`;
      const validWorked = "Open ports logged 1,000 sailings in total.";
      const leakedWorking = "412 + 991 = 1403, not 1,500";
      const validWorking = "412 + 388 = 800, under 1,000";

      writeMind(client, [
        paragraph(
          randomUUID(),
          text(soleLeaked, {
            type: "claimCheck",
            attrs: checked(openA, soleLeaked, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: null,
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: soleLeaked.length }, kind: "fact" }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says: null,
                  workedOut: leakedWorking,
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
              ],
              versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(multiLeaked, {
            type: "claimCheck",
            attrs: checked(openA, multiLeaked, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: null,
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: multiPartA.length }, kind: "fact" }),
                  verdict: "supported",
                  evidence: [citeA],
                  says: "Open A confirms 412 sailings.",
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
                {
                  ...pendingPart({
                    span: { start: multiPartA.length + 5, end: multiLeaked.length - 1 },
                    kind: "fact",
                  }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says: null,
                  workedOut: leakedWorking,
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
              ],
              versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(validWorked, {
            type: "claimCheck",
            attrs: checked(openA, validWorked, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: null,
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: validWorked.length }, kind: "fact" }),
                  verdict: "contradicted",
                  evidence: [citeA, citeC],
                  says: null,
                  workedOut: validWorking,
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: openC.id, contentHash: openC.contentHash },
                  ],
                },
              ],
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: openC.id, contentHash: openC.contentHash },
              ],
            }),
          }),
        ),
      ]);
      await client.settled();

      const saved = await core.saveCheckRecord(mindId);
      if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
      const csvName = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`;
      const csvText = readFileSync(join(out, csvName), "utf8");
      const htmlText = printed.at(-1)?.body ?? "";

      // Unstored walled Document B's figure must never appear in CSV or PDF.
      for (const leaked of ["991", "1403", leakedWorking]) {
        expect(csvText).not.toContain(leaked);
        expect(htmlText).not.toContain(leaked);
      }
      // Legitimate working adding up over shown Passages A + C still appears in CSV and PDF.
      expect(csvText).toContain(validWorking);
      expect(htmlText).toContain(validWorking);

      // check_mind (through the outside agent interface) must also withhold B's figure and keep valid working.
      const checkedOut = (await agent.callTool({
        name: "check_mind",
        arguments: { mindId },
      })) as { isError?: boolean; structuredContent?: unknown };
      expect(checkedOut.isError ?? false).toBe(false);
      const serialized = JSON.stringify(checkedOut.structuredContent ?? checkedOut);
      for (const leaked of ["991", "1403", leakedWorking]) {
        expect(serialized).not.toContain(leaked);
      }
      expect(serialized).toContain(validWorking);

      // The mark stored on the Note itself does not change.
      const soleMark = markedSentences(client.blocks).find(
        (each) => each.check.text === soleLeaked,
      );
      expect(soleMark?.check.parts?.[0]?.workedOut).toBe(leakedWorking);
    } finally {
      await agent.close();
    }
  });

  // protects=when a check's judge reads Document A and Document B, names only A as evidence, and writes B's figure in its reason (Contradicted or Unsupported), moving B behind a wall withholds the reason and working in CSV, PDF and check_mind (with "Kept inside …" in CSV/PDF) and moving B outside an agent's reach withholds it in check_mind, while keeping verdicts, Document A and the Note's own mark, and still showing the reason when the reader sees all Passages (#4050); fails_when=B's figure leaks into CSV, PDF or check_mind through a reason when B is not stored in evidence.
  test("withholds a one-part judge reason in CSV, PDF and check_mind when an uncited read Document is walled or out of reach (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const contra = "Port A logged 500 sailings in spring.";
    const unsup = "Combined harbour sailings reached 2,000 in spring.";
    const contraReason = "Open A logs 412 sailings while the other report logs 991 sailings.";
    const unsupReason =
      "Open A logs 412 sailings and the other ledger logs 991 sailings, not 2,000.";
    const contraWorking = "412 + 991 = 1403, not 500";
    const quoteA = "Port A logged 412 sailings in spring.";

    const model = checkingModel({
      [contra]: {
        verdict: "contradicted",
        quote: quoteA,
        says: contraReason,
        working: contraWorking,
      },
      [unsup]: {
        verdict: "unsupported",
        quote: quoteA,
        says: unsupReason,
      },
    });
    const { core } = await startAgentsCore(model, { printer });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nHarbour B logged 991 sailings in spring.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Harbour check",
          folderId: openFolder.id,
          markdown: `${contra}\n\n${unsup}`,
        },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      expect(created.isError ?? false).toBe(false);
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);

      const checkedRun = await core.checkMind({
        requestId: randomUUID(),
        mindId,
        mode: "all",
      });
      expect(checkedRun.kind).toBe("checked");
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvName = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`;
        const csvText = readFileSync(join(out, csvName), "utf8");
        const rows = recordRows(csvText);
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({
          name: "check_mind",
          arguments: { mindId },
        })) as {
          isError?: boolean;
          structuredContent?: {
            claims?: {
              sentence: string;
              result: string;
              says: string | null;
              document: string | null;
            }[];
          };
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText,
          rows,
          htmlText,
          cm: cm.structuredContent,
          cmJson: JSON.stringify(cm.structuredContent),
        };
      };

      // 1. Reader can see both A and B: reason is shown in CSV, PDF and check_mind as today,
      //    and the mark keeps only uncited read Document ids (B, not A which is in evidence).
      const initialMarks = markedSentences(client.blocks);
      expect(
        initialMarks.find((each) => each.check.text === contra)?.check.parts?.[0]
          ?.readBeyondEvidence,
      ).toEqual([ledgerB.id]);
      const openOut = await readAll();
      expect(openOut.csvText).toContain("991");
      expect(openOut.htmlText).toContain("991");
      expect(openOut.cmJson).toContain("991");

      // 2. Move B to an unshared non-walled Folder (outside agent reach, still visible to the User).
      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      // User still sees everything in CSV/PDF and in the Note's mark.
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.htmlText).toContain("991");
      const noteMarksAfterMove = markedSentences(client.blocks);
      expect(noteMarksAfterMove.find((each) => each.check.text === contra)?.check.says).toContain(
        "991",
      );
      expect(
        noteMarksAfterMove.find((each) => each.check.text === unsup)?.check.unsupported?.reason,
      ).toContain("991");
      // Agent's check_mind withholds judge free text while keeping verdicts, Document A, and the
      // visible-evidence quote fallback for Contradicted; Unsupported stays null.
      expect(outOfReach.cmJson).not.toContain("991");
      expect(outOfReach.cmJson).not.toContain("1403");
      const cmContra = outOfReach.cm?.claims?.find((c) => c.sentence === contra);
      const cmUnsup = outOfReach.cm?.claims?.find((c) => c.sentence === unsup);
      expect(cmContra).toMatchObject({
        result: "contradicted",
        document: "Open A",
        says: "Port A logged 412 sailings in spring.",
      });
      expect(cmUnsup).toMatchObject({ result: "unsupported", document: "Open A", says: null });

      // 3. Move B into a walled Folder (kept inside).
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      // Note's own mark stays unchanged for the User.
      const noteMarksWalled = markedSentences(client.blocks);
      expect(noteMarksWalled.find((each) => each.check.text === contra)?.check.says).toContain(
        "991",
      );
      expect(
        noteMarksWalled.find((each) => each.check.text === unsup)?.check.unsupported?.reason,
      ).toContain("991");
      // CSV, PDF and check_mind must never contain B's figure or working.
      for (const secret of ["991", "1403", contraWorking]) {
        expect(walledOut.csvText).not.toContain(secret);
        expect(walledOut.htmlText).not.toContain(secret);
        expect(walledOut.cmJson).not.toContain(secret);
      }
      // Verdicts, Document A, Contradicted's visible-evidence fallback and the "Kept inside …" line stay in CSV and PDF.
      const csvContra = walledOut.rows.find((r) => r.Kind === "Sentence" && r.Sentence === contra);
      const csvUnsup = walledOut.rows.find((r) => r.Kind === "Sentence" && r.Sentence === unsup);
      expect(csvContra).toMatchObject({
        Result: "Contradicted",
        Document: "Open A",
        "What it says": "Port A logged 412 sailings in spring.",
      });
      expect(csvUnsup).toMatchObject({
        Result: "Unsupported",
        Document: "Open A",
        "What it says": "",
      });
      expect(
        walledOut.rows.some(
          (r) =>
            r.Kind === "Passage" &&
            r.Sentence === contra &&
            r.Document === "Kept inside Private Folder",
        ),
      ).toBe(true);
      expect(
        walledOut.rows.some(
          (r) =>
            r.Kind === "Passage" &&
            r.Sentence === unsup &&
            r.Document === "Kept inside Private Folder",
        ),
      ).toBe(true);
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.htmlText).toContain("Open A");
      // Agent's check_mind keeps verdicts, Open A, and Contradicted's visible-evidence fallback
      // while withholding Unsupported and never naming the walled Folder.
      expect(walledOut.cmJson).not.toContain("Private Folder");
      expect(walledOut.cm?.claims?.find((c) => c.sentence === contra)).toMatchObject({
        result: "contradicted",
        document: "Open A",
        says: "Port A logged 412 sailings in spring.",
      });
      expect(walledOut.cm?.claims?.find((c) => c.sentence === unsup)).toMatchObject({
        result: "unsupported",
        document: "Open A",
        says: null,
      });
    } finally {
      await agent.close();
    }
  });

  // protects=for many-part Contradicted and Unsupported marks and zero-evidence Unsupported marks, readBeyondEvidence withholds the reason and working on walling or out-of-reach across CSV, PDF and check_mind while keeping verdicts, visible Passages, the Note's own mark, positive-control reasons when the reader sees all Passages, and legacy marks written without readBeyondEvidence (#4050); fails_when=a multi-part reason or working leaks past a wall or reach boundary, a positive-control reason is dropped, or a legacy mark changes behaviour.
  test("withholds many-part and zero-evidence reasons on readBeyondEvidence while keeping positive controls and legacy marks (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const quoteA = "Port A logged 412 sailings in spring.";
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nHarbour B logged 991 sailings in spring.",
    );
    const fileC = await writeSourceFile(
      sources,
      "Open C.md",
      "# Open C\n\nHarbour C logged 388 sailings in spring.",
    );
    const [openA, ledgerB, openC] = await addAndProcess(core, [fileA, fileB, fileC]);
    if (!openA || !ledgerB || !openC) throw new Error("Expected Open A, Ledger B, Open C");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.assignDocumentGroup(openC.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Many-part wall check", folderId: openFolder.id, markdown: "Seed." },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      expect(created.isError ?? false).toBe(false);
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);

      const citeA = {
        passageId: "p-open-a-4050",
        documentId: openA.id,
        documentName: openA.name,
        contentHash: openA.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: quoteA,
        check: "found" as const,
        checkReason: null,
      };

      const multiContraPart1 = "Port A logged 412 sailings";
      const multiContra = `${multiContraPart1} and combined sailings were 500.`;
      const multiContraReason = "Open A logs 412 while the second ledger logs 991 sailings.";
      const multiContraWorking = "412 + 991 = 1403";

      const multiUnsupPart1 = "Port A logged 412 sailings";
      const multiUnsup = `${multiUnsupPart1} and spring cargo doubled.`;
      const multiUnsupReason = "Open A logs 412 and Ledger B logs 991, with no cargo figure.";

      const zeroEvUnsup = "Regional ferry income exceeded one million.";
      const zeroEvReason = "Ledger B lists 991 sailings with no income figure.";

      const positivePart1 = "Port A logged 412 sailings";
      const positiveSentence = `${positivePart1} and Harbour C logged 100.`;
      const positiveReason = "Open A logs 412 while Open C logs 388 sailings.";

      const legacySentence = "Harbour A ran twice weekly in spring.";
      const legacyReason = "Legacy note records 777 from an older check.";

      writeMind(client, [
        paragraph(
          randomUUID(),
          text(multiContra, {
            type: "claimCheck",
            attrs: checked(openA, multiContra, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: multiContraReason,
              parts: [
                {
                  ...pendingPart({
                    span: { start: 0, end: multiContraPart1.length },
                    kind: "fact",
                  }),
                  verdict: "supported",
                  evidence: [citeA],
                  says: null,
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
                {
                  ...pendingPart({
                    span: { start: multiContraPart1.length + 5, end: multiContra.length - 1 },
                    kind: "fact",
                  }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says: multiContraReason,
                  workedOut: multiContraWorking,
                  readBeyondEvidence: [ledgerB.id],
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
                  ],
                },
              ],
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
              ],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(multiUnsup, {
            type: "claimCheck",
            attrs: checked(openA, multiUnsup, "unsupported", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: null,
              says: null,
              unsupported: {
                reason: multiUnsupReason,
                covered: null,
                uncovered: null,
                found: true,
                quoted: citeA,
              },
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: multiUnsupPart1.length }, kind: "fact" }),
                  verdict: "supported",
                  evidence: [citeA],
                  says: null,
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
                {
                  ...pendingPart({
                    span: { start: multiUnsupPart1.length + 5, end: multiUnsup.length - 1 },
                    kind: "fact",
                  }),
                  verdict: "unsupported",
                  evidence: [],
                  says: null,
                  unsupported: {
                    reason: multiUnsupReason,
                    covered: null,
                    uncovered: null,
                    found: true,
                    quoted: citeA,
                  },
                  readBeyondEvidence: [ledgerB.id],
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
                  ],
                },
              ],
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
              ],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(zeroEvUnsup, {
            type: "claimCheck",
            attrs: checked(openA, zeroEvUnsup, "unsupported", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: null,
              says: null,
              unsupported: { reason: zeroEvReason, covered: null, uncovered: null },
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: zeroEvUnsup.length }, kind: "fact" }),
                  verdict: "unsupported",
                  evidence: [],
                  says: null,
                  unsupported: { reason: zeroEvReason, covered: null, uncovered: null },
                  readBeyondEvidence: [ledgerB.id],
                  versions: [{ documentId: ledgerB.id, contentHash: ledgerB.contentHash }],
                },
              ],
              versions: [{ documentId: ledgerB.id, contentHash: ledgerB.contentHash }],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(positiveSentence, {
            type: "claimCheck",
            attrs: checked(openA, positiveSentence, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: positiveReason,
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: positivePart1.length }, kind: "fact" }),
                  verdict: "supported",
                  evidence: [citeA],
                  says: null,
                  versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
                },
                {
                  ...pendingPart({
                    span: { start: positivePart1.length + 5, end: positiveSentence.length - 1 },
                    kind: "fact",
                  }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says: positiveReason,
                  readBeyondEvidence: [openC.id],
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: openC.id, contentHash: openC.contentHash },
                  ],
                },
              ],
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: openC.id, contentHash: openC.contentHash },
              ],
            }),
          }),
        ),
        paragraph(
          randomUUID(),
          text(legacySentence, {
            type: "claimCheck",
            attrs: checked(openA, legacySentence, "contradicted", localModel, {
              scope: { folderId: openFolder.id, widened: false },
              evidence: citeA,
              says: legacyReason,
              parts: [
                {
                  ...pendingPart({ span: { start: 0, end: legacySentence.length }, kind: "fact" }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says: legacyReason,
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
                  ],
                },
              ],
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
              ],
            }),
          }),
        ),
      ]);
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvName = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`;
        const csvText = readFileSync(join(out, csvName), "utf8");
        const rows = recordRows(csvText);
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({
          name: "check_mind",
          arguments: { mindId },
        })) as {
          isError?: boolean;
          structuredContent?: {
            claims?: {
              sentence: string;
              result: string;
              says: string | null;
              document: string | null;
              parts?: { word: string; says: string | null; document: string | null }[];
            }[];
          };
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText,
          rows,
          htmlText,
          cm: cm.structuredContent,
          cmJson: JSON.stringify(cm.structuredContent),
        };
      };

      // 1. All Documents visible: all reasons (including positive control 388 and legacy 777) show.
      const openOut = await readAll();
      for (const shown of ["991", "388", "777"]) {
        expect(openOut.csvText).toContain(shown);
        expect(openOut.htmlText).toContain(shown);
        expect(openOut.cmJson).toContain(shown);
      }

      // 2. Ledger B moved to unshared non-walled Folder: agent check_mind withholds 991/1403 while
      //    keeping verdicts, Open A, positive control 388 and legacy 777; User CSV/PDF unchanged.
      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.htmlText).toContain("991");
      expect(outOfReach.cmJson).not.toContain("991");
      expect(outOfReach.cmJson).not.toContain("1403");
      expect(outOfReach.cmJson).toContain("388");
      expect(outOfReach.cmJson).toContain("777");
      const cmMultiContra = outOfReach.cm?.claims?.find((c) => c.sentence === multiContra);
      expect(cmMultiContra?.result).toBe("contradicted");
      expect(cmMultiContra?.parts?.[1]).toMatchObject({
        word: "contradicted",
        document: "Open A",
        says: "Port A logged 412 sailings in spring.",
      });
      const cmMultiUnsup = outOfReach.cm?.claims?.find((c) => c.sentence === multiUnsup);
      expect(cmMultiUnsup?.result).toBe("unsupported");
      expect(cmMultiUnsup?.parts?.[1]).toMatchObject({
        word: "unsupported",
        document: "Open A",
        says: null,
      });
      const cmZeroEv = outOfReach.cm?.claims?.find((c) => c.sentence === zeroEvUnsup);
      expect(cmZeroEv).toMatchObject({ result: "not-found", document: null, says: null });

      // 3. Ledger B moved to walled Folder: CSV, PDF and check_mind all withhold 991/1403, User
      //    CSV/PDF note "Kept inside Private Folder", outside agent never sees "Private Folder",
      //    positive control 388 and legacy 777 stay everywhere, and the Note mark stays unchanged.
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      for (const secret of ["991", "1403"]) {
        expect(walledOut.csvText).not.toContain(secret);
        expect(walledOut.htmlText).not.toContain(secret);
        expect(walledOut.cmJson).not.toContain(secret);
      }
      for (const kept of ["388", "777"]) {
        expect(walledOut.csvText).toContain(kept);
        expect(walledOut.htmlText).toContain(kept);
        expect(walledOut.cmJson).toContain(kept);
      }
      expect(walledOut.cmJson).not.toContain("Private Folder");
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(
        walledOut.rows.find((r) => r.Kind === "Sentence" && r.Sentence === zeroEvUnsup),
      ).toMatchObject({
        Result: "Not found",
        Document: "Kept inside Private Folder",
        "What it says": "",
      });
      expect(
        walledOut.rows.some(
          (r) =>
            r.Kind === "Passage" &&
            r.Document === "Kept inside Private Folder" &&
            r.Sentence?.includes("combined sailings were 500"),
        ),
      ).toBe(true);
      expect(
        walledOut.rows.some(
          (r) =>
            r.Kind === "Passage" &&
            r.Document === "Kept inside Private Folder" &&
            r.Sentence?.includes("spring cargo doubled"),
        ),
      ).toBe(true);
      // Note's own marks remain untouched for the User.
      const marks = markedSentences(client.blocks);
      expect(marks.find((m) => m.check.text === multiContra)?.check.parts?.[1]?.says).toContain(
        "991",
      );
      expect(
        marks.find((m) => m.check.text === multiUnsup)?.check.parts?.[1]?.unsupported?.reason,
      ).toContain("991");
      expect(
        marks.find((m) => m.check.text === zeroEvUnsup)?.check.parts?.[0]?.unsupported?.reason,
      ).toContain("991");
    } finally {
      await agent.close();
    }
  });

  // protects=when a walled Document is only touched via an inline Citation (even with a non-live passageId), a named zero-passage search, or a partial-read notRead notice, its id lands in readBeyondEvidence and the judge's reason is withheld across CSV, PDF and check_mind (#4050); fails_when=any of those three paths omits the Document id or leaks its figure past a wall or reach boundary.
  test("withholds reasons when a walled Document is only read via request.cited, named zero-passage search, or unreadPartial (#4050)", async () => {
    const quoteA = "Port A logged 412 sailings in spring.";
    const citedSentence = "Port A logged 500 sailings in spring.";
    const namedSentence = "Port A logged 600 sailings in spring.";
    const partialSentence = "Port A logged 700 sailings in spring.";
    const citedReason = "Port A logs 412 while the cited ledger states 991.";
    const namedReason = "Port A logs 412 while the searched ledger states 991.";
    const partialReason = "Port A logs 412 while the partial ledger states 884.";

    const plans: Record<string, Plan> = {
      [citedSentence]: {
        sort: "claim",
        verdict: "contradicted",
        quote: quoteA,
        says: citedReason,
      },
      [namedSentence]: {
        sort: "claim",
        reply: (call) => {
          const searches = call.results.filter((r) => r.tool === "search_documents");
          if (searches.length <= 1) {
            return {
              calls: [
                {
                  tool: "search_documents",
                  input: { document: "Ledger B", query: "zzzxxyy_no_match_token" },
                },
              ],
            };
          }
          const shown = searches.flatMap((s) => shownPassages(s.text));
          if (!call.results.some((r) => r.tool === "cite")) {
            const p = shown.find((each) => each.text.includes(quoteA)) ?? shown[0];
            return {
              calls: [
                {
                  tool: "cite",
                  input: { citations: [{ marker: 1, passage: p?.id, quote: quoteA }] },
                },
              ],
            };
          }
          return {
            text: `Verdict: contradicted\nExplanation: ${namedReason} [^1]\nEvidence: [1]`,
          };
        },
      },
      [partialSentence]: {
        sort: "claim",
        reply: (call) => {
          const searches = call.results.filter((r) => r.tool === "search_documents");
          if (searches.length <= 1) {
            return {
              calls: [
                {
                  tool: "search_documents",
                  input: { document: "Partial B", query: "zzzxxyy_no_match_token" },
                },
              ],
            };
          }
          const shown = searches.flatMap((s) => shownPassages(s.text));
          if (!call.results.some((r) => r.tool === "cite")) {
            const p = shown.find((each) => each.text.includes(quoteA)) ?? shown[0];
            return {
              calls: [
                {
                  tool: "cite",
                  input: { citations: [{ marker: 1, passage: p?.id, quote: quoteA }] },
                },
              ],
            };
          }
          return {
            text: `Verdict: contradicted\nExplanation: ${partialReason} [^1]\nEvidence: [1]`,
          };
        },
      },
    };

    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel(plans), { printer });
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    // Disjoint vocabulary so retrieveFirst never returns Ledger B or Partial B.
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nZebra quartz cobalt 991.",
    );
    const partialPath = join(sources, "Partial B.pdf");
    await writeFile(
      partialPath,
      buildPdf([{ lines: ["Velvet titanium orchard 884."] }], {
        xfa: '<?xml version="1.0"?><xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><record>unread</record></xfa:data></xfa:datasets></xdp:xdp>',
      }),
    );
    const [openA, ledgerB, partialB] = await addAndProcess(core, [fileA, fileB, partialPath]);
    if (!openA || !ledgerB || !partialB) throw new Error("Expected Open A, Ledger B and Partial B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.assignDocumentGroup(partialB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Prompt and search paths", folderId: openFolder.id, markdown: "Seed." },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      writeMind(client, [
        paragraph(
          randomUUID(),
          text("Port A logged 500 sailings in spring"),
          {
            type: "citation",
            attrs: {
              // Non-live passageId so citedSources skips session.show and ONLY request.cited records ledgerB.
              passageId: "non-live-passage",
              documentId: ledgerB.id,
              documentName: ledgerB.name,
              contentHash: ledgerB.contentHash,
              pageFrom: 1,
              pageTo: 1,
              quote: "Zebra quartz cobalt.",
              check: "not-found",
              checkReason: "quote-not-on-pages",
            },
          },
          text("."),
        ),
        paragraph(randomUUID(), text(namedSentence)),
        paragraph(randomUUID(), text(partialSentence)),
      ]);
      await client.settled();

      const checkedRun = await core.checkMind({
        requestId: randomUUID(),
        mindId,
        mode: "all",
      });
      expect(checkedRun.kind).toBe("checked");
      await client.settled();

      const marks = markedSentences(client.blocks);
      expect(
        marks.find((m) => m.check.text === citedSentence)?.check.parts?.[0]?.readBeyondEvidence,
      ).toContain(ledgerB.id);
      expect(
        marks.find((m) => m.check.text === namedSentence)?.check.parts?.[0]?.readBeyondEvidence,
      ).toContain(ledgerB.id);
      expect(
        marks.find((m) => m.check.text === partialSentence)?.check.parts?.[0]?.readBeyondEvidence,
      ).toContain(partialB.id);

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: unknown;
        };
        expect(cm.isError ?? false).toBe(false);
        return { csvText, htmlText, cmJson: JSON.stringify(cm.structuredContent) };
      };

      const openOut = await readAll();
      for (const figure of ["991", "884"]) {
        expect(openOut.csvText).toContain(figure);
        expect(openOut.htmlText).toContain(figure);
        expect(openOut.cmJson).toContain(figure);
      }

      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      await core.assignDocumentGroup(partialB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.csvText).toContain("884");
      expect(outOfReach.cmJson).not.toContain("991");
      expect(outOfReach.cmJson).not.toContain("884");

      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      await core.assignDocumentGroup(partialB.id, walledFolder.id);
      const walledOut = await readAll();
      for (const secret of ["991", "884"]) {
        expect(walledOut.csvText).not.toContain(secret);
        expect(walledOut.htmlText).not.toContain(secret);
        expect(walledOut.cmJson).not.toContain(secret);
      }
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=when a walled Document is only referenced through request.figures worked-out figure inputs, its id lands in readBeyondEvidence and the judge's reason is withheld past a wall or out of reach (#4050); fails_when=worked-out figure inputs omit the Document id or leak its figure into CSV, PDF or check_mind.
  test("withholds reasons when a walled Document is only read via request.figures worked-out inputs (#4050)", async () => {
    const quoteA = "Port A logged 412 sailings in spring.";
    const sentence = "Port A logged 500 sailings in spring.";
    const reason = "Port A logs 412 while the worked figure input gives 991.";

    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(
      checkingModel({
        [sentence]: { sort: "claim", verdict: "contradicted", quote: quoteA, says: reason },
      }),
      { printer },
    );
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nZebra quartz cobalt 991.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Worked figures path", folderId: openFolder.id, markdown: "Seed." },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      writeMind(client, [
        paragraph(
          randomUUID(),
          text("Port A logged "),
          calculatedFigureNode(
            {
              label: "Sailings",
              formula: "b - 491",
              inputs: [
                {
                  name: "b",
                  label: "Ledger B sailings",
                  citation: {
                    passageId: "p-ledger-b",
                    documentId: ledgerB.id,
                    documentName: ledgerB.name,
                    contentHash: ledgerB.contentHash,
                    pageFrom: 1,
                    pageTo: 1,
                    location: null,
                    quote: "Zebra quartz cobalt 991.",
                    check: "found",
                    checkReason: null,
                  },
                  number: {
                    chars: "991",
                    at: 20,
                    value: 991,
                    scale: 1,
                    scaleWord: null,
                    unit: { kind: "plain" },
                    decimals: 0,
                    approximate: false,
                    reading: null,
                  },
                  cell: null,
                  unitStatement: null,
                },
              ],
              value: 500,
              unit: { kind: "plain" },
              approximate: false,
              shown: "500",
              show: { language: "en", as: "number", decimals: 0, scale: null },
              literals: [],
              engine: FORMULA_VERSION,
              written: null,
            },
            "fig-1",
          ),
          text(" sailings in spring."),
        ),
      ]);
      await client.settled();

      const checkedRun = await core.checkMind({
        requestId: randomUUID(),
        mindId,
        mode: "all",
      });
      expect(checkedRun.kind).toBe("checked");
      await client.settled();

      const marks = markedSentences(client.blocks);
      expect(marks[0]?.check.parts?.[0]?.readBeyondEvidence).toContain(ledgerB.id);

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: unknown;
        };
        expect(cm.isError ?? false).toBe(false);
        return { csvText, htmlText, cmJson: JSON.stringify(cm.structuredContent) };
      };

      const openOut = await readAll();
      expect(openOut.csvText).toContain("991");
      expect(openOut.htmlText).toContain("991");
      expect(openOut.cmJson).toContain("991");

      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.cmJson).not.toContain("991");

      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      expect(walledOut.csvText).not.toContain("991");
      expect(walledOut.htmlText).not.toContain("991");
      expect(walledOut.cmJson).not.toContain("991");
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=decisionFirst records every other Passage's Document in readBeyondEvidence so its verdict reason is withheld once another Document it read moves behind a wall or out of reach (#4050); fails_when=createFirstReading drops unread Document ids or leaks the reason past a wall.
  test("withholds reasons when a walled Document is only read via decisionFirst (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const quoteA = "Port A logged 412 sailings in spring.";
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nHarbour B logged 991 sailings.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const passageA = {
      passageId: "p-df-a",
      documentId: openA.id,
      documentName: openA.name,
      documentKind: "markdown" as const,
      contentHash: openA.contentHash,
      pageFrom: 1,
      pageTo: 1,
      text: quoteA,
      seq: 0,
      position: 0,
      windowFrom: 0,
      windowTo: 0,
    };
    const passageB = {
      passageId: "p-df-b",
      documentId: ledgerB.id,
      documentName: ledgerB.name,
      documentKind: "markdown" as const,
      contentHash: ledgerB.contentHash,
      pageFrom: 1,
      pageTo: 1,
      text: "Harbour B logged 991 sailings.",
      seq: 0,
      position: 0,
      windowFrom: 0,
      windowTo: 0,
    };

    const firstReading = createFirstReading({
      language: () => "en",
      walledDocument: () => null,
      walledFolderName: () => null,
      engine: {} as Parameters<typeof createFirstReading>[0]["engine"],
      evidence: {
        search: async () => ({ passages: [], excluded: [] }),
        best: async () => ({ passages: [passageA, passageB], excluded: [] }),
      },
      documents: {
        citationSource: (id) =>
          id === passageA.passageId
            ? {
                passageId: passageA.passageId,
                documentId: openA.id,
                documentName: openA.name,
                documentKind: "markdown",
                contentHash: openA.contentHash,
                pageFrom: 1,
                pageTo: 1,
                text: quoteA,
                documentDeleted: false,
                notCited: false,
                yourNoteAt: null,
                citedBy: null,
              }
            : null,
        pageTexts: () => [{ page: 1, text: quoteA, kind: "page" }],
        documentDate: () => null,
        searchableCount: () => 2,
        passagesBetween: () => [],
        searchableLanguages: () => [],
        searchableBySize: () => [
          { id: openA.id, name: openA.name },
          { id: ledgerB.id, name: ledgerB.name },
        ],
        savedBySearch: () => false,
      },
      recordAiUse: () => undefined,
      now: () => new Date(NOW),
    });

    const reader: DecisionReader = {
      model: { providerId: provider.id, modelId: "decision-model" },
      lines: {
        verdict: {
          supported: 0.98,
          contradicted: 0.9,
          band: 0.005,
          quote: { supported: 0.98, contradicted: 0.9 },
          sameAmount: 0.92,
          unsupported: 0.25,
        },
        firstReading: { supported: 0.8, contradicted: 0.5 },
      },
      ask: async (_state, questions) => {
        const answers: Record<string, number> = {};
        for (const key of Object.keys(questions)) {
          if (key.endsWith("_p2")) answers[key] = 0.02;
          else if (key.startsWith("C")) answers[key] = 0.96;
          else answers[key] = 0.02;
        }
        return answers;
      },
    };

    const claim = "Port A logged 500 sailings in spring.";
    const outReading = await firstReading(
      {
        claim,
        scope: { documentIds: null, excluded: new Map() },
        model: {
          model: {} as Parameters<typeof firstReading>[0]["model"]["model"],
          provider: {
            id: provider.id,
            kind: "ollama",
            catalogId: null,
            endpoint: null,
            baseUrl: null,
            service: null,
            hasApiKey: false,
          },
          modelId: "local-model",
          support: "tools",
          summarizesReasoning: false,
          capabilities: resolveCapabilities({ catalog: { tools: true } }),
        },
        signal: new AbortController().signal,
      },
      reader,
    );
    expect(outReading && "result" in outReading).toBe(true);
    if (!outReading || !("result" in outReading)) throw new Error("Expected decisionFirst result");
    expect(outReading.result.parts?.[0]?.readBeyondEvidence).toEqual([ledgerB.id]);

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "DecisionFirst wall check",
          folderId: openFolder.id,
          markdown: "Seed.",
        },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      const basis = checked(openA, claim, "contradicted", localModel, {
        scope: { folderId: openFolder.id, widened: false },
      });
      const mark = checkWithParts(basis, outReading.result.parts ?? []);
      writeMind(client, [
        paragraph(randomUUID(), text(claim, { type: "claimCheck", attrs: mark })),
      ]);
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const rows = recordRows(csvText);
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: { claims?: { sentence: string; says: string | null }[] };
        };
        expect(cm.isError ?? false).toBe(false);
        return { rows, htmlText, cm: cm.structuredContent };
      };

      const openOut = await readAll();
      expect(openOut.rows[0]?.["What it says"]).toBe(quoteA);
      expect(openOut.cm?.claims?.[0]?.says).toBe(quoteA);

      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.rows[0]?.["What it says"]).toBe(quoteA);
      expect(outOfReach.cm?.claims?.[0]?.says).toBe(quoteA);
      expect(JSON.stringify(outOfReach.cm)).not.toContain("991");

      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      expect(walledOut.rows[0]?.["What it says"]).toBe(quoteA);
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.htmlText).not.toContain("991");
      expect(walledOut.cm?.claims?.[0]?.says).toBe(quoteA);
      expect(JSON.stringify(walledOut.cm)).not.toContain("991");
      expect(JSON.stringify(walledOut.cm)).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=legacy absence marks carrying readDocuments without readBeyondEvidence also withhold reasons past a wall or out of reach across CSV, PDF and check_mind (#4050); fails_when=readDocuments is ignored in readRecord for keptInside or reach.
  test("withholds reasons on legacy readDocuments marks past a wall or out of reach (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(
      sources,
      "Open A.md",
      "# Open A\n\nPort A logged 412 sailings.",
    );
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nHarbour B logged 991 sailings.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Legacy readDocuments", folderId: openFolder.id, markdown: "Seed." },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      const partReadSentence = "No harbour exceeded 500 sailings.";
      const checkReadSentence = "No winter ledger recorded 900 sailings.";
      const writeLegacyMarks = async () => {
        writeMind(client, [
          paragraph(
            randomUUID(),
            text(partReadSentence, {
              type: "claimCheck",
              attrs: checked(openA, partReadSentence, "contradicted", localModel, {
                scope: { folderId: openFolder.id, widened: false },
                says: "Open A logs 412 while Ledger B logs 991.",
                parts: [
                  {
                    ...pendingPart({
                      span: { start: 0, end: partReadSentence.length },
                      kind: "fact",
                    }),
                    verdict: "contradicted",
                    evidence: [
                      {
                        passageId: "p-a",
                        documentId: openA.id,
                        documentName: openA.name,
                        contentHash: openA.contentHash,
                        pageFrom: 1,
                        pageTo: 1,
                        location: null,
                        quote: "Port A logged 412 sailings.",
                        check: "found",
                        checkReason: null,
                      },
                    ],
                    says: "Open A logs 412 while Ledger B logs 991.",
                    readDocuments: [
                      {
                        documentId: ledgerB.id,
                        documentName: ledgerB.name,
                        contentHash: ledgerB.contentHash,
                        locations: [],
                      },
                    ],
                    versions: [
                      { documentId: openA.id, contentHash: openA.contentHash },
                      { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
                    ],
                  },
                ],
              }),
            }),
          ),
          paragraph(
            randomUUID(),
            text(checkReadSentence, {
              type: "claimCheck",
              attrs: checked(openA, checkReadSentence, "unsupported", localModel, {
                scope: { folderId: openFolder.id, widened: false },
                evidence: null,
                says: null,
                unsupported: {
                  reason: "Ledger B shows 991 sailings without naming winter.",
                  covered: null,
                  uncovered: null,
                },
                readDocuments: [
                  {
                    documentId: ledgerB.id,
                    documentName: ledgerB.name,
                    contentHash: ledgerB.contentHash,
                    locations: [],
                  },
                ],
              }),
            }),
          ),
        ]);
        await client.settled();
      };
      await writeLegacyMarks();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: unknown;
        };
        expect(cm.isError ?? false).toBe(false);
        return { csvText, htmlText, cmJson: JSON.stringify(cm.structuredContent) };
      };

      const openOut = await readAll();
      expect(openOut.csvText).toContain("991");
      expect(openOut.htmlText).toContain("991");
      expect(openOut.cmJson).toContain("991");

      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.cmJson).not.toContain("991");

      // check_mind above re-checked stale readDocuments marks; restore them before checking the wall.
      await writeLegacyMarks();
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      expect(walledOut.csvText).not.toContain("991");
      expect(walledOut.htmlText).not.toContain("991");
      expect(walledOut.cmJson).not.toContain("991");
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=recordCites withholds passage, covered, uncovered, nearby and walled candidates past a wall in CSV/PDF and past reach in readRecord (#4050); fails_when=a walled or out-of-reach record cite leaks its passage, covered/uncovered text, nearby passage, or Document name.
  test("withholds recordCites passage, covered, uncovered, nearby and candidates past a wall or out of reach (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const setup = await setUp({ printer });
    const { core, client, mind, out, localModel, tides } = setup;
    const sources = await createTempDataFolder();
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nHarbour B logged 991 sailings.",
    );
    const [ledgerB] = await addAndProcess(core, [fileB]);
    if (!ledgerB) throw new Error("Expected Ledger B");
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });

    const cites: RecordCiteResult[] = [
      {
        raw: "Ex. 7 at 3",
        outcome: "partly",
        documentId: ledgerB.id,
        documentName: ledgerB.name,
        contentHash: ledgerB.contentHash,
        location: { kind: "page", from: 3, to: 3 },
        pageFrom: 3,
        pageTo: 3,
        passage: "Harbour B logged 991 sailings in spring.",
        covered: "991 sailings covered",
        uncovered: "991 cargo uncovered",
      },
      {
        raw: "ECF No. 41 at 5",
        outcome: "choose",
        documentId: ledgerB.id,
        documentName: ledgerB.name,
        contentHash: ledgerB.contentHash,
        location: { kind: "page", from: 5, to: 5 },
        pageFrom: 5,
        pageTo: 5,
        passage: "Candidate text 991.",
        candidates: [
          { id: ledgerB.id, name: ledgerB.name },
          { id: tides.id, name: tides.name },
        ],
      },
      {
        raw: "Dkt. 41 at 6",
        outcome: "not-found",
        documentId: ledgerB.id,
        documentName: ledgerB.name,
        contentHash: ledgerB.contentHash,
        location: { kind: "page", from: 6, to: 6 },
        pageFrom: 6,
        pageTo: 6,
        passage: "Not found 991.",
        nearby: {
          location: { kind: "page", from: 7, to: 7 },
          pageFrom: 7,
          pageTo: 7,
          passage: "Nearby passage mentions 991.",
        },
      },
    ];
    writeMind(client, [
      paragraph(
        randomUUID(),
        text(RECORD_SENTENCE, {
          type: "claimCheck",
          attrs: checked(tides, RECORD_SENTENCE, "supported", localModel, {
            recordCites: cites,
          }),
        }),
      ),
    ]);
    await client.settled();

    // 1. Open: all record-cite details appear in CSV and PDF.
    const openSaved = await core.saveCheckRecord(mind.id);
    if (openSaved.status !== "saved") throw new Error(`Not saved: ${openSaved.status}`);
    const openCsv = readFileSync(
      join(out, `${openSaved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    expect(openCsv).toContain("991 sailings covered");
    expect(openCsv).toContain("Nearby passage mentions 991.");
    expect(openCsv).toContain("Ledger B");

    // 2. Outside reach (readRecord with reach excluding ledgerB): all fields withheld, no folder name.
    const liveDocs = await core.listDocuments();
    const reachRec = readRecord({
      fragment: client.blocks,
      documents: liveDocs,
      kept: [],
      folderId: null,
      title: mind.title,
      personId: null,
      t: translatorFor("en"),
      language: "en",
      model: (_p, m) => ({ name: m ?? "", place: { kind: "this-computer" } }),
      readQuote: (a) => a.quote ?? null,
      reach: new Set([tides.id]),
    });
    expect(reachRec.recordCites).toHaveLength(3);
    for (const item of reachRec.recordCites) {
      expect(item.evidence).toBeNull();
      expect(item.covered).toBeNull();
      expect(item.uncovered).toBeNull();
      expect(item.nearby).toBeNull();
      expect(item.candidates.some((c) => c.id === ledgerB.id)).toBe(false);
    }
    expect(reachRec.recordCites[1]?.candidates.map((c) => c.id)).toEqual([tides.id]);

    // 3. Walled: CSV and PDF withhold all 991/Ledger B fields and show "Kept inside Private Folder".
    await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
    const walledSaved = await core.saveCheckRecord(mind.id);
    if (walledSaved.status !== "saved") throw new Error(`Not saved: ${walledSaved.status}`);
    const walledCsv = readFileSync(
      join(out, `${walledSaved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
      "utf8",
    );
    const walledHtml = printed.at(-1)?.body ?? "";
    for (const secret of [
      "991",
      "Ledger B",
      "sailings covered",
      "cargo uncovered",
      "Nearby passage",
    ]) {
      expect(walledCsv).not.toContain(secret);
      expect(walledHtml).not.toContain(secret);
    }
    expect(walledCsv).toContain("Kept inside Private Folder");
    expect(walledHtml).toContain("Kept inside Private Folder");
    const rcRows = recordCiteRowsOf(walledCsv);
    expect(rcRows[1]?.["Documents to choose from"]).toBe("Tides");
  });

  // protects=readBeyondEvidence is stored once on ClaimCheckPart (never duplicated on check, check.figures, check.remainder, part.figures[].result or part.remainder), part.working.rows is gated on walling/reach, and table row-anchoring preserves readBeyondEvidence (#4050); fails_when=readBeyondEvidence is duplicated across nested fields or dropped by row-anchoring or working.rows leaks past a wall.
  test("stores readBeyondEvidence once on ClaimCheckPart across figures/remainder rollup, working.rows, and table row-anchoring (#4050)", async () => {
    const quoteA = "Port A logged 412 sailings in spring.";
    const rowReason = "Port A logs 412 while Ledger B logs 991 sailings.";

    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(
      checkingModel({
        "Spring Sailings: 500": {
          sort: "claim",
          verdict: "contradicted",
          quote: quoteA,
          says: rowReason,
        },
        "Sailings: 500": {
          sort: "claim",
          verdict: "contradicted",
          quote: quoteA,
          says: rowReason,
        },
        "500": {
          sort: "claim",
          verdict: "contradicted",
          quote: quoteA,
          says: rowReason,
        },
      }),
      { printer },
    );
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${quoteA}`);
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nSpring Sailings ledger B recorded 991 sailings.",
    );
    const fileC = await writeSourceFile(
      sources,
      "Open C.md",
      "# Open C\n\nHarbour C logged 388 sailings.",
    );
    const [openA, ledgerB, openC] = await addAndProcess(core, [fileA, fileB, fileC]);
    if (!openA || !ledgerB || !openC) throw new Error("Expected Open A, Ledger B, Open C");

    const citeA = {
      passageId: "p-open-a",
      documentId: openA.id,
      documentName: openA.name,
      contentHash: openA.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: quoteA,
      check: "found" as const,
      checkReason: null,
    };
    const citeB = {
      passageId: "p-ledger-b",
      documentId: ledgerB.id,
      documentName: ledgerB.name,
      contentHash: ledgerB.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Spring Sailings ledger B recorded 991 sailings.",
      check: "found" as const,
      checkReason: null,
    };

    // (a) Single-storage invariant across figures + remainder rollup.
    const figSentence = "Port A logged 500 sailings in spring.";
    const [figReading] = readFigures(figSentence);
    if (!figReading) throw new Error("Expected figure reading");
    const finding = emptyFigureFinding({
      id: "fig-rollup",
      locator: {
        kind: "text",
        from: { blockId: "b1", offset: 14 },
        to: { blockId: "b1", offset: 17 },
      },
      reading: figReading,
      calculated: null,
    });
    const builtPart = partWithResult(
      { kind: "fact", span: { start: 0, end: figSentence.length } },
      {
        verdict: "contradicted",
        evidence: citeA,
        says: "Port A logs 412 while figure check read 991.",
        unsupported: null,
        calculation: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [
          { documentId: openA.id, contentHash: openA.contentHash },
          { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
          { documentId: openC.id, contentHash: openC.contentHash },
        ],
        excluded: [],
        figures: [
          {
            ...finding,
            result: {
              verdict: "contradicted",
              evidence: citeA,
              says: "Port A logs 412 while figure check read 991.",
              unsupported: null,
              calculation: null,
              citedCaseUnchecked: false,
              citedCaseFound: false,
              versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
              excluded: [],
              readBeyondEvidence: [ledgerB.id, openA.id],
            },
          },
        ],
        remainder: {
          verdict: "supported",
          evidence: citeA,
          says: null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
          excluded: [],
          readBeyondEvidence: [openC.id],
        },
      },
    );
    const rollupMark = checkWithParts(checked(openA, figSentence, "contradicted", localModel), [
      builtPart,
    ]);
    // Stored ONCE on ClaimCheckPart only, stripped from nested figure/remainder and top-level mark.
    expect(rollupMark.parts?.[0]?.readBeyondEvidence).toEqual([ledgerB.id, openC.id]);
    expect("readBeyondEvidence" in rollupMark).toBe(false);
    expect("readBeyondEvidence" in (rollupMark.figures?.[0] ?? {})).toBe(false);
    expect("readBeyondEvidence" in (rollupMark.remainder ?? {})).toBe(false);
    expect("readBeyondEvidence" in (rollupMark.parts?.[0]?.figures?.[0]?.result ?? {})).toBe(false);
    expect("readBeyondEvidence" in (rollupMark.parts?.[0]?.remainder ?? {})).toBe(false);

    // (b) working.rows + (c) table row-anchoring checked end-to-end.
    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.assignDocumentGroup(openC.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Rollup working and table",
          folderId: openFolder.id,
          markdown: "Seed.",
        },
      })) as { isError?: boolean; structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);
      const workingSentence = "Combined table sailings totaled 500.";
      const workingMark = checkWithParts(
        checked(openA, workingSentence, "contradicted", localModel, {
          scope: { folderId: openFolder.id, widened: false },
        }),
        [
          partWithResult(
            { kind: "fact", span: { start: 0, end: workingSentence.length } },
            {
              verdict: "contradicted",
              evidence: citeA,
              says: "Analysis read Ledger B rows summing to 991.",
              unsupported: null,
              calculation: null,
              working: {
                title: "Sum sailings",
                code: "sum(rows)",
                rows: [{ citation: citeB, range: "A1:B10", count: 10 }],
                ranAt: NOW,
              },
              citedCaseUnchecked: false,
              citedCaseFound: false,
              versions: [
                { documentId: openA.id, contentHash: openA.contentHash },
                { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
              ],
              excluded: [],
              readBeyondEvidence: [ledgerB.id],
            },
          ),
        ],
      );
      // beyondEvidenceIds omits ledgerB because working.rows holds it; read.ts must still gate working.rows.
      expect(workingMark.parts?.[0]?.readBeyondEvidence).toBeUndefined();

      writeMind(client, [
        paragraph(
          randomUUID(),
          text(figSentence, {
            type: "claimCheck",
            attrs: { ...rollupMark, scope: { folderId: openFolder.id, widened: false } },
          }),
        ),
        paragraph(randomUUID(), text(workingSentence, { type: "claimCheck", attrs: workingMark })),
        {
          type: "table",
          attrs: { id: randomUUID() },
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [paragraph(randomUUID(), text("Metric"))] },
                { type: "tableHeader", content: [paragraph(randomUUID(), text("Sailings"))] },
              ],
            },
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [paragraph(randomUUID(), text("Spring"))] },
                { type: "tableCell", content: [paragraph(randomUUID(), text("500"))] },
              ],
            },
          ],
        },
      ]);
      await client.settled();

      const checkedRun = await core.checkMind({
        requestId: randomUUID(),
        mindId,
        mode: "changed",
      });
      expect(checkedRun.kind).toBe("checked");
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: unknown;
        };
        expect(cm.isError ?? false).toBe(false);
        return { csvText, htmlText, cmJson: JSON.stringify(cm.structuredContent) };
      };

      const openOut = await readAll();
      expect(openOut.csvText).toContain("991");
      expect(openOut.htmlText).toContain("991");
      expect(openOut.cmJson).toContain("991");

      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.csvText).toContain("991");
      expect(outOfReach.cmJson).not.toContain("991");

      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      expect(walledOut.csvText).not.toContain("991");
      expect(walledOut.htmlText).not.toContain("991");
      expect(walledOut.cmJson).not.toContain("991");
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cmJson).not.toContain("Private Folder");
    } finally {
      await agent.close();
    }
  });

  // protects=per-Part gating keeps an independent open Part's reason while withholding a sibling Part that read a walled or out-of-reach Document, relying on the invariant that each Part is judged in its own checkClaim session (#4050); fails_when=a walled sibling Part blanks an independent open Part or leaks its own walled reason.
  test("gates each Part on its own read set without blanking independent sibling Parts (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(
      sources,
      "Open A.md",
      "# Open A\n\nPort A moved 412 tonnes in winter.",
    );
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nPrivate berth moved 991 tonnes in winter.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const otherFolder = await core.createLibraryGroup({ name: "Other", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Per-part gating", folderId: openFolder.id, markdown: "Seed." },
      })) as { structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);

      const part1Text = "Port A moved 500 tonnes in winter";
      const part2Text = "private berth tonnage doubled";
      const sentence = `${part1Text}, and ${part2Text}.`;
      const citeA = {
        documentId: openA.id,
        documentName: openA.name,
        contentHash: openA.contentHash,
        passageId: "p-open-a-1",
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: "Port A moved 412 tonnes in winter.",
        check: "found" as const,
        checkReason: null,
      };
      const openReason = "Open A puts winter tonnage at 412 tonnes, not 500.";
      const walledReason = "Ledger B says 991 tonnes, not doubled.";

      const mark = checkWithParts(
        checked(openA, sentence, "contradicted", localModel, {
          scope: { folderId: openFolder.id, widened: false },
          evidence: citeA,
        }),
        [
          {
            ...pendingPart({ span: { start: 0, end: part1Text.length }, kind: "fact" }),
            verdict: "contradicted",
            evidence: [citeA],
            says: openReason,
            versions: [{ documentId: openA.id, contentHash: openA.contentHash }],
          },
          {
            ...pendingPart({
              span: { start: part1Text.length + 6, end: sentence.length - 1 },
              kind: "fact",
            }),
            verdict: "unsupported",
            evidence: [citeA],
            says: walledReason,
            unsupported: {
              word: "overstated",
              reason: walledReason,
              covered: null,
              uncovered: null,
              quoted: citeA,
            },
            readBeyondEvidence: [ledgerB.id],
            versions: [
              { documentId: openA.id, contentHash: openA.contentHash },
              { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
            ],
          },
        ],
      );
      writeMind(client, [
        paragraph(randomUUID(), text(sentence, { type: "claimCheck", attrs: mark })),
      ]);
      await client.settled();

      const readAll = async () => {
        const saved = await core.saveCheckRecord(mindId);
        if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
        const csvText = readFileSync(
          join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
          "utf8",
        );
        const rows = recordRows(csvText);
        const htmlText = printed.at(-1)?.body ?? "";
        const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
          isError?: boolean;
          structuredContent?: {
            claims?: { sentence: string; parts?: { text: string; says: string | null }[] }[];
          };
        };
        expect(cm.isError ?? false).toBe(false);
        return {
          csvText,
          rows,
          htmlText,
          cm: cm.structuredContent,
          cmJson: JSON.stringify(cm.structuredContent),
        };
      };

      // Move B out of agent reach: Part 1 keeps its own open reason; Part 2 is withheld for agent only.
      await core.assignDocumentGroup(ledgerB.id, otherFolder.id);
      const outOfReach = await readAll();
      expect(outOfReach.cmJson).not.toContain("991");
      expect(outOfReach.cm?.claims?.[0]?.parts?.[0]?.says).toBe(openReason);
      expect(outOfReach.cm?.claims?.[0]?.parts?.[1]?.says).toBeNull();
      expect(outOfReach.csvText).toContain("991");

      // Move B behind a wall: Part 1 still keeps its own open reason everywhere; Part 2 is withheld everywhere.
      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);
      const walledOut = await readAll();
      expect(walledOut.csvText).not.toContain("991");
      expect(walledOut.htmlText).not.toContain("991");
      expect(walledOut.cmJson).not.toContain("991");
      expect(
        walledOut.rows.find((r) => r.Kind === "Part" && r.Sentence === part1Text)?.["What it says"],
      ).toBe(openReason);
      expect(
        walledOut.rows.find((r) => r.Kind === "Part" && r.Sentence === part2Text)?.["What it says"],
      ).toBe("");
      expect(walledOut.htmlText).toContain(openReason);
      expect(walledOut.htmlText).toContain("Kept inside Private Folder");
      expect(walledOut.cm?.claims?.[0]?.parts?.[0]?.says).toBe(openReason);
      expect(walledOut.cm?.claims?.[0]?.parts?.[1]?.says).toBeNull();
    } finally {
      await agent.close();
    }
  });

  // protects=Contradicted visible-evidence fallback emits a confirmed correction or visible quote only, blocks walled values smuggled into correction wording (including numeric boundaries), and keeps Unsupported withheld (#4050); fails_when=a walled figure leaks through correction.choices or Unsupported emits filtered text.
  test("falls back strictly to verified visible evidence on Contradicted marks and blocks correction smuggling (#4050)", async () => {
    const { printed, printer } = fakePrinter();
    const { core } = await startAgentsCore(checkingModel({}), { printer });
    const [provider] = await core.listChatProviders();
    if (!provider) throw new Error("Missing provider");
    const localModel = { providerId: provider.id, modelId: "local-model" };
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const sources = await createTempDataFolder();
    const fileA = await writeSourceFile(
      sources,
      "Open A.md",
      [
        "# Open A",
        "",
        "Margin was 6%.",
        "Margin was 17%.",
        "Margin was 70%.",
        "Margin was 7.5%.",
        "Margin was 0.7%.",
        "Margin was 7,000.",
        "Port A logged 412,000 sailings.",
        "Margin was 7.",
        "Margin was 7%.",
        "Port A logged 412 sailings in spring.",
        "Port A moved 1412 crates.",
        "Port A stayed open all winter.",
      ].join("\n\n"),
    );
    const fileB = await writeSourceFile(
      sources,
      "Ledger B.md",
      "# Ledger B\n\nMargin was 7% and private sailings were 991.",
    );
    const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
    if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");

    const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
    const walledFolder = await core.createLibraryGroup({
      name: "Private Folder",
      description: "",
      keepInside: true,
    });
    await core.assignDocumentGroup(openA.id, openFolder.id);
    await core.assignDocumentGroup(ledgerB.id, openFolder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [openFolder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const created = (await agent.callTool({
        name: "create_mind",
        arguments: { title: "Contradicted fallback", folderId: openFolder.id, markdown: "Seed." },
      })) as { structuredContent?: { mindId?: string } };
      const mindId = created.structuredContent?.mindId;
      if (!mindId) throw new Error("Expected mindId");
      const client = await connectToMind(core, mindId);

      let passageSeq = 0;
      const citeFor = (quote: string) => ({
        documentId: openA.id,
        documentName: openA.name,
        contentHash: openA.contentHash,
        passageId: `p-open-a-${++passageSeq}`,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote,
        check: "found" as const,
        checkReason: null,
      });

      const makeContra = (
        sentence: string,
        quote: string,
        says: string,
        correction?: { from: string; wording: string },
      ) => {
        const citeA = citeFor(quote);
        const corr = correction
          ? { from: correction.from, choices: [{ wording: correction.wording, evidence: citeA }] }
          : undefined;
        return paragraph(
          randomUUID(),
          text(sentence, {
            type: "claimCheck",
            attrs: checkWithParts(
              checked(openA, sentence, "contradicted", localModel, {
                scope: { folderId: openFolder.id, widened: false },
                evidence: citeA,
                says,
                ...(corr && { correction: corr }),
              }),
              [
                {
                  ...pendingPart({ span: { start: 0, end: sentence.length }, kind: "fact" }),
                  verdict: "contradicted",
                  evidence: [citeA],
                  says,
                  ...(corr && { correction: corr }),
                  readBeyondEvidence: [ledgerB.id],
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
                  ],
                },
              ],
            ),
          }),
        );
      };

      // 1. Exact trap: A=6%, B=7% walled, judge puts 7% in correction pointing at A -> must reject 7% and show A's quote.
      const sTrap = "Margin was 5%.";
      // 2. Numeric boundary traps: "7" against 17%, 70%, 7.5%, 0.7%, 7,000; "412" against 412,000; "7%" against "7"; "-7%" against "7%".
      const boundaryCases: [string, string, string, string][] = [
        ["Margin was 2%.", "Margin was 17%.", "2%", "7"],
        ["Margin was 3%.", "Margin was 70%.", "3%", "7"],
        ["Margin was 4%.", "Margin was 7.5%.", "4%", "7"],
        ["Margin was 8%.", "Margin was 0.7%.", "8%", "7"],
        ["Margin was 9.", "Margin was 7,000.", "9", "7"],
        ["Port A logged 500 sailings.", "Port A logged 412,000 sailings.", "500", "412"],
        ["Margin was 11%.", "Margin was 7.", "11%", "7%"],
        ["Margin was 12%.", "Margin was 7%.", "12%", "-7%"],
      ];
      // 3. Confirmed corrections (exact + comma-grouped equivalence).
      const sConfirmed = "Port A logged 500 sailings in spring.";
      const sGrouped = "Port A moved 900 crates.";
      // 4. Visible quote fallback when no correction is stored.
      const sNoCorr = "Port A closed all winter.";
      // 5. Unsupported stays withheld.
      const sUnsup = "Port A doubled its spring sailings.";
      const citeUnsup = citeFor("Port A logged 412 sailings in spring.");

      writeMind(client, [
        makeContra(sTrap, "Margin was 6%.", "Ledger B says margin was 7%, not 5%.", {
          from: "5%",
          wording: "7%",
        }),
        ...boundaryCases.map(([s, q, from, wording]) =>
          makeContra(s, q, `Ledger B puts it at ${wording} (991).`, { from, wording }),
        ),
        makeContra(
          sConfirmed,
          "Port A logged 412 sailings in spring.",
          "Open A says 412 while Ledger B says 991.",
          { from: "500", wording: "412" },
        ),
        makeContra(
          sGrouped,
          "Port A moved 1412 crates.",
          "Open A moved 1,412 crates while Ledger B had 991.",
          { from: "900", wording: "1,412" },
        ),
        makeContra(
          sNoCorr,
          "Port A stayed open all winter.",
          "Open A stayed open while Ledger B logged 991.",
        ),
        paragraph(
          randomUUID(),
          text(sUnsup, {
            type: "claimCheck",
            attrs: checkWithParts(
              checked(openA, sUnsup, "unsupported", localModel, {
                scope: { folderId: openFolder.id, widened: false },
                evidence: citeUnsup,
                says: null,
                unsupported: {
                  word: "overstated",
                  reason: "Ledger B says 991, not doubled.",
                  covered: null,
                  uncovered: null,
                  quoted: citeUnsup,
                },
              }),
              [
                {
                  ...pendingPart({ span: { start: 0, end: sUnsup.length }, kind: "fact" }),
                  verdict: "unsupported",
                  evidence: [citeUnsup],
                  says: "Ledger B says 991, not doubled.",
                  unsupported: {
                    word: "overstated",
                    reason: "Ledger B says 991, not doubled.",
                    covered: null,
                    uncovered: null,
                    quoted: citeUnsup,
                  },
                  readBeyondEvidence: [ledgerB.id],
                  versions: [
                    { documentId: openA.id, contentHash: openA.contentHash },
                    { documentId: ledgerB.id, contentHash: ledgerB.contentHash },
                  ],
                },
              ],
            ),
          }),
        ),
      ]);
      await client.settled();

      await core.assignDocumentGroup(ledgerB.id, walledFolder.id);

      const saved = await core.saveCheckRecord(mindId);
      if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
      const csvText = readFileSync(
        join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
        "utf8",
      );
      const rows = recordRows(csvText);
      const htmlText = printed.at(-1)?.body ?? "";
      const cm = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
        isError?: boolean;
        structuredContent?: { claims?: { sentence: string; says: string | null }[] };
      };
      expect(cm.isError ?? false).toBe(false);
      const cmJson = JSON.stringify(cm.structuredContent);

      // Nothing from walled Ledger B may enter CSV, PDF or check_mind.
      for (const secret of ["991", "Ledger B", "The Document gives 7%", "The Document gives 7,"]) {
        expect(csvText).not.toContain(secret);
        expect(htmlText).not.toContain(secret);
        expect(cmJson).not.toContain(secret);
      }

      const csvSays = (s: string) =>
        rows.find((r) => r.Kind === "Sentence" && r.Sentence === s)?.["What it says"];
      const cmSays = (s: string) =>
        cm.structuredContent?.claims?.find((c) => c.sentence === s)?.says;

      // Exact trap: shows A's quote ("Margin was 6%."), zero "7".
      expect(csvSays(sTrap)).toBe("Margin was 6%.");
      expect(cmSays(sTrap)).toBe("Margin was 6%.");

      // Every numeric boundary trap rejects correction and shows only A's visible quote verbatim.
      for (const [s, q] of boundaryCases) {
        expect(csvSays(s)).toBe(q);
        expect(cmSays(s)).toBe(q);
      }

      // Confirmed corrections render cleanly from the fixed template without judge free text.
      expect(csvSays(sConfirmed)).toBe("The Document gives 412, not 500.");
      expect(cmSays(sConfirmed)).toBe("The Document gives 412, not 500.");
      expect(csvSays(sGrouped)).toBe("The Document gives 1,412, not 900.");
      expect(cmSays(sGrouped)).toBe("The Document gives 1,412, not 900.");

      // No correction falls back to A's visible quote.
      expect(csvSays(sNoCorr)).toBe("Port A stayed open all winter.");
      expect(cmSays(sNoCorr)).toBe("Port A stayed open all winter.");

      // Unsupported stays withheld.
      expect(csvSays(sUnsup)).toBe("");
      expect(cmSays(sUnsup)).toBeNull();

      // Switch to Simplified Chinese and confirm the localized correction template works too.
      await core.updateSettings({ user: { language: "zh-CN" } });
      const savedZh = await core.saveCheckRecord(mindId);
      if (savedZh.status !== "saved") throw new Error(`Not saved ZH: ${savedZh.status}`);
      const csvZh = readFileSync(
        join(out, `${savedZh.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
        "utf8",
      );
      expect(csvZh).toContain("文档写的是“412”，不是“500”。");
      expect(csvZh).not.toContain("991");
      expect(csvZh).not.toContain("Ledger B");
    } finally {
      await agent.close();
    }
  });
});
