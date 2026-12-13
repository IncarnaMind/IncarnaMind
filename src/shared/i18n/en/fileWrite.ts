export const messages = {
  "fileWrite.linked.allow": "Allow",
  "fileWrite.linked.body":
    "“{folder}” doesn’t take new files yet. Save “{name}” there, and allow new files from now on?",
  "fileWrite.linked.deny": "Don’t allow",
  "fileWrite.linked.note": "You can change this in Settings › General.",
  "fileWrite.linked.safe":
    "Never deletes files; changes one only when you edit or confirm an AI edit, and you can put it back.",
  "fileWrite.linked.title": "Add files to “{folder}”?",
  "fileWrite.location.cancel": "Cancel",
  "fileWrite.location.choose": "Choose another folder…",
  "fileWrite.location.failed": "Couldn’t use that folder: {reason}",
  "fileWrite.location.missing":
    "Couldn’t save “{name}” in {folder}: IncarnaMind couldn’t make that folder.",
  "fileWrite.location.notWritable":
    "Couldn’t save “{name}” in {folder}: IncarnaMind can’t write there.",
  "fileWrite.location.title": "Where should new files go?",
} as const satisfies Record<string, string>;
