export const messages = {
  "error.edit.ask": "An answer to an edit needs the id of the request it answers.",
  "error.edit.instructionTooLong": "What to change can’t be longer than {max} characters.",
  "error.edit.noInstruction": "Say what to change, or the language to translate into.",
} as const satisfies Record<string, string>;
