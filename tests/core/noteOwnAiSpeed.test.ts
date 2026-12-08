import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { looksLikeWholeNoteCheck } from "../../src/core/agents/noteRequestPrompt";
import type { AgentLaunch, NoteDoing, NoteTurnEvent } from "../../src/core/api";
import { doingOf } from "../../src/renderer/src/components/noteAsk/ownAskWords";
import { translate } from "../../src/shared/i18n";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

const structured = <T>(result: Awaited<ReturnType<Agent["callTool"]>>): T =>
  (result as { structuredContent?: T }).structuredContent as T;

beforeAll(async () => {
  await buildAgentShim();
});

const connectWith = (launch: AgentLaunch) => connectLegacyAgent(launch);

async function setupNote(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  client: "antigravity" | "goose" | "claude-code" = "antigravity",
  initialText?: string,
) {
  const runs: RunRequest[] = [];
  let runError: unknown = null;
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      try {
        return await act(await connectWith(request.server), request);
      } catch (error) {
        runError = error;
        throw error;
      }
    },
  };
  const { core, log } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: adapter },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Northwind-Q3-2026.md",
      "# Northwind Q3 2026\n\nNorthwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year.\n",
    ),
  ]);
  if (!doc) throw new Error("Expected indexed document");
  const group = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(doc.id, group.id);
  await core.setAgentsEnabled(true);
  const paired = await core.connectAgent({
    name: client,
    client,
    folderIds: [group.id],
    propose: true,
  });
  const offConsent = core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  onTestFinished(() => offConsent());
  const mind = await core.createMind({ title: "Q3 Summary", folderId: group.id });
  const mindClient = await connectToMind(core, mind.id);
  if (initialText) {
    writeMind(mindClient, [note(initialText)]);
    await mindClient.settled();
  }

  const events: NoteTurnEvent[] = [];
  let doneCount = 0;
  let resolveDone: (() => void) | null = null;
  const off = core.on("agents.noteTurn", (event) => {
    events.push(event);
    if (event.state !== "working") {
      doneCount += 1;
      resolveDone?.();
    }
  });
  onTestFinished(() => off());

  const waitDone = async (target: number) => {
    while (doneCount < target) {
      await new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
    }
    const ended = events.filter((event) => event.state !== "working");
    if (runError) throw runError;
    if (ended[target - 1]?.state !== "landed") {
      throw new Error(
        `Expected landed, got ${JSON.stringify(ended[target - 1]?.state)} (${ended[target - 1]?.problem}); runs=${runs.length}; logs=${log.lines.join(" | ")}`,
      );
    }
  };

  return {
    core,
    mindId: mind.id,
    mindClient,
    folderId: group.id,
    pairingId: paired.pairing.id,
    runs,
    events,
    waitDone,
  };
}

