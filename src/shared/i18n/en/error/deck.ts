export const messages = {
  "error.deck.badEdit": "That change to the deck couldn’t be made.",
  "error.deck.changed": "The deck changed elsewhere, so nothing was written. The newest is shown.",
  "error.deck.copyFailed.folder": "Neither “{folder}” nor the Output location can be written.",
  "error.deck.copyFailed.full": "Couldn’t save a copy: the disk is full.",
  "error.deck.copyFailed.other": "Couldn’t save a copy here; your change is still waiting.",
  "error.deck.copySlow": "Its folder didn’t answer within 10 seconds.",
  "error.deck.keptGone": "That earlier version of the deck is no longer kept.",
  "error.deck.noSitting": "That deck is no longer open for editing.",
  "error.deck.noStep": "There’s nothing here to undo or redo.",
  "error.deck.notEditable": "That part of the deck can’t be edited here.",
  "error.deck.proposalGone": "That suggested change is no longer waiting.",
  "error.deck.proposalInvalid": "That suggested change can’t be applied.",
  "error.deck.proposalRateLimit": "Too many deck suggestions in the last hour. Try again later.",
  "error.deck.proposalStale":
    "This deck changed since those changes were suggested. Ask your AI again.",
  "error.deck.proposalTextTooLong": "The suggested text is too long to apply.",
  "error.deck.proposalTooManyChanges": "A single suggestion can change at most {max} places.",
  "error.deck.proposalTooManyWaiting":
    "Too many suggestions are waiting on this deck. Confirm or reject one first.",
  "error.deck.proposalUndoMissing": "That change can no longer be undone.",
  "error.deck.protected.final": "This deck is marked as final, so it isn’t edited here.",
  "error.deck.protected.protected":
    "This deck needs a password to change, so it isn’t edited here.",
  "error.deck.protected.signed": "This deck is signed, so it isn’t edited here.",
  "error.deck.undoRefused": "The deck changed since, so this can’t be undone.",
  "error.deck.unrewritable":
    "This deck’s file can’t be written back whole, so it isn’t edited here.",
  "error.deck.unwritable.changed":
    "“{name}” was changed in another app, so the change isn’t saved yet.",
  "error.deck.unwritable.cloud":
    "“{name}” is in the cloud only. Download it first, then try again.",
  "error.deck.unwritable.folder":
    "The folder “{folder}” can’t be written, so the change isn’t saved yet.",
  "error.deck.unwritable.full": "The disk is full, so the change isn’t saved yet.",
  "error.deck.unwritable.gone": "“{name}” was moved or deleted, so the change isn’t saved yet.",
  "error.deck.unwritable.lockFile":
    "Still locked. If no app has it open, delete “{lock}” beside it.",
  "error.deck.unwritable.locked": "“{name}” is open in another app. Close it, then try again.",
  "error.deck.unwritable.read-only": "“{name}” is read-only, so the change isn’t saved yet.",
  "error.deck.unwritable.unkept":
    "IncarnaMind couldn’t keep “{name}” as it was, so it wasn’t changed.",
  "error.deck.unwritable.unreadable":
    "IncarnaMind can’t read “{name}” right now, so the change isn’t saved yet.",
  "error.deck.waiting": "A change is waiting: try again or save a copy first.",
} as const satisfies Record<string, string>;
