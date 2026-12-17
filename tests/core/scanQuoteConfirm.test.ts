/**
 * "Matches the page" on a Check's quote that a scan was unsure of a word of (#4346): the verdict
 * the Check gave is kept on the Not checked mark, and shows once the User confirms the page.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { Document, OwnAiCheckEnd } from "../../src/core";
import type { ClaimCheckAttributes } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown, storedCheck } from "../../src/shared/claimChecks";
import { type MessageKey, translate } from "../../src/shared/i18n";
import { checkKeyOf } from "../../src/shared/markKeys";
import { withPageChecked } from "../../src/shared/scanConfirmed";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkGenerate, checkingModel, checkReply, sentenceOf } from "../helpers/checks";
import { shownPassages } from "../helpers/citations";
import { createTempDataFolder, NO_MODEL_FILES } from "../helpers/core";
import { recordRows } from "../helpers/csv";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import {
  acceptConsents,
  type DrawnTask,
  picture,
  type ReportOut,
  recognizerFor,
  scanHandles,
  scriptedRunner,
  structured,
} from "../helpers/scanChecks";

const FIXTURES: Record<
  Language,
  {
    pictureId: string;
    billName: string;
    unsureWord: string;
    unsureLine: string;
    cleanLine: string;
    figureLine: string;
    /** Cites the line without its figure and the unsure one. */
    noFigureClaim: string;
    /** Cites a found line that holds its figure and the unsure one. */
    figureClaim: string;
    /** Gives its figure without digits, citing the clean line and the unsure one. */
    wordsClaim: string;
    /** Gives the found line's figure without digits, citing it and the unsure one. */
    wordsBackedClaim: string;
    contradictedClaim: string;
    notFoundClaim: string;
    explanation: string;
  }
> = {
  en: {
    pictureId: "en-clean",
    billName: "Utility bill.pdf",
    unsureWord: "£2.4",
    unsureLine: "Water charges for Q3 totalled £2.4 million across all depots.",
    cleanLine: "The depot audit closed on 14 October.",
    figureLine: "The audited Q3 water total stands at £2.4 million.",
    noFigureClaim: "Water charges for Q3 totalled £2.4 million across all depots.",
    figureClaim: "Q3 water charges came to £2.4 million.",
    wordsClaim: "Water charges came to two point four million pounds.",
    wordsBackedClaim: "Water charges came to two million four hundred thousand pounds.",
    contradictedClaim: "Water charges for Q3 totalled £5.0 million across all depots.",
    notFoundClaim: "Sewerage rebates exceeded £9 million in December.",
    explanation: "The scanned utility bill states the water charges.",
  },
  "zh-CN": {
    pictureId: "zh-clean",
    billName: "水电账单.pdf",
    unsureWord: "61,200",
    unsureLine: "第三季度水费合计 61,200 元，覆盖全部库区。",
    cleanLine: "库区审计于十月十四日结束。",
    figureLine: "经审计的第三季度水费总额为 61,200 元。",
    noFigureClaim: "第三季度水费合计 61,200 元，覆盖全部库区。",
    figureClaim: "第三季度水费为 61,200 元。",
    wordsClaim: "水费合计六万一千二百元。",
    wordsBackedClaim: "经审计的水费为六万一千二百元。",
    contradictedClaim: "第三季度水费合计 95,000 元，覆盖全部库区。",
    notFoundClaim: "十二月污水处理退费超过九十万元。",
    explanation: "扫描水电账单记载了水费。",
  },
};

/** The Yjs text of the paragraph that reads `sentence`. */
function textOf(client: MindClient, sentence: string): Y.XmlText {
  for (const block of client.blocks.toArray()) {
    const text = block instanceof Y.XmlElement ? block.get(0) : null;
    if (!(text instanceof Y.XmlText)) continue;
    const words = text
      .toDelta()
      .map((run: { insert?: unknown }) => run.insert)
      .join("");
    if (words === sentence) return text;
  }
  throw new Error(`No sentence "${sentence}".`);
}

