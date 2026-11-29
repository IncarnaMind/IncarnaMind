/**
 * Resting on a second margin mark in the same place while one claim card is open shows one card,
 * not two, while keeping the same Note open in two tab groups lets each group hold its own card
 * (#3815).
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

const {
  closeOpenClaim,
  closePeekingClaim,
  setClaimFocus,
  setOpenClaim,
  setPeekingClaim,
  useChecks,
} = await import("../../src/renderer/src/checks");

beforeEach(() => {
  useChecks.setState({ openClaim: {}, peekingClaim: {}, focusClaim: {} });
});

describe("one claim card open at a time per place (#3815)", () => {
  // protects=resting on a second margin mark while one claim card is open replaces the open card in that place, never leaving two cards open in the same place (#3815); fails_when=openClaim and peekingClaim stay open simultaneously in the same place
  test("peeking a second mark replaces an already open claim card in the same place", () => {
    setOpenClaim("tab-1", "claim-1");
    setClaimFocus("tab-1", "claim-1");
    expect(useChecks.getState().openClaim).toEqual({ "tab-1": "claim-1" });
    expect(useChecks.getState().peekingClaim).toEqual({});

    // Resting on a second mark in the same place clears openClaim and focusClaim there.
    setPeekingClaim("tab-1", "claim-2");
    expect(useChecks.getState().openClaim).toEqual({});
    expect(useChecks.getState().focusClaim).toEqual({});
    expect(useChecks.getState().peekingClaim).toEqual({ "tab-1": "claim-2" });

    // Clicking/pinning a mark clears the peeking card in that place.
    setOpenClaim("tab-1", "claim-1");
    expect(useChecks.getState().peekingClaim).toEqual({});
    expect(useChecks.getState().openClaim).toEqual({ "tab-1": "claim-1" });

    // Closing a peeking id that isn't currently peeking is a no-op; closing the active one clears it.
    setPeekingClaim("tab-1", "claim-2");
    closePeekingClaim("tab-1", "claim-1");
    expect(useChecks.getState().peekingClaim).toEqual({ "tab-1": "claim-2" });
    closePeekingClaim("tab-1", "claim-2");
    expect(useChecks.getState().peekingClaim).toEqual({});

    // Closing an open claim clears only that entry.
    setOpenClaim("tab-1", "claim-1");
    closeOpenClaim("tab-1", "claim-1");
    expect(useChecks.getState().openClaim).toEqual({});
  });

  // protects=with the same Note open in two tab groups, pinning a card on the left and resting on a mark on the right keeps each group's own card independent (checkPlace.ts, #3815); fails_when=setOpenClaim or setPeekingClaim wipes another place's open, peeking, or focused claim
  test("two groups showing the same Note each keep their own open or peeking card", () => {
    setOpenClaim("tab-left", "claim-1");
    setClaimFocus("tab-left", "claim-1");

    // Resting on a mark in the right group opens a card there without closing the left group's card.
    setPeekingClaim("tab-right", "claim-2");
    expect(useChecks.getState().openClaim).toEqual({ "tab-left": "claim-1" });
    expect(useChecks.getState().focusClaim).toEqual({ "tab-left": "claim-1" });
    expect(useChecks.getState().peekingClaim).toEqual({ "tab-right": "claim-2" });

    // Resting on another mark in the left group replaces only the left group's card.
    setPeekingClaim("tab-left", "claim-3");
    expect(useChecks.getState().openClaim).toEqual({});
    expect(useChecks.getState().focusClaim).toEqual({});
    expect(useChecks.getState().peekingClaim).toEqual({
      "tab-left": "claim-3",
      "tab-right": "claim-2",
    });

    // Pinning a card in the right group clears only the right group's peek.
    setOpenClaim("tab-right", "claim-4");
    expect(useChecks.getState().openClaim).toEqual({ "tab-right": "claim-4" });
    expect(useChecks.getState().peekingClaim).toEqual({ "tab-left": "claim-3" });
  });
});
