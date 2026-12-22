import { describe, expect, it } from "vitest";
import { createConversationNoteChecks } from "../../src/core/agents/conversationNoteCheck";
import type {
  AgentPairing,
  NoteRequestStart,
  NoteTurn,
  NoteTurnEvent,
  OwnAiCheckEnd,
  OwnAiCheckStarted,
} from "../../src/core/api";

/*
 * The Note's conversation Check (#4343) against a conversation whose moments a test chooses: a held
 * request dropped in the moment between its ask and the Check following it.
 */

const PAIRING = { id: "pairing-agy", name: "Antigravity", client: "antigravity" } as AgentPairing;

function conversation(turns: NoteTurn[], start: NoteRequestStart) {
  const told: OwnAiCheckStarted[] = [];
  const ends: OwnAiCheckEnd[] = [];
  const checks = createConversationNoteChecks({
    candidates: async () => [PAIRING],
    ask: async () => start,
    words: () => "Check this note against my Documents.",
    turnNow: () => null,
    turnsForMind: () => turns,
    stop: () => undefined,
    discard: () => false,
    onTurn: (_listener: (event: NoteTurnEvent) => void) => () => undefined,
    onConversationsChanged: () => () => undefined,
    started: (event) => told.push(event),
    ended: (end) => ends.push(end),
    quiet: () => undefined,
    unfinished: () => false,
    now: () => "2026-12-13T09:00:00.000Z",
  });
  return { checks, told, ends };
}

describe("the Note's conversation Check as it begins to follow its turn (#4343)", () => {
  // protects=#4343: a held Check whose request was dropped, unsent, before the core began to follow it ends at once, so no window waits on a request that will never go; fails_when=the core follows it with nothing left to tell its end
  it("ends a held Check dropped before it was followed", async () => {
    const held = { id: "turn-1", outcome: "unsent", purpose: { kind: "check" } } as NoteTurn;
    const start: NoteRequestStart = {
      kind: "sent",
      pairing: PAIRING,
      conversationId: "conversation-1",
      turnId: "turn-1",
    };
    const { checks, ends } = conversation([held], start);
    await checks.check("mind-1");
    expect(ends).toEqual([
      { mindId: "mind-1", pairingId: PAIRING.id, outcome: "stopped", problem: null },
    ]);
    expect(checks.running()).toEqual([]);
  });

  // protects=#4343: a held Check whose conversation went before the core began to follow it ends at once; fails_when=it is listed as running for a conversation that is gone
  it("ends a held Check whose conversation went before it was followed", async () => {
    const start: NoteRequestStart = {
      kind: "sent",
      pairing: PAIRING,
      conversationId: "conversation-1",
      turnId: "turn-1",
    };
    const { checks, ends } = conversation([], start);
    await checks.check("mind-1");
    expect(ends.map((each) => each.outcome)).toEqual(["stopped"]);
    expect(checks.running()).toEqual([]);
  });
});
