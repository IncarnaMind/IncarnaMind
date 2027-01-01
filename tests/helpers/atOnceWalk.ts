import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import {
  ALL_SHARED_ID,
  CITATION_NODE,
  type MindComment,
  type NoteTurnEvent,
} from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "./agents";
import {
  type AtOnceFault,
  checkAccessBoundaries,
  checkConvergence,
  checkFreshStart,
  checkRefusedWrite,
  checkStalePassageDenied,
  checkVerdictsTruthful,
  checkWordsPresentOnce,
  countOccurrences,
  type LiveToken,
} from "./atOnceInvariants";
import { type AtOnceWindow, openAtOnceWindow } from "./atOnceWindow";
import { checkGenerate, checkReply, isCheckRun, type Plan, sentenceOf } from "./checks";
import { type Agent, makeRunner, waitTurnEnded } from "./conversationFiles";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "./documents";
import { readMind, writeMind } from "./minds";
import { type ModelCall, scriptedModel } from "./models";
import { random } from "./random";

export interface AtOnceWalkResult {
  seed: number;
  language: "en" | "zh-CN";
  steps: string[];
  faults: AtOnceFault[];
}

interface AgentAnswer {
  isError?: boolean;
  structuredContent?: {
    status?: string;
    version?: string;
    markdown?: string;
    waitingInNote?: number;
  };
  content?: { text?: string }[];
}

interface SavedCheckpoint {
  id: string;
  liveTokens: Map<string, LiveToken>;
}

const EN_PHRASES = [
  "North berth cranes cleared inspection",
  "Harbour fuel reserve held steady",
  "Pilot shift starts at dawn",
  "West pier dredging finished early",
  "Quarterly dock fees stayed flat",
] as const;

const ZH_PHRASES = [
  "北码头起重机已完成检验",
  "港口燃油储备保持稳定",
  "引航员班次于黎明开始",
  "西防波堤疏浚提前完工",
  "季度停泊费保持不变",
] as const;

function citationNode(doc: {
  id: string;
  name: string;
  contentHash: string;
  passageId: string;
  quote: string;
}): JSONContent {
  return {
    type: CITATION_NODE,
    attrs: {
      id: randomUUID(),
      passageId: doc.passageId,
      documentId: doc.id,
      documentName: doc.name,
      contentHash: doc.contentHash,
      pageFrom: null,
      pageTo: null,
      quote: doc.quote,
      check: "found",
      checkReason: null,
    },
  };
}

function makeTableBlock(rows: [string, string][]): JSONContent {
  return {
    type: "table",
    attrs: { id: randomUUID() },
    content: rows.map(([a, b]) => ({
      type: "tableRow",
      content: [a, b].map((val) => ({
        type: "tableCell",
        attrs: { colspan: 1, rowspan: 1 },
        content: [
          {
            type: "paragraph",
            attrs: { id: randomUUID() },
            content: [{ type: "text", text: val }],
          },
        ],
      })),
    })),
  };
}

const nameOfParagraph = (markdown: string, needle: string): string | null => {
  for (const line of markdown.split("\n")) {
    const m = /^(¶\d+)\s+([\s\S]+)$/.exec(line);
    if (!m?.[1] || !m[2]) continue;
    const plain = m[2].replace(/[*_`~]/g, "");
    if (plain.includes(needle)) return m[1];
  }
  return null;
};

const nameOfCell = (markdown: string, needle: string): string | null => {
  for (const line of markdown.split("\n")) {
    if (!line.trimStart().startsWith("|")) continue;
    for (const cell of line.split("|")) {
      const m = /(¶\d+)\s+([\s\S]+)/.exec(cell.trim());
      if (m?.[1] && m[2]?.replace(/[*_`~]/g, "").includes(needle)) return m[1];
    }
  }
  return null;
};

const uniqueNeedleOf = (text: string): string => {
  const tokens = text.match(/[A-Z0-9]+S\d+N\d+Z/g);
  return tokens?.at(-1) ?? text.trim().slice(-14);
};

