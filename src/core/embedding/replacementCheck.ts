import type { ProviderError } from "../api";
import { classifyProviderError } from "../providers/providerErrors";
import { TEST_TEXT } from "./testConnection";
import { EmbeddingUnavailableError, type ProviderModel } from "./types";

/** Whether an API provider's model embeds one fixed text. `report` gets an error it hasn't kept itself. */
export async function modelAnswers(
  model: ProviderModel,
  report: (error: ProviderError) => void,
): Promise<boolean> {
  if (!(await model.load())) return false;
  try {
    await model.embedQuery(TEST_TEXT, true);
    return true;
  } catch (failure) {
    if (!(failure instanceof EmbeddingUnavailableError)) report(classifyProviderError(failure));
    return false;
  }
}

/**
 * Whether the model a switch builds (#2879) has answered since it was chosen, its key changed or
 * it last failed. An error isn't kept across a restart, and Documents can be paused or removed
 * instead of embedded, so being finished doesn't prove the model works.
 */
export function createReplacementCheck() {
  let answered = false;
  let asking: symbol | null = null;
  let forgotten = 0;

  return {
    answered: () => answered,
    /** Starts a request of the model's own work; call what it returns once the model answered it. */
    started(): () => void {
      const before = forgotten;
      return () => {
        if (forgotten === before) answered = true;
      };
    },
    forget(): void {
      forgotten += 1;
      answered = false;
      asking = null;
    },
    /** Asks once, however often it is called meanwhile; `onPassed` isn't called after `forget`. */
    ask(answers: () => Promise<boolean>, onPassed: () => void): void {
      if (asking !== null) return;
      const mine = Symbol("asking");
      asking = mine;
      answers().then(
        (ok) => {
          if (asking !== mine) return;
          asking = null;
          answered = ok;
          if (ok) onPassed();
        },
        (failure: unknown) => {
          if (asking === mine) asking = null;
          console.error(failure);
        },
      );
    },
  };
}
