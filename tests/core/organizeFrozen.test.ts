/**
 * While Organize is frozen (#4649), a connected AI asked to organize Documents is offered neither
 * sorting Tool and the Skill names neither, so it never tells the User to confirm Suggestions on a
 * screen the app no longer has; with the switch on, as the kept engine's tests turn it on, both are
 * offered again.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { SKILL_MARKDOWN } from "../../src/core/agents/skill";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { replyingModel } from "../helpers/models";

const SORTING = ["list_sorting", "propose_sorting"];

async function listedTools(backgroundTagging: boolean) {
  const { core } = await startAgentsCore(
    replyingModel(),
    backgroundTagging ? { backgroundTagging } : {},
  );
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: ["all"],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const { tools } = await agent.listTools();
  return { names: tools.map((tool) => tool.name), library: await core.getLibrary() };
}

describe("organizing while Organize is frozen (#4649)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a connected AI asked to organize Documents is offered no sorting Tool while Organize is frozen, and the Library says it is frozen so the window shows no way into Suggestions; fails_when=list_sorting or propose_sorting is listed, or the Library doesn't say so
  it("offers no sorting Tool while frozen, and the Library says Organize is frozen", async () => {
    const { names, library } = await listedTools(false);
    expect(names).toContain("search");
    for (const tool of SORTING) expect(names).not.toContain(tool);
    expect(library.organizeFrozen).toBe(true);
  });

  // protects=the kept engine's tests still reach both sorting Tools with the switch on; fails_when=the switch on still hides them, or the Library still says frozen
  it("offers both sorting Tools with the switch on", async () => {
    const { names, library } = await listedTools(true);
    for (const tool of SORTING) expect(names).toContain(tool);
    expect(library.organizeFrozen).toBeUndefined();
  });

  // protects=the Skill an agent installs neither names the sorting Tools nor tells it to send the User to Suggestions; fails_when=its text, or the copy shipped in skills/, names list_sorting, propose_sorting, Organize Documents or Suggestions
  it("the Skill names no sorting Tool and no Suggestions", async () => {
    const shipped = await readFile(join(__dirname, "../../skills/incarnamind/SKILL.md"), "utf8");
    for (const text of [SKILL_MARKDOWN, shipped]) {
      for (const words of [...SORTING, "Organize Documents", "Suggestions"]) {
        expect(text).not.toContain(words);
      }
    }
  });
});
