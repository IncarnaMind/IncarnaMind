/**
 * A connected AI asked to organize Documents is offered neither sorting Tool and the Skill names
 * neither (#4649), so it never tells the User to confirm Suggestions on a screen the app no longer
 * has.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { SKILL_MARKDOWN } from "../../src/core/agents/skill";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { replyingModel } from "../helpers/models";

const SORTING = ["list_sorting", "propose_sorting"];

function structured<T>(result: unknown): T {
  const rec = result as { isError?: unknown; structuredContent?: unknown };
  expect(rec.isError).not.toBe(true);
  return rec.structuredContent as T;
}

async function connectTestAgent() {
  const { core } = await startAgentsCore(replyingModel());
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: ["all"],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  return { core, agent };
}

describe("a connected AI is offered no sorting or Tags (#4649, #4672)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a connected AI is offered no sorting Tool, no Tag filter or Tag column, and its Tool list and delivered instructions never mention Tags; fails_when=list_sorting, propose_sorting, or any Tag parameter/description/instruction reappears
  it("offers no sorting Tool and names no Tag in Tools or instructions", async () => {
    const { core, agent } = await connectTestAgent();
    const { tools } = await agent.listTools();
    const names = tools.map((tool) => tool.name);
    expect(names).toContain("search");
    for (const tool of SORTING) expect(names).not.toContain(tool);

    const toolText = JSON.stringify(
      tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    );
    expect(toolText).not.toMatch(/\btags?\b/i);

    const serverInstructions = agent.getInstructions() ?? "";
    expect(serverInstructions.length).toBeGreaterThan(0);
    expect(serverInstructions).not.toMatch(/\btags?\b/i);

    const sources = await createSourceFolder();
    await addAndProcess(core, [
      await writeSourceFile(sources, "Tides.md", "Spring tides come twice a month."),
    ]);
    const created = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Check note", markdown: "Spring tides come twice a month." },
      }),
    );

    const checkTask = structured<{ how?: string }>(
      await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId: created.mindId },
      }),
    );
    expect(checkTask.how?.length ?? 0).toBeGreaterThan(0);
    expect(checkTask.how).not.toMatch(/\btags?\b/i);
  });

  // protects=a connected AI passing a Tag scope parameter to search or list_minds is refused by the schema rather than silently searching everything; fails_when=search or list_minds accepts an unknown tagIds/tags argument
  it("refuses a Tag scope parameter on search and list_minds", async () => {
    const { agent } = await connectTestAgent();
    const searchRefusal = await agent.callTool({
      name: "search",
      arguments: { query: "tides", tagIds: ["t1"] },
    });
    expect(searchRefusal.isError).toBe(true);
    expect(JSON.stringify(searchRefusal.content)).toMatch(/Unrecognized key.*tagIds/);

    const listRefusal = await agent.callTool({
      name: "list_minds",
      arguments: { tagIds: ["t1"] },
    });
    expect(listRefusal.isError).toBe(true);
    expect(JSON.stringify(listRefusal.content)).toMatch(/Unrecognized key.*tagIds/);
  });

  // protects=the Skill an agent installs neither names the sorting Tools nor tells it to send the User to Suggestions or Tags; fails_when=its text, or the copy shipped in skills/, names list_sorting, propose_sorting, Organize Documents, Suggestions or Tags
  it("the Skill names no sorting Tool, no Suggestions and no Tags", async () => {
    const shipped = await readFile(join(__dirname, "../../skills/incarnamind/SKILL.md"), "utf8");
    for (const text of [SKILL_MARKDOWN, shipped]) {
      for (const words of [...SORTING, "Organize Documents", "Suggestions"]) {
        expect(text).not.toContain(words);
      }
      expect(text).not.toMatch(/\btags?\b/i);
    }
  });
});
