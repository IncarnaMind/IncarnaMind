import { canvasHostOf } from "../../shared/canvases";
import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { CanvasLoadProbe } from "../adapters";
import type { Canvases } from "../canvases";

export const CANVAS_PROBE_MAX_ERRORS = 3;
export const CANVAS_PROBE_ERROR_CHARS = 200;

/** Normalizes, deduplicates and bounds uncaught errors reported by the unseen Canvas load probe. */
export function boundCanvasProbeErrors(raw: readonly string[]): string[] {
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.replace(/\s+/g, " ").trim().slice(0, CANVAS_PROBE_ERROR_CHARS);
    if (cleaned !== "" && !out.includes(cleaned)) out.push(cleaned);
    if (out.length >= CANVAS_PROBE_MAX_ERRORS) break;
  }
  return out;
}

/**
 * Opens a newly published version once, unseen, with empty read-only storage so nothing it writes
 * is kept and no saved User values can leak into error text, then forgets the temporary showing.
 */
export async function probeCanvasVersion(
  canvases: Partial<Pick<Canvases, "show" | "forget">>,
  probe: CanvasLoadProbe | undefined,
  canvasId: string,
  version: number,
  t: (key: MessageKey, params?: MessageParams) => string,
): Promise<{ errors: string[]; errorNote: string } | null> {
  if (!probe || !canvases.show || !canvases.forget) return null;
  const frame = canvases.show(canvasId, version, { readOnly: true, emptyStorage: true });
  const host = canvasHostOf(frame.url);
  try {
    const raw = await probe.probe(frame.url).catch(() => []);
    const errors = boundCanvasProbeErrors(raw);
    return errors.length > 0 ? { errors, errorNote: t("agents.canvas.loadErrors") } : null;
  } finally {
    if (host) canvases.forget(host);
  }
}