export async function walkAtOnce(seed: number): Promise<AtOnceWalkResult> {
  await buildAgentShim();
  const rng = random(seed);
  const language: "en" | "zh-CN" = seed % 2 === 1 ? "en" : "zh-CN";
  const phrases = language === "en" ? EN_PHRASES : ZH_PHRASES;
  const steps: string[] = [];
  const faults: AtOnceFault[] = [];

  const noteSecret = `NOTESECRET_S${seed}`;
  const docASecret = `DOCASECRET_S${seed}`;
  const docBSecret = `DOCBSECRET_S${seed}`;

  const factA =
    language === "en"
      ? `Berth capacity reached 420 vessels per quarter (${docASecret}).`
      : `季度泊位吞吐量达到420艘次（${docASecret}）。`;
  const factB =
    language === "en"
      ? `Annual maintenance budget was 185000 dollars (${docBSecret}).`
      : `年度维护预算为185000元（${docBSecret}）。`;

  let nextCheckPause: { until: Promise<void>; reached: () => void } | null = null;
  let nextEditReply = "AI revised wording.";
  let removalAnswer: "yes" | "no" = "yes";

  const checkPlans: Record<string, Plan> = {
    [factA]: { verdict: "supported", quote: factA, says: "Confirmed in HarbourStats." },
    [factB]: { verdict: "supported", quote: factB, says: "Confirmed in BudgetSheet." },
  };
  const baseGenerate = checkGenerate(checkPlans);

  const model = scriptedModel(
    (call: ModelCall) => {
      if (isCheckRun(call)) {
        const pause = nextCheckPause;
        if (pause) nextCheckPause = null;
        const sentence = sentenceOf(call);
        const reply = checkReply(call, checkPlans);
        // Only apply the pause once we have the search results or on the first tool call for factA.
        if (pause && sentence.includes(docASecret)) {
          return { ...reply, pause: { after: 0, ...pause } };
        }
        return reply;
      }
      if (call.prompt.includes("<passage>")) {
        return { text: nextEditReply };
      }
      const nums = [...call.prompt.matchAll(/^(\d+)\.\s/gm)].map((m) => `${m[1]}: check`);
      if (nums.length > 0) return { text: nums.join("\n") };
      return { text: "Reviewed." };
    },
    {
      generate: (call) => {
        if (call.question === "removal-asked") {
          return { text: JSON.stringify({ asks_for_all: removalAnswer }) };
        }
        if (call.question === undefined) {
          return { text: JSON.stringify({ tags: [] }) };
        }
        return baseGenerate(call);
      },
    },
  );

  let noteAiAction: ((agent: Agent, prompt: string) => Promise<void>) | null = null;
  const conversationsDir = await createSourceFolder();
  const { adapter: ownAi, folderFor } = makeRunner(conversationsDir, async (agent, request) => {
    const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
    if (noteAiAction) await noteAiAction(agent, prompt);
    return { kind: "finished", reply: "Updated the Note." };
  });
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });

  const { core, dataDir } = await startAgentsCore(
    model,
    { ownAi, conversationFilesStore: store },
    { modelSetUp: true },
  );

  let outsideAgent: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
  let win1: AtOnceWindow | null = null;
  let win2: AtOnceWindow | null = null;
  let tokenSeq = 0;
  const nextToken = (prefix: string) => `${prefix}S${seed}N${++tokenSeq}Z`;

  try {
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    await core.setAgentsEnabled(true);

    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (ev) => events.push(ev));

    const openFolder = await core.createLibraryGroup({
      name: language === "en" ? "Harbour Ops" : "港口运营",
      description: "Open workspace folder",
    });
    const otherFolder = await core.createLibraryGroup({
      name: language === "en" ? "Archive Vault" : "归档资料库",
      description: "Secondary folder",
    });

    const sourcesDir = await createSourceFolder();
    const docAPath = await writeSourceFile(sourcesDir, "HarbourStats.md", `# Stats\n\n${factA}\n`);
    const docBPath = await writeSourceFile(sourcesDir, "BudgetSheet.md", `# Budget\n\n${factB}\n`);
    const added = await core.addDocuments([docAPath, docBPath], { groupId: openFolder.id });
    await waitForProcessing(core, added.added);
    const docsList = await core.listDocuments();
    const docA = docsList.find((d) => d.name.includes("HarbourStats"));
    const docB = docsList.find((d) => d.name.includes("BudgetSheet"));
    if (!docA || !docB) throw new Error("Missing seeded Documents.");

    const passageA = (await core.searchPassages(docASecret, { documentIds: [docA.id] }))[0];
    const passageB = (await core.searchPassages(docBSecret, { documentIds: [docB.id] }))[0];

    const mind = await core.createMind({
      title: language === "en" ? "Operations Memo" : "运营备忘录",
      folderId: openFolder.id,
    });
    const mindId = mind.id;

    // Connect Window 1, Window 2, Note's own AI pairing, and Outside Program.
    win1 = await openAtOnceWindow(core, mindId, "win1");
    win2 = await openAtOnceWindow(core, mindId, "win2");

    const { pairing: noteAiPairing } = await core.connectAgent({
      name: "NoteOwnAi",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const outsideConn = await core.connectAgent({
      name: "OutsideProgram",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    outsideAgent = await connectLegacyAgent(outsideConn.launch);

    const pFactAId = randomUUID();
    const pFactBId = randomUUID();
    const pBody1Id = randomUUID();
    const pBody2Id = randomUUID();
    const pBody3Id = randomUUID();
    const initTok1 = nextToken("INIT");
    const initTok2 = nextToken("INIT");
    const initTok3 = nextToken("INIT");

    writeMind(win1.client, [
      {
        type: "heading",
        attrs: { id: randomUUID(), level: 1 },
        content: [
          {
            type: "text",
            text: `${language === "en" ? "Operations Memo" : "运营备忘录"} ${noteSecret}`,
          },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: pFactAId },
        content: [
          { type: "text", text: factA },
          citationNode({
            id: docA.id,
            name: docA.name,
            contentHash: docA.contentHash ?? "",
            passageId: passageA?.passageId ?? "p-a",
            quote: factA,
          }),
        ],
      },
      {
        type: "paragraph",
        attrs: { id: pFactBId },
        content: [
          { type: "text", text: factB },
          citationNode({
            id: docB.id,
            name: docB.name,
            contentHash: docB.contentHash ?? "",
            passageId: passageB?.passageId ?? "p-b",
            quote: factB,
          }),
        ],
      },
      {
        type: "paragraph",
        attrs: { id: pBody1Id },
        content: [{ type: "text", text: `${phrases[0]} ${initTok1}.` }],
      },
      {
        type: "paragraph",
        attrs: { id: pBody2Id },
        content: [{ type: "text", text: `${phrases[1]} ${initTok2}.` }],
      },
      {
        type: "paragraph",
        attrs: { id: pBody3Id },
        content: [{ type: "text", text: `${phrases[2]} ${initTok3}.` }],
      },
      makeTableBlock([
        [language === "en" ? "Item" : "项目", language === "en" ? "Amount" : "金额"],
        [language === "en" ? "Dredging" : "疏浚", "1200"],
      ]),
    ]);
    await Promise.all([win1.settled(), win2.settled()]);

    const liveTokens = new Map<string, LiveToken>([
      [initTok1, { token: initTok1, actor: "win1", blockId: pBody1Id }],
      [initTok2, { token: initTok2, actor: "win1", blockId: pBody2Id }],
      [initTok3, { token: initTok3, actor: "win1", blockId: pBody3Id }],
    ]);
    const checkpoints: SavedCheckpoint[] = [];
    const commentIds: string[] = [];
    const judgedDocsByCheckId = new Map<string, Map<string, string>>();
    let openFolderKeepInside = false;
    let otherFolderKeepInside = false;
    let currentFolderId: string | null = openFolder.id;
    let noteDeleted = false;
    const docADeleted = false;
    let docBDeleted = false;
    let docAVersion = 1;
    let lastKnownVersion = "";

    const isNoteWalledOrDeleted = () =>
      noteDeleted ||
      (currentFolderId === openFolder.id && openFolderKeepInside) ||
      (currentFolderId === otherFolder.id && otherFolderKeepInside);

    const safeBodyParagraphs = (w: AtOnceWindow) =>
      w
        .listParagraphs()
        .filter((p) => p.id !== pFactAId && p.id !== pFactBId && p.text.trim().length > 0);

    const readOutside = async (): Promise<AgentAnswer> => {
      if (!outsideAgent) throw new Error("outsideAgent closed");
      return (await outsideAgent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as AgentAnswer;
    };

    const proposeOutside = async (version: string, changes: object[]): Promise<AgentAnswer> => {
      if (!outsideAgent) throw new Error("outsideAgent closed");
      return (await outsideAgent.callTool({
        name: "propose_changes",
        arguments: { mindId, version, changes },
      })) as AgentAnswer;
    };

    const recordCheckJudgedDocs = async () => {
      if (!win1) return;
      const liveDocs = await core.listDocuments();
      const hashById = new Map(liveDocs.map((d) => [d.id, d.contentHash ?? ""]));
      const pm = readMind(win1.client);
      for (const span of claimSpans(pm, null)) {
        const cited = new Map<string, string>();
        if (span.sentence.text.includes(docASecret) && hashById.has(docA.id)) {
          cited.set(docA.id, hashById.get(docA.id) ?? "");
        }
        if (span.sentence.text.includes(docBSecret) && hashById.has(docB.id)) {
          cited.set(docB.id, hashById.get(docB.id) ?? "");
        }
        if (cited.size > 0 && !judgedDocsByCheckId.has(span.check.id)) {
          judgedDocsByCheckId.set(span.check.id, cited);
        }
      }
    };

    const cachedPassageIds = [passageA?.passageId, passageB?.passageId].filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );

    const runStepChecks = async (stepLabel: string) => {
      if (noteDeleted || !win1 || !win2) return;
      const { faults: convFaults, snap } = await checkConvergence(
        seed,
        stepLabel,
        core,
        mindId,
        win1,
        win2,
      );
      faults.push(...convFaults);
      faults.push(...checkWordsPresentOnce(seed, stepLabel, snap, liveTokens));
      faults.push(
        ...(await checkVerdictsTruthful(seed, stepLabel, core, mindId, win1, judgedDocsByCheckId)),
      );
      if (isNoteWalledOrDeleted() && outsideAgent) {
        const forbidden = [noteSecret];
        if (openFolderKeepInside || docADeleted) forbidden.push(docASecret);
        if (openFolderKeepInside || docBDeleted) forbidden.push(docBSecret);
        faults.push(
          ...(await checkAccessBoundaries(
            seed,
            stepLabel,
            outsideAgent,
            mindId,
            lastKnownVersion,
            forbidden,
            snap,
            win1,
          )),
        );
        if (openFolderKeepInside) {
          faults.push(
            ...(await checkStalePassageDenied(seed, stepLabel, outsideAgent, cachedPassageIds, [
              docASecret,
              docBSecret,
            ])),
          );
        }
      }
    };

    // Baseline check so we have live verdicts early and test how later edits affect them.
    const initialRead = await readOutside();
    lastKnownVersion = initialRead.structuredContent?.version ?? "";
    await core.checkMind({ requestId: randomUUID(), mindId, mode: "all" });
    await Promise.all([win1.settled(), win2.settled()]);
    await recordCheckJudgedDocs();
    if (judgedDocsByCheckId.size < 2) {
      faults.push({
        seed,
        step: "initial-check",
        category: "stale-verdict",
        detail: `expected >=2 real verdicts after initial check, got ${judgedDocsByCheckId.size}`,
      });
    }
    await runStepChecks("initial-check");

    // Guarantee coverage of every required category while randomizing order and overlap.
    const mandatoryPool = [
      "overlap-type-both",
      "format-and-table",
      "outside-propose-and-decide",
      "outside-table-overlap",
      "four-way-race",
      "note-ai-overlap",
      "window-undo-redo",
      "undo-after-decide",
      "overlap-check",
      "comments",
      "rename-and-move",
      "checkpoint-save-restore",
      "cited-file-mutate",
      "wall-while-writing",
      "move-to-walled-folder",
      "delete-and-restore",
    ] as const;

    const extraPool = [
      "overlap-type-both",
      "format-and-table",
      "outside-propose-and-decide",
      "window-undo-redo",
      "comments",
      "overlap-check",
    ] as const;

    // Fisher-Yates shuffle mandatory steps with rng, plus 4 extra random steps.
    const schedule: string[] = [...mandatoryPool];
    for (let i = schedule.length - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      const a = schedule[i];
      const b = schedule[j];
      if (a !== undefined && b !== undefined) {
        schedule[i] = b;
        schedule[j] = a;
      }
    }
    for (let i = 0; i < 4; i++) schedule.push(rng.pick(extraPool));

    for (let stepIdx = 0; stepIdx < schedule.length; stepIdx++) {
      const kind = schedule[stepIdx];
      if (!kind) continue;
      const label = `${stepIdx + 1}:${kind}`;
      steps.push(label);

      // Ensure open when step requires an open Note and un-walled when outside program needs initial access.
      if (kind === "overlap-type-both") {
        const paras = safeBodyParagraphs(win1);
        const p1 = paras[0];
        const p2 = paras[1] ?? p1;
        if (p1 && p2) {
          const samePara = rng.next() < 0.5;
          const t1 = nextToken("W1T");
          const t2 = nextToken("W2T");
          win1.goOffline();
          win2.goOffline();
          const ok1 = win1.typeInParagraph(p1.id, ` ${t1}`);
          const ok2 = win2.typeInParagraph(samePara ? p1.id : p2.id, ` ${t2}`);
          await Promise.all([win1.goOnline(), win2.goOnline()]);
          if (ok1) liveTokens.set(t1, { token: t1, actor: "win1", blockId: p1.id });
          if (ok2) {
            liveTokens.set(t2, {
              token: t2,
              actor: "win2",
              blockId: samePara ? p1.id : p2.id,
            });
          }
        }
      } else if (kind === "format-and-table") {
        const paras = safeBodyParagraphs(win1);
        const p = paras[0];
        if (p) win1.formatParagraph(p.id, rng.pick(["bold", "italic"] as const));
        const tables = win1.listTables();
        const tbl = tables[0];
        const cellTok = nextToken("TBL");
        const rowTok = nextToken("ROW");
        if (tbl) {
          win2.goOffline();
          const okCell = win1.editTableCell(tbl.id, 1, 1, ` ${cellTok}`);
          const okRow = win2.addTableRow(tbl.id, [
            `${language === "en" ? "Row" : "行"} ${rowTok}`,
            "500",
          ]);
          await Promise.all([win1.settled(), win2.goOnline()]);
          if (okCell) liveTokens.set(cellTok, { token: cellTok, actor: "win1" });
          if (okRow) liveTokens.set(rowTok, { token: rowTok, actor: "win2" });
        } else {
          const newTblId = win1.insertTable([
            ["ColA", "ColB"],
            [rowTok, cellTok],
          ]);
          await win1.settled();
          if (newTblId) {
            liveTokens.set(rowTok, { token: rowTok, actor: "win1" });
            liveTokens.set(cellTok, { token: cellTok, actor: "win1" });
          }
        }
      } else if (kind === "outside-propose-and-decide") {
        // Test BOTH: a refused stale/conflicting write AND a waiting proposal decided (one or all).
        const wasWalled = openFolderKeepInside;
        if (wasWalled) {
          await core.updateLibraryGroup(openFolder.id, {
            name: openFolder.name,
            description: "Open workspace folder",
            keepInside: false,
          });
          openFolderKeepInside = false;
        }
        if (currentFolderId !== openFolder.id) {
          await core.moveToFolder({ mindIds: [mindId], folderId: openFolder.id });
          currentFolderId = openFolder.id;
        }

        const read = await readOutside();
        const version = read.structuredContent?.version ?? "";
        const markdown = read.structuredContent?.markdown ?? "";
        if (version) lastKnownVersion = version;

        // 1. Force a conflict on one paragraph -> must refuse cleanly with reason and nothing half-done.
        const paras = safeBodyParagraphs(win1);
        const conflictPara = paras[0];
        const conflictName = conflictPara
          ? nameOfParagraph(markdown, uniqueNeedleOf(conflictPara.text))
          : null;
        if (conflictPara && conflictName && version) {
          const userTok = nextToken("CONFL");
          const okU = win1.typeInParagraph(conflictPara.id, ` ${userTok}`);
          await win1.settled();
          if (okU)
            liveTokens.set(userTok, { token: userTok, actor: "win1", blockId: conflictPara.id });
          const snapBeforeRefuse = win1.snapshot();
          const refusedTok = nextToken("REFUSED");
          const refusedAns = await proposeOutside(version, [
            { paragraph: conflictName, text: `Should not land ${refusedTok}.` },
            { paragraph: "¶end+", text: `Half-done check ${refusedTok}B.` },
          ]);
          await win1.settled();
          if (!refusedAns.isError) {
            faults.push({
              seed,
              step: `${label}:conflict`,
              category: "refused-write",
              detail: `expected conflict write on ${conflictName} to be refused, got ${JSON.stringify(refusedAns.structuredContent)}`,
            });
          } else {
            faults.push(
              ...checkRefusedWrite(
                seed,
                `${label}:conflict`,
                refusedAns,
                [refusedTok, `${refusedTok}B`],
                win1.snapshot(),
                snapBeforeRefuse.allText,
              ),
            );
          }
        }

        // 2. Fresh read -> propose a waiting multi-paragraph change OR an append while win2 types elsewhere.
        const read2 = await readOutside();
        const ver2 = read2.structuredContent?.version ?? "";
        const md2 = read2.structuredContent?.markdown ?? "";
        if (ver2) {
          lastKnownVersion = ver2;
          const bodyNow = safeBodyParagraphs(win1);
          const names = bodyNow
            .slice(0, 3)
            .map((p) => ({
              p,
              name: nameOfParagraph(md2, uniqueNeedleOf(p.text)),
            }))
            .filter((x): x is { p: (typeof bodyNow)[number]; name: string } => x.name !== null);

          if (names.length >= 3 && rng.next() < 0.65) {
            // Rewriting 3+ paragraphs triggers a held waiting Proposal so we exercise accept/reject (one & all)!
            const toks = [nextToken("WPROP"), nextToken("WPROP"), nextToken("WPROP")];
            const ans = await proposeOutside(
              ver2,
              names.slice(0, 3).map((item, idx) => ({
                paragraph: item.name,
                text: `${item.p.text} ${toks[idx]}`,
              })),
            );
            await Promise.all([win1.settled(), win2.settled()]);
            if (ans.isError) {
              faults.push(
                ...checkRefusedWrite(seed, `${label}:waiting`, ans, toks, win1.snapshot()),
              );
            } else if (ans.structuredContent?.status === "waiting") {
              const decider = rng.pick([win1, win2] as const);
              const firstOutcome = rng.pick(["accept", "reject"] as const);
              const decidedOne = decider.decideProposals(firstOutcome, "one", 0);
              await Promise.all([win1.settled(), win2.settled()]);
              if (decidedOne === 0) {
                faults.push({
                  seed,
                  step: `${label}:decide-one`,
                  category: "convergence",
                  detail: "expected decideProposals(one) to resolve at least 1 waiting proposal",
                });
              }
              // Decide the remaining waiting proposals from the other window (testing cross-window review).
              const otherDecider = decider === win1 ? win2 : win1;
              const restOutcome = rng.pick(["accept", "reject"] as const);
              otherDecider.decideProposals(restOutcome, "all");
              await Promise.all([win1.settled(), win2.settled()]);
              const afterText = win1.snapshot().acceptedText;
              toks.forEach((tok, idx) => {
                if (afterText.includes(tok)) {
                  liveTokens.set(tok, {
                    token: tok,
                    actor: "outside",
                    blockId: names[idx]?.p.id,
                  });
                }
              });
            } else if (ans.structuredContent?.status === "applied") {
              toks.forEach((tok, idx) => {
                liveTokens.set(tok, {
                  token: tok,
                  actor: "outside",
                  blockId: names[idx]?.p.id,
                });
              });
            }
          } else {
            const propTok = nextToken("AGNT");
            const win2Tok = nextToken("W2BESIDE");
            const pOther = safeBodyParagraphs(win2).at(-1);
            const [ans, okW2] = await Promise.all([
              proposeOutside(ver2, [{ paragraph: "¶end+", text: `${phrases[3]} ${propTok}.` }]),
              Promise.resolve(pOther ? win2.typeInParagraph(pOther.id, ` ${win2Tok}`) : false),
            ]);
            await Promise.all([win1.settled(), win2.settled()]);
            if (okW2 && pOther) {
              liveTokens.set(win2Tok, { token: win2Tok, actor: "win2", blockId: pOther.id });
            }
            if (ans.isError) {
              faults.push(
                ...checkRefusedWrite(seed, `${label}:append`, ans, [propTok], win1.snapshot()),
              );
            } else if (ans.structuredContent?.status === "applied") {
              liveTokens.set(propTok, { token: propTok, actor: "outside" });
            } else {
              const decider = rng.pick([win1, win2] as const);
              const outcome = rng.pick(["accept", "reject"] as const);
              decider.decideProposals(outcome, "all");
              await Promise.all([win1.settled(), win2.settled()]);
              if (outcome === "accept" && win1.snapshot().acceptedText.includes(propTok)) {
                liveTokens.set(propTok, { token: propTok, actor: "outside" });
              }
            }
          }
        }
      } else if (kind === "outside-table-overlap") {
        // Outside program edits a table cell while Window 1 edits a different cell or the same cell!
        if (openFolderKeepInside) {
          await core.updateLibraryGroup(openFolder.id, {
            name: openFolder.name,
            description: "Open workspace folder",
            keepInside: false,
          });
          openFolderKeepInside = false;
        }
        if (currentFolderId !== openFolder.id) {
          await core.moveToFolder({ mindIds: [mindId], folderId: openFolder.id });
          currentFolderId = openFolder.id;
        }
        const readT = await readOutside();
        const verT = readT.structuredContent?.version ?? "";
        const mdT = readT.structuredContent?.markdown ?? "";
        const cellName = nameOfCell(mdT, language === "en" ? "Dredging" : "疏浚");
        const tbl = win1.listTables()[0];
        if (!cellName) {
          faults.push({
            seed,
            step: `${label}:find-cell`,
            category: "convergence",
            detail: `could not find table cell in markdown:\n${mdT.slice(0, 300)}`,
          });
        }
        if (verT && cellName && tbl) {
          lastKnownVersion = verT;
          const agTok = nextToken("AGTBL");
          const w1Tok = nextToken("W1TBL");
          const sameCell = rng.next() < 0.5;
          const [ans, okW1] = await Promise.all([
            proposeOutside(verT, [
              { paragraph: cellName, text: `${language === "en" ? "Dredging" : "疏浚"} ${agTok}` },
            ]),
            Promise.resolve(win1.editTableCell(tbl.id, 1, sameCell ? 0 : 1, ` ${w1Tok}`)),
          ]);
          await Promise.all([win1.settled(), win2.settled()]);
          if (okW1) liveTokens.set(w1Tok, { token: w1Tok, actor: "win1" });
          if (ans.isError) {
            faults.push(
              ...checkRefusedWrite(seed, `${label}:table`, ans, [agTok], win1.snapshot()),
            );
          } else if (ans.structuredContent?.status === "applied") {
            if (win1.snapshot().acceptedText.includes(agTok)) {
              liveTokens.set(agTok, { token: agTok, actor: "outside" });
            }
          } else if (win1.snapshot().pendingProposalIds.length > 0) {
            win2.decideProposals("accept", "all");
            await Promise.all([win1.settled(), win2.settled()]);
            if (win1.snapshot().acceptedText.includes(agTok)) {
              liveTokens.set(agTok, { token: agTok, actor: "outside" });
            }
          }
        }
      } else if (kind === "four-way-race") {
        // Simultaneous 4-way overlap: win1 offline type + win2 offline type + editWithAi + outsideAgent propose!
        if (openFolderKeepInside) {
          await core.updateLibraryGroup(openFolder.id, {
            name: openFolder.name,
            description: "Open workspace folder",
            keepInside: false,
          });
          openFolderKeepInside = false;
        }
        if (currentFolderId !== openFolder.id) {
          await core.moveToFolder({ mindIds: [mindId], folderId: openFolder.id });
          currentFolderId = openFolder.id;
        }
        const read4 = await readOutside();
        const ver4 = read4.structuredContent?.version ?? "";
        const paras = safeBodyParagraphs(win1);
        const p1 = paras[0];
        const p2 = paras[1] ?? p1;
        const p3 = paras[2] ?? p2;
        if (ver4 && p1 && p2 && p3) {
          lastKnownVersion = ver4;
          const t1 = nextToken("R4W1");
          const t2 = nextToken("R4W2");
          const tAi = nextToken("R4AI");
          const tOut = nextToken("R4OUT");
          removalAnswer = "no";
          nextEditReply = `${p3.text} ${tAi}`;
          win1.goOffline();
          win2.goOffline();
          const ok1 = win1.typeInParagraph(p1.id, ` ${t1}`);
          const ok2 = win2.typeInParagraph(p2.id, ` ${t2}`);
          const [editRes, outRes] = await Promise.all([
            core.editWithAi({
              requestId: randomUUID(),
              mindId,
              action: "instruction",
              instruction: "Append status token.",
              text: p3.text,
              from: { blockId: p3.id, offset: 0 },
              to: { blockId: p3.id, offset: p3.text.length },
            }),
            proposeOutside(ver4, [{ paragraph: "¶end+", text: `${phrases[0]} ${tOut}.` }]),
            win1.goOnline(),
            win2.goOnline(),
          ]);
          await Promise.all([win1.settled(), win2.settled()]);
          if (ok1) liveTokens.set(t1, { token: t1, actor: "win1", blockId: p1.id });
          if (ok2) liveTokens.set(t2, { token: t2, actor: "win2", blockId: p2.id });
          if (outRes.isError) {
            faults.push(
              ...checkRefusedWrite(seed, `${label}:out`, outRes, [tOut], win1.snapshot()),
            );
          } else if (outRes.structuredContent?.status === "applied") {
            liveTokens.set(tOut, { token: tOut, actor: "outside" });
          }
          if (editRes.kind === "proposed" || win1.snapshot().pendingProposalIds.length > 0) {
            win1.decideProposals("accept", "all");
            await Promise.all([win1.settled(), win2.settled()]);
            if (win1.snapshot().acceptedText.includes(tAi)) {
              liveTokens.set(tAi, { token: tAi, actor: "ai", blockId: p3.id });
            }
            if (win1.snapshot().acceptedText.includes(tOut)) {
              liveTokens.set(tOut, { token: tOut, actor: "outside" });
            }
          }
        }
      } else if (kind === "undo-after-decide") {
        // Window 1 accepts or rejects a waiting editWithAi proposal while Window 2 types elsewhere,
        // then Window 1 presses Undo -> must restore the proposal decision without losing Window 2's typing!
        const paras = safeBodyParagraphs(win1);
        const target = paras.at(-1);
        const other = paras[0];
        if (target && other && target.id !== other.id) {
          const propTok = nextToken("UADP");
          const w2Tok = nextToken("UADW2");
          removalAnswer = "no";
          nextEditReply = `${target.text} ${propTok}`;
          const res = await core.editWithAi({
            requestId: randomUUID(),
            mindId,
            action: "instruction",
            instruction: "Add review token.",
            text: target.text,
            from: { blockId: target.id, offset: 0 },
            to: { blockId: target.id, offset: target.text.length },
          });
          await Promise.all([win1.settled(), win2.settled()]);
          if (res.kind === "proposed" && win1.snapshot().pendingProposalIds.length > 0) {
            const decided = win1.decideProposals("accept", "all");
            await Promise.all([win1.settled(), win2.settled()]);
            const ok2 = win2.typeInParagraph(other.id, ` ${w2Tok}`);
            await Promise.all([win1.settled(), win2.settled()]);
            if (ok2) liveTokens.set(w2Tok, { token: w2Tok, actor: "win2", blockId: other.id });
            if (decided > 0) {
              win1.undo();
              await Promise.all([win1.settled(), win2.settled()]);
              const afterUndo = win1.snapshot();
              if (countOccurrences(afterUndo.acceptedText, w2Tok) !== 1) {
                faults.push({
                  seed,
                  step: `${label}:undo-decide`,
                  category: "undo-isolation",
                  detail: `undoing accept in win1 harmed win2 token ${w2Tok}`,
                });
              }
              // Cleanly reject the restored waiting proposal so it doesn't stay dangling.
              if (afterUndo.pendingProposalIds.length > 0) {
                win1.decideProposals("reject", "all");
                await Promise.all([win1.settled(), win2.settled()]);
              }
            }
          }
        }
      } else if (kind === "move-to-walled-folder") {
        // Set otherFolder keepInside=true and move the Note into it while outsideAgent attempts to read/write!
        if (!otherFolderKeepInside) {
          await core.updateLibraryGroup(otherFolder.id, {
            name: otherFolder.name,
            description: "Walled archive folder",
            keepInside: true,
          });
          otherFolderKeepInside = true;
        }
        const beforeMove =
          currentFolderId === openFolder.id && !openFolderKeepInside ? await readOutside() : null;
        const verM = beforeMove?.structuredContent?.version ?? lastKnownVersion;
        if (verM) lastKnownVersion = verM;
        const raceTok = nextToken("MOVWALL");
        const [, writeAns] = await Promise.all([
          core.moveToFolder({ mindIds: [mindId], folderId: otherFolder.id }),
          proposeOutside(verM, [{ paragraph: "¶end+", text: `Move wall race ${raceTok}.` }]),
        ]);
        currentFolderId = otherFolder.id;
        await Promise.all([win1.settled(), win2.settled()]);
        if (writeAns.isError) {
          faults.push(
            ...checkRefusedWrite(seed, `${label}:move-wall`, writeAns, [raceTok], win1.snapshot()),
          );
        } else if (writeAns.structuredContent?.status === "applied") {
          liveTokens.set(raceTok, { token: raceTok, actor: "outside" });
        } else if (win1.snapshot().pendingProposalIds.length > 0) {
          win1.decideProposals("reject", "all");
          await Promise.all([win1.settled(), win2.settled()]);
        }
      } else if (kind === "note-ai-overlap") {
        // Overlap Note's own AI (editWithAi + askInNote) with Window 1 & Window 2 typing!
        const paras = safeBodyParagraphs(win1);
        const target = paras.at(-1);
        const other = paras[0];
        if (target && other && target.id !== other.id) {
          const aiTok = nextToken("EDAI");
          const w2Tok = nextToken("W2AI");
          removalAnswer = "no"; // Hold as waiting proposal so we also exercise accept/reject on AI edits!
          nextEditReply = `${target.text} ${aiTok}`;
          const [editRes, okW2] = await Promise.all([
            core.editWithAi({
              requestId: randomUUID(),
              mindId,
              action: "instruction",
              instruction: "Append a short note.",
              text: target.text,
              from: { blockId: target.id, offset: 0 },
              to: { blockId: target.id, offset: target.text.length },
            }),
            Promise.resolve(win2.typeInParagraph(other.id, ` ${w2Tok}`)),
          ]);
          await Promise.all([win1.settled(), win2.settled()]);
          if (okW2) liveTokens.set(w2Tok, { token: w2Tok, actor: "win2", blockId: other.id });
          if (editRes.kind === "proposed") {
            const decider = rng.pick([win1, win2] as const);
            const outcome = rng.pick(["accept", "reject"] as const);
            decider.decideProposals(outcome, "all");
            await Promise.all([win1.settled(), win2.settled()]);
            if (outcome === "accept" && win1.snapshot().acceptedText.includes(aiTok)) {
              liveTokens.set(aiTok, { token: aiTok, actor: "ai", blockId: target.id });
            }
          }
        }

        // Also run a Note conversation turn via core.askInNote overlapping with win1 typing.
        if (!isNoteWalledOrDeleted()) {
          const convTok = nextToken("CONVAI");
          const w1Tok = nextToken("W1CONV");
          let convLanded = false;
          noteAiAction = async (agent) => {
            const r = (await agent.callTool({
              name: "read_mind",
              arguments: { mindId, named: true },
            })) as AgentAnswer;
            const v = r.structuredContent?.version ?? "";
            if (!v) return;
            const w = (await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId,
                version: v,
                changes: [{ paragraph: "¶end+", text: `${phrases[4]} ${convTok}.` }],
              },
            })) as AgentAnswer;
            if (!w.isError && w.structuredContent?.status === "applied") convLanded = true;
          };
          const turn = await core.askInNote({
            mindId,
            pairingId: noteAiPairing.id,
            words: language === "en" ? "Add a short closing line." : "补充一句简短结语。",
          });
          const p1 = safeBodyParagraphs(win1)[0];
          const okW1 = p1 ? win1.typeInParagraph(p1.id, ` ${w1Tok}`) : false;
          if (turn.kind === "started" || turn.kind === "sent") {
            await waitTurnEnded(core, turn, events);
          }
          noteAiAction = null;
          await Promise.all([win1.settled(), win2.settled()]);
          if (okW1 && p1) liveTokens.set(w1Tok, { token: w1Tok, actor: "win1", blockId: p1.id });
          if (convLanded && win1.snapshot().acceptedText.includes(convTok)) {
            liveTokens.set(convTok, { token: convTok, actor: "ai" });
          } else {
            // If waiting, resolve it cleanly.
            if (win1.snapshot().pendingProposalIds.length > 0) {
              win1.decideProposals("accept", "all");
              await Promise.all([win1.settled(), win2.settled()]);
              if (win1.snapshot().acceptedText.includes(convTok)) {
                liveTokens.set(convTok, { token: convTok, actor: "ai" });
              }
            }
          }
        }
      } else if (kind === "window-undo-redo") {
        // Invariant 3: Undo in Window 1 takes back ONLY Window 1's step, never Window 2's!
        // Covers three sub-cases randomly: different paragraph, same paragraph, and new paragraph that W2 also typed into.
        const mode = rng.pick(["diff-para", "same-para", "new-para-shared"] as const);
        const paras = safeBodyParagraphs(win1);
        const p1 = paras[0];
        const p2 = paras[1] ?? paras[0];
        if (mode === "new-para-shared") {
          const u1Tok = nextToken("U1NEW");
          const u2Tok = nextToken("U2INNEW");
          const newId = win1.appendParagraph(`${phrases[0]} ${u1Tok}`);
          await Promise.all([win1.settled(), win2.settled()]);
          const ok2 = win2.typeInParagraph(newId, ` ${u2Tok}`);
          await Promise.all([win1.settled(), win2.settled()]);
          if (ok2) {
            liveTokens.set(u1Tok, { token: u1Tok, actor: "win1", blockId: newId });
            liveTokens.set(u2Tok, { token: u2Tok, actor: "win2", blockId: newId });
            // Because W2 typed into the block W1 created, keepOthersWords drops W1's block-insert step
            // so Undo in W1 MUST NOT delete W2's words!
            win1.undo();
            await Promise.all([win1.settled(), win2.settled()]);
            const after = win1.snapshot();
            if (countOccurrences(after.acceptedText, u2Tok) !== 1) {
              faults.push({
                seed,
                step: `${label}:new-para-shared`,
                category: "undo-isolation",
                detail: `win1.undo() deleted win2 token ${u2Tok} typed inside win1's new paragraph`,
              });
            }
            // Note: u1Tok might still be there because the block-insert step was dropped by guardOthersWords;
            // if an earlier step was undone instead, drop any undone token from liveTokens.
            for (const [k] of [...liveTokens]) {
              if (k !== u2Tok && !after.acceptedText.includes(k)) liveTokens.delete(k);
            }
          }
        } else if (p1 && p2) {
          const target2 = mode === "same-para" ? p1 : p2;
          const u1Tok = nextToken("U1");
          const u2Tok = nextToken("U2");
          const ok1 = win1.typeInParagraph(p1.id, ` ${u1Tok}`);
          await win1.settled();
          const ok2 = win2.typeInParagraph(target2.id, ` ${u2Tok}`);
          await Promise.all([win1.settled(), win2.settled()]);

          if (ok1 && ok2) {
            liveTokens.set(u2Tok, { token: u2Tok, actor: "win2", blockId: target2.id });
            const undone = win1.undo();
            await Promise.all([win1.settled(), win2.settled()]);
            const afterUndo = win1.snapshot();
            if (!undone || countOccurrences(afterUndo.acceptedText, u1Tok) !== 0) {
              faults.push({
                seed,
                step: `${label}:undo-${mode}`,
                category: "undo-isolation",
                detail: `win1.undo() did not take back win1 token ${u1Tok} (undone=${String(undone)})`,
              });
            }
            if (countOccurrences(afterUndo.acceptedText, u2Tok) !== 1) {
              faults.push({
                seed,
                step: `${label}:undo-${mode}`,
                category: "undo-isolation",
                detail: `win1.undo() harmed win2 token ${u2Tok} (count=${countOccurrences(afterUndo.acceptedText, u2Tok)})`,
              });
            }
            if (rng.next() < 0.6) {
              const redone = win1.redo();
              await Promise.all([win1.settled(), win2.settled()]);
              const afterRedo = win1.snapshot();
              if (!redone || countOccurrences(afterRedo.acceptedText, u1Tok) !== 1) {
                faults.push({
                  seed,
                  step: `${label}:redo-${mode}`,
                  category: "undo-isolation",
                  detail: `win1.redo() did not restore win1 token ${u1Tok}`,
                });
              } else {
                liveTokens.set(u1Tok, { token: u1Tok, actor: "win1", blockId: p1.id });
              }
              if (countOccurrences(afterRedo.acceptedText, u2Tok) !== 1) {
                faults.push({
                  seed,
                  step: `${label}:redo-${mode}`,
                  category: "undo-isolation",
                  detail: `win1.redo() harmed win2 token ${u2Tok}`,
                });
              }
            }
          }
        }
      } else if (kind === "overlap-check") {
        // Start a Check, pause mid-flight, edit the checked sentence from Window 1 while Check runs!
        let releaseCheck: (() => void) | null = null;
        let checkEntered: (() => void) | null = null;
        let reachedFlag = false;
        const entered = new Promise<void>((r) => {
          checkEntered = r;
        });
        const until = new Promise<void>((r) => {
          releaseCheck = r;
        });
        nextCheckPause = {
          until,
          reached: () => {
            reachedFlag = true;
            checkEntered?.();
          },
        };

        const checkPromise = core.checkMind({
          requestId: randomUUID(),
          mindId,
          mode: "all",
        });

        // Race against entered or check finishing quickly (if nothing needed recheck).
        await Promise.race([entered, checkPromise]);
        if (reachedFlag) {
          const midAction = rng.pick(["edit-sentence", "mutate-doc", "delete-doc"] as const);
          if (midAction === "edit-sentence") {
            const editTok = nextToken("MIDCHK");
            const okEdit = win1.typeInParagraph(pFactAId, ` ${editTok}`);
            await win1.settled();
            if (okEdit)
              liveTokens.set(editTok, { token: editTok, actor: "win1", blockId: pFactAId });
          } else if (midAction === "mutate-doc" && !docADeleted) {
            docAVersion += 1;
            checkPlans[factA] = {
              verdict: "unsupported",
              says: "Updated source no longer matches.",
            };
            const updatedA =
              language === "en"
                ? `Berth capacity changed to 210 vessels per quarter (${docASecret}V${docAVersion}).`
                : `季度泊位吞吐量变更为210艘次（${docASecret}V${docAVersion}）。`;
            await writeSourceFile(sourcesDir, "HarbourStats.md", `# Stats\n\n${updatedA}\n`);
            await core.reconcileDocuments();
            await waitForProcessing(core, [docA.id]);
          } else if (midAction === "delete-doc" && !docBDeleted) {
            await core.deleteDocument(docB.id);
            docBDeleted = true;
            checkPlans[factB] = { verdict: "unsupported", says: "Source document removed." };
          }
        }
        nextCheckPause = null;
        (releaseCheck as (() => void) | null)?.();
        await checkPromise;
        await Promise.all([win1.settled(), win2.settled()]);
        await recordCheckJudgedDocs();
      } else if (kind === "comments") {
        const paras = safeBodyParagraphs(win1);
        const p1 = paras[0];
        const p2 = paras[1] ?? p1;
        if (p1 && p2) {
          const c1Id = `c-${randomUUID().slice(0, 8)}`;
          const c2Id = `c-${randomUUID().slice(0, 8)}`;
          const c1: MindComment = {
            id: c1Id,
            author: null,
            createdAt: "2026-10-03T10:00:00Z",
            text: `Comment from W1 ${nextToken("CMT")}`,
            resolvedAt: null,
            replies: [],
          };
          const c2: MindComment = {
            id: c2Id,
            author: null,
            createdAt: "2026-10-03T10:00:05Z",
            text: `Comment from W2 ${nextToken("CMT")}`,
            resolvedAt: null,
            replies: [],
          };
          win1.goOffline();
          win2.goOffline();
          if (win1.addComment(p1.id, c1)) commentIds.push(c1Id);
          if (win2.addComment(p2.id, c2)) commentIds.push(c2Id);
          await Promise.all([win1.goOnline(), win2.goOnline()]);

          // Reply from the opposite window and resolve/delete an older comment.
          win2.replyComment(c1Id, "Reply from W2", "2026-10-03T10:01:00Z");
          win1.resolveComment(c2Id, "2026-10-03T10:01:05Z");
          if (commentIds.length > 3) {
            const old = commentIds.shift();
            if (old) win2.deleteComment(old);
          }
          await Promise.all([win1.settled(), win2.settled()]);
        }
      } else if (kind === "rename-and-move") {
        const newTitle = `${language === "en" ? "Memo" : "备忘"} ${nextToken("TITLE")}`;
        const targetFolder: string =
          currentFolderId === openFolder.id ? otherFolder.id : openFolder.id;
        const p = safeBodyParagraphs(win1)[0];
        const tok = nextToken("MOV");
        const [, , okType] = await Promise.all([
          core.renameMind(mindId, newTitle),
          core.moveToFolder({ mindIds: [mindId], folderId: targetFolder }),
          Promise.resolve(p ? win1.typeInParagraph(p.id, ` ${tok}`) : false),
        ]);
        currentFolderId = targetFolder;
        await Promise.all([win1.settled(), win2.settled()]);
        if (okType && p) liveTokens.set(tok, { token: tok, actor: "win1", blockId: p.id });
      } else if (kind === "checkpoint-save-restore") {
        // Save a checkpoint, write a temporary token + comment, also have win2 offline-type
        // during restoreCheckpoint, and try an outsideAgent write using the pre-checkpoint version!
        const cp = await core.saveCheckpoint(mindId, "accept");
        checkpoints.push({ id: cp.id, liveTokens: new Map(liveTokens) });

        const paras = safeBodyParagraphs(win1);
        const p = paras[0];
        const p2 = paras[1] ?? p;
        const tempTok = nextToken("PRECP");
        if (p) {
          win1.typeInParagraph(p.id, ` ${tempTok}`);
          await win1.settled();
        }
        // Read version AFTER tempTok so restoring the checkpoint makes this version genuinely stale!
        const preCpRead = !isNoteWalledOrDeleted() ? await readOutside() : null;
        const preCpVer = preCpRead?.structuredContent?.version ?? "";
        // Add a post-checkpoint comment from win1: restoring a checkpoint must preserve later comment work!
        const postCpCommentId = `cp-cmt-${randomUUID().slice(0, 8)}`;
        if (p) {
          win1.addComment(p.id, {
            id: postCpCommentId,
            author: null,
            createdAt: "2026-10-03T11:00:00Z",
            text: `Later comment ${nextToken("CPCMT")}`,
            resolvedAt: null,
            replies: [],
          });
          await win1.settled();
        }

        const restoreTarget = checkpoints.at(-1);
        if (!restoreTarget) continue;
        // Optionally overlap offline win2 typing with restoreCheckpoint.
        const offlineDuringCp = rng.next() < 0.5 && p2 != null;
        const offlineTok = nextToken("CPW2");
        if (offlineDuringCp && p2) {
          win2.goOffline();
          win2.typeInParagraph(p2.id, ` ${offlineTok}`);
        }
        await core.restoreCheckpoint(mindId, restoreTarget.id);
        if (offlineDuringCp) await win2.goOnline();
        await Promise.all([win1.settled(), win2.settled()]);

        // Oracle rolls back liveTokens to the checkpoint's snapshot (plus any offline W2 typing that merged in).
        liveTokens.clear();
        for (const [k, v] of restoreTarget.liveTokens) liveTokens.set(k, v);
        if (offlineDuringCp && win1.snapshot().acceptedText.includes(offlineTok)) {
          liveTokens.set(offlineTok, { token: offlineTok, actor: "win2" });
        }
        // Pre-checkpoint token written before restore must be gone.
        if (win1.snapshot().acceptedText.includes(tempTok)) {
          faults.push({
            seed,
            step: label,
            category: "convergence",
            detail: `checkpoint restore did not revert post-checkpoint token ${tempTok}`,
          });
        }
        // Post-checkpoint comment must still be present in both windows!
        if (
          p &&
          (!win1.snapshot().comments.some((c) => c.id === postCpCommentId) ||
            !win2.snapshot().comments.some((c) => c.id === postCpCommentId))
        ) {
          faults.push({
            seed,
            step: `${label}:comment-preserve`,
            category: "convergence",
            detail: `checkpoint restore lost post-checkpoint comment ${postCpCommentId}`,
          });
        }
        // Pre-restore version targeting the reverted paragraph must be refused cleanly.
        if (preCpVer && !isNoteWalledOrDeleted() && p) {
          const staleTok = nextToken("STALECP");
          const preMd = preCpRead?.structuredContent?.markdown ?? "";
          const pName = nameOfParagraph(preMd, tempTok);
          if (pName) {
            const snapBeforeStale = win1.snapshot();
            const staleAns = await proposeOutside(preCpVer, [
              { paragraph: pName, text: `Should not overwrite after CP ${staleTok}.` },
            ]);
            await Promise.all([win1.settled(), win2.settled()]);
            if (!staleAns.isError) {
              faults.push({
                seed,
                step: `${label}:stale-ver`,
                category: "refused-write",
                detail: `expected pre-restore write on ${pName} to be refused after checkpoint restore`,
              });
            } else {
              faults.push(
                ...checkRefusedWrite(
                  seed,
                  `${label}:stale-ver`,
                  staleAns,
                  [staleTok],
                  win1.snapshot(),
                  snapBeforeStale.allText,
                ),
              );
            }
          }
        }
      } else if (kind === "cited-file-mutate") {
        // Mutate docA's file content OR delete docB -> existing standing verdicts for that doc must go stale!
        if (rng.next() < 0.5 && !docADeleted) {
          docAVersion += 1;
          checkPlans[factA] = { verdict: "unsupported", says: "Updated source no longer matches." };
          const updatedA =
            language === "en"
              ? `Berth capacity dropped to 190 vessels per quarter (${docASecret}V${docAVersion}).`
              : `季度泊位吞吐量降至190艘次（${docASecret}V${docAVersion}）。`;
          await writeSourceFile(sourcesDir, "HarbourStats.md", `# Stats\n\n${updatedA}\n`);
          await core.reconcileDocuments();
          await waitForProcessing(core, [docA.id]);
        } else if (!docBDeleted) {
          await core.deleteDocument(docB.id);
          docBDeleted = true;
          checkPlans[factB] = { verdict: "unsupported", says: "Source document removed." };
        } else {
          await core.restore([{ kind: "document", id: docB.id }]);
          docBDeleted = false;
          checkPlans[factB] = {
            verdict: "supported",
            quote: factB,
            says: "Confirmed in BudgetSheet.",
          };
        }
      } else if (kind === "wall-while-writing") {
        // Place Note in openFolder, make sure openFolder is open, read version, then RACE
        // setting openFolder keepInside=true against outsideAgent.propose_changes!
        if (currentFolderId !== openFolder.id) {
          await core.moveToFolder({ mindIds: [mindId], folderId: openFolder.id });
          currentFolderId = openFolder.id;
        }
        if (openFolderKeepInside) {
          await core.updateLibraryGroup(openFolder.id, {
            name: openFolder.name,
            description: "Open workspace folder",
            keepInside: false,
          });
          openFolderKeepInside = false;
        }
        const beforeWallRead = await readOutside();
        const ver = beforeWallRead.structuredContent?.version ?? lastKnownVersion;
        if (ver) lastKnownVersion = ver;
        const raceTok = nextToken("WALLRACE");

        const [, writeAns] = await Promise.all([
          core.updateLibraryGroup(openFolder.id, {
            name: openFolder.name,
            description: "Now kept inside",
            keepInside: true,
          }),
          proposeOutside(ver, [{ paragraph: "¶end+", text: `Wall race ${raceTok}.` }]),
        ]);
        openFolderKeepInside = true;
        await Promise.all([win1.settled(), win2.settled()]);

        if (writeAns.isError) {
          faults.push(
            ...checkRefusedWrite(seed, `${label}:race`, writeAns, [raceTok], win1.snapshot()),
          );
        } else if (writeAns.structuredContent?.status === "applied") {
          liveTokens.set(raceTok, { token: raceTok, actor: "outside" });
        } else if (win1.snapshot().pendingProposalIds.length > 0) {
          win1.decideProposals("reject", "all");
          await Promise.all([win1.settled(), win2.settled()]);
        }
        // runStepChecks right after will run full checkAccessBoundaries now that openFolderKeepInside=true!
      } else if (kind === "delete-and-restore") {
        // Save pre-delete snapshot, delete Note, assert outside program cannot read/write it, then restore!
        const snapBeforeDelete = win1.snapshot();
        await core.deleteMind(mindId);
        noteDeleted = true;

        // While deleted, outside program must be refused and leak nothing.
        faults.push(
          ...(await checkAccessBoundaries(
            seed,
            `${label}:while-deleted`,
            outsideAgent,
            mindId,
            lastKnownVersion,
            [noteSecret],
            snapBeforeDelete,
            win1,
          )),
        );

        // Close old window copies (as tabs closing on delete do), restore Note, reopen both windows!
        win1.close();
        win2.close();
        await core.restore([{ kind: "mind", id: mindId }]);
        noteDeleted = false;
        win1 = await openAtOnceWindow(core, mindId, "win1");
        win2 = await openAtOnceWindow(core, mindId, "win2");
        await Promise.all([win1.settled(), win2.settled()]);
      }

      await runStepChecks(label);
    }

    // Final convergence + fresh-start verification from disk!
    const { snap: finalSnap } = await checkConvergence(seed, "final", core, mindId, win1, win2);
    win1.close();
    win2.close();
    win1 = null;
    win2 = null;
    await outsideAgent.close();
    outsideAgent = null;
    await core.close();

    faults.push(...(await checkFreshStart(seed, "final-fresh-start", dataDir, mindId, finalSnap)));
    return { seed, language, steps, faults };
  } finally {
    win1?.close();
    win2?.close();
    if (outsideAgent) await outsideAgent.close();
    await core.close();
  }
}
