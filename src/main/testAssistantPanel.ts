import { join } from "node:path";
import type { BrowserWindow } from "electron";

/** Test-only CLI switch (#4255): shows the retired assistant panel in specs that still exercise it. */
export const testAssistantPanel =
  import.meta.env.MODE === "test" && process.argv.includes("--incarnamind-test-assistant-panel");

/** Adds the test-only panel flag to a window URL's query params when enabled. */
export function withTestAssistantPanel(query: Record<string, string>): Record<string, string> {
  return testAssistantPanel ? { ...query, testAssistantPanel: "1" } : query;
}

/** Loads the meeting help panel renderer with the test-only panel query param when enabled. */
export function loadMeetingPanel(window: BrowserWindow, dir: string, rendererUrl?: string): void {
  const query = testAssistantPanel ? { testAssistantPanel: "1" } : undefined;
  if (rendererUrl) {
    const url = new URL("meetingPanel.html", `${rendererUrl}/`);
    if (query) url.searchParams.set("testAssistantPanel", "1");
    void window.loadURL(url.href);
    return;
  }
  void window.loadFile(join(dir, "../renderer/meetingPanel.html"), query ? { query } : undefined);
}
