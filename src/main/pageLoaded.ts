type PageEvent = "did-finish-load" | "did-stop-loading";

/** The part of a window's `WebContents` that tells whether its page is there. */
export interface WindowPage {
  isLoadingMainFrame(): boolean;
  on(event: PageEvent, listener: () => void): unknown;
  off(event: PageEvent, listener: () => void): unknown;
}

/**
 * Runs `send` once the page in `contents` is there to hear it: at once, or when the page itself
 * has loaded. Not `isLoading()`, which a frame or a Canvas's view the page adds makes true too,
 * while `did-finish-load` comes only for the page: a send held for it then was never made (#1741).
 * The load's stop wakes it as well, for a load that ended without a `did-finish-load` still to come.
 */
export function whenPageLoaded(contents: WindowPage, send: () => void): void {
  if (!contents.isLoadingMainFrame()) {
    send();
    return;
  }
  const loaded = () => {
    contents.off("did-finish-load", loaded);
    contents.off("did-stop-loading", loaded);
    send();
  };
  contents.on("did-finish-load", loaded);
  contents.on("did-stop-loading", loaded);
}
