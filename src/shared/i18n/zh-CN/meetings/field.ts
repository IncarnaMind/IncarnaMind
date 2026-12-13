import type { messages as english } from "../../en/meetings/field";

export const messages = {
  "meetings.field.ask": "追问",
  "meetings.field.mode": "记笔记或追问",
  "meetings.field.note": "笔记",
} satisfies Record<keyof typeof english, string>;
