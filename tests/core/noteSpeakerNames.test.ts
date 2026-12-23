/**
 * A Speaker named in the Transcript is named in the notes written from it too (#5036): only where
 * the AI wrote their exact label and nobody has changed the sentence since, with one Undo for both,
 * and a result on such a sentence asked again.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  MIND_CONTENT_FIELD,
  type OwnAiCheckEnd,
  type TranscriptSpeakers,
} from "../../src/core/api";
import { canExactRevertBlocks } from "../../src/shared/appliedBlockRevert";
import { appliedChangeRecordOf } from "../../src/shared/appliedChangeRecord";
import { buildAgentShim } from "../helpers/agents";
import {
  acceptWaiting,
  editNote,
  type MeetingCore,
  nameOf,
  noteXml,
  press,
  scriptedAi,
  stoppedOwnAiMeeting,
  typeInto,
  typeLine,
} from "../helpers/meetingOwnAi";

const refused = vi.hoisted(() => ({ notes: false }));
vi.mock("../../src/core/meetings/speakerLabels", async (actual) => {
  const labels = await actual<typeof import("../../src/core/meetings/speakerLabels")>();
  return {
    ...labels,
    nameSpeakersIn: (...args: Parameters<typeof labels.nameSpeakersIn>) => {
      if (refused.notes) throw new Error("The note can't be written to.");
      return labels.nameSpeakersIn(...args);
    },
  };
});

const NO_NAMES: TranscriptSpeakers = { labels: {}, lines: {} };

const linesOf = (xml: string) =>
  xml
    .replace(/<\/(?:paragraph|heading)>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .split("\n")
    .filter((line) => line.trim() !== "");

async function written(text: string, accepted = false) {
  const ai = scriptedAi();
  const { core, meeting } = await stoppedOwnAiMeeting(ai.runner.adapter, [
    "The launch is on Friday.",
  ]);
  const { mindId } = meeting;
  ai.next.push((propose) => propose([{ paragraph: "¶end+", text }]));
  await press(core, mindId, accepted);
  if (accepted) await acceptWaiting(core, mindId);
  const transcript = (await core.listMeetings())[0]?.transcript?.documentId;
  if (!transcript) throw new Error("No Transcript.");
  return {
    ai,
    core,
    mindId,
    transcript,
    lines: async () => linesOf(await noteXml(core, mindId)),
    name: (labels: Record<string, string>) =>
      core.setTranscriptSpeakers({ documentId: transcript, speakers: { labels, lines: {} } }),
    unname: () => core.setTranscriptSpeakers({ documentId: transcript, speakers: NO_NAMES }),
  };
}

async function check(core: MeetingCore, mindId: string) {
  const ends: OwnAiCheckEnd[] = [];
  const stop = core.on("agents.ownCheck", (each) => ends.push(each));
  try {
    expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
    await vi.waitFor(() => expect(ends).toHaveLength(1));
  } finally {
    stop();
  }
}

describe("a Speaker's name in the notes written from the call (#5036)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=the applied change keeps its Undo, and naming a Speaker puts the name in the sentences the AI wrote with their exact label, in English and Chinese, and only there: not in "Speaker 21", "Speaker 2 and 3", a quote or a line the User typed (#5036); fails_when=the notes keep "Speaker 2" after the User names them, or a quote or the User's own words change
  test.each([
    {
      name: "Marta Olsen",
      notes:
        "## Actions\n\n- Speaker 2 sends the list. Speaker 2’s lawyer reads the contract.\n- Speaker 21 books the room.\n- Speaker 2 and 3 meet on Monday.\n- Tom said “Speaker 2 signs first”.",
      said: [
        "Marta Olsen sends the list. Marta Olsen’s lawyer reads the contract.",
        "Speaker 21 books the room.",
        "Speaker 2 and 3 meet on Monday.",
        "Tom said “Speaker 2 signs first”.",
      ],
      typed: "Ask Speaker 2 about parking.",
    },
    {
      name: "何思远",
      notes:
        "## 待办\n\n- 发言人 2 周三之前发名单。请说话人2确认。\n- 发言人 21 订会议室。\n- 周成安说“发言人 2 先签”。",
      said: [
        "何思远周三之前发名单。请何思远确认。",
        "发言人 21 订会议室。",
        "周成安说“发言人 2 先签”。",
      ],
      typed: "问发言人 2 停车的事。",
    },
  ])("the name goes where the AI wrote the label: $name", async ({ name, notes, said, typed }) => {
    const note = await written(notes);
    try {
      await typeLine(note.core, note.mindId, typed);
      const before = await note.lines();
      await note.name({ "Speaker 2": name });
      expect((await note.lines()).slice(1)).toEqual([...said, typed]);
      const [snapshot] = await note.core.readMindContents([note.mindId]);
      const doc = new Y.Doc();
      if (snapshot) Y.applyUpdate(doc, snapshot.state);
      const revert = appliedChangeRecordOf(doc)?.revert ?? [];
      expect(canExactRevertBlocks(doc.getXmlFragment(MIND_CONTENT_FIELD), revert)).toBe(true);
      await note.unname();
      expect(await note.lines()).toEqual(before);
    } finally {
      note.core.close();
    }
  });

  // protects=a second correction goes where the first naming wrote, several Speakers in one sentence each get their own name, and a sentence the User has changed since keeps their words (#5036); fails_when=the notes keep the first name, or a sentence the User edited is written to
  test("a name corrected again goes to the same places, never to a sentence the User changed", async () => {
    const note = await written(
      "## Actions\n\n- Speaker 1 asks Speaker 2 for the list.\n- Speaker 2 reads the contract.",
    );
    try {
      await note.name({ "Speaker 2": "Pria Raman" });
      await note.name({ "Speaker 1": "Dr. Tom Becker", "Speaker 2": "Priya Raman" });
      expect((await note.lines()).slice(1)).toEqual([
        "Dr. Tom Becker asks Priya Raman for the list.",
        "Priya Raman reads the contract.",
      ]);
      await typeInto(note.core, note.mindId, "reads the contract", " And signs it");
      await editNote(note.core, note.mindId, (blocks) => {
        const visit = (parent: Y.XmlFragment | Y.XmlElement): void => {
          for (const child of parent.toArray()) {
            if (child instanceof Y.XmlElement) visit(child);
            else if (child instanceof Y.XmlText) {
              const at = child.toString().indexOf("asks") < 0 ? -1 : 0;
              if (at === 0) child.insert(0, "Maybe ", {});
            }
          }
        };
        visit(blocks);
      });
      await note.unname();
      expect((await note.lines()).slice(1)).toEqual([
        "Maybe Dr. Tom Becker asks Priya Raman for the list.",
        "Speaker 2 reads the contract. And signs it",
      ]);
    } finally {
      note.core.close();
    }
  });

  // protects=the name also reaches notes the window Accepted, whose Blocks it marks as an outside agent's text, a Chinese name with no space left before Chinese words (#5036); fails_when=naming a Speaker changes nothing in notes accepted in the window, or a space is left or lost
  test("the name reaches notes accepted in the window", async () => {
    const note = await written("## 待办\n\n- 发言人 2 周三之前发名单。", true);
    const line = async () => (await note.lines()).at(-1);
    try {
      await note.name({ "Speaker 2": "何思远" });
      expect(await line()).toBe("何思远周三之前发名单。");
      await note.name({ "Speaker 2": "Marta Olsen" });
      expect(await line()).toBe("Marta Olsen 周三之前发名单。");
      await note.unname();
      expect(await line()).toBe("发言人 2 周三之前发名单。");
    } finally {
      note.core.close();
    }
  });

  // protects=a result on a sentence the name went into is asked again, and the notes are still the AI's: writing them again replaces them (#5036); fails_when=a result stands on words it never judged, or writing again leaves the named notes beside the new ones
  test("a named sentence is asked again, and writing the notes again replaces it", async () => {
    const note = await written("## Notes\n\n- Speaker 2 keeps the budget.");
    try {
      await check(note.core, note.mindId);
      const waiting = () => note.core.planMindCheck(note.mindId, "changed", false);
      expect(await waiting()).toMatchObject({ kind: "unchanged" });
      await note.name({ "Speaker 2": "Marta Olsen" });
      expect(await waiting()).toMatchObject({ kind: "ready", sentences: 1 });

      note.ai.next.push((propose, read) =>
        propose([
          { paragraph: nameOf(read, "Notes"), text: "## New notes" },
          { paragraph: nameOf(read, "Marta Olsen keeps"), text: "- Marta Olsen signs." },
        ]),
      );
      await press(note.core, note.mindId);
      expect(await note.lines()).toEqual(["New notes", "Marta Olsen signs."]);
    } finally {
      note.core.close();
    }
  });

  // protects=a sentence that cites a moment of another call keeps its label, as that call's Speaker 2 is someone else (#5036); fails_when=naming a Speaker of this call names one of another
  test("a sentence resting on another call keeps its label", async () => {
    const note = await written(
      "## Notes\n\n- Speaker 2 wanted thirty depots.\n- Speaker 2 agrees.",
    );
    try {
      await editNote(note.core, note.mindId, (blocks) => {
        const visit = (parent: Y.XmlFragment | Y.XmlElement): void => {
          for (const child of parent.toArray()) {
            if (!(child instanceof Y.XmlElement)) continue;
            if (child.nodeName === "paragraph" && child.toString().includes("thirty")) {
              const citation = new Y.XmlElement<Record<string, string | object>>("citation");
              citation.setAttribute("documentId", randomUUID());
              citation.setAttribute("location", { kind: "time", from: 0, to: 1, speaker: "Them" });
              child.insert(child.length, [citation as unknown as Y.XmlElement]);
            } else visit(child);
          }
        };
        visit(blocks);
      });
      await note.name({ "Speaker 2": "Marta Olsen" });
      expect((await note.lines()).slice(1)).toEqual([
        "Speaker 2 wanted thirty depots.",
        "Marta Olsen agrees.",
      ]);
    } finally {
      note.core.close();
    }
  });

  // protects=a name the notes couldn't take is told to the window, the Transcript keeping it, and the same names set again put it in the notes (#5036); fails_when=the Transcript has the new name and the notes the old one with no word said, or trying again leaves them so
  test("a name the notes can't take is said, and set again it goes in", async () => {
    const note = await written("## Notes\n\n- Speaker 2 keeps the budget.");
    const line = async () => (await note.lines()).at(-1);
    try {
      refused.notes = true;
      const saved = await note.name({ "Speaker 2": "Marta Olsen" });
      expect(saved).toMatchObject({
        notesUnnamed: true,
        speakers: { labels: { "Speaker 2": "Marta Olsen" } },
      });
      expect(await line()).toBe("Speaker 2 keeps the budget.");
      refused.notes = false;
      expect(await note.name({ "Speaker 2": "Marta Olsen" })).not.toHaveProperty("notesUnnamed");
      expect(await line()).toBe("Marta Olsen keeps the budget.");
    } finally {
      refused.notes = false;
      note.core.close();
    }
  });
});
