import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, readMind, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface Answer {
  isError?: boolean;
  content?: { text?: string }[];
  structuredContent?: { status?: string; version?: string };
}

const lines = (json: JSONContent): string[] =>
  (json.content ?? []).map((node) => (node.content ?? []).map((each) => each.text ?? "").join(""));

async function versionOf(agent: Agent, mindId: string): Promise<string> {
  const read = (await agent.callTool({
    name: "read_mind",
    arguments: { mindId, named: true },
  })) as { structuredContent?: { version?: string } };
  return read.structuredContent?.version ?? "";
}

async function propose(
  agent: Agent,
  mindId: string,
  version: string,
  changes: { paragraph: string; text: string }[],
): Promise<Answer> {
  return (await agent.callTool({
    name: "propose_changes",
    arguments: { mindId, version, changes },
  })) as Answer;
}

async function start(blocks: JSONContent[]) {
  const { core } = await startAgentsCore(replyingModel());
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: ["all"],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const mind = await core.createMind({});
  const client = await connectToMind(core, mind.id);
  writeMind(client, blocks);
  await client.settled();
  return { agent, mindId: mind.id, client };
}

describe("an agent writing a Note in several calls (#3970)", () => {
  // protects=a long summary written in several propose_changes calls, each after the last, keeps its order, as a program that splits its writing sends the next call with ¶+ on the version the last returned; fails_when=¶+ at a call's start is refused, so the agent guesses a paragraph number or the words land at the Note's end, after the text below
  it("goes on after the call before, with text below the place it writes", async () => {
    const { agent, mindId, client } = await start([
      heading(1, "Terminals"),
      note("Opening words."),
      note("Sources."),
    ]);
    const first = await propose(agent, mindId, await versionOf(agent, mindId), [
      { paragraph: "¶1+", text: "Larkmoor carried 84,871 passengers.\n\nPellin carried 61,020." },
    ]);
    expect(first.isError ?? false, first.content?.[0]?.text).toBe(false);
    expect(first.structuredContent?.status).toBe("applied");
    const second = await propose(agent, mindId, first.structuredContent?.version ?? "", [
      { paragraph: "¶+", text: "Orrin carried 12,404." },
      { paragraph: "¶+", text: "Tavish carried 9,310." },
    ]);
    expect(second.isError ?? false, second.content?.[0]?.text).toBe(false);
    const third = await propose(agent, mindId, second.structuredContent?.version ?? "", [
      { paragraph: "¶+", text: "Wend carried 2,001." },
    ]);
    expect(third.isError ?? false, third.content?.[0]?.text).toBe(false);
    await client.settled();
    expect(lines(readMind(client).toJSON())).toEqual([
      "Terminals",
      "Opening words.",
      "Larkmoor carried 84,871 passengers.",
      "Pellin carried 61,020.",
      "Orrin carried 12,404.",
      "Tavish carried 9,310.",
      "Wend carried 2,001.",
      "Sources.",
    ]);
  }, 120_000);

  it("goes on after the call before in an empty Note", async () => {
    const { agent, mindId, client } = await start([heading(1, ""), note("")]);
    const first = await propose(agent, mindId, await versionOf(agent, mindId), [
      { paragraph: "¶0+", text: "## Terminals\n\nLarkmoor carried 84,871 passengers." },
    ]);
    expect(first.isError ?? false, first.content?.[0]?.text).toBe(false);
    const second = await propose(agent, mindId, first.structuredContent?.version ?? "", [
      { paragraph: "¶+", text: "Pellin carried 61,020." },
    ]);
    expect(second.isError ?? false, second.content?.[0]?.text).toBe(false);
    await client.settled();
    expect(lines(readMind(client).toJSON())).toEqual([
      "Terminals",
      "Larkmoor carried 84,871 passengers.",
      "Pellin carried 61,020.",
    ]);
  }, 120_000);

  // protects=¶+ first on a version only read appends at the end and says where it landed, while ¶+ after the User changed the Note is still refused (#4033); fails_when=¶+ after a fresh read is refused, or lands after a User edit without reading again
  it("appends at the end on a version only read, and still refuses after the User changed the Note", async () => {
    const { agent, mindId, client } = await start([note("Opening words."), note("Sources.")]);
    const read = await propose(agent, mindId, await versionOf(agent, mindId), [
      { paragraph: "¶+", text: "Pellin carried 61,020." },
    ]);
    expect(read.isError ?? false, read.content?.[0]?.text).toBe(false);
    const readContent = read.structuredContent as
      | { wrote?: string; placed?: string; lastParagraph?: string }
      | undefined;
    expect(readContent?.wrote).toBe("¶3");
    expect(readContent?.placed).toMatch(/end.*read/i);
    await client.settled();
    expect(lines(readMind(client).toJSON())).toEqual([
      "Opening words.",
      "Sources.",
      "Pellin carried 61,020.",
    ]);

    const first = await propose(agent, mindId, await versionOf(agent, mindId), [
      { paragraph: "¶1+", text: "Larkmoor carried 84,871 passengers." },
    ]);
    expect(first.isError ?? false, first.content?.[0]?.text).toBe(false);
    writeMind(client, [note("Opening words."), note("Larkmoor carried 84,871."), note("Sources.")]);
    await client.settled();
    const after = await propose(agent, mindId, first.structuredContent?.version ?? "", [
      { paragraph: "¶+", text: "Orrin carried 12,404." },
    ]);
    expect(after.isError).toBe(true);
    await client.settled();
    expect(lines(readMind(client).toJSON())).not.toContain("Orrin carried 12,404.");
  }, 120_000);
});
