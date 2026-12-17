/**
 * What writing a meeting's notes again takes for the earlier notes (#4319): what the earlier press
 * of Write notes wrote as it landed. A Check's marks on it don't make it the User's, and what the
 * User types into it, before or after accepting it, does; a Block rewritten in place by a press that
 * also added Blocks counts as that press's.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { decideProposals } from "../../src/shared/proposals";
import { buildAgentShim } from "../helpers/agents";
import {
  acceptAsTheWindow,
  acceptWaiting,
  editNote,
  type MeetingCore,
  nameOf,
  noteXml,
  press,
  rejectWaiting,
  scriptedAi,
  stoppedOwnAiMeeting,
  typeInto,
  type Write,
} from "../helpers/meetingOwnAi";

const textOf = (xml: string) => xml.replace(/<[^>]+>/g, "");

/** The User presses Accept on the changes waiting inside the paragraph that reads `reading`. */
function acceptIn(core: MeetingCore, mindId: string, reading: string): Promise<void> {
  return editNote(core, mindId, (blocks) => {
    const block = blocks
      .toArray()
      .find((each) => each instanceof Y.XmlElement && textOf(each.toString()).includes(reading));
    const ids = new Set(
      [...(block?.toString() ?? "").matchAll(/<proposal\w+--\w+ id="([^"]+)"/g)].map(
        (each) => each[1],
      ),
    );
    if (ids.size === 0) throw new Error(`No change waits in “${reading}”.`);
    decideProposals(blocks, (proposal) => ids.has(proposal.id), "accept");
  });
}

const textNodes = (parent: Y.XmlFragment | Y.XmlElement): Y.XmlText[] =>
  parent
    .toArray()
    .flatMap((child) =>
      child instanceof Y.XmlText ? [child] : child instanceof Y.XmlElement ? textNodes(child) : [],
    );

/** Writing again as a careful AI does: the paragraphs read_mind leaves unmarked, replaced. */
const writeAgain: Write = async (propose, note) => {
  const earlier = note.markdown
    .split("\n")
    .map((line) => /^¶(\d+)\s+(.*)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => m !== null && !(m[2] ?? "").startsWith("("))
    .map((m) => `¶${m[1]}`);
  const [first, ...rest] = earlier;
  if (!first) throw new Error(`No earlier notes:\n${note.markdown}`);
  await propose([
    { paragraph: first, text: "## New notes\n\n- The launch is on Friday." },
    ...rest.map((paragraph) => ({ paragraph, remove: true })),
  ]);
};

