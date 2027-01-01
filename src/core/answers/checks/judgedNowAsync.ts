import * as Y from "yjs";
import { sameJudgedWith } from "../../../shared/claimChecks";
import { fingerprintOfBlocks } from "../../../shared/mindState";
import type { JudgedWith } from "../../api";
import type { MindContent } from "../../mindContent";
import { figureBlockWarmers } from "./figureOccurrences";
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

const WARM_SLICE_MS = 6;

/**
 * Warms per-block figure caches for a loaded Mind in short slices so the first `checkTask` on a
 * cold long Note does not stall typing on the main event loop.
 */
export async function warmMindForCheck(
  content: Pick<MindContent, "read"> & Partial<Pick<MindContent, "isLoaded">>,
  mindId: string,
  yieldTurn: () => Promise<void> = yieldMacrotask,
): Promise<void> {
  if (!content.isLoaded?.(mindId)) return;
  const elements = content.read(mindId, (blocks) =>
    blocks.toArray().filter((child): child is Y.XmlElement => child instanceof Y.XmlElement),
  );
  if (elements.length < 12) return;
  const { paragraphsOf, partsFigureContext, figuresOfBlock } = figureBlockWarmers;
  let sliceStart = Date.now();
  const maybeYield = async (): Promise<boolean> => {
    if (Date.now() - sliceStart < WARM_SLICE_MS) return true;
    await yieldTurn();
    sliceStart = Date.now();
    return Boolean(content.isLoaded?.(mindId));
  };
  const paragraphs = [];
  for (const el of elements) {
    if (!el.doc) continue;
    paragraphs.push(paragraphsOf(el));
    if (!(await maybeYield())) return;
  }
  const note = partsFigureContext(paragraphs);
  const noteKey = JSON.stringify(note);
  for (const el of elements) {
    if (!el.doc) continue;
    figuresOfBlock(el, note, noteKey);
    if (!(await maybeYield())) return;
  }
}
