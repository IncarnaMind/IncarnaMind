/**
 * "Matches the page" on a file's check (#5038), as on a Note's mark (#4346): the verdict the check
 * was given shows on the User's word, with no new request, until the source or the file changes.
 */
import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, test, vi } from "vitest";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => undefined, annotationCounts: async () => ({}) },
  files: {},
}));

import { markedSentences } from "../../src/core/answers/checks/sentences";
import type { CitationAttributes } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { evaluateFileCheck } from "../../src/renderer/src/fileCheck";
import { unsureQuotesOf } from "../../src/shared/scanConfirmed";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { NO_MODEL_FILES } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { buildPdf } from "../helpers/pdf";
import { picture, recognizerFor } from "../helpers/scanChecks";

const WORDS = {
  en: {
    scan: "en-clean",
    bill: "Utility bill.pdf",
    report: "Report.md",
    unsure: "£2.4",
    line: "Water charges for Q3 totalled £2.4 million across all depots.",
    claim: "Water charges for Q3 came to £2.4 million.",
    clean: "The depot audit closed on 14 October.",
    added: "The depots reopen in May.",
    says: "The scanned bill states the water charges.",
  },
  "zh-CN": {
    scan: "zh-clean",
    bill: "水电账单.pdf",
    report: "报告.md",
    unsure: "61,200",
    line: "第三季度水费合计 61,200 元，覆盖全部库区。",
    claim: "第三季度水费为 61,200 元。",
    clean: "库区审计于十月十四日结束。",
    added: "库区五月重新开放。",
    says: "扫描水电账单记载了水费。",
  },
} as const;

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

async function checkedReport(language: Language) {
  const words = WORDS[language];
  const { core } = await startAgentsCore(
    checkingModel({
      [words.claim]: { verdict: "supported", quote: words.line, says: words.says },
      [words.clean]: { verdict: "supported", quote: words.clean, says: words.says },
    }),
    {
      textRecognizer: recognizerFor({
        pages: { 1: { lines: [{ text: words.line, unsure: [words.unsure] }, words.clean] } },
      }),
      textRecognitionModelSource: NO_MODEL_FILES,
    },
  );
  await core.updateSettings({ user: { language } });
  const folder = await core.createLibraryGroup({ name: "Bills", description: "" });
  const files = await createSourceFolder();
  const [bill] = await addAndProcess(core, [
    await writeSourceFile(files, words.bill, buildPdf([{ scan: picture(words.scan) }])),
  ]);
  const path = await writeSourceFile(files, words.report, `${words.claim}\n\n${words.clean}\n`);
  const [report] = await addAndProcess(core, [path]);
  if (!bill || !report) throw new Error("not added");
  for (const { id } of [bill, report]) await core.assignDocumentGroup(id, folder.id);
  const item = { kind: "file", documentId: report.id } as const;
  await core.checkItem({ item });
  const shown = async (changed?: string) => {
    const checkDoc = await core.readCheckDoc(item);
    if (!checkDoc) throw new Error("No check.");
    const documents = (await core.listDocuments()).map((each) =>
      each.id === changed ? { ...each, contentHash: "another version" } : each,
    );
    const { evaluation } = evaluateFileCheck(checkDoc, {
      documents,
      keptCitationTexts: [],
      folderId: folder.id,
    });
    const claim = evaluation.claims.find((each) => each.sentence.text.includes(words.claim));
    return { targetId: checkDoc.targetId, claim };
  };
  const results = async () => {
    const { blocks } = await connectToFileCheck(core, report.id);
    return markedSentences(blocks).map(({ check }) => `${check.text}: ${check.state}`);
  };
  return { core, words, bill, report, path, shown, results };
}

describe("Matches the page on a file's check (#5038)", { timeout: 60_000 }, () => {
  // protects=a file's result held back for a scan's unsure word shows its verdict once the User says the quote matches the page, in EN and ZH, and is held back again when that is taken back or the source changes (#5038); fails_when=the press writes nothing, writes a result that stands with no User's word, or outlives the source it was read from; no_claim=the card.
  test.each(["en", "zh-CN"] as const)("shows the verdict the check gave (%s)", async (language) => {
    const { core, bill, shown } = await checkedReport(language);
    const held = await shown();
    expect(held.claim?.shown).toEqual({ state: "not-checked", reason: "unsure-word" });
    const check = held.claim?.check;
    const quote = check && unsureQuotesOf(check)[0];
    if (!check || !quote) throw new Error("No unsure quote.");
    const press = (matches: boolean, given: CitationAttributes = quote) =>
      core.confirmCheckQuote({ targetId: held.targetId, checkId: check.id, quote: given, matches });

    expect(await press(true, { ...quote, quote: "Another line." })).toBe(false);
    expect((await shown()).claim?.shown.state).toBe("not-checked");

    expect(await press(true)).toBe(true);
    const confirmed = await shown();
    expect(confirmed.claim?.shown).toEqual({ state: "supported" });
    expect(confirmed.claim?.check).toMatchObject({ state: "not-checked", reason: "unsure-word" });
    expect((await shown(bill.id)).claim?.shown).toMatchObject({ state: "needs-recheck" });

    expect(await press(false)).toBe(true);
    expect((await shown()).claim?.check).toEqual(check);
  });

  // protects=the User's word is of one version of the file (#5038); fails_when=a new version shows a verdict nobody confirmed on it; no_claim=results a check landed itself, which are kept.
  test("isn't kept with the file's next version", async () => {
    const { core, words, report, path, shown, results } = await checkedReport("en");
    const { targetId, claim } = await shown();
    const quote = claim && unsureQuotesOf(claim.check)[0];
    if (!claim || !quote) throw new Error("No unsure quote.");
    await core.confirmCheckQuote({ targetId, checkId: claim.check.id, quote, matches: true });
    await writeFile(path, `${words.claim}\n\n${words.clean}\n\n${words.added}\n`);
    await core.reconcileDocuments();
    await waitForProcessing(core, [report.id]);
    await core.readCheckDoc({ kind: "file", documentId: report.id });
    await expect.poll(results).toEqual([`${words.clean}: supported`]);
  });

  // protects=only a file's check is written this way (#5038); fails_when=a Note's marks change behind its editor; no_claim=its own button.
  test("is refused for a Note", async () => {
    const { core, shown } = await checkedReport("en");
    const { claim } = await shown();
    const quote = claim?.check.evidence;
    if (!claim || !quote) throw new Error("No quote.");
    const { id } = await core.createMind({ title: "Bill check" });
    await expect(
      core.confirmCheckQuote({ targetId: id, checkId: claim.check.id, quote, matches: true }),
    ).rejects.toThrow();
  });
});
