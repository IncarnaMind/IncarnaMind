/**
 * A Check held in a Note's conversation whose words the User edits into another question is that
 * question in the window's copy too, as the core keeps it (#4343): sent again from that copy, it
 * goes as the question, not as the Note's Check.
 */
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentPairing, NoteRequestInput, NoteRequestStart } from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
const antigravity = { id: "p1", name: "Antigravity", client: "antigravity" } as AgentPairing;
const bridge = {
  on: () => () => undefined,
  asked: [] as NoteRequestInput[],
  askInNote: async (input: NoteRequestInput): Promise<NoteRequestStart> => {
    bridge.asked.push(input);
    return {
      kind: "sent",
      pairing: antigravity,
      conversationId: "conv-1",
      turnId: `turn-${bridge.asked.length}`,
      model: null,
    };
  },
  editHeldInNote: async () => true,
  listAgentsToAsk: async () => [antigravity],
  noteRunningTurns: async () => [],
  noteConversations: async () => [],
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
vi.stubGlobal("window", view);
vi.stubGlobal("document", page);
vi.stubGlobal("navigator", { userAgent: "node" });

const { askInNote, editHeldInNote, heldAsked } = await import("../../src/renderer/src/ownAiInNote");

const heldOf = (turnId: string) => heldAsked({ held: [turnId] } as Parameters<typeof heldAsked>[0]);

beforeEach(() => {
  bridge.asked = [];
});

describe("a held request's edited words in the window (#4343)", () => {
  // protects=#4343: a held Check edited into another question loses its check mark in the window's copy, as in the core; fails_when=the window still sends the edited question as the Note's Check
  test("drops the Check's mark once its words become another question", async () => {
    const check = { kind: "check" } as const;
    const words = "Check this Note against its sources.";
    expect(await askInNote("m1", { words, quote: "", selection: null, purpose: check })).toBe(
      "sent",
    );
    expect(heldOf("turn-1")).toEqual([expect.objectContaining({ purpose: check })]);

    await editHeldInNote("conv-1", "turn-1", { kind: "save", words: "When does the office open?" });
    expect(heldOf("turn-1")).toEqual([expect.not.objectContaining({ purpose: expect.anything() })]);
    expect(heldOf("turn-1")[0]?.words).toBe("When does the office open?");
  });

  // protects=#4343: a held request of another purpose keeps it when its words are edited; fails_when=editing a Write notes request drops its purpose
  test("keeps another purpose through an edit", async () => {
    const notes = { kind: "meeting-notes" } as const;
    await askInNote("m1", { words: "Write notes", quote: "", selection: null, purpose: notes });
    await editHeldInNote("conv-1", "turn-1", { kind: "save", words: "Write short notes" });
    expect(heldOf("turn-1")).toEqual([expect.objectContaining({ purpose: notes })]);
  });
});
