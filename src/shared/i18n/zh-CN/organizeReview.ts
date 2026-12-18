import type { messages as english } from "../en/organizeReview";

export const messages = {
  "organizeReview.documents": "{count} 个文档",
  "organizeReview.documents.one": "1 个文档",
} satisfies Record<keyof typeof english, string>;
