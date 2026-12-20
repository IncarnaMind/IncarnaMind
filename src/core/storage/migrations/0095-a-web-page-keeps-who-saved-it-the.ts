import type { Migration } from "./types";

export const migration: Migration = {
  version: 95,
  description: "A web page keeps who saved it: the User, or a web search (#896)",
  // A page only the User saved can stand for a court decision's opinion in a check. Pages saved
  // before this was kept can't be told apart, so they read as a search's until the User saves
  // the address again.
  sql: `
      ALTER TABLE web_pages ADD COLUMN origin TEXT NOT NULL DEFAULT 'search'
        CHECK (origin IN ('user', 'search'));
    `,
};
