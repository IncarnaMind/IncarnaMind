export const messages = {
  "export.earlierComments": "Took out {count} comments from an earlier check",
  "export.earlierComments.one": "Took out 1 comment from an earlier check",
  "export.fileComments.hint.one": "1 comment from the Word file stays in the exported file.",
  "export.fileComments.hint.other":
    "{count} comments from the Word file stay in the exported file.",
  "export.fileComments.one": "Kept 1 comment from the Word file",
  "export.fileComments.other": "Kept {count} comments from the Word file",
} as const satisfies Record<string, string>;
