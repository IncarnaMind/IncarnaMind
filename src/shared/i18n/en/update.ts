export const messages = {
  "update.available.confirm": "Download",
  "update.available.detail":
    "This copy can’t update itself. Replace it with the version you download.",

  "update.available.message": "IncarnaMind {version} is available",
  "update.failed.detail":
    "IncarnaMind will reopen when you close this message. You can install the update later.",
  "update.failed.reopen": "Reopen IncarnaMind",
  "update.failed.title": "The update couldn’t be installed",
  "update.later": "Later",
  "update.pending.detail": "The update will finish the next time you quit IncarnaMind.",
  "update.pending.dismiss": "Got it",
  "update.ready.confirm": "Restart now",
  "update.ready.detail":
    "It installs the next time you quit IncarnaMind. Restart now to install it straight away.",
  "update.ready.message": "IncarnaMind {version} is ready to install",
} as const satisfies Record<string, string>;
