export const messages = {
  "claudePlan.account.unknown": "your Claude account",
  "claudePlan.cancel": "Cancel",
  "claudePlan.details": "Details",
  "claudePlan.failed": "The Claude sign-in didn’t work",
  "claudePlan.failure.secretStorage": "Can’t keep the Claude sign-in safely: no keyring",
  "claudePlan.failure.timedOut": "The Claude sign-in wasn’t finished in time: nothing was kept",
  "claudePlan.paste.continue": "Finish signing in",
  "claudePlan.paste.label": "Code from Claude’s page",
  "claudePlan.paste.problem.not-sign-in-address": "That isn’t the code from Claude’s page.",
  "claudePlan.paste.problem.other-sign-in":
    "Earlier sign-in. Sign in on the new page, then paste its code.",
  "claudePlan.reopen": "Open the sign-in page again",
  "claudePlan.signIn": "Sign in with Claude",
  "claudePlan.signOut": "Sign out",
  "claudePlan.signedIn": "Signed in as {account}",
  "claudePlan.usage": "Answers count toward your Claude Pro, Max or Team limits.",
  "claudePlan.waiting": "Sign in to Claude, then paste the code it shows.",
} as const satisfies Record<string, string>;
