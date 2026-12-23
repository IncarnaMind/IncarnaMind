import type { CheckItem } from "../../core/api";
import { core } from "./core";
import { useAppStore } from "./store";

type WaitingItem = Exclude<CheckItem, { kind: "reply" }>;

/** Connecting takes an install and a sign-in; a check asked for longer ago isn't expected any more. */
const WAITS_MS = 30 * 60_000;

let waiting: { item: WaitingItem; run(): void; since: number } | null = null;
let listening = false;

/**
 * Goes on with the item's check once an AI that can run it here is connected (#5055), for a User
 * whose Check said it needs one. An app that only answers in its own window isn't opened by itself.
 */
export function checkOnceConnected(item: WaitingItem, run: () => void): void {
  waiting = { item, run, since: Date.now() };
  if (listening) return;
  listening = true;
  core.on("agents.changed", () => {
    goOn().catch(useAppStore.getState().reportError);
  });
}

/** Any check the User presses meanwhile takes the place of the one that waited. */
export function forgetWaitingCheck(): void {
  waiting = null;
}

async function goOn(): Promise<void> {
  const asked = waiting;
  if (!asked) return;
  if (Date.now() - asked.since > WAITS_MS) {
    waiting = null;
    return;
  }
  const checkers = await core.listItemCheckers(asked.item);
  if (checkers.length === 0 || waiting !== asked) return;
  waiting = null;
  asked.run();
}
