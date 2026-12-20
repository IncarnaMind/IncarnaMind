import type { Migration } from "./types";

export const migration: Migration = {
  version: 156,
  description: "What a request to the User's own AI names, kept apart from its text (#3533)",
  sql: `
      -- The Documents open, and the Folders and Documents of the Search scope, that a question
      -- named, as JSON ids: the agent's reach to each is read again when it reads the request, and
      -- their names are put in its text then, as they are by then. NULL for every other request.
      -- On this device only, as agent_requests is.
      ALTER TABLE agent_requests ADD COLUMN named TEXT;
    `,
};
