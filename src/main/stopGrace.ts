/**
 * Ends a graceful stop's wait at once when another stop comes during it, as the Note leaving the
 * program's reach after the User pressed Stop (#4144).
 */
export const onHardStop = (
  hard: AbortSignal | undefined,
  clearGrace: () => void,
  end: () => void,
): void =>
  hard?.addEventListener(
    "abort",
    () => {
      clearGrace();
      end();
    },
    { once: true },
  );
