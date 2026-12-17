/**
 * Undo for changes that land while the Note's tab is closed (#4319): applied in the core, they
 * keep their Undo when the User next opens the Note, as any other change by the AI does. The
 * Check's own marks on them don't take it away; what the User does to the Blocks since does.
 */
import { beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { SystemNotifications } from "../../src/core";
import { CLAIM_CHECK_MARK, MIND_CONTENT_FIELD, type OwnAiCheckEnd } from "../../src/core/api";
import { canExactRevertBlocks } from "../../src/shared/appliedBlockRevert";
import { appliedChangeRecordOf } from "../../src/shared/appliedChangeRecord";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim } from "../helpers/agents";
import {
  editNote,
  type MeetingCore,
  nameOf,
  noteXml,
  press,
  scriptedAi,
  stoppedOwnAiMeeting,
  turnsOf,
  typeInto,
} from "../helpers/meetingOwnAi";

async function noteDoc(core: MeetingCore, mindId: string): Promise<Y.Doc> {
  const [snapshot] = await core.readMindContents([mindId]);
  if (!snapshot) throw new Error("Expected the Note's contents.");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, snapshot.state);
  return doc;
}

/** What the applied change's card offers when the Note is opened: Undo, or "edited since". */
async function cardOffers(core: MeetingCore, mindId: string): Promise<"undo" | "edited since"> {
  const doc = await noteDoc(core, mindId);
  try {
    const record = appliedChangeRecordOf(doc);
    if (!record?.revert) throw new Error("No applied change on record.");
    return canExactRevertBlocks(doc.getXmlFragment(MIND_CONTENT_FIELD), record.revert)
      ? "undo"
      : "edited since";
  } finally {
    doc.destroy();
  }
}

/** The card's Undo, as the window does it from the record when it has no Undo step of its own. */
async function undoFromCard(core: MeetingCore, mindId: string): Promise<void> {
  const doc = await noteDoc(core, mindId);
  const revert = appliedChangeRecordOf(doc)?.revert;
  doc.destroy();
  const { applyExactRevertBlocks } = await import("../../src/shared/appliedBlockRevert");
  await editNote(core, mindId, (blocks) => {
    if (!applyExactRevertBlocks(blocks, revert)) throw new Error("Undo refused.");
  });
}

/** A request the User typed into the Note's input, applied as the window applies it with no tab. */
async function askTyped(core: MeetingCore, mindId: string, words: string): Promise<void> {
  const watch = turnsOf(core);
  const started = await core.askInNote({ mindId, words });
  if (started.kind !== "started") throw new Error(`Not started: ${started.kind}`);
  const end = await watch.ended(started.turnId);
  expect(end.state).toBe("landed");
  const requests = [...new Set(end.applied.map((each) => each.request))];
  await core.applyAskedChanges({ answerId: end.turnId, mindId, requests });
}

async function checked(core: MeetingCore, mindId: string): Promise<void> {
  const ends: OwnAiCheckEnd[] = [];
  const stop = core.on("agents.ownCheck", (each) => ends.push(each));
  try {
    expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
    await vi.waitFor(() => expect(ends).toHaveLength(1));
    expect(ends[0]).toMatchObject({ outcome: "landed" });
  } finally {
    stop();
  }
}

const textOf = (xml: string) => xml.replace(/<[^>]+>/g, "");

