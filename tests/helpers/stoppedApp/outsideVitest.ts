/**
 * What the shared helpers use of Vitest, for a core run in a process of its own
 * (../stoppedApp/child.ts): nothing ends with a test there, and waiting is a plain loop.
 */
export const onTestFinished = (_end: () => unknown): void => undefined;

export const vi = {
  async waitFor<T>(
    look: () => T | Promise<T>,
    { timeout = 1_000, interval = 50 }: { timeout?: number; interval?: number } = {},
  ): Promise<T> {
    for (const until = Date.now() + timeout; ; ) {
      try {
        return await look();
      } catch (error) {
        if (Date.now() >= until) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
  },
};

export const expect = (): never => {
  throw new Error("Nothing is expected in this process: its caller compares what it says.");
};
