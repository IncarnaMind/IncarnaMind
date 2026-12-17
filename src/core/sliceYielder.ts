/** Yields to the event loop whenever the current synchronous slice exceeds `budgetMs` (#4392). */
export function createSliceYielder(budgetMs = 8): () => Promise<void> {
  let sliceStart = performance.now();
  return async () => {
    if (performance.now() - sliceStart < budgetMs) return;
    await new Promise<void>((resolveImmediate) => setImmediate(resolveImmediate));
    sliceStart = performance.now();
  };
}
