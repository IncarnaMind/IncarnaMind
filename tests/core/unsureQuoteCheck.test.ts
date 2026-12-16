/**
 * Own-AI Check marks preserve lookup reasons (`unsure-word`, `no-text`, `document-removed`,
 * `outside-scope`, and `changed-cite` on both handle kinds) rather than flattening them into
 * `no-evidence` ("the model's quote isn't in that Document") (#4346).
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Core, Document, OwnAiCheckEnd, TextRecognizer } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { AgentLaunch, ConsentRequest, NoteTurnEvent } from "../../src/core/api";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import type { Language } from "../../src/core/language";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { reasonText } from "../../src/shared/claimReason";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { NO_MODEL_FILES } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";

const SCANS = join(import.meta.dirname, "../fixtures/scans");
const picture = (id: string) => readFileSync(join(SCANS, `${id}.jpg`));

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

interface DrawnTask {
  task: string;
  sentences: { n: number; text: string }[];
}

interface ReportOut {
  marked: number;
  unconfirmed: number[];
  unreported: number[];
  how?: string;
}

const handlesIn = (text: string): string[] =>
  [...text.matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)].map((m) => m[0]);

function recognizerFor(script: FakeScanScript): TextRecognizer {
  const fake = createFakeTextRecognizer({ script });
  return {
    load: (files) => fake.load(files),
    read: (img, page) => fake.read(img, page),
    readFile: (file, page) => fake.readFile(file, page),
    close: () => fake.close(),
  };
}

function scriptedRunner(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const runs: RunRequest[] = [];
  const errors: unknown[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      const agent = await connectLegacyAgent(request.server as AgentLaunch);
      try {
        return await act(agent, request);
      } catch (error) {
        errors.push(error);
        throw error;
      } finally {
        await agent.close();
      }
    },
  };
  return { adapter, runs, errors };
}

const FIXTURES: Record<
  Language,
  {
    pictureId: string;
    billName: string;
    unsureWord: string;
    unsureLine: string;
    cleanLine: string;
    supportedClaim: string;
    contradictedClaim: string;
    overstatedClaim: string;
    partlySupportedClaim: string;
    notFoundClaim: string;
    workingClaim: string;
    cleanClaim: string;
    explanation: string;
    expectedReason: string;
  }
> = {
  en: {
    pictureId: "en-clean",
    billName: "Utility bill.pdf",
    unsureWord: "£2.4",
    unsureLine: "Water charges for Q3 totalled £2.4 million across all depots.",
    cleanLine: "The depot audit closed on 14 October.",
    supportedClaim: "Water charges for Q3 totalled £2.4 million across all depots.",
    contradictedClaim: "Water charges for Q3 totalled £5.0 million across all depots.",
    overstatedClaim: "Water charges for Q3 totalled £2.4 million and doubled every depot budget.",
    partlySupportedClaim: "Water charges for Q3 totalled £2.4 million and were paid in cash.",
    notFoundClaim: "Sewerage rebates exceeded £9 million in December.",
    workingClaim: "Half of Q3 water charges was £1.2 million.",
    cleanClaim: "The depot audit closed on 14 October.",
    explanation: "The scanned utility bill states Q3 water charges.",
    expectedReason:
      "Can’t check this quote: the scan may have misread “£2.4”. Check it on the page.",
  },
  "zh-CN": {
    pictureId: "zh-clean",
    billName: "水电账单.pdf",
    unsureWord: "61,200",
    unsureLine: "第三季度水费合计 61,200 元，覆盖全部库区。",
    cleanLine: "库区审计于十月十四日结束。",
    supportedClaim: "第三季度水费合计 61,200 元，覆盖全部库区。",
    contradictedClaim: "第三季度水费合计 95,000 元，覆盖全部库区。",
    overstatedClaim: "第三季度水费合计 61,200 元，且翻了一倍。",
    partlySupportedClaim: "第三季度水费合计 61,200 元，且以现金结清。",
    notFoundClaim: "十二月污水处理退费超过九十万元。",
    workingClaim: "第三季度水费的一半是 30,600 元。",
    cleanClaim: "库区审计于十月十四日结束。",
    explanation: "扫描水电账单记载了第三季度水费。",
    expectedReason: "无法核对这段引文：扫描件中的“61,200”可能识别有误，请对照原页核对。",
  },
};

function acceptConsents(core: Core): ConsentRequest[] {
  const consents: ConsentRequest[] = [];
  core.on("consent.requested", (request) => {
    consents.push(request);
    void core.respondToConsent(request.requestId, true);
  });
  return consents;
}

async function readScanHandles(agent: Agent, documentId: string) {
  const read = structured<{ passages: { text: string }[] }>(
    await agent.callTool({
      name: "read_passages",
      arguments: { documentId, cited: true },
    }),
  );
  const fullText = read.passages.map((each) => each.text).join("\n");
  const handles = handlesIn(fullText);
  if (handles.length < 2) {
    throw new Error(`Expected at least two handles in scanned passage, got: ${fullText}`);
  }
  return { unsureHandle: handles[0] ?? "", cleanHandle: handles[1] ?? "" };
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("own-AI Check preserves lookup reasons on scanned and edge-case quotes (#4346)", {
  timeout: 90_000,
}, () => {
  // protects=on a Note's background own-AI Check in EN and ZH, quotes covering a scanned unsure word land as not-checked with reason "unsure-word", detail naming the unsure word, and located evidence (never supported, never no-evidence, never retried as unconfirmed), while not-found stays unsupported and clean lines on the same scan stay supported (#4346); fails_when=unsure-word collapses to no-evidence, leaks as supported, retries in unconfirmed, or turns not-found into not-checked
  it.each(["en", "zh-CN"] as const)(
    "preserves unsure-word on Note background Check (%s)",
    async (language) => {
      const fx = FIXTURES[language];
      let billDoc: Document | undefined;
      const reports: ReportOut[] = [];
      let targetMindId = "";
      const { adapter, errors } = scriptedRunner(async (agent) => {
        const mindId = targetMindId;
        const given = structured<DrawnTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (given.sentences.length === 0) return { kind: "finished", reply: "" };
        if (!billDoc) throw new Error("Expected scanned bill document.");
        const { unsureHandle, cleanHandle } = await readScanHandles(agent, billDoc.id);
        const resultFor = (sentence: { n: number; text: string }) => {
          if (sentence.text === fx.supportedClaim) {
            return {
              n: sentence.n,
              verdict: "supported",
              cites: [unsureHandle],
              explanation: fx.explanation,
            };
          }
          if (sentence.text === fx.contradictedClaim) {
            return {
              n: sentence.n,
              verdict: "contradicted",
              cites: [unsureHandle],
              explanation: fx.explanation,
            };
          }
          if (sentence.text === fx.overstatedClaim) {
            return {
              n: sentence.n,
              verdict: "overstated",
              cites: [unsureHandle],
              explanation: fx.explanation,
            };
          }
          if (sentence.text === fx.partlySupportedClaim) {
            return {
              n: sentence.n,
              verdict: "partly supported",
              cites: [unsureHandle],
              explanation: fx.explanation,
            };
          }
          if (sentence.text === fx.notFoundClaim) {
            return {
              n: sentence.n,
              verdict: "not found",
              cites: [unsureHandle],
              explanation: fx.explanation,
            };
          }
          if (sentence.text === fx.workingClaim) {
            return {
              n: sentence.n,
              verdict: "supported",
              working: {
                inputs: [
                  { name: "total", value: language === "en" ? 2.4 : 61_200, cite: unsureHandle },
                ],
                expression: "total / 2",
                figure: language === "en" ? "£1.2 million" : "30,600 元",
              },
              explanation: fx.explanation,
            };
          }
          return {
            n: sentence.n,
            verdict: "supported",
            cites: [cleanHandle],
            explanation: fx.explanation,
          };
        };
        let task = given.task;
        let sentences = given.sentences;
        while (sentences.length > 0) {
          const reported = structured<
            ReportOut & { task?: string; sentences?: DrawnTask["sentences"] }
          >(
            await agent.callTool({
              name: "report_check",
              arguments: { mindId, task, results: sentences.map(resultFor) },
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
            pages: { 1: { lines: [fx.unsureLine, fx.cleanLine], unsure: [fx.unsureWord] } },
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
      if (!added) throw new Error("Scanned bill wasn't added.");
      billDoc = added;
      await core.assignDocumentGroup(added.id, folder.id);

      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });

      const mind = await core.createMind({ title: "Bill check", folderId: folder.id });
      targetMindId = mind.id;
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        note(fx.supportedClaim),
        note(fx.contradictedClaim),
        note(fx.overstatedClaim),
        note(fx.partlySupportedClaim),
        note(fx.notFoundClaim),
        note(fx.workingClaim),
        note(fx.cleanClaim),
      ]);
      await client.settled();

      const ended = new Promise<OwnAiCheckEnd>((resolve) => {
        const stop = core.on("agents.ownCheck", (event) => {
          if (event.mindId === mind.id) {
            stop();
            resolve(event);
          }
        });
      });
      expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
      await ended;
      await client.settled();

      expect(errors).toEqual([]);
      expect(reports.length).toBeGreaterThanOrEqual(1);
      for (const report of reports) {
        expect(report.unconfirmed).toEqual([]);
        expect(report.unreported).toEqual([]);
      }

      const marks = claimSpans(readMind(client), null);
      const markOf = (text: string) => marks.find((each) => each.check.text === text)?.check;

      for (const claim of [
        fx.supportedClaim,
        fx.contradictedClaim,
        fx.overstatedClaim,
        fx.partlySupportedClaim,
        fx.workingClaim,
      ]) {
        const mark = markOf(claim);
        expect(mark?.state).toBe("not-checked");
        expect(mark?.reason).toBe("unsure-word");
        expect(mark?.detail).toBe(fx.unsureWord);
        expect(mark?.evidence).toMatchObject({
          documentId: added.id,
          pageFrom: 1,
          pageTo: 1,
          check: "cant-check",
          checkReason: "unsure-word",
          unsure: [fx.unsureWord],
        });
        expect(mark?.evidence?.quote).toContain(fx.unsureWord);
        expect(
          reasonText(
            (key, params) => translate(language, key, params),
            language,
            "unsure-word",
            mark?.detail ?? null,
          ),
        ).toBe(fx.expectedReason);
      }

      const notFound = markOf(fx.notFoundClaim);
      expect(notFound?.state).toBe("unsupported");
      expect(notFound?.unsupported?.word).toBe("not-found");
      expect(notFound?.evidence).toBeNull();
      expect(notFound?.unsupported?.quoted).toBeUndefined();

      const clean = markOf(fx.cleanClaim);
      expect(clean?.state).toBe("supported");
      expect(clean?.evidence?.quote).toBe(fx.cleanLine);
    },
  );

  // protects=on a Note's conversation own-AI Check in EN and ZH, unsure-word quotes land with reason "unsure-word" and located evidence, never retried in unconfirmed, while not-found stays unsupported (#4346, #4392); fails_when=conversation check drops unsure-word or retries it in unconfirmed
  it.each([
    ["en", false],
    ["en", true],
    ["zh-CN", false],
    ["zh-CN", true],
  ] as const)(
    "preserves unsure-word on Note conversation Check (%s, conversation files %s)",
    async (language, files) => {
      const fx = FIXTURES[language];
      let billDoc: Document | undefined;
      const reports: ReportOut[] = [];
      let targetMindId = "";
      const { adapter, errors } = scriptedRunner(async (agent, request) => {
        const mindId = targetMindId;
        const given = structured<DrawnTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (given.sentences.length === 0) return { kind: "finished", reply: "Checked." };
        if (!billDoc) throw new Error("Expected scanned bill document.");
        const folder = filesFolderOf(request);
        const unsureCite = folder
          ? await fileCitation(folder, fx.unsureLine)
          : (await readScanHandles(agent, billDoc.id)).unsureHandle;
        if (!unsureCite) throw new Error(`Missing unsure citation for ${fx.unsureLine}`);
        const by = (text: string) => given.sentences.find((each) => each.text === text)?.n ?? 0;
        const reported = structured<ReportOut>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: given.task,
              results: [
                {
                  n: by(fx.supportedClaim),
                  verdict: "supported",
                  cites: [unsureCite],
                  explanation: fx.explanation,
                },
                {
                  n: by(fx.overstatedClaim),
                  verdict: "overstated",
                  cites: [unsureCite],
                  explanation: fx.explanation,
                },
                {
                  n: by(fx.notFoundClaim),
                  verdict: "not found",
                  cites: [unsureCite],
                  explanation: fx.explanation,
                },
              ],
            },
          }),
        );
        reports.push(reported);
        return { kind: "finished", reply: "Checked." };
      });

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ...(await ownAiWithFiles(adapter, files)),
          textRecognizer: recognizerFor({
            pages: { 1: { lines: [fx.unsureLine, fx.cleanLine], unsure: [fx.unsureWord] } },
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
      if (!added) throw new Error("Scanned bill wasn't added.");
      billDoc = added;
      await core.assignDocumentGroup(added.id, folder.id);

      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });

      const mind = await core.createMind({ title: "Conversation bill check", folderId: folder.id });
      targetMindId = mind.id;
      const client = await connectToMind(core, mind.id);
      writeMind(client, [
        note(fx.supportedClaim),
        note(fx.overstatedClaim),
        note(fx.notFoundClaim),
      ]);
      await client.settled();

      const landed = new Promise<NoteTurnEvent>((resolve) => {
        const stop = core.on("agents.noteTurn", (event) => {
          if (event.mindId === mind.id && (event.state === "landed" || event.state === "failed")) {
            stop();
            resolve(event);
          }
        });
      });
      const started = await core.askInNote({ mindId: mind.id, words: "Check this Note." });
      expect(started.kind).toBe("started");
      expect((await landed).state).toBe("landed");
      await client.settled();

      expect(errors).toEqual([]);
      expect(reports).toHaveLength(1);
      expect(reports[0]?.unconfirmed).toEqual([]);

      const marks = claimSpans(readMind(client), null);
      const markOf = (text: string) => marks.find((each) => each.check.text === text)?.check;

      for (const claim of [fx.supportedClaim, fx.overstatedClaim]) {
        expect(markOf(claim)).toMatchObject({
          state: "not-checked",
          reason: "unsure-word",
          detail: fx.unsureWord,
          evidence: {
            documentId: added.id,
            pageFrom: 1,
            check: "cant-check",
            checkReason: "unsure-word",
            unsure: [fx.unsureWord],
          },
        });
      }
      expect(markOf(fx.notFoundClaim)).toMatchObject({
        state: "unsupported",
        evidence: null,
        unsupported: { word: "not-found" },
      });
    },
  );

  // protects=on a File Check (both background checkItem and conversation/askAgent path) in EN and ZH, unsure-word quotes from a scanned bill land as not-checked with reason "unsure-word" and located evidence, never supported or no-evidence (#4346); fails_when=file checks lose unsure-word or drop its evidence
  it.each(["en", "zh-CN"] as const)(
    "preserves unsure-word on a File Check on background and conversation paths (%s)",
    async (language) => {
      const fx = FIXTURES[language];
      let billDoc: Document | undefined;
      const bgReports: ReportOut[] = [];
      const { adapter, errors } = scriptedRunner(async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([^)\s,]+)/)?.[1] ?? "";
        const given = structured<DrawnTask>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        if (given.sentences.length === 0) return { kind: "finished", reply: "" };
        if (!billDoc) throw new Error("Expected scanned bill document.");
        const { unsureHandle } = await readScanHandles(agent, billDoc.id);
        const results = given.sentences.flatMap((sentence) => {
          if (sentence.text.includes(fx.supportedClaim)) {
            return [
              {
                n: sentence.n,
                verdict: "supported",
                cites: [unsureHandle],
                explanation: fx.explanation,
              },
            ];
          }
          if (sentence.text.includes(fx.notFoundClaim)) {
            return [
              {
                n: sentence.n,
                verdict: "not found",
                cites: [unsureHandle],
                explanation: fx.explanation,
              },
            ];
          }
          return [];
        });
        if (results.length > 0) {
          const reported = structured<ReportOut>(
            await agent.callTool({
              name: "report_check",
              arguments: { mindId, task: given.task, results },
            }),
          );
          bgReports.push(reported);
        }
        return { kind: "finished", reply: "" };
      });

      const { core } = await startAgentsCore(
        checkingModel({}, []),
        {
          ownAi: adapter,
          textRecognizer: recognizerFor({
            pages: { 1: { lines: [fx.unsureLine, fx.cleanLine], unsure: [fx.unsureWord] } },
          }),
          textRecognitionModelSource: NO_MODEL_FILES,
        },
        { modelSetUp: false },
      );
      await core.updateSettings({ user: { language } });
      acceptConsents(core);

      const folder = await core.createLibraryGroup({ name: "Bills", description: "" });
      const sources = await createSourceFolder();
      const [addedBill, draftFile] = await addAndProcess(core, [
        await writeSourceFile(sources, fx.billName, buildPdf([{ scan: picture(fx.pictureId) }])),
        await writeSourceFile(
          sources,
          language === "en" ? "Draft summary.md" : "账单摘要.md",
          `${fx.supportedClaim}\n\n${fx.contradictedClaim}\n\n${fx.notFoundClaim}\n`,
        ),
      ]);
      if (!addedBill || !draftFile) throw new Error("Expected scanned bill and draft file.");
      billDoc = addedBill;
      await core.assignDocumentGroup(addedBill.id, folder.id);
      await core.assignDocumentGroup(draftFile.id, folder.id);

      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });

      // 1. Background File Check via core.checkItem.
      const ended = new Promise<OwnAiCheckEnd>((resolve) => {
        const stop = core.on("agents.ownCheck", (event) => {
          stop();
          resolve(event);
        });
      });
      const start = await core.checkItem({
        item: { kind: "file", documentId: draftFile.id },
        pairingId: pairing.id,
      });
      expect(start).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
      await ended;

      const fileClient = await connectToFileCheck(core, draftFile.id);
      await fileClient.settled();
      expect(errors).toEqual([]);
      expect(bgReports).toHaveLength(1);
      expect(bgReports[0]?.unconfirmed).toEqual([]);

      const afterBg = claimSpans(readMind(fileClient), null);
      expect(
        afterBg.find((each) => each.check.text.includes(fx.supportedClaim))?.check,
      ).toMatchObject({
        state: "not-checked",
        reason: "unsure-word",
        detail: fx.unsureWord,
        evidence: {
          documentId: addedBill.id,
          pageFrom: 1,
          check: "cant-check",
          checkReason: "unsure-word",
          unsure: [fx.unsureWord],
        },
      });
      expect(
        afterBg.find((each) => each.check.text.includes(fx.notFoundClaim))?.check,
      ).toMatchObject({
        state: "unsupported",
        evidence: null,
        unsupported: { word: "not-found" },
      });

      // 2. Direct / conversation-style report on the remaining sentence of the File Check target.
      const agent = await connectLegacyAgent(launch);
      try {
        await core.askAgent({
          pairingId: pairing.id,
          mindId: fileClient.targetId,
          ask: { kind: "check" },
        });
        const task = structured<DrawnTask>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: fileClient.targetId },
          }),
        );
        const { unsureHandle } = await readScanHandles(agent, addedBill.id);
        const target = task.sentences.find((each) => each.text.includes(fx.contradictedClaim));
        expect(target).toBeDefined();
        const directReport = structured<ReportOut>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: fileClient.targetId,
              task: task.task,
              results: [
                {
                  n: target?.n ?? 0,
                  verdict: "contradicted",
                  cites: [unsureHandle],
                  explanation: fx.explanation,
                },
              ],
            },
          }),
        );
        expect(directReport.unconfirmed).toEqual([]);
        await fileClient.settled();
        const afterDirect = claimSpans(readMind(fileClient), null);
        expect(
          afterDirect.find((each) => each.check.text.includes(fx.contradictedClaim))?.check,
        ).toMatchObject({
          state: "not-checked",
          reason: "unsure-word",
          detail: fx.unsureWord,
          evidence: {
            documentId: addedBill.id,
            pageFrom: 1,
            check: "cant-check",
            checkReason: "unsure-word",
            unsure: [fx.unsureWord],
          },
        });
      } finally {
        await agent.close();
      }
    },
  );

  // protects=every changing row of the #4346 case table behaves as specified: Row 3a outside-scope (with detailDocumentId and no unconfirmed retry), Row 3b unshared Document stays undisclosed, Row 5a deleted Document gives document-removed for both handle kinds (no unconfirmed retry), Row 5b changed Document gives changed-cite for both handle kinds, Row 6 no-text gives no-text with located evidence for supported/contradicted/overstated/partly-supported while not-found stays unsupported, and Row 2a/2b keep no-quote and no-evidence in unconfirmed (#4346); fails_when=any row collapses to no-evidence, leaks an unshared Document name, or retries a settled reason in unconfirmed
  it("handles outside-scope, unshared, deleted, changed (both handle kinds), and no-text rows", async () => {
    const scanScript: FakeScanScript = {
      pages: {
        1: { lines: ["Scan summary page one holds archive totals."] },
        2: { lines: ["Second page confirms archive filing date."] },
      },
    };
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      {
        textRecognizer: recognizerFor(scanScript),
        textRecognitionModelSource: NO_MODEL_FILES,
      },
      { modelSetUp: false },
    );

    const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
    const inland = await core.createLibraryGroup({ name: "Inland", description: "" });
    const vault = await core.createLibraryGroup({ name: "Secret Vault", description: "" });
    const sources = await createSourceFolder();

    const anchorPath = await writeSourceFile(
      sources,
      "Harbour.md",
      "# Harbour\n\nNorth quay opens at six every morning.\n",
    );
    const inlandPath = await writeSourceFile(
      sources,
      "Inland ledger.md",
      "# Inland ledger\n\nInland freight reached 420 wagons in May.\n",
    );
    const movedOutPath = await writeSourceFile(
      sources,
      "Private memo.md",
      "# Private memo\n\nBoard reserve stands at 88 million.\n",
    );
    const deletedPath = await writeSourceFile(
      sources,
      "Old invoice.md",
      "# Old invoice\n\nOld invoice totalled 310 pounds.\n",
    );
    const changedPath = await writeSourceFile(
      sources,
      "Rates.md",
      "# Rates\n\nBerth rates were 19 pounds per night.\n",
    );
    const scanPath = await writeSourceFile(
      sources,
      "Archive scan.pdf",
      buildPdf([{ scan: picture("en-clean") }, { scan: picture("en-clean") }]),
    );
    const notCitedPath = await writeSourceFile(
      sources,
      "Scratchpad.md",
      "# Scratchpad\n\nScratch estimate is 77 crates.\n",
    );

    const docs = await addAndProcess(core, [
      anchorPath,
      inlandPath,
      movedOutPath,
      deletedPath,
      changedPath,
      scanPath,
      notCitedPath,
    ]);
    const byPath = (path: string) => {
      const found = docs.find((each) => each.path === path);
      if (!found) throw new Error(`Missing doc for ${path}`);
      return found;
    };
    const anchor = byPath(anchorPath);
    const inlandDoc = byPath(inlandPath);
    const movedOutDoc = byPath(movedOutPath);
    const deletedDoc = byPath(deletedPath);
    const changedDoc = byPath(changedPath);
    const scanDoc = byPath(scanPath);
    const notCitedDoc = byPath(notCitedPath);

    await core.assignDocumentGroup(anchor.id, coast.id);
    await core.assignDocumentGroup(inlandDoc.id, inland.id);
    await core.assignDocumentGroup(movedOutDoc.id, coast.id);
    await core.assignDocumentGroup(deletedDoc.id, coast.id);
    await core.assignDocumentGroup(changedDoc.id, coast.id);
    await core.assignDocumentGroup(scanDoc.id, coast.id);
    await core.assignDocumentGroup(notCitedDoc.id, coast.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [coast.id, inland.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const readHandleAndToken = async (documentId: string, quote: string) => {
        const read = structured<{ passages: { passageId: string; text: string }[] }>(
          await agent.callTool({ name: "read_passages", arguments: { documentId, cited: true } }),
        );
        const passage = read.passages[0];
        if (!passage) throw new Error(`No passage for ${documentId}`);
        const handle = handlesIn(passage.text)[0] ?? "";
        const minted = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: { citations: [{ passageId: passage.passageId, quote }] },
          }),
        );
        return { handle, token: minted.citations[0]?.cite ?? "" };
      };

      const inlandCite = await readHandleAndToken(
        inlandDoc.id,
        "Inland freight reached 420 wagons in May.",
      );
      const movedOutCite = await readHandleAndToken(
        movedOutDoc.id,
        "Board reserve stands at 88 million.",
      );
      const deletedCite = await readHandleAndToken(
        deletedDoc.id,
        "Old invoice totalled 310 pounds.",
      );
      const changedCite = await readHandleAndToken(
        changedDoc.id,
        "Berth rates were 19 pounds per night.",
      );
      const scanCite = await readHandleAndToken(
        scanDoc.id,
        "Scan summary page one holds archive totals.",
      );
      const notCitedCite = await readHandleAndToken(
        notCitedDoc.id,
        "Scratch estimate is 77 crates.",
      );

      // Mutate library state after cites were minted:
      // Row 3b: move Private memo into unshared Vault.
      await core.assignDocumentGroup(movedOutDoc.id, vault.id);
      // Row 5a: delete Old invoice.
      await core.deleteDocument(deletedDoc.id);
      // Row 5b: change Rates.md text.
      await writeFile(changedPath, "# Rates\n\nBerth rates rose to 29 pounds per night.\n", "utf8");
      // Row 6: re-scan Archive scan.pdf with no text on either page (status "no-text").
      scanScript.pages["1"] = { lines: [] };
      scanScript.pages["2"] = { lines: [] };
      await writeFile(
        scanPath,
        buildPdf([{ scan: picture("en-clean") }, { scan: picture("zh-clean") }]),
      );
      // Row 2b: mark Scratchpad as Not cited.
      await core.setNotCited(notCitedDoc.id, true);

      await core.reconcileDocuments();
      await waitForDocuments(core, (live) => {
        const ratesNow = live.find((each) => each.id === changedDoc.id);
        const scanNow = live.find((each) => each.id === scanDoc.id);
        expect(ratesNow?.status).toBe("ready");
        expect(ratesNow?.contentHash).not.toBe(changedDoc.contentHash);
        expect(scanNow?.status).toBe("no-text");
        expect(scanNow?.contentHash).not.toBe(scanDoc.contentHash);
      });

      const sentences = [
        "Inland freight reached 420 wagons in May.",
        "Private board reserve handle stays undisclosed.",
        "Private board reserve token stays undisclosed.",
        "Old invoice handle was 310 pounds.",
        "Old invoice token was 900 pounds.",
        "Berth rates handle was 19 pounds.",
        "Berth rates token was 25 pounds.",
        "Archive scan supported claim on blank page.",
        "Archive scan overstated claim on blank page.",
        "Archive scan not found claim on blank page.",
        "Supported verdict with no cite at all.",
        "Supported verdict citing a not-cited file.",
      ];
      const noteMade = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Case table matrix",
            folderId: coast.id,
            markdown: sentences.join("\n\n"),
          },
        }),
      );
      const task = structured<DrawnTask>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: noteMade.mindId },
        }),
      );
      expect(task.sentences).toHaveLength(sentences.length);

      const reported = structured<ReportOut>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: noteMade.mindId,
            task: task.task,
            results: [
              // 1. Row 3a: outside Note Search scope (inlandDoc is in pairing reach, outside Coast).
              { n: 1, verdict: "supported", cites: [inlandCite.handle] },
              // 2. Row 3b: unshared handle -> unknown-cite, never leaks name.
              { n: 2, verdict: "supported", cites: [movedOutCite.handle] },
              // 3. Row 3b: unshared token -> no-evidence, never leaks name.
              { n: 3, verdict: "supported", cites: [movedOutCite.token] },
              // 4. Row 5a: deleted Document via handle -> document-removed.
              { n: 4, verdict: "supported", cites: [deletedCite.handle] },
              // 5. Row 5a: deleted Document via token -> document-removed.
              { n: 5, verdict: "contradicted", cites: [deletedCite.token] },
              // 6. Row 5b: changed Document via handle -> changed-cite (unmarked).
              { n: 6, verdict: "supported", cites: [changedCite.handle] },
              // 7. Row 5b: changed Document via token -> changed-cite (unmarked).
              { n: 7, verdict: "contradicted", cites: [changedCite.token] },
              // 8. Row 6: no-text via supported -> not-checked (no-text) + located evidence.
              { n: 8, verdict: "supported", cites: [scanCite.token] },
              // 9. Row 6: no-text via overstated -> not-checked (no-text) + located evidence.
              { n: 9, verdict: "overstated", cites: [scanCite.token] },
              // 10. Row 6: no-text via not found -> stays unsupported (quote dropped).
              { n: 10, verdict: "not found", cites: [scanCite.token] },
              // 11. Row 2a: no-cite -> no-quote (unconfirmed).
              { n: 11, verdict: "supported", cites: [] },
              // 12. Row 2b: genuine not-found token -> no-evidence (unconfirmed).
              { n: 12, verdict: "supported", cites: [notCitedCite.token] },
            ],
          },
        }),
      );

      // None of outside-scope (1), document-removed (4, 5), or no-text (8, 9) is sent back as unconfirmed.
      expect(reported.unconfirmed).toEqual([3, 11, 12]);
      // Unshared handle (2) and both changed-cite kinds (6, 7) stay unmarked and unreported.
      expect(reported.unreported).toEqual([2, 6, 7]);
      expect(reported.how).toContain("Rates");
      expect(reported.how).not.toContain("Private memo");
      expect(reported.how).not.toContain("Secret Vault");

      const client = await connectToMind(core, noteMade.mindId);
      await client.settled();
      const marks = claimSpans(readMind(client), null);
      const markOf = (index: number) =>
        marks.find((each) => each.check.text === sentences[index])?.check;

      // Row 3a: outside-scope names the Document and carries detailDocumentId.
      expect(markOf(0)).toMatchObject({
        state: "not-checked",
        reason: "outside-scope",
        detail: inlandDoc.name,
        detailDocumentId: inlandDoc.id,
      });
      // Row 3b: unshared Document stays undisclosed.
      expect(markOf(1)).toBeUndefined();
      expect(markOf(2)).toMatchObject({
        state: "not-checked",
        reason: "no-evidence",
        detail: null,
      });
      // Row 5a: deleted Document gives document-removed for both handle and token.
      expect(markOf(3)).toMatchObject({
        state: "not-checked",
        reason: "document-removed",
        detail: null,
      });
      expect(markOf(4)).toMatchObject({
        state: "not-checked",
        reason: "document-removed",
        detail: null,
      });
      // Row 5b: changed Document stays unmarked for both handle and token.
      expect(markOf(5)).toBeUndefined();
      expect(markOf(6)).toBeUndefined();
      // Row 6: no-text keeps located evidence for supported and overstated, leaves not-found unsupported.
      expect(markOf(7)).toMatchObject({
        state: "not-checked",
        reason: "no-text",
        detail: null,
        evidence: {
          documentId: scanDoc.id,
          pageFrom: 1,
          pageTo: 1,
          check: "cant-check",
          checkReason: "no-text",
        },
      });
      expect(markOf(8)).toMatchObject({
        state: "not-checked",
        reason: "no-text",
        detail: null,
        evidence: {
          documentId: scanDoc.id,
          pageFrom: 1,
          pageTo: 1,
          check: "cant-check",
          checkReason: "no-text",
        },
      });
      expect(markOf(9)).toMatchObject({
        state: "unsupported",
        evidence: null,
        unsupported: { word: "not-found" },
      });
      // Row 2a & 2b regression guards.
      expect(markOf(10)).toMatchObject({ state: "not-checked", reason: "no-quote", detail: null });
      expect(markOf(11)).toMatchObject({
        state: "not-checked",
        reason: "no-evidence",
        detail: null,
      });
    } finally {
      await agent.close();
    }
  });

  // protects=when a scanned quote covering an unsure word sits deep inside a single Passage longer than PASSAGE_CHARS (e.g. Final-Account.pdf with "£2.4" unsure past byte 1200), both search and check_mind_yourself shift their excerpt window onto that quote instead of truncating at byte 0..1200, and report_check with its handle lands not-checked ("unsure-word") with unconfirmed: [] (#4346); fails_when=asResult/withPassages falls back to byte 0 and drops the unsure-word line from the excerpt, or report_check returns unconfirmed / no-evidence
  it("centers search and check_mind_yourself excerpts around a deep unsure-word quote past PASSAGE_CHARS and lands unsure-word on its handle", async () => {
    const targetLine = "The Berth 4 shore-power upgrade cost £2.4 million.";
    const secondUnsureLine = "Harbour dredging added 55 thousand tonnes of silt.";
    // Keep filler + target inside ONE Passage (> 1200 chars, < 1800 chars) with target past offset 1200.
    const filler = Array.from(
      { length: 12 },
      (_, i) =>
        `Clause ${i + 1}: routine contract administration schedule covering standard site inspection milestones and filing windows.`,
    );
    const bgPassages: string[] = [];
    const { adapter } = scriptedRunner(async (bgAgent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)\s,]+)/)?.[1] ?? "";
      const given = structured<DrawnTask & { passages?: { text: string }[] }>(
        await bgAgent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      for (const p of given.passages ?? []) bgPassages.push(p.text);
      return { kind: "finished", reply: "" };
    });
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      {
        ownAi: adapter,
        textRecognizer: recognizerFor({
          pages: {
            1: {
              lines: [...filler, targetLine, secondUnsureLine],
              unsure: ["£2.4", "55"],
            },
          },
        }),
        textRecognitionModelSource: NO_MODEL_FILES,
      },
      { modelSetUp: false },
    );
    acceptConsents(core);

    const folder = await core.createLibraryGroup({ name: "Accounts", description: "" });
    const sources = await createSourceFolder();
    const [account] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Final-Account.pdf",
        buildPdf([{ scan: picture("en-clean") }]),
      ),
    ]);
    if (!account) throw new Error("Final-Account.pdf wasn't added.");
    await core.assignDocumentGroup(account.id, folder.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      // Confirm the scanned page stayed a single Passage > 1200 chars with targetLine past byte 1200,
      // so a main-style start=0..1200 fallback would drop targetLine from the excerpt.
      const rawPassages = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: account.id, cited: true },
        }),
      ).passages;
      expect(rawPassages).toHaveLength(1);
      const fullText = rawPassages[0]?.text ?? "";
      expect(fullText.length).toBeGreaterThan(1200);
      expect(fullText.indexOf(targetLine)).toBeGreaterThan(1200);
      const secondUnsureHandle = fullText.match(
        /(\[:\d+\.\d+[a-z]{2}\])\s*Harbour dredging added 55 thousand tonnes of silt\./,
      )?.[1];
      expect(secondUnsureHandle).toBeTruthy();

      const found = structured<{ passages: { text: string; location: string | null }[] }>(
        await agent.callTool({
          name: "search",
          arguments: { query: "Berth 4 shore-power upgrade", cited: true },
        }),
      );
      const excerptText = found.passages[0]?.text ?? "";
      expect(excerptText.startsWith("…")).toBe(true);
      expect(excerptText).toContain(targetLine);
      const targetHandle = excerptText.match(
        /(\[:\d+\.\d+[a-z]{2}\])\s*The Berth 4 shore-power upgrade cost £2\.4 million\./,
      )?.[1];
      expect(targetHandle).toBeTruthy();

      // Pin the background Check (`withPassages`) window shift on its own as well.
      const bgMind = await core.createMind({ title: "Bg deep window", folderId: folder.id });
      const bgClient = await connectToMind(core, bgMind.id);
      writeMind(bgClient, [note(targetLine)]);
      await bgClient.settled();
      const bgEnded = new Promise<OwnAiCheckEnd>((resolve) => {
        const stop = core.on("agents.ownCheck", (ev) => {
          if (ev.mindId === bgMind.id) {
            stop();
            resolve(ev);
          }
        });
      });
      await core.checkWithOwnAi(bgMind.id);
      await bgEnded;
      expect(bgPassages.length).toBeGreaterThan(0);
      expect(bgPassages[0]?.startsWith("…")).toBe(true);
      expect(bgPassages[0]).toContain(targetLine);

      const noteMade = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Berth 4 account",
            folderId: folder.id,
            markdown: `${targetLine}\n\n${secondUnsureLine}`,
          },
        }),
      );
      const task = structured<DrawnTask>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: noteMade.mindId },
        }),
      );

      const reported = structured<ReportOut>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: noteMade.mindId,
            task: task.task,
            results: [
              {
                n: task.sentences[0]?.n ?? 1,
                verdict: "supported",
                cites: [targetHandle],
                explanation: "Final-Account.pdf states the shore-power upgrade cost.",
              },
              // Two quotes each covering a different unsure word ("£2.4" and "55"): detail names
              // only the kept evidence quote's unsure word so card detail and scan count agree (#4346).
              {
                n: task.sentences[1]?.n ?? 2,
                verdict: "supported",
                cites: [targetHandle, secondUnsureHandle],
                explanation: "Both lines come from Final-Account.pdf.",
              },
            ],
          },
        }),
      );
      expect(reported.unconfirmed).toEqual([]);
      expect(reported.unreported).toEqual([]);

      const client = await connectToMind(core, noteMade.mindId);
      await client.settled();
      const marks = claimSpans(readMind(client), null);
      const firstMark = marks.find((m) => m.check.text === targetLine)?.check;
      expect(firstMark).toMatchObject({
        state: "not-checked",
        reason: "unsure-word",
        detail: "£2.4",
        evidence: {
          documentId: account.id,
          pageFrom: 1,
          pageTo: 1,
          check: "cant-check",
          checkReason: "unsure-word",
          unsure: ["£2.4"],
        },
      });
      const twoQuoteMark = marks.find((m) => m.check.text === secondUnsureLine)?.check;
      expect(twoQuoteMark).toMatchObject({
        state: "not-checked",
        reason: "unsure-word",
        detail: "£2.4",
        evidence: {
          documentId: account.id,
          pageFrom: 1,
          pageTo: 1,
          check: "cant-check",
          checkReason: "unsure-word",
          unsure: ["£2.4"],
        },
      });
    } finally {
      await agent.close();
    }
  });

  // protects=reporting a [cite:...] token after its Document changed leaves the sentence unmarked/unreported with a how message naming the changed Document and telling the model to read it again (row 5b, #4346); fails_when=a changed-Document token falls back to no-evidence/unconfirmed or omits the changed Document name in how
  it("returns changed-cite how text naming the changed Document for a stale [cite:...] token", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    const folder = await core.createLibraryGroup({ name: "RatesFolder", description: "" });
    const sources = await createSourceFolder();
    const ratesPath = await writeSourceFile(
      sources,
      "Rates.md",
      "# Rates\n\nBerth rates were 25 pounds per night.\n",
    );
    const [ratesDoc] = await addAndProcess(core, [ratesPath]);
    if (!ratesDoc) throw new Error("Rates.md wasn't added.");
    await core.assignDocumentGroup(ratesDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const passages = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: ratesDoc.id, cited: true },
        }),
      ).passages;
      const passageId = passages[0]?.passageId ?? "";
      const minted = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: { citations: [{ passageId, quote: "Berth rates were 25 pounds per night." }] },
        }),
      );
      const token = minted.citations[0]?.cite ?? "";
      expect(token).toMatch(/^\[cite:/);

      await writeFile(ratesPath, "# Rates\n\nBerth rates rose to 31 pounds per night.\n", "utf8");
      await core.reconcileDocuments();
      await waitForDocuments(core, (live) => {
        const now = live.find((each) => each.id === ratesDoc.id);
        expect(now?.status).toBe("ready");
        expect(now?.contentHash).not.toBe(ratesDoc.contentHash);
      });

      const noteMade = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Stale token check",
            folderId: folder.id,
            markdown: "Berth rates were 25 pounds per night.",
          },
        }),
      );
      const task = structured<DrawnTask>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: noteMade.mindId },
        }),
      );
      const reported = structured<ReportOut>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: noteMade.mindId,
            task: task.task,
            results: [{ n: task.sentences[0]?.n ?? 1, verdict: "supported", cites: [token] }],
          },
        }),
      );
      expect(reported.marked).toBe(0);
      expect(reported.unconfirmed).toEqual([]);
      expect(reported.unreported).toEqual([1]);
      expect(reported.how).toContain(
        "Sentence 1 wasn’t marked because that passage in “Rates” changed since it was read. Read “Rates” again with cited: true, then report again.",
      );

      const client = await connectToMind(core, noteMade.mindId);
      await client.settled();
      expect(claimSpans(readMind(client), null)).toEqual([]);
    } finally {
      await agent.close();
    }
  });

  // protects=end-to-end scanned report_check merges adjacent unsure words into one stretch in Chinese and English and joins separate stretches per language via reasonText (#4346); fails_when=adjacent CJK characters or English words split by comma or separate stretches ignore the display language's list separator
  it("groups adjacent unsure words into one stretch and joins separate stretches per language end to end", async () => {
    const zhAdjacentLine = "本月门店总客流量环比增长百分之八点六。";
    const zhSeparateLine = "十二万三千人次中，线上复购率达百分之八点六。";
    const enAdjacentLine = "The Berth 4 shore-power upgrade cost £2.4 million in total.";
    const enSeparateLine = "Audit line 55 confirmed £2.4 in depot fees.";
    const recognizer = recognizerFor({
      pages: {
        "1": {
          lines: [
            { text: zhAdjacentLine, unsure: ["八点六"] },
            { text: zhSeparateLine, unsure: ["十二", "八点六"] },
            { text: enAdjacentLine, unsure: ["£2.4", "million"] },
            { text: enSeparateLine, unsure: ["55", "£2.4"] },
          ],
        },
      },
    });
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { textRecognizer: recognizer, textRecognitionModelSource: NO_MODEL_FILES },
      { modelSetUp: false },
    );
    const folder = await core.createLibraryGroup({ name: "StretchScans", description: "" });
    const sources = await createSourceFolder();
    const pdfPath = join(sources, "Combined-Scan.pdf");
    await writeFile(pdfPath, buildPdf([{ scan: picture("zh-noisy") }]));
    const [scanDoc] = await addAndProcess(core, [pdfPath]);
    if (!scanDoc) throw new Error("Combined-Scan.pdf wasn't added.");
    await core.assignDocumentGroup(scanDoc.id, folder.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const readOut = structured<{ passages: { text: string }[] }>(
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: scanDoc.id, cited: true },
        }),
      );
      const joined = readOut.passages.map((p) => p.text).join("\n");
      const handleFor = (line: string) => {
        const at = joined.indexOf(line);
        expect(at).toBeGreaterThanOrEqual(0);
        const found = handlesIn(joined.slice(0, at)).at(-1);
        if (!found) throw new Error(`Missing handle before ${line}`);
        return found;
      };
      const lines = [zhAdjacentLine, zhSeparateLine, enAdjacentLine, enSeparateLine];
      const noteMade = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: "Stretch check",
            folderId: folder.id,
            markdown: lines.join("\n\n"),
          },
        }),
      );
      const task = structured<DrawnTask>(
        await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: noteMade.mindId },
        }),
      );
      const reported = structured<ReportOut>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: noteMade.mindId,
            task: task.task,
            results: lines.map((line, i) => ({
              n: task.sentences[i]?.n ?? i + 1,
              verdict: "supported",
              cites: [handleFor(line)],
            })),
          },
        }),
      );
      expect(reported.unconfirmed).toEqual([]);
      expect(reported.unreported).toEqual([]);

      const client = await connectToMind(core, noteMade.mindId);
      await client.settled();
      const marks = claimSpans(readMind(client), null);
      const byText = (line: string) => marks.find((m) => m.check.text === line)?.check;
      const tZh = (
        key: Parameters<typeof translate>[1],
        params?: Parameters<typeof translate>[2],
      ) => translate("zh-CN", key, params);
      const tEn = (
        key: Parameters<typeof translate>[1],
        params?: Parameters<typeof translate>[2],
      ) => translate("en", key, params);

      const zhAdj = byText(zhAdjacentLine);
      expect(zhAdj?.detail).toBe("八点六");
      expect(reasonText(tZh, "zh-CN", "unsure-word", zhAdj?.detail ?? null)).toBe(
        "无法核对这段引文：扫描件中的\u201c八点六\u201d可能识别有误，请对照原页核对。",
      );

      const zhSep = byText(zhSeparateLine);
      expect(reasonText(tZh, "zh-CN", "unsure-word", zhSep?.detail ?? null)).toBe(
        "无法核对这段引文：扫描件中的\u201c十二、八点六\u201d可能识别有误，请对照原页核对。",
      );
      expect(reasonText(tEn, "en", "unsure-word", zhSep?.detail ?? null)).toBe(
        "Can’t check this quote: the scan may have misread “十二, 八点六”. Check it on the page.",
      );

      const enAdj = byText(enAdjacentLine);
      expect(enAdj?.detail).toBe("£2.4 million");
      expect(reasonText(tEn, "en", "unsure-word", enAdj?.detail ?? null)).toBe(
        "Can’t check this quote: the scan may have misread “£2.4 million”. Check it on the page.",
      );

      const enSep = byText(enSeparateLine);
      expect(reasonText(tEn, "en", "unsure-word", enSep?.detail ?? null)).toBe(
        "Can’t check this quote: the scan may have misread “55, £2.4”. Check it on the page.",
      );
      expect(reasonText(tZh, "zh-CN", "unsure-word", enSep?.detail ?? null)).toBe(
        "无法核对这段引文：扫描件中的\u201c55、£2.4\u201d可能识别有误，请对照原页核对。",
      );
    } finally {
      await agent.close();
    }
  });
});