describe("what writing the notes again replaces (#4319)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  async function meeting(ai: ReturnType<typeof scriptedAi>) {
    const started = await stoppedOwnAiMeeting(ai.runner.adapter, ["The launch is on Friday."]);
    return { core: started.core, mindId: started.meeting.mindId };
  }

  test("notes the window accepted are replaced", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      ai.next.push((propose) =>
        propose([{ paragraph: "¶end+", text: "## Earlier notes\n\n- The venue is booked." }]),
      );
      await press(core, mindId, true);
      await acceptAsTheWindow(core, mindId);
      expect(await noteXml(core, mindId)).toContain("venue is booked");

      ai.next.push(writeAgain);
      await press(core, mindId);
      const after = await noteXml(core, mindId);
      expect(after).toContain("New notes");
      expect(after).not.toContain("Earlier notes");
      expect(after).not.toContain("venue is booked");
    } finally {
      core.close();
    }
  });

  test("notes a Check marked in part are replaced", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      ai.next.push((propose) =>
        propose([
          {
            paragraph: "¶end+",
            text: "## Earlier notes\n\nThe budget holds. The venue is booked.",
          },
        ]),
      );
      await press(core, mindId);
      const ends: OwnAiCheckEnd[] = [];
      core.on("agents.ownCheck", (each) => ends.push(each));
      expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
      await vi.waitFor(() => expect(ends).toHaveLength(1));
      expect(ends[0]).toMatchObject({ outcome: "landed" });

      ai.next.push(writeAgain);
      await press(core, mindId);
      const after = await noteXml(core, mindId);
      expect(after).toContain("New notes");
      expect(after).not.toContain("Earlier notes");
      expect(after).not.toContain("venue is booked");
    } finally {
      core.close();
    }
  });

  test("words typed into notes still waiting for Accept stay when the notes are written again", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      ai.next.push((propose) =>
        propose([{ paragraph: "¶end+", text: "## Earlier notes\n\n- Launch moved to Friday." }]),
      );
      await press(core, mindId, true);
      await typeInto(core, mindId, "Earlier notes", " and mine");
      await acceptWaiting(core, mindId);

      ai.next.push(writeAgain);
      await press(core, mindId);
      const after = await noteXml(core, mindId);
      expect(after).toContain("New notes");
      expect(textOf(after)).toContain("Earlier notes and mine");
      expect(after).not.toContain("Launch moved to Friday");
    } finally {
      core.close();
    }
  });

  test("words typed into the notes while the AI still writes them stay when they are written again", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      let typed: () => void = () => undefined;
      const typing = new Promise<void>((resolve) => {
        typed = resolve;
      });
      let proposed: () => void = () => undefined;
      const written = new Promise<void>((resolve) => {
        proposed = resolve;
      });
      ai.next.push(async (propose) => {
        await propose([
          { paragraph: "¶end+", text: "## Earlier notes\n\n- Launch moved to Friday." },
        ]);
        proposed();
        await typing;
      });
      const pressed = press(core, mindId, true);
      await written;
      await typeInto(core, mindId, "Earlier notes", " and my annotation");
      typed();
      await pressed;
      await acceptAsTheWindow(core, mindId);

      ai.next.push(writeAgain);
      await press(core, mindId);
      const after = await noteXml(core, mindId);
      expect(after).toContain("New notes");
      expect(textOf(after)).toContain("Earlier notes and my annotation");
      expect(after).not.toContain("Launch moved to Friday");
    } finally {
      core.close();
    }
  });

  test("a formula changed while the AI still writes the notes stays when they are written again", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      let changed: () => void = () => undefined;
      const changing = new Promise<void>((resolve) => {
        changed = resolve;
      });
      let proposed: () => void = () => undefined;
      const written = new Promise<void>((resolve) => {
        proposed = resolve;
      });
      ai.next.push(async (propose) => {
        await propose([{ paragraph: "¶end+", text: "## Earlier notes\n\nGrowth is $x^2$." }]);
        proposed();
        await changing;
      });
      const pressed = press(core, mindId, true);
      await written;
      await editNote(core, mindId, (blocks) => {
        const find = (parent: Y.XmlFragment | Y.XmlElement): Y.XmlElement | null => {
          for (const child of parent.toArray()) {
            if (!(child instanceof Y.XmlElement)) continue;
            if (child.nodeName === "inlineMath") return child;
            const found = find(child);
            if (found) return found;
          }
          return null;
        };
        const formula = find(blocks);
        if (!formula) throw new Error("No formula in the notes.");
        formula.setAttribute("latex", "x^3");
      });
      changed();
      await pressed;
      await acceptAsTheWindow(core, mindId);

      ai.next.push(writeAgain);
      await press(core, mindId);
      const after = await noteXml(core, mindId);
      expect(after).toContain("New notes");
      expect(after).toContain("x^3");
    } finally {
      core.close();
    }
  });

  test("a template whose rewrite was rejected stays off the control when the User types there", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      const template = await core.createSkill({
        name: "customer-call",
        description: "Customer call",
        steps: "## Sections\n\n- Customer priorities",
        meetingTemplate: true,
      });
      if (!template.ok) throw new Error("Could not create the template.");
      ai.next.push((propose) =>
        propose([{ paragraph: "¶end+", text: "## Earlier notes\n\nOld line of the notes." }]),
      );
      await press(core, mindId);
      ai.next.push((propose, note) =>
        propose([{ paragraph: nameOf(note, "Old line"), text: "Customer priorities line." }]),
      );
      await press(core, mindId, true, template.skill.id);
      await rejectWaiting(core, mindId);
      await typeInto(core, mindId, "Old line", " Mine.");
      expect(textOf(await noteXml(core, mindId))).toContain("Old line of the notes. Mine.");
      expect((await core.listMeetings())[0]?.writeupTemplateId ?? null).toBeNull();
    } finally {
      core.close();
    }
  });

  test("a template's rewrite of only a formula leaves the control until Accept", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      const template = await core.createSkill({
        name: "customer-call",
        description: "Customer call",
        steps: "## Sections\n\n- Customer priorities",
        meetingTemplate: true,
      });
      if (!template.ok) throw new Error("Could not create the template.");
      ai.next.push((propose) =>
        propose([{ paragraph: "¶end+", text: "## Earlier notes\n\nGrowth is $x^2$." }]),
      );
      await press(core, mindId);
      ai.next.push((propose, note) =>
        propose([{ paragraph: nameOf(note, "Growth is"), text: "Growth is $x^3$." }]),
      );
      await press(core, mindId, true, template.skill.id);
      expect((await core.listMeetings())[0]?.writeupTemplateId).not.toBe(template.skill.id);
      await acceptWaiting(core, mindId);
      expect((await core.listMeetings())[0]?.writeupTemplateId).toBe(template.skill.id);
    } finally {
      core.close();
    }
  });

  const twoBlocks = [
    ["a formula and words, the formula accepted first", "Growth is $x^3$.", "Growth is"],
    ["a formula and words, the words accepted first", "Growth is $x^3$.", "Churn is"],
    ["words in both", "Growth is higher.", "Growth is"],
  ] as const;
  for (const [what, growth, first] of twoBlocks)
    test(`a template's rewrite of two Blocks, ${what}: the control moves at the last Accept`, async () => {
      const ai = scriptedAi();
      const { core, mindId } = await meeting(ai);
      try {
        const template = await core.createSkill({
          name: "customer-call",
          description: "Customer call",
          steps: "## Sections\n\n- Customer priorities",
          meetingTemplate: true,
        });
        if (!template.ok) throw new Error("Could not create the template.");
        ai.next.push((propose) =>
          propose([
            { paragraph: "¶end+", text: "## Earlier notes\n\nGrowth is $x^2$.\n\nChurn is low." },
          ]),
        );
        await press(core, mindId);
        ai.next.push((propose, note) =>
          propose([
            { paragraph: nameOf(note, "Growth is"), text: growth },
            { paragraph: nameOf(note, "Churn is"), text: "Churn is lower." },
          ]),
        );
        await press(core, mindId, true, template.skill.id);
        const last = first === "Growth is" ? "Churn is" : "Growth is";
        await acceptIn(core, mindId, first);
        expect((await core.listMeetings())[0]?.writeupTemplateId).not.toBe(template.skill.id);
        await acceptIn(core, mindId, last);
        expect((await core.listMeetings())[0]?.writeupTemplateId).toBe(template.skill.id);
      } finally {
        core.close();
      }
    });

  const edits = {
    "the User's words added": {
      edit: (core: MeetingCore, mindId: string) =>
        typeInto(core, mindId, "Customer priorities line", " Mine."),
      reads: "Customer priorities line. Mine.",
    },
    "one of the AI's words taken out": {
      edit: (core: MeetingCore, mindId: string) =>
        editNote(core, mindId, (blocks) => {
          const plain = (text: Y.XmlText) =>
            (text.toDelta() as { insert: unknown }[]).map((run) => String(run.insert)).join("");
          const text = textNodes(blocks).find((each) => plain(each).includes(" priorities"));
          if (!text) throw new Error("Expected the rewrite.");
          text.delete(plain(text).indexOf(" priorities"), " priorities".length);
        }),
      reads: "Customer line.",
    },
  };
  for (const [edited, { edit, reads }] of Object.entries(edits))
    for (const accept of ["core", "window"] as const)
      test(`a template's rewrite accepted with ${edited} moves the control (${accept})`, async () => {
        const ai = scriptedAi();
        const { core, mindId } = await meeting(ai);
        try {
          const template = await core.createSkill({
            name: "customer-call",
            description: "Customer call",
            steps: "## Sections\n\n- Customer priorities",
            meetingTemplate: true,
          });
          if (!template.ok) throw new Error("Could not create the template.");
          ai.next.push((propose) =>
            propose([{ paragraph: "¶end+", text: "## Earlier notes\n\nOld line of the notes." }]),
          );
          await press(core, mindId);
          ai.next.push((propose, note) =>
            propose([{ paragraph: nameOf(note, "Old line"), text: "Customer priorities line." }]),
          );
          await press(core, mindId, true, template.skill.id);
          await edit(core, mindId);
          if (accept === "core") await acceptWaiting(core, mindId);
          else await acceptAsTheWindow(core, mindId);
          expect(textOf(await noteXml(core, mindId))).toContain(reads);
          expect((await core.listMeetings())[0]?.writeupTemplateId).toBe(template.skill.id);
        } finally {
          core.close();
        }
      });

  test("a paragraph edited between accepting two of the notes' changes stays", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      ai.next.push((propose) =>
        propose([
          { paragraph: "¶end+", text: "First point of the notes." },
          { paragraph: "¶end+", text: "Second point of the notes." },
        ]),
      );
      await press(core, mindId, true);
      await acceptWaiting(core, mindId, "First point");
      await typeInto(core, mindId, "First point", " Mine too.");
      await acceptWaiting(core, mindId);

      ai.next.push(writeAgain);
      await press(core, mindId);
      const after = await noteXml(core, mindId);
      expect(after).toContain("New notes");
      expect(textOf(after)).toContain("First point of the notes. Mine too.");
      expect(after).not.toContain("Second point");
    } finally {
      core.close();
    }
  });

  test("a paragraph rewritten in place by a press that also added one is replaced next time", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      ai.next.push((propose) =>
        propose([{ paragraph: "¶end+", text: "## Earlier notes\n\nOld line of the notes." }]),
      );
      await press(core, mindId);
      ai.next.push((propose, note) =>
        propose([
          { paragraph: nameOf(note, "Old line"), text: "Rewritten line of the notes." },
          { paragraph: "¶end+", text: "Added line of the notes." },
        ]),
      );
      await press(core, mindId);
      expect(await noteXml(core, mindId)).toContain("Rewritten line");

      ai.next.push(writeAgain);
      await press(core, mindId);
      const after = await noteXml(core, mindId);
      expect(after).toContain("New notes");
      expect(after).not.toContain("Rewritten line");
      expect(after).not.toContain("Added line");
      expect(after).not.toContain("Earlier notes");
    } finally {
      core.close();
    }
  });
});
