import { awakeClock } from "../../shared/awakeClock";

const LOOK_EVERY_MS = 30_000;
const QUIET_MS = 120_000;

/**
 * Tells of a request that stands still, which otherwise says nothing until it ends: two minutes
 * after the last sign of it, and again each time that wait has doubled.
 */
export function watchQuiet(tell: (quietMs: number) => void) {
  const awake = awakeClock(LOOK_EVERY_MS);
  let heardAt = 0;
  let tellAt = QUIET_MS;
  const timer = setInterval(() => {
    const quietMs = awake() - heardAt;
    if (quietMs < tellAt) return;
    tellAt *= 2;
    tell(Math.round(quietMs));
  }, LOOK_EVERY_MS);
  if (typeof timer === "object") timer.unref();
  return {
    heard() {
      heardAt = awake();
      tellAt = QUIET_MS;
    },
    stop: () => clearInterval(timer),
  };
}
