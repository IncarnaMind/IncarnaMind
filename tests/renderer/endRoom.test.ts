import { describe, expect, test } from "vitest";
import {
  type EndRoomScroller,
  holdEndRoom,
  releaseEndRoom,
} from "../../src/renderer/src/editor/endRoom";

/** A Note's scroller 2000 px tall in an 800 px window, scrolled to `scrollTop`. */
function scroller(scrollTop: number) {
  const values = new Map<string, string>();
  const listeners = new Set<() => void>();
  const fake: EndRoomScroller & { scrollTop: number; scroll: (to: number) => void } = {
    scrollHeight: 2000,
    scrollTop,
    clientHeight: 800,
    style: {
      getPropertyValue: (name) => values.get(name) ?? "",
      setProperty: (name, value) => void values.set(name, value ?? ""),
      removeProperty: (name) => {
        const was = values.get(name) ?? "";
        values.delete(name);
        return was;
      },
    },
    addEventListener: (_, listener) => void listeners.add(listener),
    removeEventListener: (_, listener) => void listeners.delete(listener),
    scroll(to) {
      fake.scrollTop = to;
      for (const listener of [...listeners]) listener();
    },
  };
  return fake;
}

const room = (at: EndRoomScroller) => at.style.getPropertyValue("--change-card-room");

describe("the room a docked change card holds at the Note's end (#4111)", () => {
  test("only grows while the card is there", () => {
    const at = scroller(0);
    holdEndRoom(at, 240.2);
    holdEndRoom(at, 180);
    expect(room(at)).toBe("241px");
  });

  test("goes at once when the User is far from the Note's end", () => {
    const at = scroller(0);
    holdEndRoom(at, 240);
    releaseEndRoom(at);
    expect(room(at)).toBe("");
  });

  test("at the Note's end, stays until it is scrolled out of sight, so the text doesn't move", () => {
    const at = scroller(1200);
    holdEndRoom(at, 240);
    releaseEndRoom(at);
    expect(room(at)).toBe("240px");
    at.scroll(1100);
    expect(room(at)).toBe("240px");
    at.scroll(900);
    expect(room(at)).toBe("");
  });

  test("a card docking again before then keeps its own room", () => {
    const at = scroller(1200);
    holdEndRoom(at, 240);
    releaseEndRoom(at);
    holdEndRoom(at, 200);
    at.scroll(0);
    expect(room(at)).toBe("240px");
  });

  test("given back twice and held again, no earlier wait takes the new room", () => {
    const at = scroller(1200);
    holdEndRoom(at, 240);
    releaseEndRoom(at);
    releaseEndRoom(at);
    holdEndRoom(at, 260);
    at.scroll(950);
    expect(room(at)).toBe("260px");
  });
});
