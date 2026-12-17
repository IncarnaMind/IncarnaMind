/**
 * Writing a meeting's notes again on the User's own AI (#4319): it replaces what the earlier press
 * of Write notes wrote, whatever kind of Block, and nothing else: the User's own Blocks and those
 * another request wrote stay.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import {
  type Agent,
  type MeetingCore,
  noteXml,
  ownAi,
  stoppedOwnAiMeeting,
  turnsOf,
  typeLine,
} from "../helpers/meetingOwnAi";

const FIRST_NOTES = [
  "## Earlier notes",
  "",
  "- Launch moved to Friday with $x^2$ growth.",
  "",
  "---",
  "",
  "$$a+b=c$$",
  "",
  "```bash",
  "npm run launch",
  "```",
].join("\n");

type Phase = "first" | "side" | "again";

const read = async (agent: Agent, mindId: string) => {
  const result = await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } });
  expect(result.isError ?? false).toBe(false);
  return result.structuredContent as { markdown: string; version: string };
};

/** Paragraph names whose line carries none of `marks`. */
const namesWithout = (markdown: string, marks: readonly string[]) =>
  markdown
    .split("\n")
    .map((line) => /^¶(\d+)\s+(.*)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .filter((m) => !marks.some((mark) => (m[2] ?? "").startsWith(mark)))
    .map((m) => `¶${m[1]}`);

async function ask(
  core: MeetingCore,
  mindId: string,
  words: string,
  purpose?: { kind: "meeting-notes"; templateId: null },
) {
  const watch = turnsOf(core);
  const started = await core.askInNote({ mindId, words, ...(purpose && { purpose }) });
  if (started.kind !== "started") throw new Error(`Not started: ${started.kind}`);
  const end = await watch.ended(started.turnId);
  expect(end.state).toBe("landed");
  // The window that asked applies what landed, at once (ADR-0034).
  await core.applyAskedChanges({
    answerId: end.turnId,
    mindId,
    requests: end.applied.map((each) => each.request),
  });
  return end;
}

describe("writing meeting notes again (#4319)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  test("replaces every Block the earlier Write notes wrote and keeps the User's and another request's", async () => {
    let phase: Phase = "first";
    let againRead = "";
    let refused = "";
    const runner = ownAi(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const note = await read(agent, mindId);
      const propose = (changes: unknown[]) =>
        agent.callTool({
          name: "propose_changes",
          arguments: { mindId, version: note.version, changes },
        });
      if (phase === "first" || phase === "side") {
        const text = phase === "first" ? FIRST_NOTES : "Side answer from another request.";
        const wrote = await propose([{ paragraph: "¶end+", text }]);
        expect(wrote.isError ?? false, wrote.content?.[0]?.text).toBe(false);
        return { kind: "finished", reply: "Done." } as const;
      }
      againRead = note.markdown;
      // An AI that takes every paragraph not the User's for its earlier notes is refused.
      const greedy = namesWithout(note.markdown, ["(the User"]);
      const tooMuch = await propose(greedy.map((paragraph) => ({ paragraph, remove: true })));
      expect(tooMuch.isError).toBe(true);
      refused = tooMuch.content?.[0]?.text ?? "";
      const earlier = namesWithout(note.markdown, ["(the User", "(another request"]);
      const [first, ...rest] = earlier;
      if (!first) throw new Error("No earlier notes to replace.");
      const wrote = await propose([
        { paragraph: first, text: "## New notes\n\n- The launch is on Friday." },
        ...rest.map((paragraph) => ({ paragraph, remove: true })),
      ]);
      expect(wrote.isError ?? false, wrote.content?.[0]?.text).toBe(false);
      return { kind: "finished", reply: "Wrote the notes again." } as const;
    });

    const started = await stoppedOwnAiMeeting(runner.adapter, ["The launch is on Friday."]);
    const { core } = started;
    const { mindId } = started.meeting;
    try {
      await ask(core, mindId, "Write the notes", { kind: "meeting-notes", templateId: null });
      phase = "side";
      await ask(core, mindId, "Add a line about the budget");
      await typeLine(core, mindId, "My own line.");
      const before = await noteXml(core, mindId);
      expect(before).toContain("npm run launch");
      expect(before).toContain("<horizontalrule");

      phase = "again";
      await ask(core, mindId, "Write the notes again", { kind: "meeting-notes", templateId: null });

      expect(againRead).toMatch(/¶\d+ \(another request wrote this\) Side answer/);
      expect(againRead).toMatch(/¶\d+ \(the User wrote this\) My own line\./);
      expect(refused).toContain("Nothing was written");
      const after = await noteXml(core, mindId);
      expect(after).toContain("New notes");
      expect(after).toContain("Side answer from another request.");
      expect(after).toContain("My own line.");
      expect(after).not.toContain("Earlier notes");
      expect(after).not.toContain("Launch moved to Friday");
      expect(after).not.toContain("npm run launch");
      expect(after).not.toContain("a+b=c");
      expect(after).not.toContain("<horizontalrule");
    } finally {
      core.close();
    }
  });
});
