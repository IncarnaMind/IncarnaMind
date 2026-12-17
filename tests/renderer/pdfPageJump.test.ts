import { act, createElement, useRef } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { usePdfPageJump } from "../../src/renderer/src/viewer/pdfPageJump";
import { mountViewerDom } from "../helpers/viewerDom";

let viewer: ReturnType<typeof mountViewerDom>;
let jump: ReturnType<typeof usePdfPageJump>;
let scroller: HTMLDivElement;
const moves = vi.fn();
const keepPlace = vi.fn();
const highlight = vi.fn(() => false);

function Harness() {
  const container = useRef(scroller);
  const onPainted = useRef(highlight);
  jump = usePdfPageJump(container, 20, moves, keepPlace, onPainted);
  return null;
}

beforeEach(async () => {
  vi.useFakeTimers();
  viewer = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }));
  scroller = document.createElement("div");
  scroller.scrollTop = 0;
  moves.mockClear();
  keepPlace.mockClear();
  highlight.mockReset().mockReturnValue(false);
  await act(() => viewer.root.render(createElement(Harness)));
});

afterEach(async () => {
  await viewer.unmount();
  vi.useRealTimers();
});

describe("PDF page jumps", () => {
  test("moves once after 300 ms if paint never arrives", async () => {
    await act(() => jump.jumpToPage(10));
    await act(() => vi.advanceTimersByTime(299));
    expect(moves).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(1));
    expect(moves.mock.calls).toEqual([[10]]);
    await act(() => jump.onPageDrawn(10, true));
    expect(moves.mock.calls).toEqual([[10]]);
  });

  test("moves at once when drawing fails", async () => {
    await act(() => jump.jumpToPage(10));
    await act(() => jump.onPageDrawn(10, false, true));
    expect(moves.mock.calls).toEqual([[10]]);
    await act(() => vi.advanceTimersByTime(300));
    expect(moves.mock.calls).toEqual([[10]]);
  });

  test("centers a waiting quote when paint follows the timeout", async () => {
    await act(() => jump.jumpToPage(10));
    await act(() => vi.advanceTimersByTime(300));
    highlight.mockReturnValue(true);
    await act(() => jump.onPageDrawn(10, true));
    expect(highlight).toHaveBeenCalledWith(10);
    expect(moves.mock.calls).toEqual([[10]]);
  });

  test("drops a jump and timer when the User scrolls", async () => {
    await act(() => jump.jumpToPage(10));
    await act(() => {
      scroller.scrollTop = 100;
      jump.cancelIfMoved(100);
    });
    await act(() => vi.advanceTimersByTime(300));
    expect(moves).not.toHaveBeenCalled();
    expect(keepPlace).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a scroll still awaiting its event cancels the timeout", async () => {
    await act(() => jump.jumpToPage(10));
    scroller.scrollTop = 100;
    await act(() => vi.advanceTimersByTime(300));
    expect(moves).not.toHaveBeenCalled();
    expect(keepPlace).toHaveBeenCalledOnce();
  });

  test("a second jump cancels the first timer", async () => {
    await act(() => jump.jumpToPage(10));
    await act(() => vi.advanceTimersByTime(200));
    await act(() => jump.jumpToPage(15));
    await act(() => vi.advanceTimersByTime(100));
    expect(moves).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTime(200));
    expect(moves.mock.calls).toEqual([[15]]);
  });

  test("closing or replacing the viewer cancels the timer", async () => {
    await act(() => jump.jumpToPage(10));
    await act(() => viewer.root.render(createElement(Harness, { key: "new-document" })));
    await act(() => vi.advanceTimersByTime(300));
    expect(moves).not.toHaveBeenCalled();
    await act(() => jump.jumpToPage(12));
    await act(() => viewer.root.unmount());
    await act(() => vi.advanceTimersByTime(300));
    expect(moves).not.toHaveBeenCalled();
  });

  test("paint at 200 ms moves once and cancels the timer", async () => {
    await act(() => jump.jumpToPage(10));
    await act(() => vi.advanceTimersByTime(200));
    await act(() => jump.onPageDrawn(10, true));
    expect(moves.mock.calls).toEqual([[10]]);
    await act(() => vi.advanceTimersByTime(100));
    expect(moves.mock.calls).toEqual([[10]]);
  });
});
