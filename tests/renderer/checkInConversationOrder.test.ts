import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentPairing,
  CoreEventListener,
  CoreEventName,
  OwnAiCheckEnd,
  OwnAiCheckStarted,
} from "../../src/core/api";

const { listeners, stopItemCheck: coreStop } = vi.hoisted(() => ({
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
  stopItemCheck: vi.fn(async () => undefined),
}));

function emit<E extends CoreEventName>(event: E, payload: unknown): void {
  for (const listener of listeners.get(event) ?? []) listener(payload);
}

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: <E extends CoreEventName>(event: E, listener: CoreEventListener<E>) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener as (payload: unknown) => void);
      listeners.set(event, set);
      return () => set.delete(listener as (payload: unknown) => void);
    },
    cancelCheck: vi.fn(async () => undefined),
    stopItemCheck: coreStop,
    listRunningChecks: vi.fn(async () => ({ builtIn: [], ownAi: [] })),
    annotationCounts: vi.fn(async () => ({})),
  },
  files: {},
}));

import {
  heardOwnAiStart,
  hydrateOwnAiChecks,
  installAskedAgent,
  useAgentAsked,
} from "../../src/renderer/src/askedAgent";
import { askedRunOf, workingKey } from "../../src/renderer/src/askedInConversation";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { stopItemCheck } from "../../src/renderer/src/itemCheck";
import { translate } from "../../src/shared/i18n";

/*
 * A Check asked in a Note's conversation (#4343), as a window shows it whatever order the core's
 * two events and the press's return reach it in: the events alone say how it stands, so a return
 * that comes after the end writes nothing back, and a window that opens mid-Check reads it from the
 * core with a Stop that works.
 */

const ANTIGRAVITY: AgentPairing = {
  id: "pairing-agy",
  name: "Antigravity",
  client: "antigravity",
  folderIds: [],
  propose: false,
  createdAt: "2026-12-13T00:00:00.000Z",
  lastUsedAt: null,
};
const MIND = "mind-1";
const AT = "2026-12-13T09:00:00.000Z";

const started = (queued = false): OwnAiCheckStarted => ({
  mindId: MIND,
  pairing: ANTIGRAVITY,
  at: AT,
  conversationId: "conversation-1",
  ...(queued && { queued: true as const }),
});
const end = (outcome: OwnAiCheckEnd["outcome"], problem: OwnAiCheckEnd["problem"] = null) => ({
  mindId: MIND,
  pairingId: ANTIGRAVITY.id,
  outcome,
  problem,
});
const returned = {
  kind: "started" as const,
  pairing: ANTIGRAVITY,
  conversationId: "conversation-1",
  turnId: "turn-1",
};
const askedNow = () => useAgentAsked.getState().byKey[`mind:${MIND}`];

describe("a conversation Check in a window, in any order (#4343)", () => {
  afterEach(() => {
    useAgentAsked.setState({ byKey: {} });
    coreStop.mockClear();
  });

  // protects=#4343: the press's return reaching the window after the Check's end, stopped or failed, leaves the end standing, so the button never shows Checking… for a Check the core no longer follows; fails_when=the return writes Checking… back and the button sticks with a Stop that does nothing
  it("keeps the end when the press returns after it", () => {
    installAskedAgent();
    emit("agents.ownCheckStarted", started());
    emit("agents.ownCheck", end("stopped"));
    expect(heardOwnAiStart(MIND, returned)).toBe(true);
    expect(askedNow()).toBeUndefined();

    emit("agents.ownCheckStarted", started());
    emit("agents.ownCheck", end("failed", "plan-limit"));
    expect(heardOwnAiStart(MIND, returned)).toBe(true);
    expect(askedNow()).toMatchObject({ state: "failed", problem: { problem: "plan-limit" } });
  });

  // protects=#4343: a return that reaches the window before the started event writes nothing, and the event then shows the Check; fails_when=the return writes a state of its own that the events don't
  it("shows the Check from its event when the press returns first", () => {
    installAskedAgent();
    expect(heardOwnAiStart(MIND, returned)).toBe(true);
    expect(askedNow()).toBeUndefined();
    emit("agents.ownCheckStarted", started(true));
    expect(askedNow()).toMatchObject({ state: "working", queued: true, background: true });
  });

  // protects=#4343: a Check asked again from the conversation after a failed one, told by its event, takes the failure's place, and its landed end leaves the Note's result on the button; fails_when=the button keeps Check failed after the retried Check landed
  it("takes a failed Check's place when it is asked again", () => {
    installAskedAgent();
    emit("agents.ownCheckStarted", started());
    emit("agents.ownCheck", end("failed", "failed"));
    expect(askedNow()?.state).toBe("failed");

    emit("agents.ownCheckStarted", started());
    expect(askedNow()).toMatchObject({ state: "working" });
    emit("agents.ownCheck", end("landed"));
    expect(askedNow()).toBeUndefined();
  });

  for (const [language, checking] of [
    ["en", "Checking…"],
    ["zh-CN", "正在核对…"],
  ] as const) {
    const t = (key: Parameters<typeof translate>[1], values?: Record<string, string | number>) =>
      translate(language, key, values);
    const buttonWords = () => {
      const asked = askedNow();
      if (!asked) return null;
      const line = t(workingKey("check", false, asked.queued === true), { agent: "Antigravity" });
      return checkButtonOf(
        {
          state: null,
          running: askedRunOf({ asked }, line, t),
          asked: null,
          waiting: false,
          justChecked: false,
          wholeCheck: false,
        },
        t,
        language,
      )?.words;
    };

    // protects=#4343: a window that opens or reloads while the Check waits or runs is seeded from the core's list, shows Queued… then Checking… as the Check goes, and its Stop reaches the core for the Note; fails_when=the window shows nothing for a Check that runs, or its Stop goes nowhere
    it(`shows a Check already queued when it opens, with Stop (${language})`, async () => {
      hydrateOwnAiChecks([started(true)]);
      expect(askedNow()).toMatchObject({ conversationId: "conversation-1", queued: true });
      expect(buttonWords()).toBe(t("checkButton.queued"));

      emit("agents.ownCheckStarted", started());
      expect(buttonWords()).toBe(checking);
      await stopItemCheck({ kind: "note", mindId: MIND });
      expect(coreStop).toHaveBeenCalledWith({ kind: "note", mindId: MIND });
    });
  }
});
