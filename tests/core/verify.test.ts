/**
 * A file's Check (#97, #4170): one press on a PDF someone else wrote reads its text into the
 * check kept with its version, finds its claims and checks each against the User's Documents, the
 * PDF and its copies never evidence.
 */
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import type { SortWord } from "../../src/core/answers/checks/claims";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { isCheckKey } from "../../src/shared/markKeys";
import { textOriginOf } from "../../src/shared/textOrigins";
import { verificationOf } from "../../src/shared/verification";
import {
  checkGenerate,
  checkingModel,
  checkReply,
  isCheckRun,
  listedSentences,
  type Plan,
  sentenceOf,
  unsupportedReply,
} from "../helpers/checks";
import { shownPassages } from "../helpers/citations";
import { sortReply } from "../helpers/claimSentences";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import {
  appResult,
  checkFile,
  connectToFileCheck,
  type FileCheckClient,
} from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";

const TIDES = {
  name: "Tides.md",
  contents: [
    "# Tides",
    "",
    "Spring tides happen at new moon and at full moon, when the Sun and the Moon pull together.",
    "",
    "Harbours publish the times of high water every year.",
  ].join("\n"),
};

const SUPPORTED = "Spring tides come at new and full moon.";
const CONTRADICTED = "Harbours publish the times of high water every week.";
const UNSUPPORTED = "Penguins nest on the cliffs above the harbour.";
const THANKS = "Thank you for reading this report.";

/** The report someone else wrote: a title, three claims under two headings, and thanks. */
const REPORT = buildPdf([
  { lines: ["Harbour report", "1 Tides", SUPPORTED, CONTRADICTED] },
  { lines: ["2 Wildlife", UNSUPPORTED, THANKS] },
]);

const PLANS: Record<string, Plan> = {
  [SUPPORTED]: {
    verdict: "supported",
    quote: "Spring tides happen at new moon and at full moon",
    says: "Tides says spring tides happen at new and full moon.",
  },
  [CONTRADICTED]: {
    verdict: "contradicted",
    quote: "Harbours publish the times of high water every year.",
    says: "Tides says harbours publish them every year, not every week.",
  },
  [UNSUPPORTED]: { verdict: "unsupported" },
};

/** A core with the Tides Document, the report on disk, and a model on this computer. */
async function setUp(model = checkingModel(PLANS)) {
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const sources = await createTempDataFolder();
  const [tides] = await addAndProcess(core, [
    await writeSourceFile(sources, TIDES.name, TIDES.contents),
  ]);
  const report = await writeSourceFile(sources, "Harbour report.pdf", REPORT);
  return { core, sources, report, tides };
}

/** Adds the file to the Library and presses its Check: what the run ended with, and its check. */
async function checked(core: Core, path: string, more: Parameters<typeof checkFile>[2] = {}) {
  const [document] = await addAndProcess(core, [path]);
  if (!document) throw new Error(`${path} wasn't added.`);
  const { start, client } = await checkFile(core, document.id, more);
  if (!client) throw new Error(`The file's check wasn't made: ${JSON.stringify(start)}`);
  return { documentId: document.id, result: appResult(start), client, start };
}

/** Each claim's mark, as the editor shows it now. */
async function shownChecks(core: Core, client: FileCheckClient) {
  await client.settled();
  const versions = new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash]));
  return claimSpans(readMind(client), null).map((span) => ({
    sentence: span.sentence.text,
    check: span.check,
    shown: claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId: null,
      scope: null,
    }),
  }));
}

/** What each check's mark keeps as what its result was judged with, as the Note holds it. */
function storedRecords(client: FileCheckClient): unknown[] {
  const kept = new Map<unknown, unknown>();
  const walk = (node: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) walk(child);
      if (!(child instanceof Y.XmlText)) continue;
      for (const run of child.toDelta() as { attributes?: Record<string, unknown> }[])
        for (const [key, check] of Object.entries(run.attributes ?? {}))
          if (isCheckKey(key) && check && typeof check === "object" && "id" in check)
            kept.set(check.id, "judgedWith" in check ? check.judgedWith : undefined);
    }
  };
  walk(client.doc.getXmlFragment("blocks"));
  return [...kept.values()];
}

