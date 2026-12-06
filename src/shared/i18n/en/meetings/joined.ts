export const messages = {
  "meetings.joined": "“{meeting}” moved to “{folder}” with its Transcript",
  "meetings.joined.transcript":
    "The Transcript of “{meeting}” moved to “{folder}”, beside its note",
  "meetings.joined.undo": "Undo",
  "meetings.joined.undone": "“{meeting}” and its Transcript are back where they were",
} as const satisfies Record<string, string>;
