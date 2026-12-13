export const messages = {
  "error.webPage.keepLookNotBoolean": "Whether to keep a page as it looks must be true or false.",
  "error.webPage.localModeOnceNotBoolean": "Letting a page go in this mode must be true or false.",
  "error.webPage.lookGone": "The PDF of how this page looked is gone.",
  "error.webPage.lookNotWebPage": "Only a web page can be kept as it looks.",
} as const satisfies Record<string, string>;
