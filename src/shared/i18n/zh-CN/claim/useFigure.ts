import type { messages as english } from "../../en/claim/useFigure";

export const messages = {
  "claim.useFigure": "改为 {figure}",
  "claim.useFigure.command": "改为计算得出的数字",
  "claim.useFigure.done": "已改为 {figure}",
  "claim.useFigure.moved": "未做修改：这句话不在核对标记的位置了。请重新核对。",
} satisfies Record<keyof typeof english, string>;
