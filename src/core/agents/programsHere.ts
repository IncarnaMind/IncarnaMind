import type { OwnAiClient, OwnAiRunner } from "../adapters";

/**
 * `runner`, which also calls `changed` when a program has gone from this computer, or come back,
 * since it was last looked for: the lists of AIs the windows hold leave out one that isn't here.
 */
export function tellingOfPrograms(runner: OwnAiRunner, changed: () => void): OwnAiRunner {
  const here = new Map<OwnAiClient, boolean>();
  const installed: OwnAiRunner["installed"] = async (client) => {
    const now = await runner.installed(client);
    const before = here.get(client);
    here.set(client, now);
    if (before !== undefined && before !== now) changed();
    return now;
  };
  return Object.create(runner, { installed: { value: installed, enumerable: true } });
}
