/**
 * Remembers what a page was drawing when it stopped answering, or when it crashed, so the next
 * start doesn't draw it again by itself: a window, or a Canvas's own page. Kept in a file, as the
 * User may have to end the app.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type IpcMainEvent, type IpcMainInvokeEvent, ipcMain, type WebContents } from "electron";
import type { Logger } from "../core/adapters";
import { FILES_CHANNELS } from "../shared/bridge";
import { type DrawnItem, isDrawnItem, sameItem } from "../shared/drawnItem";

const FILE = "stopped-items.json";
/** How long after a tab begins to draw its item that item is what a stop is put down to. */
const DRAWING_MS = 60_000;
const ASK_EVERY_MS = 1000;
const STILL_MS = 2000;

interface Drawing {
  item: DrawnItem;
  until: number;
}

export function serveStoppingItems(
  dataDir: string,
  logger: Logger,
  trusted: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean,
): { drawing(contents: WebContents, item: DrawnItem): void } {
  const file = join(dataDir, FILE);
  let stopped = readItems(file);
  const drawings = new Map<WebContents, Drawing>();

  const keep = (items: DrawnItem[]) => {
    stopped = items;
    try {
      writeFileSync(file, JSON.stringify(items));
    } catch (error) {
      logger.warn("window.stoppedItemsNotKept", { error: String(error) });
    }
  };
  const isStopped = (item: DrawnItem) => stopped.some((each) => sameItem(each, item));
  const stop = (item: DrawnItem) => {
    logger.warn("window.stoppedDrawing", { kind: item.kind });
    if (!isStopped(item)) keep([...stopped, item]);
  };
  const goesOn = (item: DrawnItem) => {
    if (isStopped(item)) keep(stopped.filter((each) => !sameItem(each, item)));
  };

  async function follow(contents: WebContents, drawing: Drawing): Promise<void> {
    const current = () => !contents.isDestroyed() && drawings.get(contents) === drawing;
    while (current() && performance.now() < drawing.until) {
      const { item } = drawing;
      let late: DrawnItem | null = null;
      const still = setTimeout(() => {
        if (!current()) return;
        // Another tab may have begun to draw since the page was asked.
        late = drawing.item;
        stop(late);
      }, STILL_MS);
      // Answered once the page's own thread is free.
      await contents.executeJavaScript("0").finally(() => clearTimeout(still));
      if (!current()) return;
      goesOn(late ?? item);
      await new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS));
    }
    if (drawings.get(contents) === drawing) drawings.delete(contents);
  }

  function heed(contents: WebContents): void {
    contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) drawings.delete(contents);
    });
    contents.on("render-process-gone", (_event, { reason }) => {
      const drawing = drawings.get(contents);
      if (drawing && reason !== "clean-exit") stop(drawing.item);
      drawings.delete(contents);
    });
    contents.once("destroyed", () => drawings.delete(contents));
  }
  const heeded = new WeakSet<WebContents>();

  ipcMain.handle(FILES_CHANNELS.stoppedItems, (event) => (trusted(event) ? stopped : []));
  ipcMain.on(FILES_CHANNELS.drawing, (event, item: unknown) => {
    if (trusted(event) && isDrawnItem(item)) drawing(event.sender, item);
  });

  function drawing(contents: WebContents, item: DrawnItem): void {
    if (!heeded.has(contents)) {
      heeded.add(contents);
      heed(contents);
    }
    const until = performance.now() + DRAWING_MS;
    const already = drawings.get(contents);
    if (already) {
      Object.assign(already, { item, until });
      return;
    }
    const begun = { item, until };
    drawings.set(contents, begun);
    follow(contents, begun).catch((error: unknown) => {
      drawings.delete(contents);
      if (!contents.isDestroyed()) logger.warn("window.notFollowed", { error: String(error) });
    });
  }

  return { drawing };
}

function readItems(file: string): DrawnItem[] {
  try {
    const kept: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(kept) ? kept.filter(isDrawnItem) : [];
  } catch {
    return [];
  }
}
