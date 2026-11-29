/**
 * Resting on a second margin mark while one claim card is open shows one card, not two (#3815).
 */
import { beforeEach, describe, expect, test, vi } from "vitest";

const bridge = new Proxy(
  { on: () => () => undefined },
  {
    get: (each, name) =>
      name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
  },
);
vi.stubGlobal("window", { incarnamind: bridge, incarnamindFiles: bridge });

const { closeOpenClaim, closePeekingClaim, setOpenClaim, setPeekingClaim, useChecks } =
  await import("../../src/renderer/src/checks");

beforeEach(() => {
  useChecks.setState({ openClaim: {}, peekingClaim: {} });
});

describe("one claim card open at a time (#3815)", () => {
  // protects=resting on a second margin mark while one claim card is open replaces the open card with the second mark's card, never leaving two cards open at once (#3815); fails_when=openClaim and peekingClaim stay open simultaneously so two claim cards render
  test("peeking a second mark closes an already open claim card in the same or another place", () => {
    setOpenClaim("mind-1", "claim-1");
    expect(useChecks.getState().openClaim).toEqual({ "mind-1": "claim-1" });
    expect(useChecks.getState().peekingClaim).toEqual({});

    // Resting on a second mark in the same Note clears openClaim so only claim-2 is shown.
    setPeekingClaim("mind-1", "claim-2");
    expect(useChecks.getState().openClaim).toEqual({});
    expect(useChecks.getState().peekingClaim).toEqual({ "mind-1": "claim-2" });

    // Resting on a third mark in another place replaces claim-2 cleanly.
    setPeekingClaim("mind-2", "claim-3");
    expect(useChecks.getState().openClaim).toEqual({});
    expect(useChecks.getState().peekingClaim).toEqual({ "mind-2": "claim-3" });

    // Clicking/pinning a mark clears any peeking card.
    setOpenClaim("mind-1", "claim-1");
    expect(useChecks.getState().peekingClaim).toEqual({});
    expect(useChecks.getState().openClaim).toEqual({ "mind-1": "claim-1" });

    // Closing a peeking id that isn't currently peeking is a no-op; closing the active one clears it.
    setPeekingClaim("mind-1", "claim-2");
    closePeekingClaim("mind-1", "claim-1");
    expect(useChecks.getState().peekingClaim).toEqual({ "mind-1": "claim-2" });
    closePeekingClaim("mind-1", "claim-2");
    expect(useChecks.getState().peekingClaim).toEqual({});

    // Closing an open claim clears only that entry.
    setOpenClaim("mind-1", "claim-1");
    closeOpenClaim("mind-1", "claim-1");
    expect(useChecks.getState().openClaim).toEqual({});
  });
});
