import { isDeepStrictEqual } from "node:util";
import { type BrowserWindow, type IpcMainEvent, ipcMain, type WebContents } from "electron";
import type { NoteStep, NoteTurnEvent } from "../core/api";
import { EVENT_CHANNEL } from "../shared/bridge";
import { NOTE_TURN_STREAM_READY, noteTurnPacket } from "../shared/noteTurnStream";

export function serveNoteTurnStream(trusted: (event: IpcMainEvent) => boolean) {
  const streams = new WeakMap<WebContents, Map<string, NoteStep[]>>();
  const watched = new WeakSet<WebContents>();
  ipcMain.on(NOTE_TURN_STREAM_READY, (event) => {
    const contents = event.sender;
    if (!event.senderFrame || event.senderFrame !== contents.mainFrame || !trusted(event)) return;
    // A new renderer must get a full snapshot before it can read any changes.
    streams.set(contents, new Map());
    if (watched.has(contents)) return;
    watched.add(contents);
    contents.on("did-navigate", () => streams.delete(contents));
    contents.on("render-process-gone", () => streams.delete(contents));
  });

  return (windows: readonly BrowserWindow[], turn: NoteTurnEvent) => {
    for (const window of windows) {
      if (window.isDestroyed()) continue;
      const contents = window.webContents;
      const steps = streams.get(contents);
      contents.send(
        EVENT_CHANNEL,
        "agents.noteTurn",
        noteTurnPacket(turn, steps?.get(turn.turnId), isDeepStrictEqual),
      );
      if (turn.state === "working") steps?.set(turn.turnId, turn.steps);
      else steps?.delete(turn.turnId);
    }
  };
}
