export const messages = {
  "suggestion.citation": "From {document}, {location}: “{quote}”",
  "suggestion.citationNoLocation": "From {document}: “{quote}”",
  "suggestion.key": "Tab",

  "suggestion.label": "Suggestion: {text}. Tab accepts, Esc dismisses.",
  "suggestion.offer": "Suggest the next sentence, cited from your Documents?",
  "suggestion.offer.notNow": "Not now",
  "suggestion.offer.on": "Suggestions on: Tab accepts, Esc dismisses. Turn them off in Settings.",
  "suggestion.offer.turnOn": "Turn on",
} as const satisfies Record<string, string>;
