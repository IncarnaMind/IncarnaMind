/**
 * Follow-up fixes for the one Check (#4188):
 * - Stopping a file check before the User's own AI starts cancels it instead of launching the AI.
 * - Two first presses at once on a file never checked before share one check build instead of
 *   racing to create two check documents.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkGenerate, checkingModel, checkReply, type Plan } from "../helpers/checks";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { runner } from "../helpers/ownRunShared";

const SOURCE = "# Harbour facts\n\nSpring tides happen at new moon and at full moon.\n";
const CLAIM = "Spring tides happen at new and full moon.";

const PLANS: Record<string, Plan> = {
  [CLAIM]: {
    verdict: "supported",
    quote: "Spring tides happen at new moon and at full moon.",
    says: "Harbour facts says spring tides happen at new and full moon.",
  },
};

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("one Check core follow-ups (#4188)", () => {
  // protects=stopping a file check while its check document is being made prevents the User's own AI from starting (#4188); fails_when=stopItemCheck is ignored and ownAi.run still fires once makeCheck finishes
  test("Stop before the User's own AI starts returns stopped without launching the AI", async () => {
    const own = runner(async () => ({ kind: "finished", reply: "" }));
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: own.adapter },
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const [sourceDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Harbour.md", SOURCE),
      ]);
      const folder = await core.createLibraryGroup({ name: "Coast", description: "Coast." });
      if (sourceDoc) await core.assignDocumentGroup(sourceDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });

      const reportPath = await writeSourceFile(sources, "Report.md", `${CLAIM}\n`);
      const {
        documents: [report],
      } = await core.addDocuments([reportPath]);
      if (!report) throw new Error("Report was not added.");
      await core.assignDocumentGroup(report.id, folder.id);

      const item = { kind: "file", documentId: report.id } as const;
      const press = core.checkItem({ item });
      await core.stopItemCheck(item);

      const started = await press;
      expect(started).toMatchObject({ kind: "own-ai", start: { kind: "stopped" } });
      expect(own.runs).toHaveLength(0);
      expect(await core.checkStates([item])).toMatchObject([{ kind: "not-checked" }]);
    } finally {
      core.close();
    }
  });

  // protects=two simultaneous first presses on an unchecked file share one check build under IncarnaMind's model (#4188); fails_when=both presses create separate check documents or the first fails after being soft-deleted
  test("two first presses at once on an unchecked file join the same check build (app model)", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const model = scriptedModel(
      (call) => {
        const reply = checkReply(call, PLANS);
        return typeof reply === "object" && reply !== null && "text" in reply
          ? { ...reply, pause: { after: 0, until: held } }
          : reply;
      },
      { generate: checkGenerate(PLANS) },
    );
    const core = startCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const sources = await createTempDataFolder();
      await addAndProcess(core, [await writeSourceFile(sources, "Harbour.md", SOURCE)]);
      const reportPath = await writeSourceFile(sources, "Report.md", `${CLAIM}\n`);
      const {
        documents: [report],
      } = await core.addDocuments([reportPath]);
      if (!report) throw new Error("Report was not added.");

      const item = { kind: "file", documentId: report.id } as const;
      const firstPress = core.checkItem({ item });
      const secondPress = core.checkItem({ item });

      const second = await secondPress;
      release();
      const first = await firstPress;

      expect(first.kind).toBe("app");
      expect(second.kind).toBe("app");
      if (first.kind !== "app" || second.kind !== "app") return;
      expect(second.targetId).toBe(first.targetId);
      expect(second.result).toEqual({ kind: "busy", mindId: first.targetId });
      expect(first.result).toEqual({ kind: "checked", claims: 1, checked: 1, stop: null });
      expect((await core.readCheckDoc(item))?.targetId).toBe(first.targetId);
    } finally {
      core.close();
    }
  });

  // protects=two simultaneous first presses on an unchecked file join the same check build under the User's own AI (#4188); fails_when=two check documents are created or two background runs launch
  test("two first presses at once on an unchecked file join the same check build (own AI)", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const own = runner(async () => {
      await held;
      return { kind: "finished", reply: "" };
    });
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: own.adapter },
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const [sourceDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Harbour.md", SOURCE),
      ]);
      const folder = await core.createLibraryGroup({ name: "Coast", description: "Coast." });
      if (sourceDoc) await core.assignDocumentGroup(sourceDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });

      const reportPath = await writeSourceFile(sources, "Report.md", `${CLAIM}\n`);
      const {
        documents: [report],
      } = await core.addDocuments([reportPath]);
      if (!report) throw new Error("Report was not added.");
      await core.assignDocumentGroup(report.id, folder.id);

      const item = { kind: "file", documentId: report.id } as const;
      const [first, second] = await Promise.all([
        core.checkItem({ item }),
        core.checkItem({ item }),
      ]);
      release();

      expect(first.kind).toBe("own-ai");
      expect(second.kind).toBe("own-ai");
      if (first.kind !== "own-ai" || second.kind !== "own-ai") return;
      expect(second.targetId).toBe(first.targetId);
      expect(own.runs).toHaveLength(1);
      expect((await core.readCheckDoc(item))?.targetId).toBe(first.targetId);
    } finally {
      core.close();
    }
  });

  test("checking a file again gives the User's own AI every sentence, so a Document added since is read", async () => {
    const given: string[][] = [];
    let verdict: "not found" | "supported" = "not found";
    const own = runner(async (agent) => {
      const call = async <T>(name: string, args: Record<string, unknown>) =>
        (await agent.callTool({ name, arguments: args })).structuredContent as T;
      try {
        const mindId = await vi.waitUntil(() => targetId);
        const cites: string[] = [];
        if (verdict === "supported") {
          const { passages } = await call<{ passages: { passageId: string }[] }>("search", {
            query: "spring tides new moon",
          });
          const { citations } = await call<{ citations: { cite: string | null }[] }>("cite", {
            citations: passages.map(({ passageId }) => ({
              passageId,
              quote: "Spring tides happen at new moon and at full moon.",
            })),
          });
          cites.push(...citations.flatMap(({ cite }) => cite ?? []).slice(0, 1));
        }
        const task = await call<{ task: string; sentences: { n: number; text: string }[] }>(
          "check_mind_yourself",
          { mindId },
        );
        given.push(task.sentences.map(({ text }) => text));
        if (task.sentences.length > 0) {
          await call("report_check", {
            mindId,
            task: task.task,
            results: task.sentences.map(({ n }) => ({
              n,
              verdict,
              ...(cites.length > 0 && { cites }),
              explanation: "As the Documents say.",
            })),
          });
        }
        return { kind: "finished", reply: "" };
      } finally {
        await agent.close();
      }
    });
    let targetId = "";
    const { core } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: own.adapter },
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const folder = await core.createLibraryGroup({ name: "Coast", description: "Coast." });
      const add = async (name: string, text: string) => {
        const [document] = await addAndProcess(core, [await writeSourceFile(sources, name, text)]);
        if (!document) throw new Error(`${name} was not added.`);
        await core.assignDocumentGroup(document.id, folder.id);
        return document;
      };
      await add("Moorings.md", "# Moorings\n\nThe north quay has nine berths.\n");
      const report = await add("Report.md", `${CLAIM}\n`);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: false,
      });
      const item = { kind: "file", documentId: report.id } as const;
      const check = async (again?: boolean) => {
        const ended = new Promise<void>((resolve) => {
          const off = core.on("agents.ownCheck", () => {
            off();
            resolve();
          });
        });
        const started = await core.checkItem({ item, ...(again && { again }) });
        targetId = started.kind === "own-ai" ? started.targetId : "";
        await ended;
        return core.checkStates([item]);
      };

      expect(await check()).toMatchObject([{ kind: "checked", look: 1 }]);
      await add("Harbour.md", SOURCE);
      verdict = "supported";
      expect(await check(true)).toMatchObject([{ kind: "checked", look: 0 }]);
      expect(given).toEqual([[CLAIM], [CLAIM]]);
    } finally {
      core.close();
    }
  });
});
