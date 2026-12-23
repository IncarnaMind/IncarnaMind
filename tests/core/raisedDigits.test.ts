/**
 * Raised and lowered digits in a Note (#5040): an AI reads 10² as a power, never as 102, and what
 * it writes back leaves them as they were.
 */
import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, expect, test } from "vitest";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { connectToMind } from "../helpers/mindClient";
import { readMind, resolveChanges, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

const words = (text: string, mark?: "superscript" | "subscript"): JSONContent => ({
  type: "text",
  text,
  ...(mark && { marks: [{ type: mark }] }),
});
const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content,
});

beforeAll(buildAgentShim, 60_000);

function given<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

// protects=an agent reads a raised or lowered digit as such, whole or by named paragraph, and its rewrite changes only the words it changed, the power still raised and the words beside it not (#5040); fails_when=10² is read as 102, comes back from a rewrite as plain digits or as a change of its own, or new words after it are raised too
test("an agent reads 10² as a power and leaves it one", async () => {
  const { core } = await startAgentsCore(replyingModel());
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "Tanks." });
  const mind = await core.createMind({ title: "Tanks", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    paragraph(
      words("The tank held 10"),
      words("2", "superscript"),
      words(" litres of H"),
      words("2", "subscript"),
      words("O."),
    ),
    paragraph(words("储罐容量为10"), words("2", "superscript"), words("升。")),
    paragraph(words("Fees came to 1,240.50"), words("1", "superscript"), words(" in May.")),
    paragraph(words("The count was 10"), words("12", "superscript"), words(" cells.")),
  ]);
  await client.settled();
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const read = async (named: boolean) =>
    given<{ markdown: string; version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named } }),
    );
  expect((await read(false)).markdown).toContain(
    "The tank held 10² litres of H₂O.\n\n储罐容量为10²升。\n\nFees came to 1,240.50¹ in May.\n\nThe count was 10¹² cells.",
  );
  const { markdown, version } = await read(true);
  expect(markdown).toContain("¶1 The tank held 10² litres of H₂O.");
  given(
    await agent.callTool({
      name: "propose_changes",
      arguments: {
        mindId: mind.id,
        version,
        changes: [
          { paragraph: "¶1", text: "The cistern held 10² litres of H₂O." },
          { paragraph: "¶2", text: "储罐容量为10³升。" },
          { paragraph: "¶3", text: "Fees came to 1,240.50¹ net in May." },
          { paragraph: "¶4", text: "The tally was 10¹² cells." },
        ],
      },
    }),
  );
  await client.settled();
  await resolveChanges(client, "accept");
  const runs: string[][] = [];
  readMind(client).forEach((block) => {
    const each: string[] = [];
    block.forEach((node) => {
      const raised = node.marks.find((mark) => /script$/u.test(mark.type.name))?.type.name;
      each.push(raised ? `${raised}:${node.text}` : (node.text ?? ""));
    });
    runs.push(each.filter((text) => text !== ""));
  });
  expect(runs).toEqual([
    ["The ", "cistern", " held 10", "superscript:2", " litres of H", "subscript:2", "O."],
    ["储罐容量为10", "³", "升。"],
    ["Fees came to 1,240.50", "superscript:1", " ", "net ", "in May."],
    ["The ", "tally", " was 10", "superscript:12", " cells."],
  ]);
  expect((await read(false)).markdown).toContain(
    "The cistern held 10² litres of H₂O.\n\n储罐容量为10³升。\n\nFees came to 1,240.50¹ net in May.\n\nThe tally was 10¹² cells.",
  );
});
