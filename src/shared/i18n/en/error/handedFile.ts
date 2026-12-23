export const messages = {
  "error.handedFile.notFound": "That file doesn’t exist or has been deleted.",
  "error.handedFile.notThere":
    "it isn’t where your AI made it, or holds something else now. Save a copy to get this version",
  "error.handedFile.copyChanged":
    "IncarnaMind’s copy of this version can’t be read any more, so nothing was saved.",
  "error.handedFile.changed":
    "Not asked yet: this file just changed. Look at its new version first, then ask again.",
} as const satisfies Record<string, string>;
