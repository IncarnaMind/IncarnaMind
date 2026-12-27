import type { Meeting } from "../../core/api";
import { meetingTimeAt } from "../../shared/blockTimes";

/**
 * Tracks optimistic microphone pauses/resumes until the core confirms or broadcasts the Meeting,
 * so two rapid failed switches roll back to the last confirmed Meeting rather than the first
 * unconfirmed optimistic state (#2302, #1741).
 */
export function createMicSwitchTracker() {
  const optimistic = new WeakSet<Meeting>();
  const confirmed = new Map<string, Meeting>();

  return {
    clear(): void {
      confirmed.clear();
    },

    async apply(
      meetingId: string,
      paused: boolean,
      current: () => Meeting | undefined,
      show: (meeting: Meeting) => void,
      send: () => Promise<Meeting | undefined>,
    ): Promise<void> {
      const before = current();
      const base = before && optimistic.has(before) ? (confirmed.get(meetingId) ?? before) : before;
      const shown = before && {
        ...before,
        microphonePausedAtMs: paused
          ? (before.microphonePausedAtMs ?? meetingTimeAt(before, Date.now()))
          : null,
      };
      if (shown && base) {
        confirmed.set(meetingId, base);
        optimistic.add(shown);
        show(shown);
      }
      try {
        const settled = await send();
        if (current() === shown) confirmed.delete(meetingId);
        else if (settled && confirmed.has(meetingId)) confirmed.set(meetingId, settled);
      } catch (error) {
        // Only over the Meeting shown at once: one the core sent since is newer (#2302).
        if (base && current() === shown) {
          const fallback = confirmed.get(meetingId) ?? base;
          confirmed.delete(meetingId);
          show(fallback);
        }
        throw error;
      }
    },
  };
}