/** Writes `check` over its sentence, as the card's press does through the editor. */
function writeCheck(client: MindClient, check: ClaimCheckAttributes): void {
  textOf(client, check.text).format(0, check.text.length, {
    [checkKeyOf(check.id)]: storedCheck(check),
  });
}

/** The mark as the Note holds it, unread: what a build that doesn't know the verdict kept reads. */
function storedMark(client: MindClient, check: ClaimCheckAttributes): unknown {
  return textOf(client, check.text).toDelta()[0]?.attributes?.[checkKeyOf(check.id)];
}

type Core = Awaited<ReturnType<typeof startAgentsCore>>["core"];

/** The check record CSV's row for `text`: its result and the quote it shows. */
async function recordRow(core: Core, mindId: string, language: Language, text: string) {
  const outDir = await createTempDataFolder();
  await core.setOutputLocation(outDir);
  const saved = await core.saveCheckRecord(mindId);
  if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
  const csv = readFileSync(join(outDir, saved.file.name.replace(/\.(pdf|csv)$/, ".csv")), "utf8");
  const column = (key: MessageKey) => translate(language, key);
  const row = recordRows(csv).find((each) => each[column("checkRecord.column.sentence")] === text);
  return {
    result: row?.[column("checkRecord.column.result")],
    quote: row?.[column("checkRecord.column.quote")],
    says: row?.[column("checkRecord.column.says")],
  };
}

