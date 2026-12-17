import { describe, expect, it } from "vitest";
import {
  activeChangeCardId,
  type CardSnapshot,
  narrowCardWithBar,
  nextCardAfterRemoved,
  resolveSteppedCard,
} from "../../src/renderer/src/editor/changeStepperState";

const card = (id: string, ids: readonly string[] = [id]): CardSnapshot => ({ id, ids });

describe("changeStepper (#4243)", () => {
  // protects=a newly arriving change before, at, or after the current waiting change joins the list and count without moving the User off the change they are reviewing; fails_when=restoredCard or activeId steals current to a brand-new card
  it("keeps current fixed when a new change arrives before, at, or after it", () => {
    const prev = [card("a"), card("b"), card("c")];
    const seen = new Set(["a", "b", "c"]);

    // Arrival before current ("b") shifts its index from 1 -> 2, keeping "b" current.
    const before = resolveSteppedCard({
      cards: [card("d"), card("a"), card("b"), card("c")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "b",
      activeId: null,
      prevActiveId: null,
      undoPopped: false,
    });
    expect(before).toEqual({ currentId: "b", activeIndex: 2, restoredCard: null });

    // Arrival after current ("b") leaves it at index 1 of 4.
    const after = resolveSteppedCard({
      cards: [card("a"), card("b"), card("c"), card("d")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "b",
      activeId: null,
      prevActiveId: null,
      undoPopped: false,
    });
    expect(after).toEqual({ currentId: "b", activeIndex: 1, restoredCard: null });

    // Arrival adjacent at current ("d" in same paragraph from another request) keeps "b" current.
    const adjacent = resolveSteppedCard({
      cards: [card("a"), card("b"), card("d"), card("c")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "b",
      activeId: null,
      prevActiveId: null,
      undoPopped: false,
    });
    expect(adjacent).toEqual({ currentId: "b", activeIndex: 1, restoredCard: null });

    // Arrival merging into current from the same request even when prepended ahead of "b" keeps
    // that merged card current without treating it as a restored card.
    const merged = resolveSteppedCard({
      cards: [card("a"), card("b0", ["b0", "b"]), card("c")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "b",
      activeId: null,
      prevActiveId: null,
      undoPopped: false,
    });
    expect(merged).toEqual({ currentId: "b0", activeIndex: 1, restoredCard: null });
  });

  // protects=typing while a new change arrives never moves current off the change the User was reviewing, even if the newly arrived change lands right under the caret; fails_when=activeId from a newly arrived card steals current
  it("keeps current fixed when a new change arrives while typing, even under the caret", () => {
    const prev = [card("a"), card("b"), card("c")];
    const seen = new Set(["a", "b", "c"]);

    // Caret is outside waiting changes while typing, and new card "d" lands directly on the caret.
    const underCaret = resolveSteppedCard({
      cards: [card("a"), card("b"), card("c"), card("d")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "b",
      activeId: "d",
      prevActiveId: null,
      undoPopped: false,
    });
    expect(underCaret).toEqual({ currentId: "b", activeIndex: 1, restoredCard: null });

    // If a second proposal from "d"'s request then prepends "d0" to that card while the caret
    // stays stationary on "d", activeId changes from "d" to "d0" for the same card: "b" stays current.
    const prependedUnderCaret = resolveSteppedCard({
      cards: [card("a"), card("b"), card("c"), card("d0", ["d0", "d"])],
      prevCards: [card("a"), card("b"), card("c"), card("d")],
      seenIds: new Set(["a", "b", "c", "d"]),
      steppedId: "b",
      activeId: "d0",
      prevActiveId: "d",
      undoPopped: false,
    });
    expect(prependedUnderCaret).toEqual({ currentId: "b", activeIndex: 1, restoredCard: null });

    // Once "d" already existed on the previous render, moving the caret into "d" DOES select it.
    const nextRenderCards = [card("a"), card("b"), card("c"), card("d")];
    const intentionalCaret = resolveSteppedCard({
      cards: nextRenderCards,
      prevCards: nextRenderCards,
      seenIds: new Set(["a", "b", "c", "d"]),
      steppedId: "b",
      activeId: "d",
      prevActiveId: null,
      undoPopped: false,
    });
    expect(intentionalCaret).toEqual({ currentId: "d", activeIndex: 3, restoredCard: null });
  });

  // protects=resolving any waiting change via User Accept/Reject advances to the next waiting change after the resolved one and wraps to the first at the end; fails_when=resolving jumps back to index 0 mid-list or steps backward at the end
  it("advances to the next waiting change after a resolution and wraps at the end", () => {
    const prev = [card("a"), card("b"), card("c"), card("d")];
    const seen = new Set(["a", "b", "c", "d"]);

    // Resolving middle card "b" (e.g. via Cmd+Enter with caret leaving proposals) advances to "c".
    const nextAfterMiddle = nextCardAfterRemoved(prev, [card("a"), card("c"), card("d")]);
    expect(nextAfterMiddle?.id).toBe("c");
    const afterMiddle = resolveSteppedCard({
      cards: [card("a"), card("c"), card("d")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "b",
      activeId: null,
      prevActiveId: "b",
      undoPopped: false,
      advancedId: nextAfterMiddle?.id ?? null,
    });
    expect(afterMiddle).toEqual({ currentId: "c", activeIndex: 1, restoredCard: null });

    // Resolving first card "a" advances to "b".
    const nextAfterFirst = nextCardAfterRemoved(prev, [card("b"), card("c"), card("d")]);
    expect(nextAfterFirst?.id).toBe("b");
    const afterFirst = resolveSteppedCard({
      cards: [card("b"), card("c"), card("d")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "a",
      activeId: null,
      prevActiveId: "a",
      undoPopped: false,
      advancedId: nextAfterFirst?.id ?? null,
    });
    expect(afterFirst).toEqual({ currentId: "b", activeIndex: 0, restoredCard: null });

    // Resolving the last card "d" wraps to "a" (index 0), NOT backward to "c".
    const nextAfterLast = nextCardAfterRemoved(prev, [card("a"), card("b"), card("c")]);
    expect(nextAfterLast?.id).toBe("a");
    const afterLast = resolveSteppedCard({
      cards: [card("a"), card("b"), card("c")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "d",
      activeId: null,
      prevActiveId: "d",
      undoPopped: false,
      advancedId: nextAfterLast?.id ?? null,
    });
    expect(afterLast).toEqual({ currentId: "a", activeIndex: 0, restoredCard: null });

    // Resolving a non-current card "c" (e.g. direct card Accept in wide margin) advances to "d".
    const nextAfterNonCurrent = nextCardAfterRemoved(prev, [card("a"), card("b"), card("d")]);
    expect(nextAfterNonCurrent?.id).toBe("d");
    const afterNonCurrent = resolveSteppedCard({
      cards: [card("a"), card("b"), card("d")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "b",
      activeId: null,
      prevActiveId: null,
      undoPopped: false,
      advancedId: nextAfterNonCurrent?.id ?? null,
    });
    expect(afterNonCurrent).toEqual({ currentId: "d", activeIndex: 2, restoredCard: null });

    // Resolving the last remaining card leaves currentId null.
    const afterOnly = resolveSteppedCard({
      cards: [],
      prevCards: [card("a")],
      seenIds: new Set(["a"]),
      steppedId: "a",
      activeId: null,
      prevActiveId: "a",
      undoPopped: false,
      advancedId: null,
    });
    expect(afterOnly).toEqual({ currentId: null, activeIndex: 0, restoredCard: null });
    expect(nextCardAfterRemoved([card("a")], [])).toBeNull();
  });

  // protects=a change withdrawn or revised without User Accept/Reject leaves current where it is (or on its replacement / nearest after it if current itself vanished); fails_when=non-user removal triggers nextCardAfterRemoved and jumps current to another card
  it("keeps current fixed when another change is withdrawn or revised, and stays in place when current is revised", () => {
    const prev = [card("p1"), card("p2"), card("p3"), card("p4"), card("p5")];
    const seen = new Set(["p1", "p2", "p3", "p4", "p5"]);

    // Withdrawing a later change (p4) leaves current on p2 (2 of 4), not jumping to p5.
    const withdrawAfter = resolveSteppedCard({
      cards: [card("p1"), card("p2"), card("p3"), card("p5")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "p2",
      activeId: "p2",
      prevActiveId: "p2",
      undoPopped: false,
    });
    expect(withdrawAfter).toEqual({ currentId: "p2", activeIndex: 1, restoredCard: null });

    // Withdrawing an earlier change (p1) leaves current on p2 (1 of 4).
    const withdrawBefore = resolveSteppedCard({
      cards: [card("p2"), card("p3"), card("p4"), card("p5")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "p2",
      activeId: "p2",
      prevActiveId: "p2",
      undoPopped: false,
    });
    expect(withdrawBefore).toEqual({ currentId: "p2", activeIndex: 0, restoredCard: null });

    // AI revising a later change (p4 -> p4-rev) leaves current on p2 (2 of 5).
    const reviseLater = resolveSteppedCard({
      cards: [card("p1"), card("p2"), card("p3"), card("p4-rev"), card("p5")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "p2",
      activeId: "p2",
      prevActiveId: "p2",
      undoPopped: false,
    });
    expect(reviseLater).toEqual({ currentId: "p2", activeIndex: 1, restoredCard: null });

    // AI revising the current change (p2 -> p2-rev) stays at index 1 (p2-rev), not jumping to p3.
    const reviseCurrent = resolveSteppedCard({
      cards: [card("p1"), card("p2-rev"), card("p3"), card("p4"), card("p5")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "p2",
      activeId: "p2-rev",
      prevActiveId: "p2",
      undoPopped: false,
    });
    expect(reviseCurrent).toEqual({ currentId: "p2-rev", activeIndex: 1, restoredCard: null });

    // Withdrawing the current change itself (p2 gone) moves to nearest after it (p3, index 1).
    const withdrawCurrent = resolveSteppedCard({
      cards: [card("p1"), card("p3"), card("p4"), card("p5")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "p2",
      activeId: null,
      prevActiveId: "p2",
      undoPopped: false,
    });
    expect(withdrawCurrent).toEqual({ currentId: "p3", activeIndex: 1, restoredCard: null });

    // Withdrawing the last card while it was current falls back to the nearest remaining card (p4).
    const withdrawLast = resolveSteppedCard({
      cards: [card("p1"), card("p2"), card("p3"), card("p4")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "p5",
      activeId: null,
      prevActiveId: "p5",
      undoPopped: false,
    });
    expect(withdrawLast).toEqual({ currentId: "p4", activeIndex: 3, restoredCard: null });
  });

  // protects=activeChangeCardId opens the same single Change Card at a shared boundary as `.proposal-current` and keyboard shortcuts (#4243); fails_when=narrow card opens the adjacent preceding proposal instead of stepped/shortcut target
  it("resolves activeChangeCardId to the stepped or shortcut target at a shared boundary", () => {
    const cards = [card("a"), card("c")];
    const empty = new Set<string>();
    expect(
      activeChangeCardId({
        cards,
        selectedIds: empty,
        steppedIds: new Set(["c"]),
        shortcutTargetIds: new Set(["c"]),
        shownId: "a",
        atSelIds: ["a", "c"],
      }),
    ).toBe("c");
    expect(
      activeChangeCardId({
        cards,
        selectedIds: empty,
        steppedIds: empty,
        shortcutTargetIds: new Set(["c"]),
        shownId: "a",
        atSelIds: ["a", "c"],
      }),
    ).toBe("c");
    expect(
      activeChangeCardId({
        cards,
        selectedIds: empty,
        steppedIds: empty,
        shortcutTargetIds: empty,
        shownId: "a",
        atSelIds: ["a", "c"],
      }),
    ).toBe("a");
  });

  it("in the narrow window with the bar up, the card is only ever the bar's change (#4200)", () => {
    const cards = [card("a"), card("b"), card("c")];
    const empty = new Set<string>();
    const reach = {
      cards,
      selectedIds: empty,
      shortcutTargetIds: empty,
      steppedIds: new Set(["a"]),
    };
    expect(narrowCardWithBar({ ...reach, shownId: "c", atSelIds: ["a"] })).toBe("a");
    expect(narrowCardWithBar({ ...reach, shownId: "c", atSelIds: [] })).toBeNull();
    expect(narrowCardWithBar({ ...reach, shownId: "a", atSelIds: [] })).toBe("a");
    expect(narrowCardWithBar({ ...reach, shownId: null, atSelIds: ["a"] })).toBe("a");
    expect(narrowCardWithBar({ ...reach, steppedIds: empty, shownId: "c", atSelIds: [] })).toBe(
      "c",
    );
  });

  // protects=Undo restores focus to the undone change (both via previously seen id and via UndoManager pop after tab reopen), while Undo of unrelated typing keeps current fixed; fails_when=undone change is ignored or unrelated Undo moves current
  it("returns to the undone change on Undo without moving on unrelated typing Undo", () => {
    const restoredBySeen = resolveSteppedCard({
      cards: [card("a"), card("b"), card("c"), card("d")],
      prevCards: [card("a"), card("c"), card("d")],
      seenIds: new Set(["a", "b", "c", "d"]),
      steppedId: "c",
      activeId: null,
      prevActiveId: null,
      undoPopped: false,
    });
    expect(restoredBySeen).toEqual({
      currentId: "b",
      activeIndex: 1,
      restoredCard: card("b"),
    });

    // Even with an empty seenIds set (e.g. reopened tab with kept history), undoPopped catches Undo.
    const restoredByUndoPop = resolveSteppedCard({
      cards: [card("a"), card("b"), card("c")],
      prevCards: [card("a"), card("c")],
      seenIds: new Set(["a", "c"]),
      steppedId: "c",
      activeId: null,
      prevActiveId: null,
      undoPopped: true,
    });
    expect(restoredByUndoPop).toEqual({
      currentId: "b",
      activeIndex: 1,
      restoredCard: card("b"),
    });

    // Unrelated typing Undo changes no waiting cards: current stays put.
    const typingUndo = resolveSteppedCard({
      cards: [card("a"), card("b"), card("c")],
      prevCards: [card("a"), card("b"), card("c")],
      seenIds: new Set(["a", "b", "c"]),
      steppedId: "b",
      activeId: null,
      prevActiveId: null,
      undoPopped: true,
    });
    expect(typingUndo).toEqual({ currentId: "b", activeIndex: 1, restoredCard: null });
  });
});
