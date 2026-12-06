export const messages = {
  "agents.unread.group": "{names} ({why})",
  "agents.unread.line": "Read {read} of {total} Documents. Not read: {names}.",
  "agents.unread.more": "and {count} more",
  "agents.unread.relist":
    "Parts hold the Documents read now: a part names any read after it was counted, and how to read them.",
  "agents.unread.why.failed": "could not be read",
  "agents.unread.why.noText": "no text",
  "agents.unread.why.reading": "still being read",
} as const satisfies Record<string, string>;
