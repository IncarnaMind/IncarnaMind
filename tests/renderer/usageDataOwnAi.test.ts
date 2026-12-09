/**
 * Only a landed turn of the User's own AI (or a kept request) counts as their first own answer
 * for the usage-data nudge (#766, #3791, #4256): working, failed or stopped turns do not.
 */
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, test } from "vitest";
import type { GettingStarted } from "../../src/core/api";
import { chooseNudge } from "../../src/renderer/src/nudges";

const listeners = new Map<string, Set<(payload: unknown) => void>>();
let savedGettingStarted: Partial<GettingStarted> = {};

const bridge = {
  on: (event: string, listener: (payload: unknown) => void) => {
    const registered = listeners.get(event) ?? new Set<(payload: unknown) => void>();
    registered.add(listener);
    listeners.set(event, registered);
    return () => registered.delete(listener);
  },
  updateSettings: async (patch: { device?: { gettingStarted?: Partial<GettingStarted> } }) => {
    if (patch.device?.gettingStarted) {
      savedGettingStarted = { ...savedGettingStarted, ...patch.device.gettingStarted };
    }
    return {
      device: {
        gettingStarted: {
          started: true,
          hidden: true,
          citationChecked: false,
          mistakeSeen: false,
          indexed: false,
          askedOwn: false,
          askedReady: false,
          ...savedGettingStarted,
        },
      },
    };
  },
};

const page = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(page.defaultView, { incarnamind: bridge, incarnamindFiles: bridge });
Object.assign(globalThis, {
  window: page.defaultView,
  document: page,
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
});

const { useAppStore } = await import("../../src/renderer/src/store");

function emit(event: string, payload: unknown): void {
  for (const listener of listeners.get(event) ?? []) listener(payload);
}

const RELEASE_USAGE = {
  available: true,
  enabled: false,
  testerBuild: false,
  asked: false,
  localMode: false,
  endpoint: null,
  lastSentAt: null,
  lastError: null,
};

describe("usage-data nudge on the User's own AI (#4256)", () => {
  beforeEach(() => {
    savedGettingStarted = {};
    useAppStore.setState({
      ownAnswerArrived: false,
      askedOwnAtLaunch: false,
      usageNotice: "auto",
      settings: {
        device: {
          gettingStarted: {
            started: true,
            hidden: true,
            citationChecked: false,
            mistakeSeen: false,
            indexed: false,
            askedOwn: false,
            askedReady: false,
          },
        },
      } as unknown as NonNullable<ReturnType<typeof useAppStore.getState>["settings"]>,
      privacy: {
        usageData: RELEASE_USAGE,
      } as unknown as NonNullable<ReturnType<typeof useAppStore.getState>["privacy"]>,
    });
  });

  test("working, failed and stopped own-AI turns never trigger the usage-data card", () => {
    for (const state of ["working", "failed", "stopped"] as const) {
      emit("agents.noteTurn", {
        mindId: "mind-1",
        conversationId: "conv-1",
        turnId: "turn-1",
        state,
      });
    }
    const store = useAppStore.getState();
    expect(store.ownAnswerArrived).toBe(false);
    expect(savedGettingStarted.askedOwn).toBeUndefined();
    expect(chooseNudge(store)).toBeNull();
  });

  test("a landed own-AI turn triggers the usage-data card in the same session", () => {
    emit("agents.noteTurn", {
      mindId: "mind-1",
      conversationId: "conv-1",
      turnId: "turn-1",
      state: "landed",
    });
    const store = useAppStore.getState();
    expect(store.ownAnswerArrived).toBe(true);
    expect(savedGettingStarted.askedOwn).toBe(true);
    expect(chooseNudge(store)).toBe("usage-data");
  });

  test("a kept outside-agent request triggers the usage-data card too", () => {
    emit("agents.request", { id: "req-1" });
    const store = useAppStore.getState();
    expect(store.ownAnswerArrived).toBe(true);
    expect(savedGettingStarted.askedOwn).toBe(true);
    expect(chooseNudge(store)).toBe("usage-data");
  });
});
