export const messages = {
  "error.figure.checking":
    "The figures are still being checked. Export the schedule when Check finishes.",
  "error.figure.copyIncomplete":
    "Copied as plain text, without its check: check the figure again, then copy it.",
  "error.figure.evidenceMissing":
    "This figure’s saved inputs aren’t available: check it again or choose its source.",
  "error.figure.paste":
    "Couldn’t paste the figure’s evidence: copy it again, or paste as plain text.",
} as const satisfies Record<string, string>;
