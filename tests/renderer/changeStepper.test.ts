import { describe, expect, it } from "vitest";
import {
  type CardSnapshot,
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

  // protects=resolving any waiting change advances to the next waiting change after the resolved one and wraps to the first at the end; fails_when=resolving jumps back to index 0 mid-list or steps backward at the end
  it("advances to the next waiting change after a resolution and wraps at the end", () => {
    const prev = [card("a"), card("b"), card("c"), card("d")];
    const seen = new Set(["a", "b", "c", "d"]);

    // Resolving middle card "b" (e.g. via Cmd+Enter with caret leaving proposals) advances to "c".
    const afterMiddle = resolveSteppedCard({
      cards: [card("a"), card("c"), card("d")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "b",
      activeId: null,
      prevActiveId: "b",
      undoPopped: false,
    });
    expect(afterMiddle).toEqual({ currentId: "c", activeIndex: 1, restoredCard: null });

    // Resolving first card "a" advances to "b".
    const afterFirst = resolveSteppedCard({
      cards: [card("b"), card("c"), card("d")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "a",
      activeId: null,
      prevActiveId: "a",
      undoPopped: false,
    });
    expect(afterFirst).toEqual({ currentId: "b", activeIndex: 0, restoredCard: null });

    // Resolving the last card "d" wraps to "a" (index 0), NOT backward to "c".
    const afterLast = resolveSteppedCard({
      cards: [card("a"), card("b"), card("c")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "d",
      activeId: null,
      prevActiveId: "d",
      undoPopped: false,
    });
    expect(afterLast).toEqual({ currentId: "a", activeIndex: 0, restoredCard: null });

    // Resolving a non-current card "c" (e.g. direct card Accept in wide margin) advances to "d".
    const afterNonCurrent = resolveSteppedCard({
      cards: [card("a"), card("b"), card("d")],
      prevCards: prev,
      seenIds: seen,
      steppedId: "b",
      activeId: null,
      prevActiveId: null,
      undoPopped: false,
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
    });
    expect(afterOnly).toEqual({ currentId: null, activeIndex: 0, restoredCard: null });
    expect(nextCardAfterRemoved([card("a")], [])).toBeNull();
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
