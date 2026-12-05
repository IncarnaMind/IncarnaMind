export const messages = {
  "mindCheck.alreadyChecking": "Already checking this note",
  "mindCheck.ask.claims.all": "Check {count} sentences in this note against your Documents?",
  "mindCheck.ask.claims.all.one": "Check 1 sentence in this note against your Documents?",
  "mindCheck.ask.claims.folder":
    "Check {count} sentences in this note against this Folder’s Documents?",
  "mindCheck.ask.claims.folder.one":
    "Check 1 sentence in this note against this Folder’s Documents?",
  "mindCheck.ask.unestimated": "The cost couldn’t be estimated",
  "mindCheck.cancel": "Not now",
  "mindCheck.changed.none": "Nothing changed",
  "mindCheck.check": "Check",
  "mindCheck.closed": "The check didn’t run: the question on the note was closed.",
  "mindCheck.command": "Check",
  "mindCheck.command.keywords":
    "check this note all whole draft before sending claims sentences verify citations figures contradictions",
  "mindCheck.command.purpose":
    "Checks this note’s Citations, sentences and figures against your Documents, and contradictions in its Folder",
  "mindCheck.declined": "The check didn’t run: you chose Not now on the note.",
  "mindCheck.every": "Check every sentence again",
  "mindCheck.nothingToCheck": "Nothing to check",
  "mindCheck.waitingForOk": "The check starts when you confirm it on the note.",
} as const satisfies Record<string, string>;
