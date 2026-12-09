/**
 * Conflicting Documents rule and code confirmation for own-AI Checks (#4299):
 *
 * - `ownCheck.ts` instructs the AI that when one Document states a sentence and another states
 *   otherwise for the same subject, it is contradicted (never plain supported), reading already-given
 *   Passages for one that says otherwise with no added search, with no `change` suggested when
 *   nothing tells which is right, and with the dated newer Document exception (#548).
 * - Code confirmation in `outsideResult.ts` / `judgedOutside.ts` promotes any result returned as
 *   `supported` with a confirmed `otherwise` quote to `contradicted` (Needs a look) with no `change`.
 * - Preloaded Passages hand over Passages from both Documents (in English and Chinese) without any
 *   extra search on both whole-Note Check and one-sentence Check.
 */
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { howToJudge } from "../../src/core/agents/ownCheck";
import { judgingRules } from "../../src/core/answers/checks/prompt";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

const MANUAL_EN = [
  "# Berth 4 Shore-Power Upgrade — Operations Manual",
  "",
  "The Berth 4 shore-power upgrade cost £3.1 million and was completed on schedule.",
].join("\n");

const AUDIT_EN = [
  "# Berth 4 Shore-Power Upgrade — Audit Report",
  "",
  "The Berth 4 shore-power upgrade cost £2.4 million and finished three months early.",
].join("\n");

const MANUAL_ZH = [
  "# 4号泊位岸电改造 — 运营手册",
  "",
  "4号泊位岸电改造项目耗资310万英镑，按计划如期完工。",
].join("\n");

const AUDIT_ZH = [
  "# 4号泊位岸电改造 — 独立审计报告",
  "",
  "4号泊位岸电改造项目耗资240万英镑，并提前三个月完工。",
].join("\n");

const CLAIM_EN =
  "The Berth 4 shore-power upgrade cost £2.4 million and finished three months early.";
const CLAIM_ZH = "4号泊位岸电改造项目耗资240万英镑，并提前三个月完工。";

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

interface CheckTaskPayload {
  task: string;
  sentences: { n: number; text: string; passages?: string[]; cited?: string[] }[];
  passages: { ref: string; document: string; documentId: string; text: string }[];
  how: string;
}

const firstHandleOf = (text: string, needle: string): string => {
  const matches = [...text.matchAll(/\[:\d+\.\d+[a-z]{2}\]/g)];
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    if (!m) continue;
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1]?.index ?? text.length) : text.length;
    if (text.slice(start, end).includes(needle)) return m[0];
  }
  throw new Error(`Handle not found for "${needle}" in passage: ${text}`);
};

function makeRunner(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  status: OwnAiStatus = { kind: "ready" },
) {
  const adapter: OwnAiRunner = {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => true,
    status: async () => status,
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      return await act(agent, request);
    },
  };
  return adapter;
}

