export const messages = {
  "error.export.checkComments": "That isn’t a choice of check comments IncarnaMind can read.",
  "error.export.choice": "{name} must be true or false.",
  "error.export.notes": "That isn’t a list of notes IncarnaMind can export.",
  "error.export.citationPlace": "citationPlace must be “footnotes” or “list”.",
  "error.export.cleanCopy.someoneElses":
    "This note came from someone else’s Word file. Export as Word, which shows your changes.",
  "error.export.restore.changed":
    "“{name}” was changed after it was written, so it wasn’t put back.",
  "error.export.restore.copyGone": "The copy was deleted, so there’s nothing to put back.",
  "error.export.restore.nothing": "There is nothing to put back in “{name}”.",
  "error.export.fileChanged":
    "“{name}” was saved again since it was checked. Check it again, then export it.",
  "error.export.rewrite.gone": "“{name}” isn’t where it was saved. Export the note again.",
  "error.export.rewrite.locked":
    "Can’t change “{name}”: it may be read-only or open elsewhere. Close it, or export again.",
  "error.export.rewrite.notSaved": "“{name}” can’t be rewritten: export the note again.",
  "error.export.rewrite.notThisNote":
    "That file wasn’t exported from this note, so this note can’t write it again.",
  "error.export.textOnly": "The Documents kept as text must be a list of their ids.",
  "error.export.theirChanges": "theirChanges must be “shown” or “accepted”.",
  "error.export.wordImporting":
    "This note is still being imported from its Word file. Try again when the import finishes.",
  "error.export.wordPackageMissing":
    "The Word file this note came from is missing from IncarnaMind’s data. Export another format.",
  "error.export.withoutSources":
    "This note’s Citations name your Documents, so it can’t be saved without quotes and names.",
} as const satisfies Record<string, string>;