describe("Note conversation own-AI speed and landed feedback (#4213)", () => {
  it("recognizes whole-note check requests in English and Chinese while skipping edits", () => {
    expect(looksLikeWholeNoteCheck("Check this note against the documents.")).toBe(true);
    expect(looksLikeWholeNoteCheck("Verify the claims in this note")).toBe(true);
    expect(looksLikeWholeNoteCheck("请对照文档核对这篇笔记。")).toBe(true);
    expect(looksLikeWholeNoteCheck("帮我检查一下这篇笔记里的事实")).toBe(true);
    expect(looksLikeWholeNoteCheck("Check this note and rewrite paragraph 2")).toBe(false);
    expect(looksLikeWholeNoteCheck("核对并修改这篇笔记")).toBe(false);
    expect(looksLikeWholeNoteCheck("Write a 3-point summary into this note")).toBe(false);
  });

  it("preloads check_mind_yourself for non-sealed clients, omits check_this_note, and lands verdicts on turn 1", async () => {
    let toolsListed: string[] = [];
    const reportState: { result: Record<string, unknown> | null } = { result: null };
    const checkDoingSeen: (NoteDoing | null)[] = [];
    let releaseCheckClosing: (() => void) | null = null;
    const checkClosingGate = new Promise<void>((resolve) => {
      releaseCheckClosing = resolve;
    });
    const { core, mindId, mindClient, folderId, runs, waitDone } = await setupNote(
      async (agent, request) => {
        const listed = await agent.listTools();
        toolsListed = listed.tools.map((tool) => tool.name);
        const match = request.prompt.match(/\{[\s\S]*"task"\s*:\s*"([^"]+)"[\s\S]*\}/);
        if (!match) {
          throw new Error(`No preloaded check task in prompt:\n${request.prompt}`);
        }
        const preloaded = JSON.parse(match[0]) as {
          task: string;
          sentences: { n: number; text: string }[];
        };
        expect(preloaded.sentences.length).toBeGreaterThan(0);
        const readResult = await agent.callTool({
          name: "read_passages",
          arguments: { folderId, part: 1, cited: true },
        });
        const handle = JSON.stringify(readResult).match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
        expect(handle).toBeTruthy();
        const reported = structured<Record<string, unknown>>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: preloaded.task,
              results: preloaded.sentences.map((s) => ({
                n: s.n,
                verdict: "supported",
                cites: [handle],
              })),
            },
          }),
        );
        reportState.result = reported;
        request.progress?.({ kind: "thinking", text: "Writing closing summary..." });
        await Promise.race([
          checkClosingGate,
          new Promise<never>((_, reject) =>
            setTimeout(
              () =>
                reject(
                  new Error(
                    `checkClosingGate not released. reported=${JSON.stringify(reported)} doing=${JSON.stringify(checkDoingSeen)}`,
                  ),
                ),
              1500,
            ),
          ),
        ]);
        return { kind: "finished", reply: "All checked." };
      },
      "antigravity",
      "Northwind Logistics reported Q3 2026 revenue of $48.2 million.",
    );

    const offCheck = core.on("agents.noteTurn", (event) => {
      if (event.state === "working") {
        checkDoingSeen.push(event.doing);
        if (event.doing?.kind === "landed" && event.doing.what === "checked") {
          releaseCheckClosing?.();
        }
      }
    });
    onTestFinished(() => offCheck());

    await core.askInNote({ mindId, words: "Check this note against the documents." });
    await waitDone(1);

    expect(toolsListed).not.toContain("check_this_note");
    expect(toolsListed).toContain("report_check");
    expect(runs[0]?.prompt).toContain("IncarnaMind already prepared the check task below");
    expect(String(reportState.result?.next ?? "")).toContain("reply in one short line");
    expect(checkDoingSeen.some((d) => d?.kind === "landed" && d.what === "checked")).toBe(true);
    const firstCheckedLanded = checkDoingSeen.findIndex((d) => d?.kind === "landed");
    const checkedLandedEvent = checkDoingSeen[firstCheckedLanded] ?? null;
    expect(checkDoingSeen.slice(firstCheckedLanded).every((d) => d?.kind !== "thinking")).toBe(
      true,
    );
    expect(
      doingOf(
        {
          doing: checkedLandedEvent,
          quiet: false,
          agent: "Antigravity",
          documentsFound: 0,
        },
        (k, p) => translate("zh-CN", k, p),
      ),
    ).toBe("已核对笔记");

    await mindClient.settled();
    const check = mindCheckOf(mindClient.doc);
    expect(check).not.toBeNull();
    expect(check?.unchecked).toBeUndefined();
    expect(reportState.result?.counts).toMatchObject({
      canBeCited: 1,
      needLook: 0,
      notChecked: 0,
    });
  });

  it("keeps check_this_note and skips preloading on sealed-check clients", async () => {
    let toolsListed: string[] = [];
    const { core, mindId, runs, waitDone } = await setupNote(async (agent) => {
      if (runs.length === 1) {
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            request: "Add summary",
            changes: [{ paragraph: "¶0+", text: "Northwind Q3 revenue was $48.2 million." }],
          },
        });
        return { kind: "finished", reply: "Done." };
      }
      toolsListed = (await agent.listTools()).tools.map((tool) => tool.name);
      return { kind: "finished", reply: "Checked." };
    }, "claude-code");

    const s1 = await core.askInNote({ mindId, words: "Write into note." });
    expect(s1).toMatchObject({ kind: "started" });
    await waitDone(1);

    const s2 = await core.askInNote({ mindId, words: "Check this note against the documents." });
    expect(s2).toMatchObject({ kind: "started" });
    await waitDone(2);

    expect(toolsListed).toContain("check_this_note");
    expect(runs[1]?.prompt).not.toContain("IncarnaMind already prepared the check task below");
  });

  it("signals done in propose_changes and marks working line landed while the closing turn runs", async () => {
    const proposeState: { result: Record<string, unknown> | null } = { result: null };
    const doingSeen: (NoteDoing | null)[] = [];
    let releaseClosing: (() => void) | null = null;
    const closingGate = new Promise<void>((resolve) => {
      releaseClosing = resolve;
    });

    const { core, mindId, folderId, events, waitDone } = await setupNote(async (agent, request) => {
      await agent.callTool({
        name: "read_passages",
        arguments: { folderId, part: 1, cited: true },
      });
      const proposed = structured<Record<string, unknown>>(
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            request: "Add summary",
            changes: [
              {
                paragraph: "¶0+",
                text: "Northwind Logistics reported Q3 2026 revenue of $48.2 million.",
              },
            ],
          },
        }),
      );
      proposeState.result = proposed;
      request.progress?.({ kind: "thinking", text: "Summarizing what I wrote..." });
      await closingGate;
      return { kind: "finished", reply: "Added the summary." };
    }, "goose");

    const off = core.on("agents.noteTurn", (event) => {
      if (event.state === "working") {
        doingSeen.push(event.doing);
        if (event.doing?.kind === "landed" && event.doing.what === "written") {
          releaseClosing?.();
        }
      }
    });
    onTestFinished(() => off());

    await core.askInNote({ mindId, words: "Write a 1-line summary into this note." });
    await waitDone(1);

    expect(proposeState.result?.done).toBe(translate("en", "agents.propose.doneApplied"));
    expect(doingSeen.some((d) => d?.kind === "landed" && d.what === "written")).toBe(true);
    const firstLanded = doingSeen.findIndex((d) => d?.kind === "landed");
    const writtenLandedEvent = doingSeen[firstLanded] ?? null;
    const afterLanded = doingSeen.slice(firstLanded);
    expect(afterLanded.every((d) => d?.kind !== "thinking")).toBe(true);
    expect(events.at(-1)?.state).toBe("landed");

    expect(
      doingOf(
        {
          doing: writtenLandedEvent,
          quiet: false,
          agent: "Goose",
          documentsFound: 0,
        },
        (k, p) => translate("en", k, p),
      ),
    ).toBe("Changes in the note");
  });

  // protects=ambiguous targets like "Check the report I uploaded" and explicit rechecks like "Check this note again" stay on the normal tool path instead of preloading the current Note's unchecked-only task (#4213); fails_when=preload fires for an uploaded report or an explicit recheck
  it("skips preloading for ambiguous targets and explicit rechecks while preloading Chinese Note checks", async () => {
    const { core, mindId, runs, waitDone } = await setupNote(
      async () => ({ kind: "finished", reply: "OK." }),
      "antigravity",
      "Northwind Logistics reported Q3 2026 revenue of $48.2 million.",
    );

    await core.askInNote({ mindId, words: "Check the report I uploaded." });
    await waitDone(1);
    expect(runs[0]?.prompt).not.toContain("IncarnaMind already prepared the check task below");

    await core.askInNote({ mindId, words: "Check this note again." });
    await waitDone(2);
    expect(runs[1]?.prompt).not.toContain("IncarnaMind already prepared the check task below");

    await core.askInNote({ mindId, words: "重新核对这篇笔记。" });
    await waitDone(3);
    expect(runs[2]?.prompt).not.toContain("IncarnaMind already prepared the check task below");

    await core.askInNote({ mindId, words: "核对这篇笔记中的说法和引用。" });
    await waitDone(4);
    expect(runs[3]?.prompt).toContain("IncarnaMind already prepared the check task below");
  });
});
