import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { whenPageLoaded } from "../../src/main/pageLoaded";

/** A window's contents, its page loading or not, as Electron reports them. */
function windowPage(pageLoading: boolean) {
  const events = new EventEmitter();
  return Object.assign(events, {
    isLoadingMainFrame: () => pageLoading,
    // A frame or a Canvas's view the page adds is loading too; only the page's own load counts.
    isLoading: () => true,
  });
}

// protects=a message to a window whose page has loaded reaches it while a frame or view in it loads, and one to a page still loading reaches it once, when it loads or its load stops (#1741); fails_when=the message waits on isLoading() for a did-finish-load that never comes, or is sent twice
test("a page that has loaded hears at once, though a frame in it is still loading", () => {
  const send = vi.fn();
  whenPageLoaded(windowPage(false), send);
  expect(send).toHaveBeenCalledTimes(1);
});

test.each(["did-finish-load", "did-stop-loading"])(
  "a page still loading hears once, at its %s",
  (event) => {
    const page = windowPage(true);
    const send = vi.fn();
    whenPageLoaded(page, send);
    expect(send).not.toHaveBeenCalled();
    page.emit(event);
    page.emit("did-finish-load");
    page.emit("did-stop-loading");
    expect(send).toHaveBeenCalledTimes(1);
    expect(page.listenerCount("did-finish-load") + page.listenerCount("did-stop-loading")).toBe(0);
  },
);
