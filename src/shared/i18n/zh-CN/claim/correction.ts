import type { messages as english } from "../../en/claim/correction";

export const messages = {
  "claim.correction": "改成“{wording}”",
  "claim.correction.badge": "按文档更正 {count} 处",
  "claim.correction.command": "改为文档的说法",
  "claim.correction.conflict":
    "较新的“{newerDocument}”写的是 {newerWording}；“{olderDocument}”写的是 {olderWording}。",
  "claim.correction.doneMany": "已按文档更正 {count} 处",
} satisfies Record<keyof typeof english, string>;
