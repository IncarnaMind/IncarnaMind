export const messages = {
  "error.startup.body": "Your data folder couldn’t be opened.\n\n{message}",
  "error.startup.busy": "Another copy may still be starting. Try again in a moment.",
  "error.startup.full":
    "The disk is full. Free up some space, then open IncarnaMind again. Nothing is lost.",
  "error.startup.held": "Another program is using IncarnaMind’s data. Nothing is lost.",
  "error.startup.installing":
    "An update is being installed. Wait for it to finish, then open IncarnaMind again.",
  "error.startup.newer.body":
    "A newer IncarnaMind saved this data. Update to open it; nothing changed.",
  "error.startup.newer.download": "Download the latest version",
  "error.startup.newer.quit": "Quit",
  "error.startup.newer.title": "Update IncarnaMind to open your data",
  "error.startup.quitting":
    "Another copy hasn’t finished closing. Wait for it to quit, then open IncarnaMind again.",
  "error.startup.readOnly":
    "IncarnaMind can’t change files in its data folder:\n\n{folder}\n\nAllow that, then open it again. Nothing is lost.",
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
