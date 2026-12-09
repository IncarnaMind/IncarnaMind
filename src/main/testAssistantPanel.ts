/** Test-only CLI switch (#4255): shows the retired assistant panel in specs that still exercise it. */
export const testAssistantPanel =
  import.meta.env.MODE === "test" && process.argv.includes("--incarnamind-test-assistant-panel");

/** Adds the test-only panel flag to a window URL's query params when enabled. */
export function withTestAssistantPanel(query: Record<string, string>): Record<string, string> {
  return testAssistantPanel ? { ...query, testAssistantPanel: "1" } : query;
}

/** Builds the meeting panel URL with the test-only panel query param when enabled. */
export function meetingPanelUrl(rendererUrl: string): string {
  const url = new URL("meetingPanel.html", `${rendererUrl}/`);
  if (testAssistantPanel) url.searchParams.set("testAssistantPanel", "1");
  return url.href;
}

/** Load-file options for the meeting panel renderer with the test-only panel query param when enabled. */
export function meetingPanelFileOptions(): { query: Record<string, string> } | undefined {
  return testAssistantPanel ? { query: { testAssistantPanel: "1" } } : undefined;
}
