export const messages = {
  "agents.list.noParts": "They are too much to count into parts here: search them.",
  "agents.list.notCounted":
    "Not counted in this listing: read_passages with folderId and part 1 counts it.",
  "agents.list.reading":
    "With parts and plan, read_passages reads a Folder’s whole text. To look up a fact, search; for a place in it (its start or its end), read that part; for a request over all of it, ask for every part at once, or from {tokens} tokens a few at a time and say in the answer which parts were not read.",
} as const satisfies Record<string, string>;
