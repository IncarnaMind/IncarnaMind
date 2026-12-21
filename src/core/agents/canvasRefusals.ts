import { CANVAS_LIMITS } from "../../shared/canvases";
import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { RefusedFile } from "../canvases";
import { networkReferences } from "../canvases/references";

const MB = 1024 * 1024;

export interface CanvasRefusal {
  /** The path of a file named, or an address the HTML loads from. */
  item: string;
  reason: string;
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
