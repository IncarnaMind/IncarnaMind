export const messages = {
  "error.check.claimTooLong": "The claim is too long to check: at most {max} characters.",
  "error.check.decisionAccountMissing": "Enter your {provider} account details to check with it.",
  "error.check.decisionKeyMissing": "Add your {provider} key to check with it.",
  "error.check.decisionLocal":
    "A decision model can’t read your sentences: “Keep everything on this computer” is on.",
  "error.check.decisionModel": "Checks can’t use that decision model yet.",
  "error.check.declined":
    "You declined sending the claim to the model’s service, so nothing was sent.",
  "error.check.failed": "The check couldn’t be completed. Check again in a moment.",
  "error.check.item": "Choose a note, a file, a Canvas or a reply to check.",
  "error.check.localMode": "Not checked: “Keep everything on this computer” is on.",
  "error.check.notFound": "That check no longer exists. Check the file again.",
  "error.check.savedAgain.held":
    "“{name}” was saved again, but another app is using it. Close it there or wait a moment, then try again.",
  "error.check.savedAgain.online-only":
    "“{name}” was saved again, but the new version is online-only. Download it, then try again.",
  "error.check.savedAgain.read":
    "“{name}” was saved again, and its new text is read now. Check the sentence there.",
  "error.check.savedAgain.refused":
    "“{name}” was saved again, but it can’t be opened. Check that it opens, then try again.",
  "error.check.partChanged": "Those words have changed. Check the sentence again.",
  "error.check.partChecking": "This sentence is being checked. Wait for it to finish.",
} as const satisfies Record<string, string>;
