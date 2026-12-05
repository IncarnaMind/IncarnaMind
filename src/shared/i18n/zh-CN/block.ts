import type { messages as english } from "../en/block";

export const messages = {
  "block.delete.command": "删除光标所在的块",
} satisfies Record<keyof typeof english, string>;
