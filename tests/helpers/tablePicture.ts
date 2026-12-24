/** A table drawn as a picture, as people paste one into a deck or a report (#5038). */
import { createCanvas } from "@napi-rs/canvas";

const WIDTH = 960;
const HEIGHT = 540;

/** Each cell stands where `tableLines` says the text reader finds it; `width`: in pixels. */
export function tablePicture(
  rows: readonly (readonly [string, string])[],
  type: "image/png" | "image/jpeg",
  width = WIDTH,
): Buffer {
  const canvas = createCanvas(width, (width * HEIGHT) / WIDTH);
  const context = canvas.getContext("2d");
  context.scale(width / WIDTH, width / WIDTH);
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, WIDTH, HEIGHT);
  context.textBaseline = "middle";
  for (const [row, cells] of rows.entries()) {
    const top = (0.065 + row * 0.15) * HEIGHT;
    if (row === 0) {
      context.fillStyle = "#e8edf2";
      context.fillRect(0.04 * WIDTH, top, 0.92 * WIDTH, 0.15 * HEIGHT);
    }
    context.strokeStyle = "#8a97a6";
    context.strokeRect(0.04 * WIDTH, top, 0.92 * WIDTH, 0.15 * HEIGHT);
    context.fillStyle = "#1d2733";
    context.font = `${row === 0 ? "bold " : ""}36px "Helvetica Neue", "Hiragino Sans GB", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", Arial, sans-serif`;
    for (const [column, text] of cells.entries()) {
      context.fillText(text, (column === 0 ? 0.06 : 0.66) * WIDTH, top + 0.077 * HEIGHT);
    }
  }
  return type === "image/png" ? canvas.toBuffer(type) : canvas.toBuffer(type, 92);
}
