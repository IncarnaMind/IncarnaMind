export const messages = {
  "error.recordCite.choiceInvalid": "The source choice is incomplete. Choose a Document again.",
  "error.recordCite.documentGone":
    "That Document is no longer available. Check the cite again to choose a current Document.",
  "error.recordCite.modelNotReady":
    "The model that checks this cite isn’t ready. Fix it in Settings › AI, then try again.",
  "error.recordCite.needsAi":
    "Checking this cite needs your AI. Connect your AI, then check the note again.",
  "error.recordCite.notFound":
    "That record cite is no longer in the check. Check the sentence again.",
  "error.recordCite.spanInvalid": "The cite’s position is invalid. Check the sentence again.",
  "error.recordCite.unresolved":
    "The source could not be resolved. Choose another Document or check the cite.",
} as const satisfies Record<string, string>;
