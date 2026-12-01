import type { ElectronApplication } from "@playwright/test";

interface SlowCheck {
  hold: boolean;
  holdSort: boolean;
  holdCite: boolean;
  holdAsked: boolean;
  holdCellStart: boolean;
  holdCellFinish: boolean;
  waiting: unknown[];
  release(): void;
}

export async function holdModel(
  app: ElectronApplication,
  which: "hold" | "holdSort" | "holdCite" | "holdAsked" | "holdCellStart" | "holdCellFinish",
  hold: boolean,
): Promise<void> {
  await app.evaluate(
    (_electron, { which, hold }) => {
      const slow = (globalThis as unknown as { incarnamindSlowCheck: SlowCheck })
        .incarnamindSlowCheck;
      slow[which] = hold;
      if (!hold) slow.release();
    },
    { which, hold },
  );
}

/** Whether a request of the scripted model is held now. */
export const modelHeld = (app: ElectronApplication) =>
  app.evaluate(
    () =>
      (globalThis as unknown as { incarnamindSlowCheck: SlowCheck }).incarnamindSlowCheck.waiting
        .length > 0,
  );
