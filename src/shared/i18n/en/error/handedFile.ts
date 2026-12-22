export const messages = {
  "error.handedFile.notFound": "That file doesn’t exist or has been deleted.",
  "error.handedFile.notThere":
    "it isn’t where your AI made it any more, or it holds something else now. Save a copy to get the version shown here",
  "error.handedFile.copyChanged":
    "IncarnaMind’s copy of this version can’t be read any more, so nothing was saved.",
} as const satisfies Record<string, string>;
