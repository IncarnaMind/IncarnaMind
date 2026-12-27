import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID } from "../../src/core/api";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { removeCreatedTitle } from "../helpers/mindClient";
import { scriptedModel } from "../helpers/models";

interface ToolReply {
  isError?: boolean;
  content?: { type?: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

const errorText = (reply: ToolReply) =>
  reply.content?.find((item) => item.type === "text")?.text ?? "";

describe("check_mind_yourself on a Note in an empty Folder (#1359, #4256)", () => {
  it("checks against all Documents when the AI's reach covers them, and still refuses an agent limited to the empty Folder", async () => {
    const { core } = await startAgentsCore(
      scriptedModel(() => ({ text: "" })),
      {},
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Tides.md",
          "# Tides\n\nSpring tides happen at new moon and at full moon.\n",
        ),
      ]);
      const empty = await core.createLibraryGroup({ name: "Contracts", description: "" });
      await core.setAgentsEnabled(true);

      // An agent with reach over the whole Library (as the User's own AI has by default)
      // can check a Note filed in an empty Folder against the widened Documents (#1359).
      const wide = await core.connectAgent({
        name: "Claude Code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const wideClient = await connectLegacyAgent(wide.launch);
      try {
        const created = (await wideClient.callTool({
          name: "create_mind",
          arguments: {
            title: "Deal memo",
            folderId: empty.id,
            markdown: "Penguins nest on the harbour cliffs.",
          },
        })) as ToolReply;
        expect(created.isError).not.toBe(true);
        const mindId = String(created.structuredContent?.mindId ?? "");
        expect(mindId).not.toBe("");
        await removeCreatedTitle(core, mindId, "Deal memo");

        const taskReply = (await wideClient.callTool({
          name: "check_mind_yourself",
          arguments: { mindId },
        })) as ToolReply;
        expect(taskReply.isError).not.toBe(true);
        const task = taskReply.structuredContent as {
          task?: string;
          sentences?: { n: number; text: string }[];
        };
        expect(task.sentences).toHaveLength(1);

        const reported = (await wideClient.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: task.task,
            results: [{ n: 1, verdict: "not found", explanation: "Not in the Documents." }],
          },
        })) as ToolReply;
        expect(reported.isError, errorText(reported)).not.toBe(true);
        expect(reported.structuredContent?.marked).toBe(1);
      } finally {
        await wideClient.close();
      }

      // An agent whose reach is only the empty Folder must still be refused without leaking
      // that Documents exist outside its Folder.
      const narrow = await core.connectAgent({
        name: "Codex",
        folderIds: [empty.id],
        propose: true,
      });
      const narrowClient = await connectLegacyAgent(narrow.launch);
      try {
        const created = (await narrowClient.callTool({
          name: "create_mind",
          arguments: {
            title: "Narrow memo",
            folderId: empty.id,
            markdown: "Penguins nest on the harbour cliffs.",
          },
        })) as ToolReply;
        expect(created.isError).not.toBe(true);
        const mindId = String(created.structuredContent?.mindId ?? "");

        const refused = (await narrowClient.callTool({
          name: "check_mind_yourself",
          arguments: { mindId },
        })) as ToolReply;
        expect(refused.isError).toBe(true);
        expect(errorText(refused)).toBe("The note’s Folder has no Documents to check it against.");
      } finally {
        await narrowClient.close();
      }
    } finally {
      await core.close();
    }
  });
});
