import type { messages as english } from "../en/uncheckedFigure";

export const messages = {
  "uncheckedFigure.heading": "未核对",
  "uncheckedFigure.mark": "未核对：扫描件中可能识别有误的字词",
  "uncheckedFigure.why": "它来自“{word}”，是从扫描件识别的，可能有误：请对照原页核对。",
} satisfies Record<keyof typeof english, string>;
