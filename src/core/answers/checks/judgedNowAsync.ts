import type * as Y from "yjs";
import { sameJudgedWith } from "../../../shared/claimChecks";
import { fingerprintOfBlocks } from "../../../shared/mindState";
import type { JudgedWith } from "../../api";
import { judgedEach } from "./standing";

const SLICE_MS = 8;

const yieldMacrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Computes `judgedNow` in short slices so a Note with hundreds of check marks never stalls
 * typing on the main event loop. Returns `null` if the blocks changed or unloaded while yielding.
 */
export async function judgedNowSliced(
  blocks: Y.XmlFragment,
  title: string,
  expectedBasis?: string,
  stillValid?: () => boolean,
  yieldTurn: () => Promise<void> = yieldMacrotask,
): Promise<Map<string, JudgedWith> | null> {
  const out = new Map<string, JudgedWith>();
  let sliceStart = performance.now();
  for (const { id, now } of judgedEach(blocks, title)) {
    out.set(id, now);
    if (performance.now() - sliceStart >= SLICE_MS) {
      await yieldTurn();
      if (stillValid && !stillValid()) return null;
      if (expectedBasis !== undefined && fingerprintOfBlocks(blocks) !== expectedBasis) return null;
      sliceStart = performance.now();
    }
  }
  return out;
}

/** Computes `reframedNow` in short slices over an isolated or stable fragment. */
export async function reframedNowSliced(
  blocks: Y.XmlFragment,
  title: string,
  yieldTurn: () => Promise<void> = yieldMacrotask,
): Promise<Map<string, JudgedWith>> {
  const reframed = new Map<string, JudgedWith>();
  let sliceStart = performance.now();
  for (const { id, recorded, now } of judgedEach(blocks, title)) {
    if (!sameJudgedWith(recorded, now)) reframed.set(id, now);
    if (performance.now() - sliceStart >= SLICE_MS) {
      await yieldTurn();
      sliceStart = performance.now();
    }
  }
  return reframed;
}
