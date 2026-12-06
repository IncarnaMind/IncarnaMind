export const messages = {
  "meetings.words.add": "Add",
  "meetings.words.body": "Names and terms your transcripts should spell your way.",
  "meetings.words.field": "Add a word to know",
  "meetings.words.full": "The list holds {count} words. Remove one to add another.",
  "meetings.words.known": "“{word}” is in the list already.",
  "meetings.words.placeholder": "A name or a term",
  "meetings.words.remove": "Remove “{word}”",
  "meetings.words.removed": "Removed “{word}” from Words to know",
  "meetings.words.rename": "Rename “{word}”",
  "meetings.words.renamed": "Renamed “{from}” to “{to}”",
  "meetings.words.send": "Send to {provider}",
  "meetings.words.title": "Words to know",
  "meetings.words.waiting":
    "{provider} gets the audio but not these words: you chose it before they were sent. Send them, and with each meeting it also gets your name, your Words to know, the meeting’s folder name, and the names and other capitalised words in its note, calendar event and folder’s documents.",
} as const satisfies Record<string, string>;
