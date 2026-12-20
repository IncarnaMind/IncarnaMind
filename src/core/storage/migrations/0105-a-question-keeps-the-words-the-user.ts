import type { Migration } from "./types";

export const migration: Migration = {
  version: 105,
  description: "A Question keeps the words the User selected in Documents to ask about (#101)",
  // JSON: a Question's quotes, each its Document, words and Location; NULL for none, and for an Answer.
  sql: `
      ALTER TABLE conversation_messages ADD COLUMN quotes TEXT;
    `,
};
