export const messages = {
  "error.noteAsk.documentNotShared":
    "That Document isn’t shared with {agent} now, so nothing was sent.",
  "error.noteAsk.quoteUnverifiable":
    "This request can’t be checked any more. Ask again from the sentence.",
  "error.noteAsk.heldEditing":
    "This message is open to edit in another window. Save or cancel it there, then send it.",
  "error.noteAsk.heldNotSaved": "IncarnaMind couldn’t save your changes. Press Save to try again.",
  "error.noteAsk.heldNotSent":
    "IncarnaMind couldn’t send this message. Press Send now to try again.",
  "error.noteAsk.notDiscarded": "IncarnaMind couldn’t discard this message. Try again.",
  "error.noteAsk.fixAllTooMuchForProgram":
    "This is too much for {agent} to take in one request. Fix some sentences first, then fix the rest.",
  "error.noteAsk.tooLong":
    "A request can be at most {max} characters. Shorten it, then send it again.",
  "error.noteAsk.tooMuchForProgram":
    "This is too much for {agent} to take in one request. Make it smaller, then send it again.",
  "error.noteAsk.typedInProposal":
    "This suggestion has been changed since. Accept or reject it first.",
} as const satisfies Record<string, string>;
