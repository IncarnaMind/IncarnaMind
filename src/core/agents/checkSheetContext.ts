export function createCheckSheetContext() {
  let generation = 0;
  const waiting = new Map<string[], () => void>();
  return {
    generation: () => generation,
    given(sheets: readonly string[], confirmed: () => void) {
      if (sheets.length === 0) return;
      if (waiting.size === 16) {
        const oldest = waiting.keys().next().value;
        if (oldest) waiting.delete(oldest);
      }
      waiting.set(
        sheets.map((sheet) => JSON.stringify(sheet)),
        confirmed,
      );
    },
    received(output: string) {
      for (const [sheets, confirmed] of waiting) {
        if (sheets.every((sheet) => output.includes(sheet))) {
          waiting.delete(sheets);
          confirmed();
        }
      }
    },
    clear() {
      generation += 1;
      waiting.clear();
    },
  };
}
