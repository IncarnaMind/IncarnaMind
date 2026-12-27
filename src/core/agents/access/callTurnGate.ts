/**
 * Yields to the event loop between consecutive calls of a connected AI in strict FIFO entry order
 * so back-to-back calls cannot starve Electron OS input or IPC.
 */
export function createCallTurnGate(): () => Promise<void> {
  const yieldToLoop = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 0));
  let gate: Promise<void> = Promise.resolve();
  let hadCall = false;
  return async () => {
    const prev = gate;
    const shouldYield = hadCall;
    hadCall = true;
    const { promise, resolve } = Promise.withResolvers<void>();
    gate = promise;
    try {
      await prev;
      if (shouldYield) await yieldToLoop();
    } finally {
      resolve();
    }
  };
}
