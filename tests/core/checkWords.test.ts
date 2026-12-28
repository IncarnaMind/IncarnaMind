import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { ClaimCheckAttributes } from "../../src/core";
import { forExternalReader } from "../../src/core/checkRecord/says";
import { exportLabels } from "../../src/core/exports/labels";
import { INCARNAMIND, isEarlierCheckComment } from "../../src/shared/checkComments";
import { saysNotFound } from "../../src/shared/claimChecks";
import { reasonText } from "../../src/shared/claimReason";
import { figureCountParts } from "../../src/shared/figureCountsText";
import { type MessageKey, translate } from "../../src/shared/i18n";
import { onlyOwnWorkings } from "../../src/shared/ownWorkings";
import { checkingModel, type Plan } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { parseCsv, recordRows } from "../helpers/csv";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

function wordComments(docxBytes: Uint8Array): string[] {
  const xml = unzip(docxBytes).get("word/comments.xml")?.toString("utf8") ?? "";
  return [...xml.matchAll(/<w:comment[^>]*>(.*?)<\/w:comment>/gs)].map((match) =>
    [...(match[1] ?? "").matchAll(/<w:t[^>]*>(.*?)<\/w:t>/gs)]
      .map((part) => part[1] ?? "")
      .join(""),
  );
}

