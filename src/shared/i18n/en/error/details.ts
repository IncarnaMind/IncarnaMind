export const messages = {
  "error.details": "Details",
  "error.details.internal": "Something went wrong inside IncarnaMind.",
  "error.details.todo": "Try again. If it keeps happening, restart IncarnaMind.",
  "error.details.todo.busy": "Wait a moment, then try again.",
  "error.details.todo.corrupt":
    "Restart IncarnaMind. If it keeps happening, restore the data folder from a backup.",
  "error.details.todo.dataFolder":
    "Check that IncarnaMind’s data folder is there and may be used, then restart IncarnaMind.",
  "error.details.todo.diskError": "Check that the disk is connected and working, then try again.",
  "error.details.todo.exists": "Choose another name, then try again.",
  "error.details.todo.fileBusy": "Close the file in the other program, then try again.",
  "error.details.todo.full": "Free up some space on the disk, then try again.",
  "error.details.todo.gone": "Check that it is still there, then try again.",
  "error.details.todo.nameTooLong": "Use a shorter name, then try again.",
  "error.details.todo.notAllowed":
    "Check that IncarnaMind may use that file or folder, then try again.",
  "error.details.todo.otherDevice": "Choose a folder on the same disk, then try again.",
  "error.details.todo.stale": "Restart IncarnaMind, then try again.",
  "error.details.todo.tooBig": "Choose a folder with more room, or a smaller file, then try again.",
  "error.details.todo.tooManyFiles": "Close some programs or files, then try again.",
  "error.details.tried": "IncarnaMind was {doing} when this happened.",
  "error.details.tried.unknown": "IncarnaMind was doing what you asked when this happened.",
} as const satisfies Record<string, string>;
