export const messages = {
  "error.search.limit": "The limit must be a whole number from 1 to {max}.",
  "error.search.options": "The search’s options must be given as a list of settings.",
  "error.search.place": "The search’s place isn’t valid.",
  "error.search.query": "What to search for must be text.",
} as const satisfies Record<string, string>;
