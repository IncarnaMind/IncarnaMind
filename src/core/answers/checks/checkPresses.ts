/** The presses on Check going on now, in the order they came (#5063). */
import type { CheckItem } from "../../api";
import { abortOf } from "./checksGoingOn";

interface Press {
  /** What Stop finds it by: the item, at the version it checks. */
  key: string;
  /** The item as its file reads now: two presses share it while the file is read again. */
  line: string;
  stop: AbortController;
  begun: Promise<void>;
  begin(): void;
  over: Promise<void>;
}

export function createCheckPresses(deps: {
  keyOf(item: CheckItem): string;
  lineOf(item: CheckItem): string;
}) {
  const presses = new Map<string, Press>();
  return {
    async run<T>(
      item: CheckItem,
      requestId: string,
      check: (stop: AbortSignal) => Promise<T>,
    ): Promise<T> {
      const stop = new AbortController();
      const { promise: begun, resolve: begin } = Promise.withResolvers<void>();
      const { promise: over, resolve: end } = Promise.withResolvers<void>();
      presses.set(requestId, {
        key: deps.keyOf(item),
        line: deps.lineOf(item),
        stop,
        begun,
        begin,
        over,
      });
      try {
        return await check(stop.signal);
      } finally {
        presses.delete(requestId);
        begin();
        end();
      }
    },

    /** The press checks this version now: its file was read again. */
    movedTo(requestId: string, item: CheckItem): void {
      const press = presses.get(requestId);
      if (press) press.key = deps.keyOf(item);
    },

    /** Its check was started, though the press still waits for what became of it. */
    begun: (requestId: string): void => presses.get(requestId)?.begin(),

    /**
     * Waits until each earlier press on the item started its check, or is over; one that failed or
     * was stopped holds nobody up.
     */
    async inTurn(
      requestId: string,
      stop: AbortSignal,
      until: "begun" | "over" = "begun",
    ): Promise<void> {
      const own = presses.get(requestId);
      if (!own) return;
      const all = [...presses.values()];
      const earlier = all.slice(0, all.indexOf(own)).filter(({ line }) => line === own.line);
      const each = earlier.map((press) => Promise.race([press[until], abortOf(press.stop.signal)]));
      await Promise.race([Promise.all(each), abortOf(stop)]);
    },

    stop(item: CheckItem): void {
      const key = deps.keyOf(item);
      for (const press of presses.values()) if (press.key === key) press.stop.abort();
    },
    stopFile(documentId: string): void {
      const prefix = `file:${documentId}:`;
      for (const press of presses.values()) {
        if (press.key.startsWith(prefix)) press.stop.abort();
      }
    },
    cancel: (requestId: string): void => presses.get(requestId)?.stop.abort(),
    close(): void {
      for (const press of presses.values()) press.stop.abort();
    },
  };
}