describe("Undo for changes that land while the Note's tab is closed (#4319)", {
  timeout: 60_000,
}, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  async function meeting(ai: ReturnType<typeof scriptedAi>) {
    const started = await stoppedOwnAiMeeting(ai.runner.adapter, ["The launch is on Friday."]);
    return { core: started.core, mindId: started.meeting.mindId };
  }

  test("notes the Check has marked keep their Undo, and Undo takes them out", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      const before = textOf(await noteXml(core, mindId));
      ai.next.push((propose) =>
        propose([
          {
            paragraph: "¶end+",
            text: "## Meeting notes\n\nThe budget holds. The venue is booked.",
          },
        ]),
      );
      await press(core, mindId);
      await checked(core, mindId);
      expect(await noteXml(core, mindId)).toContain(CLAIM_CHECK_MARK);
      expect(await cardOffers(core, mindId)).toBe("undo");
      await undoFromCard(core, mindId);
      expect(textOf(await noteXml(core, mindId))).toBe(before);
    } finally {
      core.close();
    }
  });

  test("a Check result the User decided on since takes the Undo away", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      ai.next.push((propose) =>
        propose([{ paragraph: "¶end+", text: "## Meeting notes\n\nThe budget holds." }]),
      );
      await press(core, mindId);
      await checked(core, mindId);
      await editNote(core, mindId, (blocks) => {
        const keep = (parent: Y.XmlFragment | Y.XmlElement): boolean => {
          for (const child of parent.toArray()) {
            if (child instanceof Y.XmlElement && keep(child)) return true;
            if (!(child instanceof Y.XmlText)) continue;
            let at = 0;
            for (const run of child.toDelta() as {
              insert: string;
              attributes?: Record<string, unknown>;
            }[]) {
              const key = Object.keys(run.attributes ?? {}).find((each) =>
                each.startsWith(CLAIM_CHECK_MARK),
              );
              if (key) {
                const value = run.attributes?.[key] as Record<string, unknown>;
                child.format(at, run.insert.length, { [key]: { ...value, kept: true } });
                return true;
              }
              at += run.insert.length;
            }
          }
          return false;
        };
        if (!keep(blocks)) throw new Error("No Check mark to keep.");
      });
      expect(await cardOffers(core, mindId)).toBe("edited since");
    } finally {
      core.close();
    }
  });

  test("a Check still running when the User presses Undo leaves the Blocks that came back alone", async () => {
    const ai = scriptedAi();
    const { core, mindId } = await meeting(ai);
    try {
      ai.next.push((propose) =>
        propose([{ paragraph: "¶end+", text: "## Meeting notes\n\nThe launch is on Friday." }]),
      );
      await press(core, mindId);
      await checked(core, mindId);
      const before = await noteXml(core, mindId);
      ai.next.push((propose, note) =>
        propose([{ paragraph: nameOf(note, "launch"), text: "The budget holds for the launch." }]),
      );
      await askTyped(core, mindId, "Say the budget holds");
      let release: () => void = () => undefined;
      ai.checkWaits = new Promise((resolve) => {
        release = resolve;
      });
      const ends: OwnAiCheckEnd[] = [];
      const stop = core.on("agents.ownCheck", (each) => ends.push(each));
      try {
        expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
        expect(await cardOffers(core, mindId)).toBe("undo");
        await undoFromCard(core, mindId);
        release();
        await vi.waitFor(() => expect(ends).toHaveLength(1));
      } finally {
        stop();
      }
      expect(await noteXml(core, mindId)).toBe(before);
    } finally {
      core.close();
    }
  });

  for (const when of ["before the Check", "while the Check runs"] as const)
    test(`words the User types into the change ${when} take the Undo away`, async () => {
      const ai = scriptedAi();
      const { core, mindId } = await meeting(ai);
      try {
        ai.next.push((propose) =>
          propose([{ paragraph: "¶end+", text: "## Meeting notes\n\nThe budget holds." }]),
        );
        await press(core, mindId);
        let release: () => void = () => undefined;
        if (when === "before the Check")
          await typeInto(core, mindId, "The budget holds", " firmly");
        else
          ai.checkWaits = new Promise((resolve) => {
            release = resolve;
          });
        const ends: OwnAiCheckEnd[] = [];
        const stop = core.on("agents.ownCheck", (each) => ends.push(each));
        try {
          expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
          if (when === "while the Check runs") {
            await typeInto(core, mindId, "The budget holds", " firmly");
            release();
          }
          await vi.waitFor(() => expect(ends).toHaveLength(1));
        } finally {
          stop();
        }
        expect(textOf(await noteXml(core, mindId))).toContain("The budget holds. firmly");
        expect(await cardOffers(core, mindId)).toBe("edited since");
      } finally {
        core.close();
      }
    });

  const pairs = {
    "the same paragraph": ["The budget holds firm.", "The budget holds firm for now."],
    "different paragraphs": ["The budget holds firm.", "The venue is booked for May."],
  } as const;
  for (const [where, [first, second]] of Object.entries(pairs))
    test(`two changes on ${where} with the tab closed: the version list puts back the Note from before each`, async () => {
      const ai = scriptedAi();
      const { core, mindId } = await meeting(ai);
      try {
        ai.next.push((propose) =>
          propose([{ paragraph: "¶end+", text: "The budget holds.\n\nThe venue is booked." }]),
        );
        await askTyped(core, mindId, "Add the budget and the venue");
        const original = await noteXml(core, mindId);
        ai.next.push((propose, note) =>
          propose([{ paragraph: nameOf(note, "The budget holds."), text: first }]),
        );
        await askTyped(core, mindId, "Make the budget firmer");
        const between = await noteXml(core, mindId);
        expect(textOf(between)).toContain(first);
        ai.next.push((propose, note) =>
          propose([
            {
              paragraph: nameOf(
                note,
                second.startsWith("The budget") ? first : "The venue is booked.",
              ),
              text: second,
            },
          ]),
        );
        await askTyped(core, mindId, "Change it again");
        expect(textOf(await noteXml(core, mindId))).toContain(second);

        const { checkpoints } = await core.listCheckpoints(mindId);
        const restored: string[] = [];
        for (const checkpoint of checkpoints) {
          await core.restoreCheckpoint(mindId, checkpoint.id);
          restored.push(await noteXml(core, mindId));
        }
        expect(restored).toContain(between);
        expect(restored).toContain(original);
      } finally {
        core.close();
      }
    });

  const lists = {
    "every item of a list": {
      list: "- Alpha\n- Beta",
      gone: ["Alpha", "Beta"],
      left: [] as string[],
    },
    "every item of a list inside a list": {
      list: "- Alpha\n  - Alpha one\n  - Alpha two",
      gone: ["Alpha one", "Alpha two"],
      left: ["Alpha"],
    },
    "every item of a list, the first written over with a heading and a new list": {
      list: "- Alpha\n- Beta",
      gone: ["Beta"],
      over: "Alpha",
      left: [] as string[],
    },
    "every item of a list, the heading above written over with new notes": {
      list: "- Alpha\n- Beta",
      gone: ["Alpha", "Beta"],
      over: "Tasks",
      left: [] as string[],
    },
    "one item of a list, the other kept": {
      list: "- Alpha\n- Beta",
      gone: ["Alpha"],
      left: ["Beta"],
    },
  };
  for (const [what, { list, gone, left, ...rest }] of Object.entries(lists))
    test(`a typed request that takes out ${what} leaves no empty list, and keeps its Undo`, async () => {
      const ai = scriptedAi();
      const { core, mindId } = await meeting(ai);
      try {
        ai.next.push((propose) => propose([{ paragraph: "¶end+", text: `## Tasks\n\n${list}` }]));
        await askTyped(core, mindId, "Add the tasks");
        ai.next.push((propose, note) =>
          propose([
            ...("over" in rest
              ? [{ paragraph: nameOf(note, rest.over), text: "## New tasks\n\n- Gamma" }]
              : [{ paragraph: "¶end+", text: "Gamma." }]),
            ...gone.map((words) => ({ paragraph: nameOf(note, words), remove: true })),
          ]),
        );
        await askTyped(core, mindId, "Replace the tasks with Gamma");
        const xml = await noteXml(core, mindId);
        expect(xml).not.toMatch(/<(bulletlist|orderedlist|tasklist)[^>]*><\/\1>/i);
        expect(textOf(xml)).not.toMatch(gone.length > 0 ? new RegExp(gone.join("|")) : /$^/);
        for (const words of left) expect(textOf(xml)).toContain(words);
        expect(await cardOffers(core, mindId)).toBe("undo");
        await undoFromCard(core, mindId);
        for (const words of gone) expect(textOf(await noteXml(core, mindId))).toContain(words);
      } finally {
        core.close();
      }
    });

  test("notes written with the Note not in front say so once, and the notice opens the Note", async () => {
    const ai = scriptedAi();
    const show = vi.fn<SystemNotifications["show"]>();
    const started = await stoppedOwnAiMeeting(ai.runner.adapter, ["The launch is on Friday."], {
      notifications: { show },
    });
    const { core } = started;
    const mindId = started.meeting.mindId;
    try {
      ai.next.push((propose) =>
        propose([{ paragraph: "¶end+", text: "## Meeting notes\n\nThe launch holds." }]),
      );
      await askTyped(core, mindId, "Add a line on the launch");
      expect(show).not.toHaveBeenCalled();
      ai.next.push((propose) =>
        propose([{ paragraph: "¶end+", text: "## Actions\n\nShip on Friday." }]),
      );
      await press(core, mindId);
      await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
      const name = (await core.listMinds()).find((each) => each.id === mindId)?.title ?? "";
      const [note, onScreen, click] = show.mock.calls[0] ?? [];
      expect(note).toEqual({
        title: translate("en", "meetings.fill.notify", { meeting: name }),
        body: "",
      });
      expect(onScreen?.([])).toBe(false);
      const shown: string[] = [];
      core.on("meetings.notesShown", (each) => shown.push(each.mindId));
      click?.();
      expect(shown).toEqual([mindId]);
      ai.next.push(async () => {});
      await press(core, mindId);
      expect(show).toHaveBeenCalledTimes(1);
    } finally {
      core.close();
    }
  });
});