describe("conflicting Documents in own-AI Check (#4299)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  // protects=own-AI check rules tell the model that two Documents disagreeing on the same subject is contradicted (never plain supported), with the dated-amendment exception, no added search, and no change suggested, while leaving the frozen in-app prompt unchanged; fails_when=the rule is missing from howToJudge or leaks into judgingRules
  it("carries the conflicting-Documents rule in ownCheck without changing judgingRules", () => {
    for (const how of [howToJudge(null, true, false), howToJudge("folder-1", false, false)]) {
      expect(how).toContain("unless another given Passage says otherwise");
      expect(how).toContain(
        "when one Document states the sentence and another states otherwise for the same subject",
      );
      expect(how).toContain("with no added search");
      expect(how).toContain("unless a dated newer Document updates the older one");
      expect(how).toContain("disagree with nothing telling which Document is right");
    }
    expect(howToJudge(null, true, false)).toContain(
      "after reading the sentence's other given Passages for one that says otherwise (with no added search)",
    );
    expect(judgingRules()).not.toContain("unless another given Passage says otherwise");
    expect(judgingRules()).not.toContain("unless a dated newer Document updates the older one");
  });

  // protects=when the AI returns verdict supported with a confirmed quote under otherwise, code confirmation lands it as contradicted (needs a look) with both quotes and no change; plain supported without otherwise stays supported; both Documents arrive preloaded in en and zh-CN; fails_when=supported with otherwise lands as supported or keeps a change
  it("promotes supported + confirmed otherwise to contradicted (needs a look) with no change in en and zh-CN", async () => {
    let mode: "promote-en" | "plain-en" | "promote-zh" = "promote-en";
    let auditIdEn = "";
    let manualIdEn = "";
    let auditIdZh = "";
    let manualIdZh = "";

    const ownAi = makeRunner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const task = structured<CheckTaskPayload>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const sentence = task.sentences[0];
      if (!sentence) throw new Error("Missing sentence in task");

      if (mode === "promote-en") {
        const auditPassage = task.passages.find((p) => p.documentId === auditIdEn);
        const manualPassage = task.passages.find((p) => p.documentId === manualIdEn);
        expect(auditPassage, "en preloaded task should include Audit Report").toBeDefined();
        expect(manualPassage, "en preloaded task should include Operations Manual").toBeDefined();
        if (!auditPassage || !manualPassage) throw new Error("Missing en passages");
        const auditHandle = firstHandleOf(auditPassage.text, "£2.4 million");
        const manualHandle = firstHandleOf(manualPassage.text, "£3.1 million");
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: task.task,
              results: [
                {
                  n: sentence.n,
                  verdict: "supported",
                  cites: [auditHandle],
                  otherwise: [manualHandle],
                  explanation:
                    "The Audit Report states £2.4 million while the Operations Manual states £3.1 million.",
                  change: { replace: "£2.4 million", with: "£3.1 million" },
                },
              ],
            },
          }),
        );
      } else if (mode === "plain-en") {
        const auditPassage = task.passages.find((p) => p.documentId === auditIdEn);
        if (!auditPassage) throw new Error("Missing audit passage");
        const auditHandle = firstHandleOf(auditPassage.text, "£2.4 million");
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: task.task,
              results: [
                {
                  n: sentence.n,
                  verdict: "supported",
                  cites: [auditHandle],
                  explanation: "The Audit Report states £2.4 million.",
                },
              ],
            },
          }),
        );
      } else {
        const auditPassage = task.passages.find((p) => p.documentId === auditIdZh);
        const manualPassage = task.passages.find((p) => p.documentId === manualIdZh);
        expect(auditPassage, "zh preloaded task should include 审计报告").toBeDefined();
        expect(manualPassage, "zh preloaded task should include 运营手册").toBeDefined();
        if (!auditPassage || !manualPassage) throw new Error("Missing zh passages");
        const auditHandle = firstHandleOf(auditPassage.text, "240万英镑");
        const manualHandle = firstHandleOf(manualPassage.text, "310万英镑");
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: task.task,
              results: [
                {
                  n: sentence.n,
                  verdict: "supported",
                  cites: [auditHandle, manualHandle],
                  otherwise: [manualHandle],
                  explanation: "审计报告称耗资240万英镑，但运营手册称耗资310万英镑。",
                },
              ],
            },
          }),
        );
      }
      return { kind: "finished", reply: "Checked." };
    });

    const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
    const started = await startAgentsCore(
      checkingModel({}, []),
      { canvasFiles, ownAi },
      { modelSetUp: false },
    );
    const { core } = started;
    const sources = await createSourceFolder();
    const [manualEn, auditEn, manualZh, auditZh] = await addAndProcess(core, [
      await writeSourceFile(sources, "Operations-Manual.md", MANUAL_EN),
      await writeSourceFile(sources, "Audit-Report.md", AUDIT_EN),
      await writeSourceFile(sources, "运营手册.md", MANUAL_ZH),
      await writeSourceFile(sources, "审计报告.md", AUDIT_ZH),
    ]);
    if (!manualEn || !auditEn || !manualZh || !auditZh) {
      throw new Error("Documents were not added.");
    }
    manualIdEn = manualEn.id;
    auditIdEn = auditEn.id;
    manualIdZh = manualZh.id;
    auditIdZh = auditZh.id;

    const folderEn = await core.createLibraryGroup({ name: "Harbor EN", description: "EN" });
    const folderZh = await core.createLibraryGroup({ name: "港口 ZH", description: "ZH" });
    await core.assignDocumentGroup(manualEn.id, folderEn.id);
    await core.assignDocumentGroup(auditEn.id, folderEn.id);
    await core.assignDocumentGroup(manualZh.id, folderZh.id);
    await core.assignDocumentGroup(auditZh.id, folderZh.id);
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folderEn.id, folderZh.id],
      propose: false,
    });

    const runWholeCheck = async (mindId: string) => {
      let doneResolve!: () => void;
      const done = new Promise<void>((resolve) => {
        doneResolve = resolve;
      });
      const unsub = core.on("agents.ownCheck", (ev) => {
        if (ev.mindId === mindId) doneResolve();
      });
      try {
        const start = await core.checkWithOwnAi(mindId);
        expect(start, JSON.stringify(start)).toMatchObject({ kind: "started" });
        await done;
      } finally {
        unsub();
      }
    };

    // Case 1 (en): supported + confirmed otherwise (with bogus change) -> contradicted, no change
    mode = "promote-en";
    const mind1 = await core.createMind({ title: "Conflict EN 1", folderId: folderEn.id });
    const client1 = await connectToMind(core, mind1.id);
    writeMind(client1, [note(CLAIM_EN)]);
    await client1.settled();
    await runWholeCheck(mind1.id);

    const spans1 = claimSpans(readMind(client1), null);
    expect(spans1).toHaveLength(1);
    const check1 = spans1[0]?.check;
    expect(check1?.state).toBe("contradicted");
    expect(check1?.says).toContain("£2.4 million");
    expect(check1?.says).toContain("£3.1 million");
    expect(check1?.otherwise).toEqual([
      "The Berth 4 shore-power upgrade cost £3.1 million and was completed on schedule.",
    ]);
    expect(check1?.change).toBeUndefined();
    expect(check1?.parts?.[0]?.evidence.map((e) => e.documentId)).toEqual([
      auditEn.id,
      manualEn.id,
    ]);

    // Case 2 (en): plain supported without otherwise stays supported
    mode = "plain-en";
    const mind2 = await core.createMind({ title: "Conflict EN 2", folderId: folderEn.id });
    const client2 = await connectToMind(core, mind2.id);
    writeMind(client2, [note(CLAIM_EN)]);
    await client2.settled();
    await runWholeCheck(mind2.id);

    const spans2 = claimSpans(readMind(client2), null);
    expect(spans2[0]?.check.state).toBe("supported");
    expect(spans2[0]?.check.otherwise).toBeUndefined();

    // Case 3 (zh-CN): one-sentence Check via core.checkSentences also preloads both Docs and promotes supported + otherwise
    mode = "promote-zh";
    const mindZh = await core.createMind({ title: "岸电改造核对", folderId: folderZh.id });
    const clientZh = await connectToMind(core, mindZh.id);
    writeMind(clientZh, [note(CLAIM_ZH)]);
    await clientZh.settled();
    const firstBlock = readMind(clientZh).child(0);
    const blockId = String(firstBlock.attrs.id ?? "");
    const single = await core.checkSentences({
      requestId: "req-conflict-zh",
      mindId: mindZh.id,
      from: { blockId, offset: 0 },
      to: { blockId, offset: CLAIM_ZH.length },
      action: "check-against-documents",
    });
    expect(single.kind).toBe("checked");

    const spansZh = claimSpans(readMind(clientZh), null);
    expect(spansZh[0]?.check.state).toBe("contradicted");
    expect(spansZh[0]?.check.otherwise).toEqual([
      "4号泊位岸电改造项目耗资310万英镑，按计划如期完工。",
    ]);
    expect(spansZh[0]?.check.change).toBeUndefined();
  });
});
