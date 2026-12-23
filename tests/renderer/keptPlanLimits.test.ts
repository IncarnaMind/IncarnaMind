import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const KEY = "incarnamind.planLimits";
const CLAUDE = { id: "pairing-1", name: "Claude Code", client: "claude-code" };
const NOW = new Date("2026-12-23T10:00:00.000Z");
const LATER = "2026-12-23T14:00:00.000Z";
const NOTE = "note-1";
const FILE_CHECK = "file:check-1";

const kept = new Map<string, string>();

/** The window as it opens anew: its own memory gone, what this computer keeps still there. */
async function opened() {
  vi.resetModules();
  const listeners = new Map<string, ((value: unknown) => void)[]>();
  const bridge = new Proxy(
    {},
    {
      get: (_each, name: string) => {
        if (name === "on")
          return (event: string, listener: (value: unknown) => void) => {
            listeners.set(event, [...(listeners.get(event) ?? []), listener]);
            return () => undefined;
          };
        if (name === "getAgents") return async () => ({ enabled: true, pairings: [CLAUDE] });
        return async () => undefined;
      },
    },
  );
  vi.stubGlobal("window", { incarnamind: bridge, incarnamindFiles: {}, addEventListener() {} });
  const asked = await import("../../src/renderer/src/askedAgent");
  const files = await import("../../src/renderer/src/fileCheckStore");
  const limits = await import("../../src/renderer/src/keptPlanLimits");
  asked.installAskedAgent();
  limits.installKeptPlanLimits();
  await vi.advanceTimersByTimeAsync(0);
  return {
    files,
    emit: (event: string, value: unknown) => {
      for (const listener of listeners.get(event) ?? []) listener(value);
    },
    of: (target: string) => asked.useAgentAsked.getState().byKey[`mind:${target}`],
    started: (target: string) =>
      asked.heardOwnCheckStarted({
        mindId: target,
        pairing: CLAUDE as never,
        at: NOW.toISOString(),
      }),
  };
}
type Opened = Awaited<ReturnType<typeof opened>>;

/** A check that Claude Code's plan cut, with some of its marks landed. */
async function cut(window: Opened, target: string) {
  window.started(target);
  window.emit("agents.ownCheck", {
    mindId: target,
    pairingId: CLAUDE.id,
    outcome: "failed",
    problem: "plan-limit",
    marked: true,
    limit: { kind: "plan", resetsAt: LATER },
  });
  await vi.advanceTimersByTimeAsync(0);
}

describe("why a check stopped at the plan's limit, after the app is opened again", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    kept.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // protects=the reason and the reset time are said again after the app is opened, without opening the card, and go once that time has passed; fails_when=the User reopens a half-checked file with no word of why or when, or reads a time gone by
  test("is said again until the plan resets", async () => {
    await cut(await opened(), NOTE);
    const again = await opened();
    expect(again.of(NOTE)).toMatchObject({
      state: "failed",
      toldThere: true,
      agent: CLAUDE,
      problem: { problem: "plan-limit", marked: true, limit: { kind: "plan", resetsAt: LATER } },
    });
    await vi.advanceTimersByTimeAsync(4 * 3_600_000 + 1);
    expect(again.of(NOTE)).toBeUndefined();
    expect((await opened()).of(NOTE)).toBeUndefined();
  });

  test("goes as the next check of that item starts", async () => {
    const first = await opened();
    await cut(first, NOTE);
    await cut(first, "note-2");
    first.started(NOTE);
    const again = await opened();
    expect(again.of(NOTE)).toBeUndefined();
    expect(again.of("note-2")).toBeDefined();
  });

  // protects=nothing is kept of a Note or a file that is gone, and other Notes' changes leave the rest; fails_when=ids of what the User deleted stay on the computer, or a file's reason goes as some Note is renamed
  test("goes with the Note or the file", async () => {
    const first = await opened();
    first.files.noteItemTarget({ kind: "file", documentId: "document-1" }, FILE_CHECK);
    await cut(first, NOTE);
    await cut(first, FILE_CHECK);
    first.emit("minds.changed", [{ id: "note-2" }]);
    expect(kept.get(KEY)).not.toContain(NOTE);
    expect(kept.get(KEY)).toContain(FILE_CHECK);
    first.emit("documents.removed", ["document-1"]);
    expect(kept.has(KEY)).toBe(false);
  });

  test("keeps ids and times alone, and passes over a damaged value", async () => {
    await cut(await opened(), NOTE);
    expect(kept.get(KEY)).not.toContain(CLAUDE.name);
    const whole = JSON.parse(kept.get(KEY) ?? "[]") as object[];
    for (const damaged of ["{", "7", "null", '[null, {"targetId": 3}]']) {
      kept.set(KEY, damaged);
      expect((await opened()).of(NOTE)).toBeUndefined();
    }
    kept.set(KEY, JSON.stringify([{ ...whole[0], resetsAt: "soon" }]));
    expect((await opened()).of(NOTE)).toBeUndefined();
  });
});
