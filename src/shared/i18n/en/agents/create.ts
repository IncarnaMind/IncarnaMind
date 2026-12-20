export const messages = {
  "agents.create.done":
    "The new note is written. If nothing else was asked, reply with one sentence of what was written and where, naming the note by its title.",
  "agents.create.emptyText": "Give the note’s text.",
  "agents.create.folder": "Give folderId: one of the Folders list_minds lists.",
  "agents.create.text": "the text",
  "agents.create.tooLong":
    "The markdown is longer than {max} characters. Write the first {max} with create_mind, then add the rest with propose_changes (¶+), up to {max} characters a call.",
} as const satisfies Record<string, string>;
