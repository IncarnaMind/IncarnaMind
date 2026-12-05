export const messages = {
  "error.verify.noPath": "Choose the document to verify.",
  "error.verify.notAllRead":
    "Part of the Word file couldn’t be read into this note, so its claims can’t be found yet.",
  "error.verify.notVerifying": "This note doesn’t verify a document.",
  "error.verify.request": "That isn’t a request to verify a document that IncarnaMind can read.",
} as const satisfies Record<string, string>;
