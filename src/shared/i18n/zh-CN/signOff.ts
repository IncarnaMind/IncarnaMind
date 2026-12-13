import type { messages as english } from "../en/signOff";

export const messages = {
  "signOff.action": "我已核对",
  "signOff.added": "已标为由你核对",
  "signOff.addedCount": "已将 {count} 项标为由你核对",
  "signOff.changed": "核对后已改动",
  "signOff.changed.theirs": "{name} 核对后已改动",
  "signOff.count.changed": "核对后已改动 {count} 项",
  "signOff.count.mine": "由你核对 {count} 项",
  "signOff.keywords": "核对 签核 我已核对 复核 打勾",
  "signOff.markCount": "将 {count} 项标为我已核对",
  "signOff.mine": "由你核对 · {time}",
  "signOff.removed": "已取消你的核对",
  "signOff.removedCount": "已取消 {count} 项的核对",
  "signOff.theirs": "由 {name} 核对 · {time}",
  "signOff.unmarkCount": "取消 {count} 项的核对",
} satisfies Record<keyof typeof english, string>;
