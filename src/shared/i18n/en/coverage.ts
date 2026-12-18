export const messages = {
  "coverage.largest": "I’ll summarize the {count} largest of your {total} Documents now.",
  "coverage.largest.rest": "Summarize the other {count}",
  "coverage.main": "I took {documents} as the main ones.",
  "coverage.main.others": "Use others",
} as const satisfies Record<string, string>;
