/**
 * A Canvas's check (#4170): the text its page shows once its scripts have run, as the window read
 * it, written into the check of that version a line to a Block, as a file's check holds its text.
 */
import { CANVAS_TEXT_LIMITS } from "../../../shared/canvases";
import { setTextOrigin } from "../../../shared/textOrigins";
import { writeVerification } from "../../../shared/verification";
import {
  BLOCK_ID_ATTRIBUTE,
  type CanvasPageText,
  type FileCheckMade,
  MIND_SETTINGS_FIELD,
} from "../../api";
import type { MindContent } from "../../mindContent";
import { createElement } from "../blocks";

export interface CanvasCheckOptions {
  content: Pick<MindContent, "edit">;
  /** A new, empty check of this version of the Canvas: its target id. */
  createCheck(canvasId: string, version: number): string;
}

const lineNode = (line: CanvasPageText["lines"][number]) =>
  line.heading
    ? { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: line.text }] }
    : { type: "paragraph", content: [{ type: "text", text: line.text }] };

export function makeCanvasCheck(
  options: CanvasCheckOptions,
  canvas: { id: string; title: string; version: number },
  page: CanvasPageText,
): FileCheckMade {
  const lines = page.lines
    .map((line) => ({ text: line.text.replace(/\s+/g, " ").trim(), heading: line.heading }))
    .filter((line) => line.text !== "")
    .slice(0, CANVAS_TEXT_LIMITS.lines);
  if (lines.length === 0) return { ok: false, reason: "no-text" };
  const targetId = options.createCheck(canvas.id, canvas.version);
  options.content.edit(targetId, (blocks) => {
    const doc = blocks.doc;
    if (!doc) return;
    const elements = lines.map((line) => createElement(lineNode(line)));
    blocks.insert(0, elements);
    const ids = elements.flatMap((element) => {
      const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
      return typeof id === "string" ? [id] : [];
    });
    setTextOrigin(doc, ids, "checked-document");
    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: canvas.id,
      documentName: canvas.title,
      // One page: a Block on it is the Canvas's own text (`isVerifiedBlock`).
      pages: Object.fromEntries(ids.map((id) => [id, 1])),
      claims: null,
      comments: false,
      canvas: { charts: Math.max(0, Math.floor(page.charts)) },
    });
  });
  return { ok: true, targetId, documentId: canvas.id };
}

/** A page's text as the window sent it, or null when it isn't one. */
export function parseCanvasPage(value: unknown): CanvasPageText | null {
  if (typeof value !== "object" || value === null) return null;
  const { lines, charts } = value as Record<string, unknown>;
  if (!Array.isArray(lines) || typeof charts !== "number" || !Number.isFinite(charts)) return null;
  const read: CanvasPageText["lines"] = [];
  for (const line of lines) {
    if (typeof line !== "object" || line === null) return null;
    const { text, heading } = line as Record<string, unknown>;
    if (typeof text !== "string" || typeof heading !== "boolean") return null;
    read.push({ text, heading });
  }
  return { lines: read, charts };
}
