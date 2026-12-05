const MIND_EXPLAINED_KEY = "incarnamind.mindExplained";

/** Whether the sentence saying what a Mind is has been shown and written past (#721). */
export function mindExplained(): boolean {
  try {
    return localStorage.getItem(MIND_EXPLAINED_KEY) === "1";
  } catch {
    return true;
  }
}

export function rememberMindExplained(): void {
  try {
    localStorage.setItem(MIND_EXPLAINED_KEY, "1");
  } catch {
    // Without storage the sentence shows again next time, which does no harm.
  }
}
