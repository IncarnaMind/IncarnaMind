export const messages = {
  "update.card.download": "Download",
  "update.card.hide": "Hide this update",
  "update.card.out": "IncarnaMind {version} is out",
  "update.card.ready": "IncarnaMind {version} is ready",
  "update.card.restart": "Restart",
  "update.failed.detail":
    "IncarnaMind will reopen when you close this message. You can install the update later.",
  "update.failed.download": "Download update",
  "update.failed.reopen": "Reopen IncarnaMind",
  "update.failed.title": "The update couldn’t be installed",
  "update.pending.detail": "The update will finish the next time you quit IncarnaMind.",
  "update.pending.dismiss": "Got it",
} as const satisfies Record<string, string>;
