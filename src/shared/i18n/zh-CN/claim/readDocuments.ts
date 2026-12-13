import type { messages as english } from "../../en/claim/readDocuments";

export const messages = {
  "claim.readDocuments": "已通读：{documents}",
  "claim.readDocuments.each": "{name}（{places}）",
  "claim.readDocuments.separator": "；",
} satisfies Record<keyof typeof english, string>;
