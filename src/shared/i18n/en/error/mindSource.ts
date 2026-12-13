export const messages = {
  "error.mindSource.none": "This note has no snapshot as a source.",
  "error.mindSource.notSnapshot": "This Document isn’t a snapshot of a note.",
  "error.mindSource.restore": "The snapshot couldn’t be put back.",
} as const satisfies Record<string, string>;
