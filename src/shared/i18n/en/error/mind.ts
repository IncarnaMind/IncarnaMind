export const messages = {
  "error.mind.missedChange": "This change builds on one the note never got, so it wasn’t saved.",
  "error.mind.newerVersion": "A newer version of IncarnaMind made this. Update to open it.",
  "error.mind.newerVersionEdit": "A newer IncarnaMind wrote this note. Update to edit it.",
  "error.mind.notFound": "That note doesn’t exist or has been deleted.",
  "error.mind.notFromWord":
    "This note wasn’t imported from a Word file, so it has no original to add.",
} as const satisfies Record<string, string>;
