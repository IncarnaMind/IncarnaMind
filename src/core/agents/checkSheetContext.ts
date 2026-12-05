const sheetPartOf = (
  part: { task?: unknown; sheets?: unknown; sheetsNext?: unknown },
  sheetsFrom: number | undefined,
) => JSON.stringify([part.task, sheetsFrom, part.sheetsNext, part.sheets]);

export function createCheckSheetContext() {
  let generation = 0;
  const waiting = new Map<string, () => void>();
  return {
    generation: () => generation,
    given(
      part: { task: string; sheets: readonly string[]; sheetsNext?: number },
      sheetsFrom: number | undefined,
      confirmed: () => void,
    ) {
      if (part.sheets.length === 0) return;
      if (waiting.size === 16) {
        const oldest = waiting.keys().next().value;
        if (oldest !== undefined) waiting.delete(oldest);
      }
      waiting.set(sheetPartOf(part, sheetsFrom), confirmed);
    },
    received(output: Record<string, unknown>, sheetsFrom?: number) {
      if (waiting.size === 0 || !Array.isArray(output.sheets)) return;
      const part = sheetPartOf(output, sheetsFrom);
      const confirmed = waiting.get(part);
      if (confirmed) {
        waiting.delete(part);
        confirmed();
      }
    },
    clear() {
      generation += 1;
      waiting.clear();
    },
  };
}

export type CheckSheetContext = Pick<
  ReturnType<typeof createCheckSheetContext>,
  "generation" | "given"
>;
