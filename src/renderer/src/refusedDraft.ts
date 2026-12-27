interface Refused {
  words: string;
  /** What was saved when the words were refused: once that changes, they are out of date. */
  saved: string;
}

const refused = new Map<string, Refused>();
const newest = new Map<string, object>();

export function refusedDraft(key: string, saved: string): string | undefined {
  const kept = refused.get(key);
  return kept?.saved === saved ? kept.words : undefined;
}

export function clearRefusedDraft(key: string): void {
  refused.delete(key);
  newest.delete(key);
}

export async function keepRefusedDraft<T>(
  key: string,
  words: string,
  saved: string,
  work: Promise<T>,
): Promise<T> {
  const token = {};
  newest.set(key, token);
  try {
    const result = await work;
    if (newest.get(key) === token) {
      if (result === false || result === null) refused.set(key, { words, saved });
      else clearRefusedDraft(key);
    }
    return result;
  } catch (error) {
    if (newest.get(key) === token) refused.set(key, { words, saved });
    throw error;
  }
}
