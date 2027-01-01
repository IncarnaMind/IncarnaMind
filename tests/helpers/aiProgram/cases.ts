/** Everything that can go wrong in one request, one thing at a time or two together (#5179). */
import type { random } from "../random";
import { ASK_FAULTS, CALL_FAULTS, type Fault, type Request, WIRE_FAULTS } from "./process";

/** How often a fault with something to pick is tried at one place. */
const PICKS: Record<string, number> = {
  "leaves a field out": 3,
  "sends a field of another type": 3,
  "calls with wrong arguments": 6,
};

/** Each fault at each point of a request that went as `clean` did. */
export function faultsIn(clean: Request): Fault[] {
  const faults: Fault[] = [];
  const picks = (what: string) => Array.from({ length: PICKS[what] ?? 1 }, (_, pick) => pick);
  clean.labels.forEach((_, at) => {
    for (const what of WIRE_FAULTS)
      for (const pick of picks(what))
        faults.push({ on: "message", at, what, pick: at * 7 + pick * 5 });
  });
  for (let at = 0; at < clean.calls; at++)
    for (const what of CALL_FAULTS)
      for (const pick of picks(what)) faults.push({ on: "call", at, what, pick });
  for (let at = 0; at < clean.asks; at++)
    for (const what of ASK_FAULTS) faults.push({ on: "ask", at, what, pick: 0 });
  return faults;
}

/** Every field of every message, left out and then of each of the five other types JSON has. */
export function fieldFaultsIn(clean: Request): Fault[] {
  return clean.fields.flatMap((fields, at) =>
    fields.flatMap((_, field) => [
      { on: "message" as const, at, what: "leaves a field out" as const, pick: field },
      ...[0, 1, 2, 3, 4].map((type) => ({
        on: "message" as const,
        at,
        what: "sends a field of another type" as const,
        pick: field + type * fields.length,
      })),
    ]),
  );
}

/** `count` of them, picked anew by the seed, each `size` faults together. */
export function someOf(
  faults: readonly Fault[],
  { next, pick }: ReturnType<typeof random>,
  count: number,
  size: 1 | 2,
): Fault[][] {
  return Array.from({ length: count }, () => {
    const first = pick(faults);
    // Two at one place would be one: only the first of them comes to pass.
    const others = faults.filter(({ on, at }) => on !== first.on || at !== first.at);
    const together = size === 1 || others.length === 0 ? [first] : [first, pick(others)];
    // Far enough for any field of the longest message, and each type it can turn into.
    return together.map(
      (fault) => ({ ...fault, pick: fault.pick + Math.floor(next() * 1000) }) as Fault,
    );
  });
}