describe("check wording and own-workings / needs-recheck record rules", () => {
  test.each(["en", "zh-CN"] as const)(
    "Partly supported, Overstated and Contradicted keep their verdict, reason and quote when search also touches a Not cited file (%s)",
    async (language) => {
      const isZh = language === "zh-CN";
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      const outDir = await createTempDataFolder();

      const mainFile = await writeSourceFile(
        sources,
        isZh ? "2025年报.txt" : "Annual_Report_2025.txt",
        isZh
          ? [
              "2025年总收入为 4.2 亿元人民币。",
              "2025年欧洲区毛利率为 18.4%，北美区数据尚未公布。",
              "产品在试点阶段表现良好。",
            ].join("\n")
          : [
              "Total revenue for 2025 was £420 million.",
              "Gross margin in Europe was 18.4% in 2025; North America was not yet disclosed.",
              "The product performed well during the pilot phase.",
            ].join("\n"),
      );
      // Shares search terms with the sentences below so search also retrieves and excludes it as own-workings.
      const workingFile = await writeSourceFile(
        sources,
        isZh ? "个人草稿.txt" : "Working_Notes.txt",
        isZh
          ? [
              "2025年总收入、欧洲区毛利率与试点产品随手记录。",
              "内部目标是在2026年将交付周期缩短一半。",
            ].join("\n")
          : [
              "Scratch notes on 2025 total revenue, Europe gross margin, and product pilot.",
              "Internal target is to cut delivery time in half in 2026.",
            ].join("\n"),
      );

      const s = isZh
        ? {
            contra: "2025年总收入为 4.8 亿元人民币。",
            over: "产品已在全部市场获得全面成功。",
            partly: "2025年欧洲区毛利率为 18.4%，北美区为 21.0%。",
            ownOnly: "内部目标是在2026年将交付周期缩短一半。",
          }
        : {
            contra: "Total revenue for 2025 was £480 million.",
            over: "The product achieved universal success across every market.",
            partly: "Gross margin in Europe was 18.4% and in North America was 21.0%.",
            ownOnly: "Internal target is to cut delivery time in half in 2026.",
          };

      const plans: Record<string, Plan> = {
        [s.contra]: {
          verdict: "contradicted",
          quote: isZh
            ? "2025年总收入为 4.2 亿元人民币。"
            : "Total revenue for 2025 was £420 million.",
          says: isZh
            ? "文档写的是 4.2 亿元，不是 4.8 亿元。"
            : "The Document states £420 million, not £480 million.",
        },
        [s.over]: {
          verdict: "overstated",
          quote: isZh
            ? "产品在试点阶段表现良好。"
            : "The product performed well during the pilot phase.",
          says: isZh
            ? "文档只说在试点阶段表现良好，未说全面成功。"
            : "The Document says only that it performed well in the pilot.",
        },
        [s.partly]: {
          verdict: "partly supported",
          quote: isZh
            ? "2025年欧洲区毛利率为 18.4%，北美区数据尚未公布。"
            : "Gross margin in Europe was 18.4% in 2025; North America was not yet disclosed.",
          says: isZh
            ? "文档支持欧洲区 18.4%，未给出北美区 21.0%。"
            : "The Document supports 18.4% in Europe, not 21.0% for North America.",
        },
        [s.ownOnly]: {
          verdict: "not found",
        },
      };

      const printed: string[] = [];
      const core = startCore(dataDir, {
        createChatModel: () => checkingModel(plans),
        printer: {
          print: async ({ body }) => {
            printed.push(body);
            return Buffer.from("%PDF-1.4\n");
          },
        },
      });
      try {
        await core.updateSettings({ user: { language } });
        await core.setOutputLocation(outDir);
        await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
        const [dMain, dOwn] = await addAndProcess(core, [mainFile, workingFile]);
        if (!dMain || !dOwn) throw new Error("Documents not added");
        await core.setNotCited(dOwn.id, true);

        const mind = await core.createMind({ title: isZh ? "核对测试" : "Check Audit" });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note(s.contra), note(s.over), note(s.partly), note(s.ownOnly)]);
        await client.settled();

        const run = await core.checkMind({ requestId: randomUUID(), mindId: mind.id, mode: "all" });
        expect(run.kind).toBe("checked");
        await client.settled();

        const saved = await core.saveCheckRecord(mind.id);
        if (saved.status !== "saved") throw new Error(`saveCheckRecord: ${saved.status}`);
        const csvPath = join(outDir, `${saved.file.name.replace(/\.(pdf|csv)$/u, "")}.csv`);
        const csvText = readFileSync(csvPath, "utf8");
        const rows = recordRows(csvText);
        const colDetails = translate(language, "checkRecord.column.says");
        const colSentence = translate(language, "checkRecord.column.sentence");
        const colResult = translate(language, "checkRecord.column.result");
        const colQuote = translate(language, "checkRecord.column.quote");

        const rowOf = (sentence: string) => rows.find((row) => row[colSentence] === sentence);

        // Partly supported, Overstated and Contradicted keep their own verdict, reason and quote.
        expect(rowOf(s.contra)?.[colResult]).toBe(
          translate(language, "aiStatement.sentences.contradicted"),
        );
        expect(rowOf(s.contra)?.[colDetails]).toBe(plans[s.contra]?.says);
        expect(rowOf(s.contra)?.[colQuote]).toBe(plans[s.contra]?.quote);

        expect(rowOf(s.over)?.[colResult]).toBe(translate(language, "claim.why.overstated"));
        expect(rowOf(s.over)?.[colDetails]).toBe(plans[s.over]?.says);
        expect(rowOf(s.over)?.[colQuote]).toBe(plans[s.over]?.quote);

        expect(rowOf(s.partly)?.[colResult]).toBe(
          translate(language, "claim.why.partly-supported"),
        );
        expect(rowOf(s.partly)?.[colDetails]).toBe(plans[s.partly]?.says);
        expect(rowOf(s.partly)?.[colQuote]).toBe(plans[s.partly]?.quote);

        // True working-file-only sentence explains why in Check record Details.
        expect(rowOf(s.ownOnly)?.[colResult]).toBe(
          translate(language, "aiStatement.sentences.unsupported"),
        );
        expect(rowOf(s.ownOnly)?.[colDetails]).toBe(translate(language, "checkRecord.ownWorkings"));

        // Word comments keep all three cited verdicts with their quotes and closing full stops,
        // and blame the working file ONLY on the own-workings-only sentence.
        const exported = await core.exportMind(mind.id, {
          format: "docx",
          commentFailedChecks: true,
        });
        const comments = wordComments(exported.data);
        expect(comments).toHaveLength(4);
        const ownComment = translate(language, "export.comment.sentence.ownWorkings");
        expect(comments.filter((c) => c === ownComment)).toHaveLength(1);
        const stripStop = (text: string) => text.replace(/[.。]$/u, "");
        expect(comments.find((c) => c.includes(stripStop(plans[s.partly]?.says ?? "")))).toMatch(
          /[.。]$/u,
        );
        expect(comments.find((c) => c.includes(stripStop(plans[s.over]?.says ?? "")))).toMatch(
          /[.。]$/u,
        );
        expect(comments.find((c) => c.includes(stripStop(plans[s.contra]?.says ?? "")))).toMatch(
          /[.。]$/u,
        );

        // Mark dMain Not cited -> sentences referencing dMain become Needs re-check.
        // Check record must show the re-check reason (never old says) and count Needs re-check separately.
        await core.setNotCited(dMain.id, true);
        const savedAfter = await core.saveCheckRecord(mind.id);
        if (savedAfter.status !== "saved") throw new Error(`saveCheckRecord: ${savedAfter.status}`);
        const csvAfter = readFileSync(
          join(outDir, `${savedAfter.file.name.replace(/\.(pdf|csv)$/u, "")}.csv`),
          "utf8",
        );
        const parsedAfter = parseCsv(csvAfter);
        const summaryLabel = translate(language, "checkRecord.summary.sentences");
        const summaryValue = parsedAfter.find((line) => line[0] === summaryLabel)?.[1] ?? "";
        const recheckLabel = translate(language, "aiStatement.sentences.recheck");
        const notCheckedLabel = translate(language, "aiStatement.sentences.notChecked");
        expect(summaryValue).toContain(`${recheckLabel} 3`);
        expect(summaryValue).not.toContain(notCheckedLabel);

        const rowsAfter = recordRows(csvAfter);
        const expectedRecheckReason = translate(language, "claim.recheck.document-not-cited");
        for (const sentence of [s.contra, s.over, s.partly]) {
          const row = rowsAfter.find((each) => each[colSentence] === sentence);
          expect(row?.[colResult]).toBe(recheckLabel);
          expect(row?.[colDetails]).toBe(expectedRecheckReason);
          expect(row?.[colDetails]).not.toContain(plans[sentence]?.says ?? "never");
        }
      } finally {
        await core.close();
      }
    },
    30_000,
  );

  test("onlyOwnWorkings keeps cited unsupported verdicts and flags working-file-only marks", () => {
    const base: ClaimCheckAttributes = {
      id: "c1",
      request: "req-1",
      action: "check-against-documents",
      text: "Gross margin in Europe was 18.4% and in North America was 21.0%.",
      state: "unsupported",
      scope: { folderId: null, widened: false },
      evidence: null,
      says: null,
      calculation: null,
      unsupported: {
        word: "partly-supported",
        reason: "The Document supports 18.4% in Europe, not 21.0% for North America.",
        covered: null,
        uncovered: null,
        found: true,
        quoted: {
          passageId: "p1",
          documentId: "d1",
          documentName: "Annual Report",
          contentHash: "h1",
          pageFrom: 1,
          pageTo: 1,
          location: null,
          quote: "Gross margin in Europe was 18.4%.",
          check: "found",
          checkReason: null,
        },
      },
      excluded: [{ documentId: "dOwn", documentName: "Working Notes", reason: "own-workings" }],
      citedCaseUnchecked: false,
      citedCaseFound: false,
      versions: [{ documentId: "d1", contentHash: "h1" }],
      checkedAt: "2026-10-01T00:00:00.000Z",
      providerId: "scripted",
      modelId: "scripted",
      reason: null,
      detail: null,
    };
    const shown = { state: "unsupported" as const };
    expect(onlyOwnWorkings(shown, base)).toBe(false);
    expect(saysNotFound(shown, base, 0)).toBe(false);

    // Pure own-workings sentence (no cited quote/found/word) still classifies as own-workings-only.
    const ownOnlyCheck: ClaimCheckAttributes = {
      ...base,
      unsupported: { word: "not-found", reason: null, covered: null, uncovered: null },
    };
    expect(onlyOwnWorkings(shown, ownOnlyCheck)).toBe(true);
    expect(saysNotFound(shown, ownOnlyCheck, 0)).toBe(false);
  });

  test.each(["en", "zh-CN"] as const)(
    "Check record keeps Supported on cited-case-unchecked, explains nearest-passage differs, and uses third-person reader voice (%s)",
    async (language) => {
      const dataDir = await createTempDataFolder();
      const sources = await createTempDataFolder();
      const outDir = await createTempDataFolder();
      const file = await writeSourceFile(
        sources,
        "Brief.txt",
        "The court set the fee cap at £500.",
      );
      const printed: string[] = [];
      const core = startCore(dataDir, {
        printer: {
          print: async ({ body }) => {
            printed.push(body);
            return Buffer.from("%PDF-1.4\n");
          },
        },
      });
      try {
        await core.updateSettings({ user: { language } });
        await core.setOutputLocation(outDir);
        const [doc] = await addAndProcess(core, [file]);
        if (!doc) throw new Error("Doc not added");
        const mind = await core.createMind({ title: "Reader voice" });
        const client = await connectToMind(core, mind.id);
        const cite = {
          passageId: "p1",
          documentId: doc.id,
          documentName: doc.name,
          contentHash: doc.contentHash,
          pageFrom: 1,
          pageTo: 1,
          location: null,
          quote: "The court set the fee cap at £500.",
          check: "found" as const,
          checkReason: null,
        };
        const baseMark = (
          text: string,
          overrides: Partial<
            Pick<
              ClaimCheckAttributes,
              "state" | "evidence" | "unsupported" | "citedCaseUnchecked" | "reason"
            >
          >,
        ): ClaimCheckAttributes => ({
          id: randomUUID(),
          request: randomUUID(),
          action: "check-against-documents",
          text,
          state: overrides.state ?? "supported",
          scope: { folderId: null, widened: false },
          evidence: overrides.evidence === undefined ? cite : overrides.evidence,
          says: null,
          calculation: null,
          unsupported: overrides.unsupported ?? null,
          excluded: [],
          citedCaseUnchecked: overrides.citedCaseUnchecked ?? false,
          citedCaseFound: false,
          versions: [{ documentId: doc.id, contentHash: doc.contentHash }],
          checkedAt: "2026-10-01T00:00:00.000Z",
          providerId: "ollama",
          modelId: "local-model",
          reason: overrides.reason ?? null,
          detail: null,
        });

        const sCase = "Smith v. Jones set the fee cap at £500.";
        const sDiffers = "The fee cap was £900.";
        const sCovers = "The fee cap was £500 and applies worldwide.";
        const sNoQuote = "The cap applies to appeals.";
        const sUnitsAndCase = "Brown v. Green set the fee cap at $500.";

        writeMind(client, [
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "text",
                text: sCase,
                marks: [
                  {
                    type: "claimCheck",
                    attrs: baseMark(sCase, { state: "supported", citedCaseUnchecked: true }),
                  },
                ],
              },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "text",
                text: sDiffers,
                marks: [
                  {
                    type: "claimCheck",
                    attrs: baseMark(sDiffers, {
                      state: "unsupported",
                      evidence: cite,
                      unsupported: null,
                    }),
                  },
                ],
              },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "text",
                text: sCovers,
                marks: [
                  {
                    type: "claimCheck",
                    attrs: baseMark(sCovers, {
                      state: "unsupported",
                      evidence: null,
                      unsupported: {
                        reason: null,
                        covered: "the £500 cap",
                        uncovered: "worldwide scope",
                      },
                    }),
                  },
                ],
              },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "text",
                text: sNoQuote,
                marks: [
                  {
                    type: "claimCheck",
                    attrs: baseMark(sNoQuote, {
                      state: "not-checked",
                      evidence: null,
                      reason: "no-quote",
                    }),
                  },
                ],
              },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [
              {
                type: "text",
                text: sUnitsAndCase,
                marks: [
                  {
                    type: "claimCheck",
                    attrs: baseMark(sUnitsAndCase, {
                      state: "unsupported",
                      evidence: cite,
                      citedCaseUnchecked: true,
                      unsupported: {
                        kind: "units",
                        units: "another",
                        reason: null,
                        covered: null,
                        uncovered: null,
                      },
                    }),
                  },
                ],
              },
            ],
          },
        ]);
        await client.settled();

        const saved = await core.saveCheckRecord(mind.id);
        if (saved.status !== "saved") throw new Error(`saveCheckRecord: ${saved.status}`);
        const csv = readFileSync(
          join(outDir, `${saved.file.name.replace(/\.(pdf|csv)$/u, "")}.csv`),
          "utf8",
        );
        const rows = recordRows(csv);
        const colDetails = translate(language, "checkRecord.column.says");
        const colSentence = translate(language, "checkRecord.column.sentence");
        const colResult = translate(language, "checkRecord.column.result");
        const rowOf = (sentence: string) => rows.find((each) => each[colSentence] === sentence);

        // Supported + citedCaseUnchecked keeps Supported and says the cited case wasn't checked.
        expect(rowOf(sCase)?.[colResult]).toBe(
          translate(language, "aiStatement.sentences.supported"),
        );
        expect(rowOf(sCase)?.[colDetails]).toBe(
          translate(language, "export.comment.sentence.citedCaseUnchecked"),
        );
        expect(printed.at(-1)).toContain(
          translate(language, "export.comment.sentence.citedCaseUnchecked"),
        );

        // Nearest-passage differs explains why.
        expect(rowOf(sDiffers)?.[colDetails]).toBe(
          translate(language, "checkRecord.unsupported.differs"),
        );

        // documentsCover and not-checked reasons use third-person reader wording (no "your AI" / "Your Documents").
        expect(rowOf(sCovers)?.[colDetails]).toBe(
          translate(language, "export.comment.sentence.documentsCover", {
            covered: "the £500 cap",
            uncovered: "worldwide scope",
          }),
        );
        expect(rowOf(sNoQuote)?.[colDetails]).toBe(
          translate(language, "checkRecord.reason.no-quote"),
        );
        // Unsupported with units-differ AND citedCaseUnchecked keeps both notes.
        expect(rowOf(sUnitsAndCase)?.[colDetails]).toContain(
          translate(language, "export.comment.sentence.citedCaseUnchecked"),
        );
        expect(rowOf(sUnitsAndCase)?.[colDetails]).toContain(
          translate(language, "claim.unsupported.unitsDiffer"),
        );

        expect(csv).not.toContain("Your Documents");
        expect(csv).not.toContain("你的文档");
        expect(csv).not.toContain("your AI");
        expect(csv).not.toContain("你的 AI");
      } finally {
        await core.close();
      }
    },
  );

  test("card vs reader wording, not-checked reasons, summary counts and export labels follow rows 5 to 9", () => {
    const tEn = (key: MessageKey, params?: Record<string, string | number>) =>
      translate("en", key, params);
    const tZh = (key: MessageKey, params?: Record<string, string | number>) =>
      translate("zh-CN", key, params);
    const rEn = forExternalReader(tEn);
    const rZh = forExternalReader(tZh);

    // Row 5: Couldn't confirm with your AI on card vs the AI for external readers.
    expect(tEn("claim.reason.no-quote")).toBe("Couldn’t confirm: your AI gave no quote.");
    expect(rEn("claim.reason.no-quote")).toBe("Couldn’t confirm: the AI gave no quote.");
    expect(tZh("claim.reason.no-quote")).toBe("未能确认：你的 AI 没有给出引文。");
    expect(rZh("claim.reason.no-quote")).toBe("未能确认：AI 没有给出引文。");
    expect(tEn("claim.reason.rows-unavailable", { detail: "Budget.xlsx" })).toBe(
      "The calculation on “Budget.xlsx” couldn’t run on this computer.",
    );
    expect(tZh("claim.reason.rows-unavailable", { detail: "Budget.xlsx" })).not.toContain("Python");
    expect(tZh("claim.reason.rows-unavailable", { detail: "Budget.xlsx" })).not.toContain(
      "数据分析",
    );
    expect(tEn("claim.reason.working-not-sent")).toBe(
      "Press Check to check how this figure was worked out.",
    );

    // Row 6: no repeated Not checked prefix.
    for (const reason of [
      "cost-cap",
      "local-mode",
      "consent-revoked",
      "rows-cut",
      "rows-run-failed",
      "rows-run-timed-out",
      "rows-unavailable",
      "pages-reading",
      "pages-reading-many",
      "too-many",
    ] as const) {
      expect(reasonText(tEn, "en", reason, "Sheet.xlsx", { cap: 12 })).not.toMatch(/^Not checked/u);
      expect(reasonText(tZh, "zh-CN", reason, "Sheet.xlsx", { cap: 12 })).not.toMatch(
        /^(未核对|尚未核对)/u,
      );
    }

    // Row 9: summary counts, figure counts, footnote comment, corrections replace.
    expect(tZh("health.state.look", { count: 2 })).toBe("2 处需要留意");
    expect(tZh("checks.row.outdated", { count: 2 })).toBe("2 句需重新核对");
    expect(tEn("checks.row.ownViews", { count: 2 })).toBe("2 of the writer’s own views");
    expect(tEn("checks.row.ownViews.one")).toBe("1 of the writer’s own views");
    expect(
      figureCountParts(
        {
          total: 3,
          supported: 0,
          needsLook: 0,
          notChecked: 0,
          checking: 0,
          kept: 0,
          ownViews: 2,
          worksOut: 1,
        },
        tEn,
        true,
      ),
    ).toContain("2 of the writer’s own views");
    expect(
      figureCountParts(
        {
          total: 3,
          supported: 0,
          needsLook: 0,
          notChecked: 0,
          checking: 0,
          kept: 0,
          ownViews: 1,
          worksOut: 1,
        },
        tEn,
        true,
      ),
    ).toContain("1 adds up");
    expect(tZh("export.comment.sentence.inNote", { sentence: "附注。" })).toBe(
      "本条脚注：“附注。”",
    );
    expect(tZh("corrections.replace", { old: "4.8", new: "4.2" })).toBe("将“4.8”改为“4.2”");
    expect(
      exportLabels("en").failedSentence({
        id: "1",
        check: "contradicted",
        says: "The Document states £420m.",
        worked: null,
        quoted: { quote: "Revenue was £420m.", source: "Report, p. 2" },
      }),
    ).toBe("Contradicted: The Document states £420m (“Revenue was £420m.”, Report, p. 2).");

    // Earlier check comments exported before this change are still recognized on re-import.
    for (const text of [
      "Needs re-check: what stands above it has changed since it was checked.",
      "Needs re-check: it rests on a Document outside the Folders the agent reads.",
      "需重新核对：核对之后，它上方的内容改过了。",
      "需重新核对：它依据的文档不在智能体能读取的文件夹里。",
      "本条注释：“附注。”\n未在核对的文档中找到。",
    ]) {
      expect(
        isEarlierCheckComment({
          id: "c",
          author: INCARNAMIND,
          text,
          createdAt: "2026-10-01T00:00:00.000Z",
          resolvedAt: null,
          replies: [],
          word: { id: 1, paraId: null },
        }),
      ).toBe(true);
    }
  });
});
