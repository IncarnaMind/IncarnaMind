export const messages = {
  "agents.note.added": "{name} added {count} paragraphs to “{mind}”",
  "agents.note.added.one": "{name} added 1 paragraph to “{mind}”",
  "agents.note.changed": "{name} changed {count} paragraphs in “{mind}”",
  "agents.note.changed.one": "{name} changed 1 paragraph in “{mind}”",
  "agents.note.edited": "{name} changed “{mind}”",
  "agents.note.nothingToRedo":
    "Nothing of {name}’s change to “{mind}” is left to redo: what it changed was deleted since.",
  "agents.note.nothingToUndo":
    "Nothing of {name}’s change to “{mind}” is left to undo: what it changed was deleted since.",
  "agents.note.undoGone":
    "This change can’t be undone any more. The version from before it is in the note’s Versions.",
  // An outside agent writes a new note (#3306).
  "agents.note.writtenBy": "Written by {name}, {when}",
  // A note an outside agent wrote or changed, said where the Library's work shows (#3371).
  "agents.note.wrote": "{name} wrote the note “{mind}”",
} as const satisfies Record<string, string>;
