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
  rejectWaiting,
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

const WRITE_NOTES = { kind: "meeting-notes", templateId: null } as const;

/** Asks in the Note; the window that asked applies what landed at once (ADR-0034) unless `waits`. */
async function ask(
  core: MeetingCore,
  mindId: string,
  words: string,
  options: { purpose?: typeof WRITE_NOTES; waits?: boolean } = {},
) {
  const watch = turnsOf(core);
  const started = await core.askInNote({
    mindId,
    words,
    ...(options.purpose && { purpose: options.purpose }),
  });
  if (started.kind !== "started") throw new Error(`Not started: ${started.kind}`);
  const end = await watch.ended(started.turnId);
  expect(end.state).toBe("landed");
  if (options.waits) return null;
  const applied = await core.applyAskedChanges({
    answerId: end.turnId,
    mindId,
    requests: end.applied.map((each) => each.request),
  });
  if (!applied) throw new Error("Expected the changes to apply.");
  return applied;
}

/**
 * The User's own AI as a careful one writes meeting notes: the first time it adds them, another
 * request adds a line, and writing again replaces only the paragraphs read_mind leaves unmarked.
 */
function notesAi() {
  const state = { phase: "first" as Phase, againRead: "", refused: "" };
  const runner = ownAi(async (agent, request) => {
    const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
    const note = await read(agent, mindId);
    const propose = (changes: unknown[]) =>
      agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version: note.version, changes },
      });
    if (state.phase === "first" || state.phase === "side") {
      const text = state.phase === "first" ? FIRST_NOTES : "Side answer from another request.";
      const wrote = await propose([{ paragraph: "¶end+", text }]);
      expect(wrote.isError ?? false, wrote.content?.[0]?.text).toBe(false);
      return { kind: "finished", reply: "Done." } as const;
    }
    state.againRead = note.markdown;
    const earlier = namesWithout(note.markdown, ["(the User", "(another request"]);
    // An AI that takes every paragraph not the User's for its earlier notes is refused.
    const greedy = namesWithout(note.markdown, ["(the User"]);
    if (greedy.length > earlier.length) {
      const tooMuch = await propose(greedy.map((paragraph) => ({ paragraph, remove: true })));
      expect(tooMuch.isError).toBe(true);
      state.refused = tooMuch.content?.[0]?.text ?? "";
    }
    const [first, ...rest] = earlier;
    if (!first) throw new Error("No earlier notes to replace.");
    const wrote = await propose([
      { paragraph: first, text: "## New notes\n\n- The launch is on Friday." },
      ...rest.map((paragraph) => ({ paragraph, remove: true })),
    ]);
    expect(wrote.isError ?? false, wrote.content?.[0]?.text).toBe(false);
    return { kind: "finished", reply: "Wrote the notes again." } as const;
  });
  return Object.assign(state, { runner });
}

describe("writing meeting notes again (#4319)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  test("replaces every Block the earlier Write notes wrote and keeps the User's and another request's", async () => {
    const ai = notesAi();
    const started = await stoppedOwnAiMeeting(ai.runner.adapter, ["The launch is on Friday."]);
    const { core } = started;
    const { mindId } = started.meeting;
    try {
      await ask(core, mindId, "Write the notes", { purpose: WRITE_NOTES });
      ai.phase = "side";
      await ask(core, mindId, "Add a line about the budget");
      await typeLine(core, mindId, "My own line.");
      const before = await noteXml(core, mindId);
      expect(before).toContain("npm run launch");
      expect(before).toContain("<horizontalrule");

      ai.phase = "again";
      await ask(core, mindId, "Write the notes again", { purpose: WRITE_NOTES });

      expect(ai.againRead).toMatch(/¶\d+ \(another request wrote this\) Side answer/);
      expect(ai.againRead).toMatch(/¶\d+ \(the User wrote this\) My own line\./);
      expect(ai.refused).toContain("Nothing was written");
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

  test("after Reject or Undo of the second writing the earlier notes are back, and the next press replaces them", async () => {
    const ai = notesAi();
    const started = await stoppedOwnAiMeeting(ai.runner.adapter, ["The launch is on Friday."]);
    const { core } = started;
    const { mindId } = started.meeting;
    const shows = async (notes: "earlier" | "new") => {
      const xml = await noteXml(core, mindId);
      expect(xml).toContain("My own line.");
      expect(xml.includes("Earlier notes")).toBe(notes === "earlier");
      expect(xml.includes("npm run launch")).toBe(notes === "earlier");
      expect(xml.includes("New notes")).toBe(notes === "new");
    };
    try {
      await ask(core, mindId, "Write the notes", { purpose: WRITE_NOTES });
      await typeLine(core, mindId, "My own line.");
      ai.phase = "again";

      // The tab was closed: the second writing waits in the Note, and the User rejects it.
      await ask(core, mindId, "Write the notes again", { purpose: WRITE_NOTES, waits: true });
      await rejectWaiting(core, mindId);
      await shows("earlier");

      const third = await ask(core, mindId, "Write the notes again", { purpose: WRITE_NOTES });
      await shows("new");
      if (!third) throw new Error("Expected the third writing to apply.");
      expect(await core.undoAskedChanges(third.undoId)).not.toBeNull();
      await shows("earlier");

      await ask(core, mindId, "Write the notes again", { purpose: WRITE_NOTES });
      await shows("new");
    } finally {
      core.close();
    }
  });
});
