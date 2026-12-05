import type { messages as english } from "../../en/export/unverified";

export const messages = {
  "export.unverified": "[未核实]",
  "export.unverified.line.one": "1 个引用的引文未找到，已标为未核实",
  "export.unverified.line.other": "{count} 个引用的引文未找到，已标为未核实",
  "export.unverified.show": "查看",
} satisfies Record<keyof typeof english, string>;
