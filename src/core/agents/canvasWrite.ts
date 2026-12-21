/**
 * Helpers for agent Canvas writes: Settings User-name replacement without leaking the name back
 * in tool results (#4893), and refusal reporting for files, network loads and misplaced citations.
 */
import { CANVAS_LIMITS } from "../../shared/canvases";
import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { RefusedFile } from "../canvases";
import { networkReferences } from "../canvases/references";
import {
  htmlWithUserName,
  shownWithUserName,
  USER_TOKEN,
  type UserNameOptions,
} from "../meetings/userName";

const MB = 1024 * 1024;

export type CanvasUserName = () => { name: string | null; options?: UserNameOptions };

export interface CanvasRefusal {
  /** The path of a file named, or an address the HTML loads from. */
  item: string;
  reason: string;
}

export function nameCanvasWrite(
  who: { name: string | null; options?: UserNameOptions } | undefined,
  rawTitle: string | undefined,
  rawHtml: string | undefined,
) {
  const name = who?.name ?? null;
  const options = who?.options;
  const title =
    rawTitle === undefined
      ? undefined
      : shownWithUserName(rawTitle, name, false, { ...options, format: "plain" });
  const html = rawHtml === undefined ? undefined : htmlWithUserName(rawHtml, name, options);
  const replyTitle = (storedTitle: string) =>
    name !== null
      ? (rawTitle ?? (name ? storedTitle.replaceAll(name, USER_TOKEN) : storedTitle))
      : storedTitle;
  return { title, html, replyTitle };
}

export async function canvasRefusals(
  t: (key: MessageKey, params?: MessageParams) => string,
  refused: readonly RefusedFile[],
  html: string | null,
): Promise<CanvasRefusal[]> {
  return [
    ...refused.map(({ path, why }) => ({
      item: path,
      reason: t(`agents.canvas.refused.${why}`, {
        max:
          why === "too-large"
            ? CANVAS_LIMITS.fileBytes / MB
            : why === "total"
              ? CANVAS_LIMITS.totalBytes / MB
              : CANVAS_LIMITS.files,
      }),
    })),
    ...(html === null ? [] : networkReferences(html)).map((address) => ({
      item: address,
      reason: t("agents.canvas.refused.network"),
    })),
    ...(html === null ? [] : (await import("../canvases/markers")).tokensOutsideText(html)).map(
      (token) => ({
        item: `[cite:${token}]`,
        reason: t("agents.canvas.refused.notInText"),
      }),
    ),
  ];
}
