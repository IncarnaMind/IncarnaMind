export const messages = {
  "coverage.askedAgain": "Asked again with the other {count} Documents",
  "coverage.askedAgain.one": "Asked again with the other Document",
  "coverage.largest": "I’ll summarize the {count} largest of your {total} Documents now.",
  "coverage.largest.rest": "Summarize the other {count}",
  "coverage.main": "I took {documents} as the main ones.",
  "coverage.main.one": "I took {document} as the main one.",
  "coverage.main.others": "Use others",
  "coverage.named": "I read {document}; {count} other Documents match.",
  "coverage.named.one": "I read {document}; 1 other Document matches.",
} as const satisfies Record<string, string>;
