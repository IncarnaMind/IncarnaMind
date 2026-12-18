export const messages = {
  "assistant.clear": "Clear this conversation",
  "assistant.cleared": "Cleared “{title}”",
  "assistant.fold": "Fold the assistant",
  "assistant.history": "History",
  "assistant.history.close": "Close History",
  "assistant.log": "Conversation “{title}”",
  "assistant.narrow": "Narrow window: the assistant moved to the bottom.",
  "assistant.newChat": "New chat",
  "assistant.place.number": "number {n}",
  "assistant.place.under": "under “{heading}”",
  "assistant.question.quote": "About:",
  "assistant.question.quoteGone": "(since deleted)",
  "assistant.quote.leftOut":
    "The selection from “{document}” wasn’t sent: those words aren’t there now.",
  "assistant.quote.leftOut.deleted":
    "A quote from “{document}” wasn’t sent: the Document has been deleted.",
  "assistant.searchesAll": "Searches All Documents",
  "assistant.several.headings": "There are {count} headings called “{name}”: {places}. Which one?",
  "assistant.several.paragraphs":
    "There are {count} paragraphs starting “{name}”: {places}. Which one?",
  "assistant.table.unmade": "No table made: it’s below as text, not in “{mind}”.",
  "assistant.unfold": "Show the assistant ({shortcut})",

  "assistant.whichMind": "Which note: {names} or {last}?",
  "assistant.whichMind.separator": ", ",
  "assistant.whichMind.where": "{folder} · edited {date}",
  "assistant.writeNote": "Write the Answer as a note",
  "assistant.youAsked": "You asked:",
} as const satisfies Record<string, string>;