/**
 * Each claim's mark as the Note's page shows it: each result read with what the core says it
 * stands on now, as the window reads it (#3455).
 */
async function pageShows(core: Core, client: FileCheckClient) {
  await client.settled();
  const versions = new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash]));
  const { lines } = await core.judgedWithNow(client.targetId);
  return claimsOf(readMind(client), {
    footing: "not-yet-known",
    versions,
    folderId: null,
    scope: null,
    judgedNow: new Map(Object.entries(lines)),
  }).claims.map((claim) => claim.shown);
}

describe("Check a file", () => {
  test("its text is read into its check, a paragraph or numbered heading to a Block with its page; one press finds its claims and checks them", async () => {
    const { core, report, tides } = await setUp();
    const { documentId, result, client } = await checked(core, report);

    expect(result).toEqual({ kind: "checked", claims: 3, checked: 3, stop: null });
    const paragraphs: JSONContent[] = readMind(client).toJSON().content ?? [];
    expect(paragraphs.map((block) => [block.type, block.content?.[0]?.text])).toEqual([
      ["paragraph", "Harbour report"],
      ["heading", "1 Tides"],
      ["paragraph", SUPPORTED],
      ["paragraph", CONTRADICTED],
      ["heading", "2 Wildlife"],
      ["paragraph", UNSUPPORTED],
      ["paragraph", THANKS],
    ]);
    const ids = paragraphs.map((block) => String(block.attrs?.id));
    expect(verificationOf(client.doc)).toMatchObject({
      documentId,
      documentName: "Harbour report",
      pages: Object.fromEntries(ids.map((id, index) => [id, index < 4 ? 1 : 2])),
    });
    expect(verificationOf(client.doc)?.claims?.map((claim) => claim.text)).toEqual([
      SUPPORTED,
      CONTRADICTED,
      UNSUPPORTED,
    ]);
    // Someone else wrote it: a Run that reads it is third-party (#78).
    expect(ids.map((id) => textOriginOf(client.doc, id))).toEqual(
      ids.map(() => "checked-document"),
    );
    // No Note is made for it (#4170).
    expect(await core.listMinds()).toEqual([]);

    const checks = await shownChecks(core, client);
    expect(checks.map((each) => [each.sentence, each.shown])).toEqual([
      [SUPPORTED, { state: "supported" }],
      [CONTRADICTED, { state: "contradicted" }],
      [UNSUPPORTED, { state: "unsupported" }],
    ]);
    expect(checks[1]?.check).toMatchObject({
      action: "check-against-documents",
      says: "Tides says harbours publish them every year, not every week.",
      evidence: { documentId: tides?.id, quote: PLANS[CONTRADICTED]?.quote, check: "found" },
    });
    expect(
      await core.checkStates([
        { kind: "file", documentId },
        { kind: "file", documentId: tides?.id ?? "" },
      ]),
    ).toMatchObject([
      { kind: "checked", look: 2, targetId: client.targetId },
      { kind: "not-checked", targetId: null },
    ]);
  });

  test("a sentence no reply decides, even asked again, is checked as a claim (#1682)", async () => {
    const sorts: string[] = [];
    const model = scriptedModel((call) => checkReply(call, PLANS), {
      generate: (call) => {
        const reply = checkGenerate(PLANS)(call);
        if (call.question !== "find-claims" || !("text" in reply)) return reply;
        sorts.push(call.prompt);
        const decisions = JSON.parse(reply.text) as Record<string, SortWord>;
        const missing = new Set(
          listedSentences(call.prompt)
            .filter(({ text }) => text === UNSUPPORTED)
            .map(({ number }) => number),
        );
        return {
          text: JSON.stringify(
            Object.fromEntries(
              Object.entries(decisions).filter(([number]) => !missing.has(Number(number))),
            ),
          ),
        };
      },
    });
    const { core, report } = await setUp(model);
    const { result, client } = await checked(core, report);

    expect(result).toMatchObject({ kind: "checked", claims: 3 });
    expect(sorts).toHaveLength(2);
    expect(verificationOf(client.doc)?.claims?.map((claim) => claim.text)).toEqual([
      SUPPORTED,
      CONTRADICTED,
      UNSUPPORTED,
    ]);
  });

  test("the PDF, and a copy of it at another path, never appear as evidence", async () => {
    const calls: ModelCall[] = [];
    const { core, sources, report } = await setUp(checkingModel(PLANS, calls));
    const copy = join(sources, "Copies", "Harbour report (received).pdf");
    await writeSourceFile(sources, "Copies/.keep", "");
    await copyFile(report, copy);
    await addAndProcess(core, [copy]);
    await checked(core, report);

    const searched = calls.flatMap((call) =>
      call.results
        .filter((result) => result.tool === "search_documents")
        .flatMap((result) => shownPassages(result.text).map((passage) => passage.document)),
    );
    expect(searched.length).toBeGreaterThan(0);
    expect(new Set(searched)).toEqual(new Set(["Tides"]));
  });

  test("a file is never its own evidence: its claims stay Unsupported, and checking it leaves it cited", async () => {
    const DREDGING = "The harbour dredging finished in March 2024.";
    const COST = "The channel dredging cost 4.2 million.";
    const supportsWhatItSees = scriptedModel(
      (call) => {
        const sentence = sentenceOf(call);
        const searches = call.results.filter((result) => result.tool === "search_documents");
        if (searches.length === 0) {
          return { calls: [{ tool: "search_documents", input: { query: sentence } }] };
        }
        const quote = sentence.replace(/\.$/, "");
        const seen = shownPassages(searches.at(-1)?.text ?? "").find((each) =>
          each.text.includes(quote),
        );
        if (!seen) return { text: unsupportedReply(call) };
        if (!call.results.some((result) => result.tool === "cite")) {
          return {
            calls: [
              {
                tool: "cite",
                input: { citations: [{ marker: 1, passage: seen.id, quote }] },
              },
            ],
          };
        }
        return { text: "Verdict: supported\nExplanation: The memo says so [^1]\nEvidence: [1]" };
      },
      {
        generate: checkGenerate({
          [DREDGING]: { verdict: "unsupported" },
          [COST]: { verdict: "unsupported" },
        }),
      },
    );
    const { core, sources } = await setUp(supportsWhatItSees);
    const memo = await writeSourceFile(
      sources,
      "Dredging memo.pdf",
      buildPdf([{ lines: ["Dredging memo", DREDGING, COST] }]),
    );
    const { documentId, client } = await checked(core, memo);

    expect((await shownChecks(core, client)).map((each) => each.shown)).toEqual([
      { state: "unsupported" },
      { state: "unsupported" },
    ]);
    expect((await core.listDocuments()).find((each) => each.id === documentId)?.notCited).toBe(
      false,
    );
    expect(await core.checkClaim({ claim: DREDGING })).toMatchObject({
      verdict: "supported",
      evidence: { documentId, documentName: "Dredging memo" },
    });
  });

  test("a claim the model fails on says “not checked”, and the others are checked", async () => {
    const plans: Record<string, Plan> = {
      ...PLANS,
      [UNSUPPORTED]: { reply: { error: { status: 500, message: "The model fell over." } } },
    };
    const { core, report } = await setUp(checkingModel(plans));
    const { result, client } = await checked(core, report);

    expect(result).toMatchObject({ claims: 3, checked: 2 });
    expect((await shownChecks(core, client)).map((each) => each.shown)).toEqual([
      { state: "supported" },
      { state: "contradicted" },
      { state: "not-checked", reason: "failed" },
    ]);
  });

  test("the monthly cap stops the run before anything is sent, and says so", async () => {
    const calls: ModelCall[] = [];
    const model = checkingModel(PLANS, calls);
    const core = startCore(await createTempDataFolder(), {
      createChatModel: () => model,
      now: manualClock("2026-10-13T09:00:00.000Z").now,
    });
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    await core.saveChatProvider({
      kind: "anthropic",
      modelId: "claude-haiku-5-5",
      apiKey: "sk-test",
    });
    const sources = await createTempDataFolder();
    await addAndProcess(core, [await writeSourceFile(sources, TIDES.name, TIDES.contents)]);
    await core.updateSettings({ user: { monthlyCap: { amount: 0, currency: "USD" } } });
    const { result, client } = await checked(
      core,
      await writeSourceFile(sources, "Harbour report.pdf", REPORT),
    );

    expect(result).toMatchObject({ kind: "failed", error: { kind: "cost-cap" } });
    expect(calls).toEqual([]);
    expect(await shownChecks(core, client)).toEqual([]);
  });

  // protects=results checked before an upgrade still stand after it: a line framed by no more than its headings keeps the fingerprint the app stored before a table's caption, a section's opening lines, a list's lead-in and a paragraph's earlier sentences were added to what a result stands on (#3455), and a result the last release stored, which keeps none, reads as checked; a result this build stores keeps the plain string the last release wrote, so going back to it loses none (#3986); fails_when=a change to what a result stands on, or to how it is hashed, puts results already checked behind Needs re-check after an upgrade, or a file's result is stored in a form the last release can't read
  test.each([
    [
      "a file with no headings",
      "Harbour notes.pdf",
      buildPdf([
        { lines: ["Harbour report", SUPPORTED, CONTRADICTED] },
        { lines: [UNSUPPORTED, THANKS] },
      ]),
      ["A4WLRMZcgeZZ5ctC7sjr3Q", "Z21rs9XTHLZvnjpnr0r17D", "wMXZ3tQ1WJaabIR0f3ZsQz"],
    ],
    [
      "a file whose lines only its headings frame",
      "Harbour notes.md",
      [
        "# Harbour report",
        "",
        "## Tides",
        "",
        SUPPORTED,
        "",
        CONTRADICTED,
        "",
        "## Wildlife",
        "",
        UNSUPPORTED,
        "",
        THANKS,
      ].join("\n"),
      ["lva-hHdoJJha0yELmwiuLl", "Rj4LL0TUEYi07whgCKkslT", "zWUAWW07-LT3VhtYrv2bFa"],
    ],
  ])(
    "results checked before an upgrade still stand after it: %s",
    async (_, name, file, stored) => {
      const { core, sources } = await setUp();
      const { client } = await checked(core, await writeSourceFile(sources, name, file));

      const checks = await shownChecks(core, client);
      expect(checks.map(({ check }) => check.judgedWith)).toEqual(stored.map((file) => ({ file })));
      expect(storedRecords(client)).toEqual(stored);
      const verdicts = [
        { state: "supported" },
        { state: "contradicted" },
        { state: "unsupported" },
      ];
      expect(await pageShows(core, client)).toEqual(verdicts);

      const versions = new Map(
        (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
      );
      expect(
        checks.map(({ sentence, check: { judgedWith: _, ...kept } }) =>
          claimCheckShown(kept, {
            footing: "not-yet-known",
            text: sentence,
            versions,
            folderId: null,
            scope: null,
            judgedWith: () => ({ file: "a fingerprint it never kept" }),
          }),
        ),
      ).toEqual(verdicts);
    },
  );

  test("empty states: no claims found, and nothing to check against", async () => {
    const { core, report } = await setUp(checkingModel({}));
    expect((await checked(core, report)).result).toEqual({ kind: "nothing" });

    const alone = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(checkingModel(PLANS)).createChatModel,
    });
    await alone.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    // The PDF is the only Document, and it is never its own evidence.
    expect((await checked(alone, report)).result).toEqual({
      kind: "no-documents",
      folderId: null,
    });
  });

  test("read from the PDF, a sentence runs on past a line that starts with a year, and a numbered heading stays a heading", async () => {
    const { core, sources } = await setUp();
    const progress = await writeSourceFile(
      sources,
      "Progress report.pdf",
      buildPdf([
        {
          lines: [
            "Riverside Library roof and insulation works: progress report 3",
            "1 Summary",
            "This report covers the roof and insulation package from 1 to 31 March 2027. Roof works were",
            "programmed to start on 4 January 2027. Under our contract, the package is due to be completed in April",
            "2027. Our contract for the roof and insulation package is valued at £1,240,000.",
            "2 Progress",
            "Forty-two operatives worked on site during March.",
          ],
        },
      ]),
    );
    const { client } = await checked(core, progress);

    const blocks: JSONContent[] = readMind(client).toJSON().content ?? [];
    expect(blocks.map((block) => [block.type, block.content?.[0]?.text])).toEqual([
      ["paragraph", "Riverside Library roof and insulation works: progress report 3"],
      ["heading", "1 Summary"],
      [
        "paragraph",
        "This report covers the roof and insulation package from 1 to 31 March 2027. Roof works were programmed to start on 4 January 2027. Under our contract, the package is due to be completed in April 2027. Our contract for the roof and insulation package is valued at £1,240,000.",
      ],
      ["heading", "2 Progress"],
      ["paragraph", "Forty-two operatives worked on site during March."],
    ]);
  });

  // protects=a checked PDF's tables keep their rows and columns, and each row is checked as one claim with its label and headings (#1368); fails_when=a table is flattened into a paragraph, a figure runs into the next label, or a row's claim reaches the model without its label and headings; no_claim=tables in scanned pages.
  test("a PDF's tables are tables in its check, and each row is a claim said with its columns' headings", async () => {
    const FIXED_ASSETS = "固定资产 — 期末余额: 9,470; 期初余额: 8,860";
    const NET_PROFIT = "净利润 — 本年金额: 1,620; 上年金额: 1,215";
    const LEDGER = "Fleet ledger.md";
    const fixedQuote = "固定资产期末余额 9,470 万元，期初余额 8,860 万元";
    const profitQuote = "净利润本年金额 1,580 万元，上年金额 1,215 万元";
    const calls: ModelCall[] = [];
    const { core, sources } = await setUp(
      checkingModel(
        {
          [FIXED_ASSETS]: { verdict: "supported", quote: fixedQuote },
          [NET_PROFIT]: { verdict: "contradicted", quote: profitQuote },
        },
        calls,
      ),
    );
    await addAndProcess(core, [
      await writeSourceFile(
        sources,
        LEDGER,
        `# 车队台账\n\n2025 年${fixedQuote}。${profitQuote}。\n`,
      ),
    ]);
    const statement = join(sources, "2025年度财务报表.pdf");
    await copyFile(join(__dirname, "../fixtures/organize/files/2025年度财务报表.pdf"), statement);
    const { result, client } = await checked(core, statement);

    const blocks: JSONContent[] = readMind(client).toJSON().content ?? [];
    expect(blocks.map((block) => block.type)).toEqual([
      "paragraph",
      "paragraph",
      "paragraph",
      "table",
      "paragraph",
      "table",
      "paragraph",
      "table",
      "heading",
      "paragraph",
    ]);
    // The unit line and the table's title under it are paragraphs of their own (#3288).
    expect(blocks.slice(1, 3).map((block) => block.content?.[0]?.text)).toEqual([
      "（未经审计） 单位：人民币万元",
      "一、资产负债表（2025 年 12 月 31 日）",
    ]);
    const cells = (table: JSONContent | undefined) =>
      (table?.content ?? []).map((row) =>
        (row.content ?? []).map((cell) => [cell.type, cell.content?.[0]?.content?.[0]?.text ?? ""]),
      );
    const balance = cells(blocks[3]);
    expect(balance[0]).toEqual([
      ["tableHeader", "项目"],
      ["tableHeader", "期末余额"],
      ["tableHeader", "期初余额"],
    ]);
    expect(balance[3]).toEqual([
      ["tableCell", "固定资产"],
      ["tableCell", "9,470"],
      ["tableCell", "8,860"],
    ]);
    expect(balance).toHaveLength(9);
    expect(blocks[4]?.content?.[0]?.text).toBe("二、利润表（2025 年度）");

    expect(result).toMatchObject({ kind: "checked", claims: 2 });
    expect(verificationOf(client.doc)?.claims?.map((claim) => claim.text)).toEqual([
      "固定资产",
      "净利润",
    ]);
    // Each row's page is the PDF's, so the PDF beside it turns there.
    const pages = verificationOf(client.doc)?.pages ?? {};
    for (const claim of verificationOf(client.doc)?.claims ?? []) {
      expect(pages[claim.blockId]).toBe(1);
    }
    const checks = await shownChecks(core, client);
    expect(checks.map((each) => [each.sentence, each.shown])).toEqual([
      ["固定资产", { state: "supported" }],
      ["净利润", { state: "contradicted" }],
    ]);
    const asked = calls.filter(isCheckRun).map(sentenceOf);
    expect(new Set(asked)).toEqual(new Set([FIXED_ASSETS, NET_PROFIT]));
  });

  // protects=a table that goes on over the page is one table with its headings, each row with its page, and a section's name and the caption are what a row's claim refers to (#1368); fails_when=the second page's rows lose their headings, carry the first page's, or a table is taken for a caption; no_claim=tables with a running head between them.
  test("a table that goes on over the page is one table, each row with its page; a row's claim refers to its section and caption", async () => {
    const CASH = "Cash — 2025: 3,820; 2024: 3,145";
    const FIXED = "Fixed assets — 2025: 9,470; 2024: 8,860";
    const calls: ModelCall[] = [];
    const { core, sources } = await setUp(
      checkingModel(
        { [CASH]: { verdict: "unsupported" }, [FIXED]: { verdict: "unsupported" } },
        calls,
      ),
    );
    const row = (y: number, cells: readonly string[]) =>
      cells.map((text, column) => ({ text, x: [72, 260, 340][column] ?? 72, y }));
    const balance = await writeSourceFile(
      sources,
      "Balance sheet.pdf",
      buildPdf([
        {
          lines: ["Balance sheet at 31 December (in thousands)"],
          placed: [
            ...row(720, ["Item", "2025", "2024"]),
            ...row(706, ["Current assets:"]),
            ...row(692, ["Cash", "3,820", "3,145"]),
            ...row(678, ["Receivables", "2,610", "2,290"]),
            ...row(664, ["Inventory", "1,100", "950"]),
          ],
        },
        {
          placed: [
            ...row(760, ["Fixed assets", "9,470", "8,860"]),
            ...row(746, ["Total assets", "17,350", "15,920"]),
            ...row(732, ["Loans", "1,500", "2,000"]),
          ],
        },
      ]),
    );
    const { result, client } = await checked(core, balance);

    const blocks: JSONContent[] = readMind(client).toJSON().content ?? [];
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "table"]);
    const rows = (blocks[1]?.content ?? []).map((each) =>
      (each.content ?? []).map((cell) => cell.content?.[0]?.content?.[0]?.text ?? ""),
    );
    expect(rows).toEqual([
      ["Item", "2025", "2024"],
      ["Current assets:", "", ""],
      ["Cash", "3,820", "3,145"],
      ["Receivables", "2,610", "2,290"],
      ["Inventory", "1,100", "950"],
      ["Fixed assets", "9,470", "8,860"],
      ["Total assets", "17,350", "15,920"],
      ["Loans", "1,500", "2,000"],
    ]);
    const pages = verificationOf(client.doc)?.pages ?? {};
    const pageOfRow = (index: number) =>
      pages[String(blocks[1]?.content?.[index]?.content?.[0]?.content?.[0]?.attrs?.id)];
    expect([pageOfRow(2), pageOfRow(5), pageOfRow(7)]).toEqual([1, 2, 2]);

    expect(result).toMatchObject({ kind: "checked", claims: 2 });
    expect(verificationOf(client.doc)?.claims?.map((claim) => claim.text)).toEqual([
      "Cash",
      "Fixed assets",
    ]);
    const promptOf = (claim: string) =>
      calls.find((call) => sentenceOf(call) === claim)?.prompt ?? "";
    expect(promptOf(CASH)).toContain("Current assets:");
    expect(promptOf(CASH)).toContain("Balance sheet at 31 December (in thousands)");
    expect(promptOf(FIXED)).toContain("Balance sheet at 31 December (in thousands)");
    expect(promptOf(FIXED)).not.toContain("\uFFFC");
  });

  test("a PDF with no text, or one that can't be read, makes no check and says why", async () => {
    const { core, sources } = await setUp();
    const [blank, broken] = await addAndProcess(core, [
      await writeSourceFile(sources, "Blank.pdf", buildPdf([{ lines: [] }])),
      await writeSourceFile(sources, "Broken.pdf", "This is no PDF."),
    ]);

    expect((await checkFile(core, blank?.id ?? "")).start).toEqual({
      kind: "refused",
      made: { ok: false, reason: "no-text" },
    });
    expect((await checkFile(core, broken?.id ?? "")).start).toEqual({
      kind: "refused",
      made: { ok: false, reason: "unreadable" },
    });
    expect(await core.readCheckDoc({ kind: "file", documentId: blank?.id ?? "" })).toBeNull();
    expect(await core.listMinds()).toEqual([]);
  });

  // protects=a Markdown file checked as it is keeps its shape, its heading a heading rather than "#" in a paragraph (#2771); fails_when=the heading's marks show as text; no_claim=other Markdown marks, which the Answers' own reader already draws.
  test("a Markdown file's heading is a heading, not a # in a paragraph", async () => {
    const { core, sources } = await setUp();
    const memo = await writeSourceFile(
      sources,
      "Estuary memo.md",
      ["# Estuary memo", "", "First sales in spring.", "", "- one", "- two"].join("\n"),
    );

    const { client } = await checked(core, memo);
    const blocks: JSONContent[] = readMind(client).toJSON().content ?? [];
    expect(blocks.map((block) => block.type)).toEqual(["heading", "paragraph", "bulletList"]);
    expect(blocks[0]?.attrs?.level).toBe(1);
    expect(blocks[0]?.content?.map((each) => each.text).join("")).toBe("Estuary memo");
    expect(blocks[1]?.content?.map((each) => each.text).join("")).toBe("First sales in spring.");
    const pages = verificationOf(client.doc)?.pages ?? {};
    expect(pages[String(blocks[0]?.attrs?.id)]).toBe(1);
  });

  test("one run at a time: another asked for while one runs says it is running, and Stop keeps what is done", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const model = scriptedModel(
      () => ({ text: "Verdict: unsupported", pause: { after: 0, until: held } }),
      {
        generate: (call) => ({
          text: sortReply(call.prompt, (_, { number }) => (number <= 3 ? "claim" : "no")),
        }),
      },
    );
    const { core, report } = await setUp(model);
    const [document] = await addAndProcess(core, [report]);
    const documentId = document?.id ?? "";
    const item = { kind: "file", documentId } as const;
    const running = core.checkItem({ item });
    let client: FileCheckClient | null = null;
    await vi.waitFor(async () => {
      client = await connectToFileCheck(core, documentId);
      expect(await shownChecks(core, client)).toHaveLength(3);
    });
    expect(await core.checkStates([item])).toMatchObject([{ kind: "checking" }]);

    const again = await core.checkItem({ item });
    expect(again).toMatchObject({ kind: "app", result: { kind: "busy" } });

    await core.stopItemCheck(item);
    release();
    expect(await running).toMatchObject({ kind: "app", result: { kind: "cancelled" } });
    const stopped = await connectToFileCheck(core, documentId);
    expect((await shownChecks(core, stopped)).map((each) => each.shown)).toEqual(
      [1, 2, 3].map(() => ({ state: "not-checked", reason: "stopped" })),
    );
  });
});
