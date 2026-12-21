import type { RegisteredDataFlow } from "../../core/api";

/**
 * Whether checks to a service still wait for the User's OK (#2525): allowed before checks sent
 * more and not the more yet, or not allowed since. A declined service waits for nothing: it sends
 * nothing.
 */
export const checksWaitIn = (flows: readonly RegisteredDataFlow[]): boolean =>
  flows.some(
    (flow) => flow.id === "checks" && flow.services.some((use) => use.consent === "not-asked"),
  );

/**
 * Whether checks wait, read from `list`. While the flows can't be read, they wait, its failure
 * reported: the waiting line's Review… asks only if checks still need the User's OK, so it never
 * sends without it, while the plain Not checked would say what isn't known.
 */
export async function checksWaitNow(
  list: () => Promise<readonly RegisteredDataFlow[]>,
  report: (error: unknown) => void,
): Promise<boolean> {
  try {
    return checksWaitIn(await list());
  } catch (error) {
    report(error);
    return true;
  }
}
