/**
 * Regression and correctness tests for #4392 quote parts, worked inputs across Passages,
 * and Document-identity/version pinning for mirrored file quotes:
 * 1. Cross-Passage / cross-Page file quotes (2 parts, 3 parts across 1 or 3 Passages,
 *    break inside a word, break inside a number, Chinese without spaces, ellipsis across pages):
 *    every part is confirmed or the whole quote is refused — never "found" on part of a quote.
 * 2. Worked input whose cite is a cross-Passage file quote keeps every confirmed part so a number
 *    in the second (or third) half is accepted and all parts are stored as evidence.
 * 3. A same-name Document added to a Folder never takes an earlier Document's path; quotes carry
 *    Document identity & content version and refuse plainly when the quoted Document is gone or
 *    changed rather than silently resolving to another Document.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { createConversationFilesSync } from "../../src/core/agents/conversationFilesSync";
import { reportCheckInputSchemaWithFiles } from "../../src/core/agents/reportCheckInputs";
import { resolveReportFileQuote } from "../../src/core/agents/reportFileQuote";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { agentsAdapter, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  listTools(): Promise<{ tools: { name: string; description?: string; inputSchema?: unknown }[] }>;
  close?(): Promise<void>;
}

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

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error(`Expected started/sent, got ${start.kind}`);
  }
  const { turnId } = start;
  const existing = events.find(
    (each) =>
      each.turnId === turnId &&
      (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
  );
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Turn ${turnId} did not end in time`));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (
        event.turnId === turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped")
      ) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

async function addDocToFolder(core: Core, filePath: string, folderId: string) {
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error(`Failed to process ${filePath}`);
  await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}

async function setupEnv(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  options: {
    client?: OwnAiClient;
    dataDir?: string;
    conversationsDir?: string;
    stateFile?: string;
    connectAgent?: boolean;
  } = {},
) {
  const conversationsDir = options.conversationsDir ?? (await createTempDataFolder());
  const stateFile =
    options.stateFile ?? join(await createTempDataFolder(), "conversation-files-dirs.json");
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        const dir = request.conversation
          ? await folderFor(request.conversation.key)
          : conversationsDir;
        return await act(agent, request, dir);
      } finally {
        await agent.close?.().catch(() => undefined);
      }
    },
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
    stateFile,
  });
  const started = options.dataDir
    ? {
        core: startCore(options.dataDir, {
          createChatModel: scriptedModels(checkingModel({})).createChatModel,
          agents: await agentsAdapter(options.dataDir),
          ownAi: adapter,
          conversationFiles: true,
          conversationFilesStore: store,
        }),
        dataDir: options.dataDir,
      }
    : await startAgentsCore(
        checkingModel({}),
        {
          ownAi: adapter,
          conversationFiles: true,
          conversationFilesStore: store,
        },
        { modelSetUp: false },
      );
  const { core, dataDir } = started;
  core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
  await core.setAgentsEnabled(true);
  const pairing =
    options.connectAgent === false
      ? undefined
      : (
          await core.connectAgent({
            name: "QuoteParts Agent",
            client: options.client ?? "claude-code",
            folderIds: [ALL_SHARED_ID],
            propose: true,
          })
        ).pairing;
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (e) => events.push(e));
  return { core, dataDir, pairing, events, conversationsDir, stateFile };
}

function setPagesAndPassages(
  dataDir: string,
  doc: { id: string; contentHash: string },
  pages: readonly string[],
  passageRanges: readonly [number, number][],
  pageLabels?: readonly (Record<string, unknown> | null)[],
) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const nowIso = new Date().toISOString();
    db.transaction(() => {
      db.run("DELETE FROM document_pages WHERE document_id = ?", [doc.id]);
      pages.forEach((text, idx) => {
        const label = pageLabels?.[idx] ? JSON.stringify(pageLabels[idx]) : null;
        db.run(
          `INSERT INTO document_pages (id, document_id, content_hash, page, kind, label, anchors, scale_marker, text, created_at, updated_at, version_at)
           VALUES (?, ?, ?, ?, 'page', ?, NULL, '', ?, ?, ?, ?)`,
          [randomUUID(), doc.id, doc.contentHash, idx + 1, label, text, nowIso, nowIso, nowIso],
        );
      });
      db.run("DELETE FROM passages WHERE document_id = ?", [doc.id]);
      passageRanges.forEach(([from, to], pos) => {
        const text = pages.slice(from - 1, to).join("\n\n");
        db.run(
          `INSERT INTO passages (id, document_id, content_hash, position, text, page_from, page_to, window_from, window_to, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            randomUUID(),
            doc.id,
            doc.contentHash,
            pos,
            text,
            from,
            to,
            0,
            BigInt(text.length),
            nowIso,
            nowIso,
          ],
        );
      });
    });
  } finally {
    db.close();
  }
}

describe("quote parts, worked multi-Passage cites, and Document-identity file quotes (#4392)", () => {
  it("confirms every part of 2-part, 3-part (single or split Passage), mid-word, mid-number, and no-space Chinese quotes, and refuses any partial or fabricated half", async () => {
    const twoP1 = "Delivery shall be completed no later than the end of";
    const twoP2 = "March 2027.";
    const threeP1 = "March 2027. Stage one design finishes in January,";
    const threeP2 = "stage two installation runs through February,";
    const threeP3 = "and final handover closes in March 2027.";
    const wordP1 = "The harbour covenant is inter-";
    const wordP2 = "national in scope across ports.";
    const numP1 = "During fiscal years 2026–";
    const numP2 = "2027 revenue grew 15%.";
    const splitDigitP1 = "Allocation code 402";
    const splitDigitP2 = "85 confirmed.";
    const zhP1 = "项目交付截止日期不得晚于二零二七年";
    const zhP2 = "三月底并完成全部验收。";

    let reportRes: { marked: number; unconfirmed: number[] } | undefined;

    const env = await setupEnv(async (agent, request, folder) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      const relOf = (stem: string) =>
        [...indexText.matchAll(new RegExp(`^- (library/[^\\s|]+${stem}[^\\s|]*)`, "gm"))][0]?.[1] ??
        "";
      const twoRel = relOf("TwoPart");
      const threeRel = relOf("ThreeInOne");
      const wordRel = relOf("WordBreak");
      const numRel = relOf("NumBreak");
      const digitRel = relOf("DigitBreak");
      const zhRel = relOf("ZhNoSpace");
      expect(twoRel).not.toBe("");
      expect(threeRel).not.toBe("");
      expect(wordRel).not.toBe("");
      expect(numRel).not.toBe("");
      expect(digitRel).not.toBe("");
      expect(zhRel).not.toBe("");

      const batch = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(batch.sentences).toHaveLength(11);
      const [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11] = batch.sentences;

      reportRes = structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: batch.task,
            results: [
              // 1: 2-part EN across 2 Passages (deciding date on p2) -> confirmed with pages 1 & 2.
              {
                n: s1?.n,
                verdict: "supported",
                cites: [{ file: twoRel, quote: `${twoP1} ${twoP2}` }],
              },
              // 2: 2-part EN with fabricated date on p2 -> refused.
              {
                n: s2?.n,
                verdict: "supported",
                cites: [{ file: twoRel, quote: `${twoP1} April 2027.` }],
              },
              // 3: 3-part quote inside ONE Passage spanning pages 1–3 (and "March 2027." repeats on p1 & p3) -> confirmed!
              {
                n: s3?.n,
                verdict: "supported",
                cites: [{ file: threeRel, quote: `${threeP1}\n${threeP2}\n${threeP3}` }],
              },
              // 4: Break inside a hyphenated word across 2 Passages ("inter-" | "national") -> confirmed!
              {
                n: s4?.n,
                verdict: "supported",
                cites: [
                  {
                    file: wordRel,
                    quote: "The harbour covenant is international in scope across ports.",
                  },
                ],
              },
              // 5: Break inside a word with fabricated second half -> refused!
              {
                n: s5?.n,
                verdict: "supported",
                cites: [
                  {
                    file: wordRel,
                    quote: "The harbour covenant is interstate in scope across ports.",
                  },
                ],
              },
              // 6: Break inside a number range across 2 Passages ("2026–" | "2027") -> confirmed!
              {
                n: s6?.n,
                verdict: "supported",
                cites: [{ file: numRel, quote: "During fiscal years 2026-2027 revenue grew 15%." }],
              },
              // 7: Chinese text with no spaces across 2 Passages -> confirmed!
              {
                n: s7?.n,
                verdict: "supported",
                cites: [{ file: zhRel, quote: `${zhP1}${zhP2}` }],
              },
              // 8: Chinese text with fabricated date in second half -> refused!
              {
                n: s8?.n,
                verdict: "supported",
                cites: [{ file: zhRel, quote: `${zhP1}四月底并完成全部验收。` }],
              },
              // 9: Ellipsis quote jumping from Page 1 to Page 3 inside one 3-page Passage -> confirmed with p1 and p3!
              {
                n: s9?.n,
                verdict: "supported",
                cites: [
                  {
                    file: threeRel,
                    quote:
                      "Stage one design finishes in January ... and final handover closes in March 2027.",
                  },
                ],
              },
              // 10: Split digits across page break ("402" | "85") quoted as broken -> confirmed!
              {
                n: s10?.n,
                verdict: "supported",
                cites: [{ file: digitRel, quote: `${splitDigitP1}\n${splitDigitP2}` }],
              },
              // 11: Split digits across page break with wrong second half ("402" | "99") -> refused!
              {
                n: s11?.n,
                verdict: "supported",
                cites: [{ file: digitRel, quote: `${splitDigitP1}\n99 confirmed.` }],
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Checked." };
    });

    try {
      const folder = await env.core.createLibraryGroup({ name: "Harbour", description: "" });
      const src = await createSourceFolder();
      const twoDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "TwoPart.pdf",
          buildPdf([{ lines: [twoP1] }, { lines: [twoP2] }]),
        ),
        folder.id,
      );
      const threeDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "ThreeInOne.pdf",
          buildPdf([{ lines: [threeP1] }, { lines: [threeP2] }, { lines: [threeP3] }]),
        ),
        folder.id,
      );
      const wordDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "WordBreak.pdf",
          buildPdf([{ lines: [wordP1] }, { lines: [wordP2] }]),
        ),
        folder.id,
      );
      const numDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "NumBreak.pdf",
          buildPdf([{ lines: [numP1] }, { lines: [numP2] }]),
        ),
        folder.id,
      );
      const digitDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "DigitBreak.pdf",
          buildPdf([{ lines: [splitDigitP1] }, { lines: [splitDigitP2] }]),
        ),
        folder.id,
      );
      const zhDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(src, "ZhNoSpace.md", `${zhP1}\n${zhP2}`),
        folder.id,
      );

      setPagesAndPassages(
        env.dataDir,
        twoDoc,
        [twoP1, twoP2],
        [
          [1, 1],
          [2, 2],
        ],
      );
      // One Passage spanning all 3 pages (common when pages are short).
      setPagesAndPassages(env.dataDir, threeDoc, [threeP1, threeP2, threeP3], [[1, 3]]);
      setPagesAndPassages(
        env.dataDir,
        wordDoc,
        [wordP1, wordP2],
        [
          [1, 1],
          [2, 2],
        ],
      );
      setPagesAndPassages(
        env.dataDir,
        numDoc,
        [numP1, numP2],
        [
          [1, 1],
          [2, 2],
        ],
      );
      setPagesAndPassages(
        env.dataDir,
        digitDoc,
        [splitDigitP1, splitDigitP2],
        [
          [1, 1],
          [2, 2],
        ],
      );
      setPagesAndPassages(
        env.dataDir,
        zhDoc,
        [zhP1, zhP2],
        [
          [1, 1],
          [2, 2],
        ],
      );

      const mind = await env.core.createMind({ title: "Quote Parts", folderId: folder.id });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [
        note("Delivery completes by the end of March 2027."),
        note("Delivery completes by the end of April 2027."),
        note("All three stages close in March 2027."),
        note("The harbour covenant is international in scope."),
        note("The harbour covenant is interstate in scope."),
        note("During fiscal years 2026-2027 revenue grew 15%."),
        note("项目交付截止日期不得晚于二零二七年三月底。"),
        note("项目交付截止日期不得晚于二零二七年四月底。"),
        note("Stage one begins in January and handover closes in March 2027."),
        note("Allocation code 402 85 was confirmed."),
        note("Allocation code 402 99 was confirmed."),
      ]);
      await client.settled();

      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing?.id ?? "",
        words: "Check every sentence.",
      });
      expect((await waitTurnEnded(env.core, start, env.events)).state).toBe("landed");

      expect(reportRes?.unconfirmed).toEqual([2, 5, 8, 11]);

      const marks = claimSpans(readMind(client), null);
      client.doc.destroy();
      expect(marks).toHaveLength(11);
      expect(marks[0]?.check?.state).toBe("supported");
      expect(marks[0]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);
      expect(marks[1]?.check?.state).toBe("not-checked");
      expect(marks[2]?.check?.state).toBe("supported");
      expect(marks[2]?.check?.parts?.[0]?.evidence.flatMap((c) => [c.pageFrom, c.pageTo])).toEqual([
        1, 2, 3, 3,
      ]);
      expect(marks[3]?.check?.state).toBe("supported");
      expect(marks[3]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);
      expect(marks[4]?.check?.state).toBe("not-checked");
      expect(marks[5]?.check?.state).toBe("supported");
      expect(marks[5]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);
      expect(marks[6]?.check?.state).toBe("supported");
      expect(marks[6]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);
      expect(marks[7]?.check?.state).toBe("not-checked");
      expect(marks[8]?.check?.state).toBe("supported");
      expect(marks[8]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 3]);
      expect(marks[9]?.check?.state).toBe("supported");
      expect(marks[9]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);
      expect(marks[10]?.check?.state).toBe("not-checked");
    } finally {
      await env.core.close();
    }
  });

  it("keeps every part of a cross-Passage file quote on a worked input so numbers in the second half confirm and store all parts", async () => {
    const p1 = "Phase One shore-power capital expenditure";
    const p2 = "totalled £2.4 million under the 2026 contract.";
    const zhP1 = "港务岸电改造合同";
    const zhP2 = "总金额为860万元。";

    let reportRes: { marked: number; unconfirmed: number[]; workings?: unknown[] } | undefined;

    const env = await setupEnv(async (agent, request, folder) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      const enRel = [...indexText.matchAll(/^- (library\/[^\s|]+WorkedEn[^\s|]*)/gm)][0]?.[1] ?? "";
      const zhRel = [...indexText.matchAll(/^- (library\/[^\s|]+WorkedZh[^\s|]*)/gm)][0]?.[1] ?? "";
      expect(enRel).not.toBe("");
      expect(zhRel).not.toBe("");

      const batch = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(batch.sentences).toHaveLength(3);
      const [s1, s2, s3] = batch.sentences;

      reportRes = structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: batch.task,
            results: [
              // Number 2.4 sits ONLY in Page 2 of the cross-Passage file quote.
              {
                n: s1?.n,
                verdict: "supported",
                working: {
                  inputs: [
                    { name: "capex", value: 2.4, cite: { file: enRel, quote: `${p1}\n${p2}` } },
                  ],
                  expression: "capex * 2",
                  figure: "£4.8 million",
                },
              },
              // Chinese number 860 sits ONLY in Page 2 of the no-space cross-Passage file quote.
              {
                n: s2?.n,
                verdict: "supported",
                working: {
                  inputs: [
                    { name: "amount", value: 860, cite: { file: zhRel, quote: `${zhP1}${zhP2}` } },
                  ],
                  expression: "amount / 2",
                  figure: "430万元",
                },
              },
              // Fabricated second half with invented number -> refused!
              {
                n: s3?.n,
                verdict: "supported",
                working: {
                  inputs: [
                    {
                      name: "fake",
                      value: 9.9,
                      cite: { file: enRel, quote: `${p1}\ntotalled £9.9 million.` },
                    },
                  ],
                  expression: "fake * 2",
                  figure: "£19.8 million",
                },
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Worked checks done." };
    });

    try {
      const folder = await env.core.createLibraryGroup({ name: "Marine", description: "" });
      const src = await createSourceFolder();
      const enDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(src, "WorkedEn.pdf", buildPdf([{ lines: [p1] }, { lines: [p2] }])),
        folder.id,
      );
      const zhDoc = await addDocToFolder(
        env.core,
        await writeSourceFile(src, "WorkedZh.md", `${zhP1}\n${zhP2}`),
        folder.id,
      );
      setPagesAndPassages(
        env.dataDir,
        enDoc,
        [p1, p2],
        [
          [1, 1],
          [2, 2],
        ],
      );
      setPagesAndPassages(
        env.dataDir,
        zhDoc,
        [zhP1, zhP2],
        [
          [1, 1],
          [2, 2],
        ],
      );

      const mind = await env.core.createMind({ title: "Worked Multi-Part", folderId: folder.id });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [
        note("Doubling Phase One shore-power capital expenditure equals £4.8 million."),
        note("一期岸电改造合同总金额的一半为430万元。"),
        note("Doubling the invented figure equals £19.8 million."),
      ]);
      await client.settled();

      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing?.id ?? "",
        words: "Check worked figures.",
      });
      expect((await waitTurnEnded(env.core, start, env.events)).state).toBe("landed");

      expect(reportRes?.unconfirmed).toEqual([3]);

      const marks = claimSpans(readMind(client), null);
      client.doc.destroy();
      // Sentences 1 & 2 confirm with BOTH pages as evidence; sentence 3 stays unconfirmed/unmarked.
      expect(marks).toHaveLength(2);
      expect(marks[0]?.check?.state).toBe("supported");
      expect(marks[0]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);
      expect(marks[1]?.check?.state).toBe("supported");
      expect(marks[1]?.check?.parts?.[0]?.evidence.map((c) => c.pageFrom)).toEqual([1, 2]);
    } finally {
      await env.core.close();
    }
  });

  it("keeps paths bound to their Document across turns and restarts, keeps INDEX.txt and tool schema unchanged, and refuses deleted, changed, or unknown paths", async () => {
    const sharedSentence = "Quarterly port throughput reached 4200 containers.";
    const onlyInNew = "New replacement report clause unique to document B.";

    let turn = 0;
    let firstPath = "";
    let turn1Index = "";
    let turn2Index = "";
    let turn2Report: { marked: number; unconfirmed: number[]; changedCites?: number[] } | undefined;
    let turn3Index = "";
    let turn3Path = "";
    let turn3Report: { marked: number; unconfirmed: number[]; next?: string } | undefined;
    let turn4Report: { marked: number; unconfirmed: number[]; next?: string } | undefined;
    let reportToolSchema: unknown;
    let onBeforeTurn4Report: (() => Promise<void>) | undefined;

    const act = async (agent: Agent, request: RunRequest, folder: string): Promise<RunEnd> => {
      turn += 1;
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      if (turn === 1) {
        turn1Index = indexText;
        const { tools } = await agent.listTools();
        reportToolSchema = tools.find((tool) => tool.name === "report_check")?.inputSchema;
        const match = /^- (library\/[^\s|]+Report\.txt) \|/m.exec(indexText);
        firstPath = match?.[1] ?? "";
        return { kind: "finished", reply: "Turn 1 read." };
      }
      if (turn === 2) {
        turn2Index = indexText;
        const batch = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        const [s1, s2, s3] = batch.sentences;
        // Driven by path alone:
        // s1 quotes ONLY-IN-NEW text via the OLD path (must NOT silently resolve to docB).
        // s2 quotes docA's text via docA's path (must confirm docA).
        // s3 quotes via a path that was never in this conversation (must refuse as not-found).
        turn2Report = structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: batch.task,
              results: [
                { n: s1?.n, verdict: "supported", cites: [{ file: firstPath, quote: onlyInNew }] },
                {
                  n: s2?.n,
                  verdict: "supported",
                  cites: [{ file: firstPath, quote: sharedSentence }],
                },
                {
                  n: s3?.n,
                  verdict: "supported",
                  cites: [{ file: "library/Finance/NeverExisted.txt", quote: sharedSentence }],
                },
              ],
            },
          }),
        );
        return { kind: "finished", reply: "Turn 2 done." };
      }
      if (turn === 3) {
        turn3Index = indexText;
        turn3Path = /^- (library\/[^\s|]+Report \(\d+\)\.txt) \|/m.exec(indexText)?.[1] ?? "";
        const batch = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        const [s1] = batch.sentences;
        // After docA is deleted and replaced by a same-name docC with the SAME sharedSentence,
        // quoting the old path must refuse as document-removed (never confirm against docC!).
        turn3Report = structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: batch.task,
              results: [
                {
                  n: s1?.n,
                  verdict: "supported",
                  cites: [{ file: firstPath, quote: sharedSentence }],
                },
              ],
            },
          }),
        );
        return { kind: "finished", reply: "Turn 3 done." };
      }
      // Turn 4: docC changes AFTER its mirrored file was written and BEFORE report_check runs.
      const batch = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      await onBeforeTurn4Report?.();
      const [s1] = batch.sentences;
      turn4Report = structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: batch.task,
            results: [
              {
                n: s1?.n,
                verdict: "supported",
                cites: [{ file: turn3Path, quote: sharedSentence }],
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Turn 4 done." };
    };

    const dataDir = await createTempDataFolder();
    const conversationsDir = await createTempDataFolder();
    const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
    const env1 = await setupEnv(act, { dataDir, conversationsDir, stateFile });
    let folderId = "";
    let mindId = "";
    let convId = "";
    let docAId = "";
    let docBId = "";

    try {
      const folder = await env1.core.createLibraryGroup({ name: "Finance", description: "" });
      folderId = folder.id;
      const src1 = await createSourceFolder();
      const firstAdded = await addDocToFolder(
        env1.core,
        await writeSourceFile(src1, "Report.md", `${sharedSentence}\nOriginal document A body.`),
        folder.id,
      );
      docAId = firstAdded.id;
      if (firstAdded.id.slice(0, 1) < "4") {
        await env1.core.deleteDocument(docAId);
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const altSrc = await createSourceFolder();
          const candidate = await addDocToFolder(
            env1.core,
            await writeSourceFile(
              altSrc,
              "Report.md",
              `${sharedSentence}\nOriginal document A body.`,
            ),
            folder.id,
          );
          if (candidate.id.slice(0, 1) >= "8" || attempt === 19) {
            docAId = candidate.id;
            break;
          }
          await env1.core.deleteDocument(candidate.id);
        }
      }

      const mind = await env1.core.createMind({ title: "Same-Name Guard", folderId: folder.id });
      mindId = mind.id;
      const client = await connectToMind(env1.core, mind.id);
      writeMind(client, [
        note("Replacement clause unique to document B."),
        note("Quarterly port throughput reached 4200 containers."),
        note("Claim backed by a path never present in this conversation."),
      ]);
      await client.settled();

      // Turn 1: only docA exists -> claims library/Finance/Report.txt.
      const pairingId = env1.pairing?.id ?? "";
      const s1 = await env1.core.askInNote({
        mindId: mind.id,
        pairingId,
        words: "Read the report.",
      });
      expect((await waitTurnEnded(env1.core, s1, env1.events)).state).toBe("landed");
      convId = s1.kind === "started" ? s1.conversationId : "";
      expect(firstPath).toBe("library/Finance/Report.txt");
      // INDEX.txt and report_check's input schema carry no documentId/version additions.
      expect(turn1Index).toMatch(
        /^- library\/Finance\/Report\.txt \| Report \| markdown \| Folder: Finance \| \d+(?:\.\d+)? (?:B|KB|MB)$/m,
      );
      expect(turn1Index).not.toContain("documentId:");
      expect(turn1Index).not.toContain("version:");
      expect(JSON.stringify(reportToolSchema)).not.toContain('"documentId"');
      expect(JSON.stringify(reportToolSchema)).not.toContain('"version"');

      // Add same-name docB with a lexicographically smaller id than docA.
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const src2 = await createSourceFolder();
        const candidate = await addDocToFolder(
          env1.core,
          await writeSourceFile(src2, "Report.md", `${onlyInNew}\n${sharedSentence}`),
          folder.id,
        );
        if (candidate.id < docAId || attempt === 19) {
          docBId = candidate.id;
          break;
        }
        await env1.core.deleteDocument(candidate.id);
      }
      expect(docBId < docAId).toBe(true);

      // Turn 2: docA MUST keep library/Finance/Report.txt; docB MUST take Report (2).txt.
      const s2 = await env1.core.askInNote({
        mindId: mind.id,
        pairingId,
        conversationId: convId,
        words: "Check the three sentences.",
      });
      expect((await waitTurnEnded(env1.core, s2, env1.events)).state).toBe("landed");
      expect(turn2Index).toContain(
        "- library/Finance/Report.txt | Report | markdown | Folder: Finance |",
      );
      expect(turn2Index).toContain(
        "- library/Finance/Report (2).txt | Report | markdown | Folder: Finance |",
      );
      expect(turn2Report?.unconfirmed).toEqual([1, 3]);

      const marks2 = claimSpans(readMind(client), null);
      expect(marks2[0]?.check?.state).toBe("not-checked");
      expect(marks2[1]?.check?.state).toBe("supported");
      expect(marks2[1]?.check?.parts?.[0]?.evidence[0]?.documentId).toBe(docAId);
      expect(marks2[2]?.check?.state).toBe("not-checked");
      client.doc.destroy();

      // Now delete BOTH docA and docB before restarting Core.
      await env1.core.deleteDocument(docAId);
      await env1.core.deleteDocument(docBId);
    } finally {
      await env1.core.close();
    }

    // Restart Core (fresh in-memory plans) so persisted manifest bindings are proven across restarts.
    const env2 = await setupEnv(act, {
      dataDir,
      conversationsDir,
      stateFile,
      connectAgent: false,
    });
    try {
      const src3 = await createSourceFolder();
      const docCPath = await writeSourceFile(
        src3,
        "Report.md",
        `${sharedSentence}\nBrand new document C.`,
      );
      const docC = await addDocToFolder(env2.core, docCPath, folderId);

      const client2 = await connectToMind(env2.core, mindId);
      writeMind(client2, [
        note("Quarterly port throughput reached 4200 containers after replacement."),
      ]);
      await client2.settled();

      const s3 = await env2.core.askInNote({
        mindId,
        pairingId: env1.pairing?.id ?? "",
        conversationId: convId,
        words: "Check again using earlier path.",
      });
      expect((await waitTurnEnded(env2.core, s3, env2.events)).state).toBe("landed");

      // docC must NOT steal library/Finance/Report.txt or Report (2).txt (bound to deleted docA/docB).
      expect(turn3Index).not.toContain("- library/Finance/Report.txt |");
      expect(turn3Index).not.toContain("- library/Finance/Report (2).txt |");
      expect(turn3Path).toBe("library/Finance/Report (3).txt");
      expect(turn3Report).toBeDefined();

      const marks3 = claimSpans(readMind(client2), null);
      expect(marks3).toHaveLength(1);
      // Old path bound to deleted docA -> refused as document-removed, NEVER supported against docC!
      expect(marks3[0]?.check?.state).not.toBe("supported");
      // The AI is told the Document went and where to find what is there now, to quote that instead.
      expect(turn3Report?.next ?? "").toContain(
        `The Document at ${firstPath} was removed; ${CONVERSATION_INDEX_REL} lists the files there now`,
      );

      // Turn 4: edit docC after its mirrored file is laid out and before report_check runs -> changed!
      writeMind(client2, [note("Quarterly port throughput reached 4200 containers before edit.")]);
      await client2.settled();
      onBeforeTurn4Report = async () => {
        const db = openDatabase(join(dataDir, DATABASE_FILE));
        try {
          db.run("UPDATE documents SET content_hash = ? WHERE id = ?", [
            "changed-hash-v2",
            docC.id,
          ]);
        } finally {
          db.close();
        }
      };
      const s4 = await env2.core.askInNote({
        mindId,
        pairingId: env1.pairing?.id ?? "",
        conversationId: convId,
        words: "Check after mid-turn Document change.",
      });
      expect((await waitTurnEnded(env2.core, s4, env2.events)).state).toBe("landed");
      expect(turn4Report?.marked).toBe(0);
      expect(turn4Report?.next ?? "").toMatch(/changed/i);

      const marks4 = claimSpans(readMind(client2), null);
      client2.doc.destroy();
      expect(marks4[0]?.check?.state).not.toBe("supported");
    } finally {
      await env2.core.close();
    }
  });

  it("starts fresh after clear or idle eviction (reused paths name today's Document; unused old paths return not-found), preserves unknown manifest fields on rewrite, and keeps file-quote schema identical to main", async () => {
    const convDir = await createTempDataFolder();
    const stateFile = join(await createTempDataFolder(), "state.json");
    const store = createConversationFilesStore({
      folderOf: async (key) => {
        const dir = join(convDir, key);
        await mkdir(dir, { recursive: true });
        return dir;
      },
      conversationsRoot: () => convDir,
      stateFile,
    });
    let docs = [
      {
        id: "doc-a",
        name: "Report",
        kind: "pdf" as const,
        folderId: "f1",
        contentHash: "hash-a",
        updatedAt: "2026-12-15T00:00:00.000Z",
        status: "ready" as const,
        fileStatus: "available" as const,
        failureReason: null,
      },
      {
        id: "doc-legacy",
        name: "Legacy",
        kind: "pdf" as const,
        folderId: "f1",
        contentHash: "hash-legacy",
        updatedAt: "2026-12-15T00:00:00.000Z",
        status: "ready" as const,
        fileStatus: "available" as const,
        failureReason: null,
      },
    ];
    const textsByDoc = new Map<string, string>([
      ["doc-a", "Revenue was 4200."],
      ["doc-legacy", "Legacy figure was 99."],
      ["doc-b", "Updated revenue was 5100."],
    ]);
    const sync = createConversationFilesSync({
      store,
      reach: () => ({
        nothingShared: false,
        documentIds: new Set(docs.map((d) => d.id)),
        mindIds: new Set<string>(),
        notSharedCount: 0,
      }),
      folders: () => [{ id: "f1", name: "Finance", parentId: null }],
      documents: () => docs,
      minds: () => [],
      readUnits: (documentId) => [
        {
          page: 1,
          kind: "page",
          text: textsByDoc.get(documentId) ?? "",
          label: null,
          anchors: null,
        },
      ],
      readNoteText: () => "",
    });

    await sync.prepare("conv-1", "p1", "m1");
    expect(
      sync.lookup("conv-1", "library/Finance/Report.txt", { includeHistorical: true }),
    ).toMatchObject({
      kind: "document",
      documentId: "doc-a",
      contentHash: "hash-a",
    });

    // Clearing the conversation removes its bindings; before a fresh layout, old paths return not-found.
    await sync.clear("conv-1");
    expect(
      sync.lookup("conv-1", "library/Finance/Report.txt", { includeHistorical: true }),
    ).toBeNull();

    // After clear, the next layout starts fresh: Report.txt is reused for today's doc-b while unused Legacy.txt stays not-found.
    docs = [
      {
        id: "doc-b",
        name: "Report",
        kind: "pdf" as const,
        folderId: "f1",
        contentHash: "hash-b",
        updatedAt: "2026-12-15T00:01:00.000Z",
        status: "ready" as const,
        fileStatus: "available" as const,
        failureReason: null,
      },
    ];
    await sync.prepare("conv-1", "p1", "m1");
    const resolveFor = (conv: string, file: string, quote: string) =>
      resolveReportFileQuote(
        { file, quote },
        {
          lookupFile: (p) => sync.lookup(conv, p, { includeHistorical: true }),
          liveById: new Map(
            docs.map((d) => [d.id, { name: `${d.name}.pdf`, contentHash: d.contentHash }]),
          ),
          usableInScope: (id) => docs.some((d) => d.id === id),
          notCited: () => false,
          pageTexts: (id) => [
            { page: 1, kind: "page", text: textsByDoc.get(id) ?? "", label: null, anchors: null },
          ],
          passagesOf: (id) => [
            {
              passageId: `p-${id}`,
              text: textsByDoc.get(id) ?? "",
              pageFrom: 1,
              pageTo: 1,
            },
          ],
          citeQuote: (passageId, q) => {
            const id = passageId.slice(2);
            const text = textsByDoc.get(id) ?? "";
            if (!text.includes(q)) return null;
            return {
              documentId: id,
              documentName: "Report.pdf",
              contentHash: docs.find((d) => d.id === id)?.contentHash ?? "",
              passageId,
              quote: q,
              pageFrom: 1,
              pageTo: 1,
              location: null,
              check: "found",
              checkReason: null,
            };
          },
        },
      );
    // Reused path resolves to today's doc-b (found when text matches doc-b; refused for old doc-a text).
    expect(resolveFor("conv-1", "library/Finance/Report.txt", "Updated revenue was 5100.")).toEqual(
      {
        kind: "found",
        citation: expect.objectContaining({ documentId: "doc-b", check: "found" }),
      },
    );
    expect(resolveFor("conv-1", "library/Finance/Report.txt", "Revenue was 4200.")).toEqual({
      kind: "not-found",
    });
    // Old path not reused by the fresh layout returns not-found.
    expect(resolveFor("conv-1", "library/Finance/Legacy.txt", "Legacy figure was 99.")).toEqual({
      kind: "not-found",
    });

    // Idle eviction (`forgetPlan` + store eviction) also starts fresh on the next layout.
    await sync.prepare("conv-2", "p1", "m1");
    sync.forgetPlan("conv-2");
    await store.clear("conv-2");
    expect(
      sync.lookup("conv-2", "library/Finance/Report.txt", { includeHistorical: true }),
    ).toBeNull();
    await sync.prepare("conv-2", "p1", "m1");
    expect(resolveFor("conv-2", "library/Finance/Report.txt", "Updated revenue was 5100.")).toEqual(
      {
        kind: "found",
        citation: expect.objectContaining({ documentId: "doc-b", check: "found" }),
      },
    );
    expect(resolveFor("conv-2", "library/Finance/Legacy.txt", "Legacy figure was 99.")).toEqual({
      kind: "not-found",
    });

    // Manifest carrying both bindings and an unknown field (e.g. #4449's conversationKey) keeps the unknown field on rewrite.
    const manifestPath = join(convDir, "conv-1", MANIFEST_FILE);
    const existingManifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(existingManifest.bindings).toBeDefined();
    await writeFile(
      manifestPath,
      JSON.stringify({ ...existingManifest, conversationKey: "conv-1", futureFlag: true }),
      "utf8",
    );
    docs = [
      ...docs,
      {
        id: "doc-c",
        name: "Addendum",
        kind: "pdf" as const,
        folderId: "f1",
        contentHash: "hash-c",
        updatedAt: "2026-12-15T00:02:00.000Z",
        status: "ready" as const,
        fileStatus: "available" as const,
        failureReason: null,
      },
    ];
    textsByDoc.set("doc-c", "Addendum text.");
    await sync.prepare("conv-1", "p1", "m1");
    const rewrittenManifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(rewrittenManifest.conversationKey).toBe("conv-1");
    expect(rewrittenManifest.futureFlag).toBe(true);
    expect(rewrittenManifest.bindings).toMatchObject({
      "Finance/Report.txt": { documentId: "doc-b", contentHash: "hash-b" },
      "Finance/Addendum.txt": { documentId: "doc-c", contentHash: "hash-c" },
    });

    // Unrecognized bindings shapes (keyed future entry shape AND non-object future shape) are kept
    // untouched on disk AND reserve earlier paths so a same-name Document cannot reuse an earlier
    // path or silently resolve an earlier quote to the wrong Document.
    for (const [convKey, rawFutureBindings] of [
      ["conv-future-map", { "Finance/Report.txt": { docId: "doc-old", version: 2 } }],
      ["conv-future-arr", ["v2-opaque-bindings"]],
    ] as const) {
      docs = [
        {
          id: "doc-old",
          name: "Report",
          kind: "pdf" as const,
          folderId: "f1",
          contentHash: "hash-old",
          updatedAt: "2026-12-15T00:00:00.000Z",
          status: "ready" as const,
          fileStatus: "available" as const,
          failureReason: null,
        },
      ];
      textsByDoc.set("doc-old", "Old Report revenue was 100.");
      await sync.prepare(convKey, "p1", "m1");

      // Simulate a manifest written by a newer version with an unrecognized `bindings` shape.
      const futureManifestPath = join(convDir, convKey, MANIFEST_FILE);
      const beforeFuture = JSON.parse(await readFile(futureManifestPath, "utf8")) as Record<
        string,
        unknown
      >;
      await writeFile(
        futureManifestPath,
        JSON.stringify({ ...beforeFuture, bindings: rawFutureBindings }),
        "utf8",
      );

      // Restart (forget in-memory plan), delete doc-old, add same-name doc-new in Finance/.
      sync.forgetPlan(convKey);
      docs = [
        {
          id: "doc-new",
          name: "Report",
          kind: "pdf" as const,
          folderId: "f1",
          contentHash: "hash-new",
          updatedAt: "2026-12-15T00:03:00.000Z",
          status: "ready" as const,
          fileStatus: "available" as const,
          failureReason: null,
        },
      ];
      textsByDoc.set("doc-new", "New Report revenue was 250.");
      await sync.prepare(convKey, "p1", "m1");

      // Same-name doc-new must NOT take Finance/Report.txt (reserved by the unrecognized bindings).
      expect(sync.lookup(convKey, "library/Finance/Report (2).txt")).toMatchObject({
        kind: "document",
        documentId: "doc-new",
      });
      // Quoting the old path must NOT resolve to doc-new.
      expect(
        resolveFor(convKey, "library/Finance/Report.txt", "New Report revenue was 250."),
      ).toEqual({
        kind: "not-found",
      });
      // Unrecognized bindings value survives rewrite untouched (and no internal key leaks to JSON).
      const afterFuture = JSON.parse(await readFile(futureManifestPath, "utf8")) as Record<
        string,
        unknown
      >;
      expect(afterFuture.unrecognizedBindings).toBeUndefined();
      if (Array.isArray(rawFutureBindings)) {
        expect(afterFuture.bindings).toEqual(rawFutureBindings);
      } else {
        expect(afterFuture.bindings).toMatchObject({
          "Finance/Report.txt": { docId: "doc-old", version: 2 },
          "Finance/Report (2).txt": { documentId: "doc-new", contentHash: "hash-new" },
        });
      }
    }

    // Tool schema file-quote entry keeps strictly { file, quote } with no extra fields.
    const valid = reportCheckInputSchemaWithFiles.safeParse({
      mindId: "m1",
      task: "t1",
      results: [
        {
          n: 1,
          verdict: "supported",
          cites: [{ file: "library/Finance/Report.txt", quote: "Revenue was 4200." }],
        },
      ],
    });
    expect(valid.success).toBe(true);
    const parsedCite = valid.success ? valid.data.results[0]?.cites?.[0] : undefined;
    expect(parsedCite).toEqual({ file: "library/Finance/Report.txt", quote: "Revenue was 4200." });
    expect(
      reportCheckInputSchemaWithFiles.safeParse({
        mindId: "m1",
        task: "t1",
        results: [
          {
            n: 1,
            verdict: "supported",
            cites: [
              {
                file: "library/Finance/Report.txt",
                quote: "Revenue was 4200.",
                documentId: "doc-a",
              },
            ],
          },
        ],
      }).data?.results[0]?.cites?.[0],
    ).toEqual({ file: "library/Finance/Report.txt", quote: "Revenue was 4200." });
  });

  it("refuses a multi-Passage quote whenever any single part fails confirmation (unsure word, unconfirmed part, or not-cited Passage)", async () => {
    const p1 = "Delivery shall be completed no later than the end of";
    const p2 = "March 2027.";

    let reportRes: { marked: number; unconfirmed: number[] } | undefined;

    const env = await setupEnv(async (agent, request, folder) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const indexText = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      const rel =
        [...indexText.matchAll(/^- (library\/[^\s|]+UnsureSecond[^\s|]*)/gm)][0]?.[1] ?? "";
      expect(rel).not.toBe("");

      const batch = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      expect(batch.sentences).toHaveLength(1);
      const [s1] = batch.sentences;
      reportRes = structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: batch.task,
            results: [
              {
                n: s1?.n,
                verdict: "supported",
                cites: [{ file: rel, quote: `${p1} ${p2}` }],
              },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Checked unsure part." };
    });

    try {
      const folder = await env.core.createLibraryGroup({ name: "Scans", description: "" });
      const src = await createSourceFolder();
      const doc = await addDocToFolder(
        env.core,
        await writeSourceFile(
          src,
          "UnsureSecond.pdf",
          buildPdf([{ lines: [p1] }, { lines: [p2] }]),
        ),
        folder.id,
      );
      // Page 1 confirms cleanly; Page 2 marks "March" as an OCR unsure word.
      setPagesAndPassages(
        env.dataDir,
        doc,
        [p1, p2],
        [
          [1, 1],
          [2, 2],
        ],
        [null, { scan: { unsure: [[0, 5]] } }],
      );

      const mind = await env.core.createMind({ title: "Unsure Part Guard", folderId: folder.id });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [note("Delivery completes by the end of March 2027.")]);
      await client.settled();

      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing?.id ?? "",
        words: "Check the scanned deadline.",
      });
      expect((await waitTurnEnded(env.core, start, env.events)).state).toBe("landed");

      // Part 1 confirmed, Part 2 had an unsure word -> whole quote downgrades to not-checked, NEVER supported!
      expect(reportRes?.unconfirmed).toEqual([]);
      const marks = claimSpans(readMind(client), null);
      client.doc.destroy();
      expect(marks).toHaveLength(1);
      expect(marks[0]?.check?.state).toBe("not-checked");
    } finally {
      await env.core.close();
    }

    // Direct confirmation cases pinning confirmAllParts: if part 1 confirms and part 2 refuses
    // (unsure-word, null/not-found from citeQuote, or a notCited Passage), the whole quote refuses.
    const baseDeps = {
      lookupFile: () => ({
        kind: "document" as const,
        documentId: "doc-u",
        name: "Unsure.pdf",
        contentHash: "h1",
        fullRelPath: "library/Scans/Unsure.txt",
      }),
      liveById: new Map([["doc-u", { name: "Unsure.pdf", contentHash: "h1" }]]),
      usableInScope: () => true,
      pageTexts: () => [
        { page: 1, kind: "page" as const, text: p1, label: null, anchors: null },
        { page: 2, kind: "page" as const, text: p2, label: null, anchors: null },
      ],
      passagesOf: () => [
        { passageId: "pass-1", text: p1, pageFrom: 1, pageTo: 1 },
        { passageId: "pass-2", text: p2, pageFrom: 2, pageTo: 2 },
      ],
    };
    const foundPart1 = {
      documentId: "doc-u",
      documentName: "Unsure.pdf",
      contentHash: "h1",
      passageId: "pass-1",
      quote: p1,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      check: "found" as const,
      checkReason: null,
    };

    // Part 1 found, Part 2 unsure-word -> returns unsure-word (never found on Part 1 alone).
    expect(
      resolveReportFileQuote(
        { file: "library/Scans/Unsure.txt", quote: `${p1} ${p2}` },
        {
          ...baseDeps,
          notCited: () => false,
          citeQuote: (passageId, quote) =>
            passageId === "pass-1"
              ? foundPart1
              : {
                  documentId: "doc-u",
                  documentName: "Unsure.pdf",
                  contentHash: "h1",
                  passageId,
                  quote,
                  pageFrom: 2,
                  pageTo: 2,
                  location: null,
                  check: "cant-check",
                  checkReason: "unsure-word",
                  unsure: ["March"],
                },
        },
      ),
    ).toMatchObject({ kind: "unsure-word", unsure: ["March"] });

    // Part 1 found, Part 2 returns null (unconfirmed by its Passage) -> returns not-found (never found).
    expect(
      resolveReportFileQuote(
        { file: "library/Scans/Unsure.txt", quote: `${p1} ${p2}` },
        {
          ...baseDeps,
          notCited: () => false,
          citeQuote: (passageId) => (passageId === "pass-1" ? foundPart1 : null),
        },
      ),
    ).toEqual({ kind: "not-found" });

    // Part 1 Passage cited, Part 2 Passage notCited -> returns not-found (never found on Part 1 alone).
    expect(
      resolveReportFileQuote(
        { file: "library/Scans/Unsure.txt", quote: `${p1} ${p2}` },
        {
          ...baseDeps,
          notCited: (passageId) => passageId === "pass-2",
          citeQuote: (passageId) => (passageId === "pass-1" ? foundPart1 : null),
        },
      ),
    ).toEqual({ kind: "not-found" });
  });
});
