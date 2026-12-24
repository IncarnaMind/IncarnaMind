import type { App } from "electron";

/**
 * Off macOS, Chromium's spelling checker fetches a dictionary from Google for each language it is
 * given, as a session is made, which nothing the User chose allows (ADR-0022). Turning the checker
 * off doesn't stop that; giving it no language does, and turns it off too.
 */
export function keepSpellingOffline(app: Pick<App, "on">, platform = process.platform): void {
  if (platform === "darwin") return;
  app.on("session-created", (session) => session.setSpellCheckerLanguages([]));
}