function markIn(client: MindClient, text: string): ClaimCheckAttributes {
  const check = claimSpans(readMind(client), null).find((each) => each.check.text === text)?.check;
  if (!check) throw new Error(`No mark on "${text}".`);
  return check;
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("Matches the page on a Check's unsure quote (#4346)", { timeout: 90_000 }, () => {
  // protects=a Check citing a found quote and one a scan was unsure of: the verdict stands only where the found quote holds the sentence's figure, in digits, words or Chinese numerals, otherwise Not checked naming the word with the verdict kept; Matches the page shows the kept verdict in every window, an older build still reads Not checked, and an edited sentence or a changed or deleted Document offers a new Check instead (#4346); fails_when=the unsure quote is dropped, the verdict shows before the page is confirmed, the confirm is lost between windows or the stored state stops being Not checked
  it.each(["en", "zh-CN"] as const)(
    "keeps the verdict until the page is confirmed (%s)",
    async (language) => {
      const fx = FIXTURES[language];
      let bill: Document | undefined;
      let mindId = "";
      const reports: ReportOut[] = [];
      const { adapter, errors } = scriptedRunner(async (agent) => {
        const given = structured<DrawnTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (given.sentences.length === 0) return { kind: "finished", reply: "" };
        if (!bill) throw new Error("Expected the scanned bill.");
        const [unsure, clean, figure] = await scanHandles(agent, bill.id);
        const cites: Record<string, [string, (string | undefined)[]]> = {
          [fx.noFigureClaim]: ["supported", [clean, unsure]],
          [fx.figureClaim]: ["supported", [figure, unsure]],
          [fx.wordsClaim]: ["supported", [clean, unsure]],
          [fx.wordsBackedClaim]: ["supported", [figure, unsure]],
          [fx.contradictedClaim]: ["contradicted", [unsure]],
          [fx.notFoundClaim]: ["not found", [unsure]],
        };
        let { task, sentences } = given;
        while (sentences.length > 0) {
          const reported = structured<
            ReportOut & { task?: string; sentences?: DrawnTask["sentences"] }
          >(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task,
                results: sentences.map(({ n, text }) => {
                  const [verdict, cited] = cites[text] ?? ["supported", [clean]];
                  return { n, verdict, cites: cited, explanation: fx.explanation };
                }),
              },
            }),
          );
          reports.push(reported);
          task = reported.task ?? "";
          sentences = reported.sentences ?? [];
        }
        return { kind: "finished", reply: "" };
      });

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: adapter,
          textRecognizer: recognizerFor({
            pages: {
              1: {
                lines: [
                  { text: fx.unsureLine, unsure: [fx.unsureWord] },
                  fx.cleanLine,
                  fx.figureLine,
                ],
              },
            },
          }),
          textRecognitionModelSource: NO_MODEL_FILES,
        },
        { modelSetUp: false },
      );
      await core.updateSettings({ user: { language } });
      acceptConsents(core);
      const folder = await core.createLibraryGroup({ name: "Bills", description: "" });
      const sources = await createSourceFolder();
      const [added] = await addAndProcess(core, [
        await writeSourceFile(sources, fx.billName, buildPdf([{ scan: picture(fx.pictureId) }])),
      ]);
      if (!added) throw new Error("The scanned bill wasn't added.");
      bill = added;
      await core.assignDocumentGroup(added.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      const mind = await core.createMind({ title: "Bill check", folderId: folder.id });
      mindId = mind.id;
      const window = await connectToMind(core, mind.id);
      const other = await connectToMind(core, mind.id);
      writeMind(window, [
        note(fx.noFigureClaim),
        note(fx.figureClaim),
        note(fx.wordsClaim),
        note(fx.wordsBackedClaim),
        note(fx.contradictedClaim),
        note(fx.notFoundClaim),
      ]);
      await window.settled();
      const ended = new Promise<OwnAiCheckEnd>((resolve) => {
        const stop = core.on("agents.ownCheck", (event) => {
          if (event.mindId !== mind.id) return;
          stop();
          resolve(event);
        });
      });
      expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
      await ended;
      await window.settled();
      expect(errors).toEqual([]);
      expect(reports.flatMap((report) => report.unconfirmed)).toEqual([]);

      const versions = new Map(
        (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
      );
      const shown = (
        check: ClaimCheckAttributes,
        now: { text?: string; versions?: ReadonlyMap<string, string> } = {},
      ) =>
        claimCheckShown(check, {
          footing: "not-yet-known",
          text: now.text ?? check.text,
          versions: now.versions ?? versions,
          folderId: folder.id,
          scope: null,
        });

      // A found quote that holds the sentence's figure backs it: the unsure one stays beside it.
      const backed = markIn(window, fx.figureClaim);
      expect(shown(backed)).toEqual({ state: "supported" });
      expect(backed.evidence?.quote).toBe(fx.figureLine);
      expect(backed.scanQuotes?.map((each) => each.quote)).toEqual([fx.unsureLine]);
      expect(backed.scanQuotes?.[0]?.unsure).toEqual([fx.unsureWord]);

      // A figure without digits is read: backed where the found quote holds it, else Not checked.
      expect(shown(markIn(window, fx.wordsBackedClaim))).toEqual({ state: "supported" });
      expect(shown(markIn(window, fx.wordsClaim))).toEqual({
        state: "not-checked",
        reason: "unsure-word",
      });

      // One without it doesn't: Not checked for the word, the verdict kept for the confirm.
      const held = markIn(window, fx.noFigureClaim);
      expect(shown(held)).toEqual({ state: "not-checked", reason: "unsure-word" });
      expect(held.detail).toBe(fx.unsureWord);
      expect(held.evidence).toMatchObject({ quote: fx.unsureLine, checkReason: "unsure-word" });
      expect(held.given?.verdict).toBe("supported");
      expect(held.given?.found.map((each) => each.quote)).toEqual([fx.cleanLine]);

      // The check record says what the card does: Not checked on the unsure quote, then the verdict.
      expect(await recordRow(core, mind.id, language, fx.noFigureClaim)).toMatchObject({
        result: translate(language, "aiStatement.sentences.notChecked"),
        quote: fx.unsureLine,
      });
      const unsureQuote = held.evidence;
      if (!unsureQuote) throw new Error("No unsure quote.");
      writeCheck(window, withPageChecked(held, unsureQuote));
      await window.settled();
      for (const client of [window, other]) {
        expect(shown(markIn(client, fx.noFigureClaim))).toEqual({ state: "supported" });
      }
      expect(await recordRow(core, mind.id, language, fx.noFigureClaim)).toMatchObject({
        result: translate(language, "aiStatement.sentences.supported"),
        quote: fx.unsureLine,
      });
      const confirmed = markIn(other, fx.noFigureClaim);
      // A build from before this reads what is stored: Not checked, for the word.
      expect(storedMark(other, held)).toMatchObject({
        state: "not-checked",
        reason: "unsure-word",
        evidence: { pageChecked: true },
      });
      expect(shown(confirmed, { text: `${fx.noFigureClaim} ` })).toMatchObject({
        state: "needs-recheck",
      });
      expect(
        shown(confirmed, { versions: new Map([...versions, [added.id, "another version"]]) }),
      ).toEqual({ state: "needs-recheck", why: "new-version" });
      expect(shown(confirmed, { versions: new Map() })).toEqual({
        state: "needs-recheck",
        why: "document-removed",
      });

      // Undo writes the mark back as it was.
      writeCheck(other, held);
      await other.settled();
      expect(shown(markIn(window, fx.noFigureClaim))).toEqual({
        state: "not-checked",
        reason: "unsure-word",
      });

      // A mark written before the verdict was kept has none to show: it stays Not checked.
      const { given: _given, ...older } = held;
      expect(shown(withPageChecked(older, unsureQuote))).toEqual({
        state: "not-checked",
        reason: "unsure-word",
      });

      const contradicted = markIn(window, fx.contradictedClaim);
      expect(shown(contradicted)).toEqual({ state: "not-checked", reason: "unsure-word" });
      const contradictedQuote = contradicted.evidence;
      if (!contradictedQuote) throw new Error("No unsure quote.");
      writeCheck(window, withPageChecked(contradicted, contradictedQuote));
      await window.settled();
      expect(shown(markIn(window, fx.contradictedClaim))).toEqual({ state: "contradicted" });
      expect(await recordRow(core, mind.id, language, fx.contradictedClaim)).toEqual({
        result: translate(language, "aiStatement.sentences.contradicted"),
        quote: fx.unsureLine,
        says: fx.explanation,
      });

      const notFound = markIn(window, fx.notFoundClaim);
      expect(notFound.state).toBe("unsupported");
      expect(notFound.unsupported?.word).toBe("not-found");
      expect(notFound.given).toBeUndefined();
    },
  );
});

