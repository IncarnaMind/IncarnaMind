import type { messages as english } from "../../en/export/trackChanges";

export const messages = {
  "export.trackChanges": "将我的修改显示为修订",
  "export.trackChanges.hint": "导入后的修改，以“{name}”的修订显示。",
  "export.trackChanges.ask": "将你的修改显示为修订？",
  "export.trackChanges.plain": "普通文字",
  "export.trackChanges.track": "显示为修订",
} satisfies Record<keyof typeof english, string>;
