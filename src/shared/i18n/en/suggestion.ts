export const messages = {
  "suggestion.citation": "From {document}, {location}: “{quote}”",
  "suggestion.citationNoLocation": "From {document}: “{quote}”",
  "suggestion.key": "Tab",

  "suggestion.label": "Suggestion: {text}. Tab accepts, Esc dismisses.",
} as const satisfies Record<string, string>;