describe("the built-in Check on a scan's unsure quote (#4346)", { timeout: 90_000 }, () => {
  // protects=the built-in Check gives the same reason and word as the User's own AI for a quote on a word its scan may have misread, keeps the verdict, and shows it once the page is confirmed (#4346); fails_when=the built-in Check says the quote isn't in the Document or drops the verdict it gave
  it.each(["en", "zh-CN"] as const)(
    "names the word and keeps the verdict (%s)",
    async (language) => {
      const fx = FIXTURES[language];
      const { core } = await startAgentsCore(
        checkingModel({
          [fx.noFigureClaim]: { verdict: "supported", quote: fx.unsureLine, says: fx.explanation },
        }),
        {
          textRecognizer: recognizerFor({
            pages: {
              1: { lines: [{ text: fx.unsureLine, unsure: [fx.unsureWord] }, fx.cleanLine] },
            },
          }),
          textRecognitionModelSource: NO_MODEL_FILES,
        },
      );
      await core.updateSettings({ user: { language } });
      const folder = await core.createLibraryGroup({ name: "Bills", description: "" });
      const sources = await createSourceFolder();
      const [added] = await addAndProcess(core, [
        await writeSourceFile(sources, fx.billName, buildPdf([{ scan: picture(fx.pictureId) }])),
      ]);
      if (!added) throw new Error("The scanned bill wasn't added.");
      await core.assignDocumentGroup(added.id, folder.id);
      const mind = await core.createMind({ title: "Bill check", folderId: folder.id });
      const window = await connectToMind(core, mind.id);
      writeMind(window, [note(fx.noFigureClaim)]);
      await window.settled();
      expect(
        await core.checkMind({ requestId: randomUUID(), mindId: mind.id, mode: "all" }),
      ).toMatchObject({ kind: "checked" });
      await window.settled();

      const versions = new Map(
        (await core.listDocuments()).map((each) => [each.id, each.contentHash]),
      );
      const now = { footing: "not-yet-known", versions, folderId: folder.id, scope: null } as const;
      const held = markIn(window, fx.noFigureClaim);
      expect(claimCheckShown(held, { ...now, text: held.text })).toEqual({
        state: "not-checked",
        reason: "unsure-word",
      });
      expect(held.detail).toBe(fx.unsureWord);
      expect(held.evidence).toMatchObject({ quote: fx.unsureLine, checkReason: "unsure-word" });
      expect(held.given?.verdict).toBe("supported");
      const quote = held.evidence;
      if (!quote) throw new Error("No unsure quote.");
      expect(claimCheckShown(withPageChecked(held, quote), { ...now, text: held.text })).toEqual({
        state: "supported",
      });
    },
  );

  // protects=the built-in Check says a quote's Document was deleted, or its page has no text, as the User's own AI does (#4346); fails_when=either shows as "the model's quote isn't in that Document"
  it("says a deleted Document and a page with no text", async () => {
    const removed = "The old invoice totalled 310 pounds.";
    const blank = "The harbour floor is mostly sand.";
    const plans = {
      [removed]: { verdict: "supported", quote: removed, says: "The invoice gives the total." },
    } as const;
    let deleting: Promise<void> | undefined;
    let deleteInvoice = async () => {};
    const model = scriptedModel(
      (call) => {
        if (sentenceOf(call) === blank) {
          const searched = call.results.find((result) => result.tool === "search_documents");
          const passage = shownPassages(searched?.text ?? "")[0];
          if (!passage) return checkReply(call, {});
          if (!call.results.some((result) => result.tool === "cite")) {
            const cite = { marker: 1, passage: passage.id, pageFrom: 2, pageTo: 2, quote: blank };
            return { calls: [{ tool: "cite", input: { citations: [cite] } }] };
          }
          return {
            text: "Verdict: supported\nExplanation: The survey says so. [^1]\nEvidence: [1]",
          };
        }
        const reply = checkReply(call, plans);
        if (sentenceOf(call) !== removed || !("calls" in reply)) return reply;
        if (!reply.calls?.some((each) => each.tool === "cite")) return reply;
        deleting ??= deleteInvoice();
        return { ...reply, pause: { after: 0, until: deleting } };
      },
      { generate: checkGenerate({ ...plans, [blank]: {} }) },
    );
    const { core } = await startAgentsCore(model, {
      textRecognizer: recognizerFor({ pages: {} }),
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const sources = await createSourceFolder();
    const [invoice, survey] = await addAndProcess(core, [
      await writeSourceFile(sources, "Old invoice.txt", `Old invoice\n\n${removed}\n`),
      await writeSourceFile(
        sources,
        "Survey.pdf",
        buildPdf([
          { lines: ["Survey of the harbour", blank] },
          { image: true },
          { lines: ["The survey ended in March.", "Divers mapped the old wreck."] },
        ]),
      ),
    ]);
    if (!invoice || !survey) throw new Error("The Documents weren't added.");
    await core.assignDocumentGroup(invoice.id, folder.id);
    await core.assignDocumentGroup(survey.id, folder.id);
    deleteInvoice = () => core.deleteDocument(invoice.id);
    const mind = await core.createMind({ title: "Harbour check", folderId: folder.id });
    const window = await connectToMind(core, mind.id);
    writeMind(window, [note(removed), note(blank)]);
    await window.settled();
    expect(
      await core.checkMind({ requestId: randomUUID(), mindId: mind.id, mode: "all" }),
    ).toMatchObject({ kind: "checked" });
    await window.settled();

    expect(markIn(window, removed)).toMatchObject({
      state: "not-checked",
      reason: "document-removed",
    });
    expect(markIn(window, blank)).toMatchObject({
      state: "not-checked",
      reason: "no-text",
      evidence: { documentId: survey.id, check: "cant-check", checkReason: "no-text" },
    });
  });
});
