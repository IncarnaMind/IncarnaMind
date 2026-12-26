export const messages = {
  "error.startup.body": "Your data folder couldn’t be opened.\n\n{message}",
  "error.startup.busy": "Another copy may still be starting. Try again in a moment.",
  "error.startup.full":
    "The disk is full. Free up some space, then open IncarnaMind again. Nothing is lost.",
  "error.startup.held": "Another program is using IncarnaMind’s data. Nothing is lost.",
  "error.startup.installing":
    "An update is being installed. Wait for it to finish, then open IncarnaMind again.",
  "error.startup.library.backup":
    "With a backup of the folder, put it back, then open IncarnaMind again.",
  "error.startup.library.copy":
    "A copy of {when} is on this computer. Notes, settings and what each AI may read go back to that day.",
  "error.startup.library.damaged":
    "The file that holds your notes, incarnamind.db, is damaged. It is in your data folder:",
  "error.startup.library.empty":
    "The file that holds your notes, incarnamind.db, is empty. It is in your data folder:",
  "error.startup.library.missing":
    "The file that holds your notes, incarnamind.db, is missing from your data folder:",
  "error.startup.library.notMoved": "Couldn’t start empty",
  "error.startup.library.notRestored": "Couldn’t restore the copy",
  "error.startup.library.openAnyway": "Open anyway",
  "error.startup.library.restore": "Restore the copy of {when}",
  "error.startup.library.restoreMoves":
    "Restoring first moves what is there now into a folder named “Old data”. Audio from Meetings made since the copy moves there and stays until you remove it.",
  "error.startup.library.restoreTitle": "Restore your notes from a copy",
  "error.startup.library.show": "Show the folder",
  "error.startup.library.startEmpty": "Start empty",
  "error.startup.library.startEmptyMoves":
    "“Start empty” opens with no notes and keeps these files in a folder named “Old data”.",
  "error.startup.newer.body":
    "A newer IncarnaMind saved this data. Update to open it; nothing changed.",
  "error.startup.newer.download": "Download the latest version",
  "error.startup.newer.quit": "Quit",
  "error.startup.newer.title": "Update IncarnaMind to open your data",
  "error.startup.quitting":
    "Another copy hasn’t finished closing. Wait for it to quit, then open IncarnaMind again.",
  "error.startup.readOnly":
    "IncarnaMind can’t write to its data folder:\n\n{folder}\n\nAllow that, then reopen it. Nothing is lost.",
  "error.startup.relaunch": "Relaunch",
  "error.startup.stalled":
    "Another copy was quitting. Open IncarnaMind again; your data is unchanged.",
  "error.startup.starting":
    "Another copy hasn’t finished starting. Wait a moment, then open IncarnaMind again.",
  "error.startup.title": "IncarnaMind couldn’t start",
  "error.startup.update.body":
    "The update to {new} may not have finished, so this copy ({old}) won’t open your data.",
  "error.startup.update.title": "IncarnaMind needs the latest version",
  "error.startup.update.unknown":
    "The update may not have finished, so this copy won’t open your data.",
  "error.startup.update.withCurrent":
    "The update may not have finished, so this copy ({old}) won’t open your data.",
  "error.startup.update.withTarget":
    "The update to {new} may not have finished, so this copy won’t open your data.",
} as const satisfies Record<string, string>;
