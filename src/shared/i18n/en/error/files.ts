export const messages = {
  "error.files.linkedFolderDeclined":
    "You didn’t allow new files in this Linked folder, so nothing was saved.",
  "error.files.needsAnswer": "IncarnaMind needs to ask where it goes: keep it open to answer.",
  "error.files.notChosen": "You didn’t choose where to save new files, so nothing was saved.",
  "error.files.notSaved.open": "Only a file IncarnaMind saved can be opened.",
  "error.files.notSaved.show": "Only a file IncarnaMind saved can be shown.",
  "error.files.notSkipped.show": "Only a file the last add skipped can be shown.",
  "error.files.outside":
    "IncarnaMind saves new files only in the output location or an allowed Linked folder.",
  "error.files.pathRequired": "A file’s full path is needed.",
  "error.files.savedGone": "the file is no longer there; it was moved or deleted",
} as const satisfies Record<string, string>;
