import { create } from "zustand";

/** The Notes whose suggestions went, on this computer: they don't come back after a restart. */
const GONE_KEY = "incarnamind.noteStarters.gone";

function saved(): Record<string, true> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(GONE_KEY) ?? "[]");
    return Array.isArray(ids)
      ? Object.fromEntries(ids.filter((id) => typeof id === "string").map((id) => [id, true]))
      : {};
  } catch {
    return {};
  }
}

export const useStartersGone = create<{ gone: Record<string, true> }>(() => ({ gone: saved() }));

export function rememberStartersGone(mindId: string): void {
  const { gone } = useStartersGone.getState();
  if (gone[mindId]) return;
  const next: Record<string, true> = { ...gone, [mindId]: true };
  useStartersGone.setState({ gone: next });
  try {
    localStorage.setItem(GONE_KEY, JSON.stringify(Object.keys(next)));
  } catch {
    // Storage unavailable: they stay gone until the window closes.
  }
}
