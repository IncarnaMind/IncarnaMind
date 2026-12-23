export const messages = {
  "export.clean": "clean copy",
  "export.clean.detail": "No comments, tracked edits or AI marks",
  "export.clean.keywords": "clean final copy no comments no tracked changes",
  "export.clean.menu": "Word, clean copy",
  "export.clean.more": "{first} and {count} others",
  "export.clean.suggested": "{count} suggested changes weren’t included",
  "export.clean.suggested.one": "1 suggested change wasn’t included",
  "export.clean.tracked": "{count} changes by {person} are still tracked",
  "export.clean.tracked.one": "1 change by {person} is still tracked",
  "export.clean.tracked.unnamed": "{count} changes in the file are still tracked",
  "export.clean.tracked.unnamed.one": "1 change in the file is still tracked",
  "export.clean.two": "{first} and {second}",
} as const satisfies Record<string, string>;
