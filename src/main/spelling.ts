import { type App, type IpcMainEvent, ipcMain } from "electron";
import { FILES_CHANNELS } from "../shared/bridge";

/**
 * Off macOS, Chromium's spelling checker fetches a dictionary from Google for each language it is
 * given, as a session is made, which nothing the User chose allows (ADR-0022). Turning the checker
 * off doesn't stop that; giving it no language does, and turns it off too.
 */
export function keepSpellingOffline(app: Pick<App, "on">, platform = process.platform): void {
  if (platform === "darwin") return;
  app.on("session-created", (session) => session.setSpellCheckerLanguages([]));
}

/** Adds the words the User chose to keep to the computer's own dictionary. */
export function serveDictionary(trusted: (event: IpcMainEvent) => boolean): void {
  ipcMain.on(FILES_CHANNELS.addToDictionary, (event, word: unknown) => {
    if (trusted(event) && typeof word === "string" && word !== "")
      event.sender.session.addWordToSpellCheckerDictionary(word);
  });
}
