/**
 * Tracks Note Check holds started in this window so Window A ignores its own `check.running`
 * broadcast while planning or showing its price question, and closes that question if another
 * window stops the held Check (#3937).
 */
const ownedHolds = new Set<string>();
const endedListeners = new Set<(mindId: string, requestId: string) => void>();

export function claimCheckHold(requestId: string): void {
  ownedHolds.add(requestId);
}

export function releaseCheckHold(requestId: string): void {
  ownedHolds.delete(requestId);
}

export function isCheckHoldOwned(requestId: string): boolean {
  return ownedHolds.has(requestId);
}

export function onHeldCheckEnded(
  listener: (mindId: string, requestId: string) => void,
): () => void {
  endedListeners.add(listener);
  return () => endedListeners.delete(listener);
}

/** Handles `running: false` for a request held by this window; returns true when owned here. */
export function endOwnedCheckHold(mindId: string, requestId: string): boolean {
  if (!ownedHolds.delete(requestId)) return false;
  for (const listener of endedListeners) listener(mindId, requestId);
  return true;
}

export function resetCheckHolds(): void {
  ownedHolds.clear();
}
