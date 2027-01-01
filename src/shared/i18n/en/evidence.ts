export const messages = {
  "evidence.citeAgain": "Cite this Document again",
  "evidence.citeAgain.done": "“{name}” can be cited again",
  "evidence.citeAgain.doneMany": "{count} Documents can be cited again",
  "evidence.citeAgain.transcript": "Cite the Transcript again",
  "evidence.citeAgainMany": "Cite {count} Documents again",
  "evidence.citeHanded": "Cite this Document",
  "evidence.citeHanded.done": "“{name}” can be cited now",
  "evidence.citeHanded.doneMany": "{count} Documents can be cited now",
  "evidence.citeHandedMany": "Cite {count} Documents",
  "evidence.count": "Count as evidence",
  "evidence.countIt": "Count it",
  "evidence.countMany": "Count {count} Documents as evidence",
  "evidence.counted": "“{name}” counts as evidence now",
  "evidence.countedMany": "{count} Documents count as evidence now",
  "evidence.excluded.checked": "Also in “{name}”, a copy of the checked document: not counted",
  "evidence.excluded.checkedImported": "Also in “{name}”, a copy of “{file}”: not counted",
  "evidence.excluded.importedFile":
    "Also in “{name}”, the file this note was imported from: not counted",
  "evidence.excluded.ownFile": "Also in “{name}”, which IncarnaMind wrote: not counted",
  "evidence.excluded.ownNote": "Also in “{name}”, your own snapshot of this note: not counted",
  "evidence.excluded.sameText":
    "Also in “{name}”, which holds nearly all of the checked document’s text: not counted",
  "evidence.excluded.sameTextImported":
    "Also in “{name}”, which holds nearly all of “{file}”: not counted",
  "evidence.excluded.sharedText":
    "Also in “{name}”, which you checked and which shares much of this text: not counted",
  "evidence.leaveOut": "Don’t count as evidence",
  "evidence.leaveOutMany": "Don’t count {count} Documents as evidence",
  "evidence.leftOut": "“{name}” no longer counts as evidence",
  "evidence.leftOutMany": "{count} Documents no longer count as evidence",
  "evidence.notCited": "Don’t cite this Document",
  "evidence.notCited.done": "“{name}” won’t be cited",
  "evidence.notCited.doneMany": "{count} Documents won’t be cited",
  "evidence.notCited.handedHint":
    "{agent} made this for you to check; it isn’t a source until you cite it.",
  "evidence.notCited.hint": "Read for context only: never cited or used as evidence.",
  "evidence.notCited.label": "Not cited",
  "evidence.notCited.transcript": "Don’t cite the Transcript",
  "evidence.notCitedMany": "Don’t cite {count} Documents",
  // Checks leave the files IncarnaMind wrote out of their evidence (#80).
  "evidence.ownFile": "IncarnaMind wrote this file, so checks don’t count it as evidence",
  "evidence.settings.body": "Exports don’t count as evidence.",
  "evidence.settings.body.details":
    "This covers the exports and source packs IncarnaMind saved, when it checks your writing. A Folder, or one Document, can still count them. Copies of the document being checked are always left out. Transcripts and saved web pages count as usual.",
  "evidence.settings.switch": "Leave out files IncarnaMind wrote",
  "evidence.settings.title": "Checks",
} as const satisfies Record<string, string>;
