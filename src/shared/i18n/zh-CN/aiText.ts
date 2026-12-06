import type { messages as english } from "../en/aiText";

export const messages = {
  "aiText.markedAsMine": "已标为你写的",
} satisfies Record<keyof typeof english, string>;
