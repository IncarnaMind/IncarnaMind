import { open } from "node:fs/promises";
import { isHeldToRead } from "../heldFile";
import { isInside } from "./files";

/**
 * Why the file at a path isn't read though it is there: "held" by another program, "online-only"
 * (a cloud placeholder, never read unasked), "saving" while a program still writes it, or "refused"
 * for another reason.
 */
export type BlockedWhy = "held" | "online-only" | "saving" | "refused";

export interface BlockedFile {
  why: BlockedWhy;
  /** Saved since it was last read, so the text kept of it is an older one. */
  changed: boolean;
}

const HELD_AGAIN_MS = 2_000;

export const blockedWhy = (error: unknown): BlockedWhy =>
  isHeldToRead(error) ? "held" : "refused";

/** Why the file at `path` can't be opened to read, or null when it can. */
export async function openRefusal(path: string): Promise<BlockedWhy | null> {
  try {
    await (await open(path, "r")).close();
    return null;
  } catch (error) {
    return blockedWhy(error);
  }
}

/**
 * The files the Library couldn't read. One another program holds is tried again every two
 * seconds, and `letGo` is told once it can be read; the rest wait for the Library's own retry.
 */
export function createBlockedFiles(letGo: (path: string) => void, refusal = openRefusal) {
  const files = new Map<string, BlockedFile>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const held = () => [...files].flatMap(([path, { why }]) => (why === "held" ? [path] : []));

  const tryHeld = async () => {
    for (const path of held()) {
      const why = await refusal(path);
      if (closed) return;
      if (why === "held" || files.get(path)?.why !== "held") continue;
      files.delete(path);
      letGo(path);
    }
    timer = undefined;
    schedule();
  };

  const schedule = () => {
    if (closed || timer || held().length === 0) return;
    timer = setTimeout(() => void tryHeld(), HELD_AGAIN_MS);
    timer.unref?.();
  };

  return {
    get: (path: string): BlockedFile | undefined => files.get(path),
    /** Returns whether this wasn't known of the file before. */
    note(path: string, why: BlockedWhy, changed: boolean): boolean {
      const before = files.get(path);
      files.set(path, { why, changed });
      schedule();
      return before?.why !== why || before.changed !== changed;
    },
    clear: (path: string): boolean => files.delete(path),
    clearInside(folder: string): void {
      for (const path of files.keys()) if (isInside(folder, path)) files.delete(path);
    },
    changed: (): { path: string; why: BlockedWhy }[] =>
      [...files].flatMap(([path, { why, changed }]) => (changed ? [{ path, why }] : [])),
    close(): void {
      closed = true;
      clearTimeout(timer);
    },
  };
}
