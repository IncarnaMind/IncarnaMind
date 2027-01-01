import type { OwnAiClient, OwnAiRunner } from "../adapters";

/**
 * `runner`, which also calls `back` when a program that was gone from this computer is here again:
 * the lists of AIs the windows read meanwhile leave it out. That one has gone is said by the request
 * that needs it: told of it before, a Note would take away its input, and the words typed in it.
 */
export function tellingOfPrograms(runner: OwnAiRunner, back: () => void): OwnAiRunner {
  const gone = new Set<OwnAiClient>();
  const installed: OwnAiRunner["installed"] = async (client) => {
    const here = await runner.installed(client);
    if (!here) gone.add(client);
    else if (gone.delete(client)) back();
    return here;
  };
  return Object.create(runner, { installed: { value: installed, enumerable: true } });
}
