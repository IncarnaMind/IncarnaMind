import type { messages as english } from "../en/file";

export const messages = {
  "file.showInFinder": "在访达中显示",
  "file.showInFolder": "在文件夹中显示",
} satisfies Record<keyof typeof english, string>;
