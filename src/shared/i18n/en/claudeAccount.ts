export const messages = {
  "claudeAccount.page.failure.body": "Close this tab and try again in IncarnaMind.",
  "claudeAccount.page.failure.title": "The Claude sign-in didn’t work",
  "claudeAccount.page.success.body": "You can close this tab and go back to IncarnaMind.",
  "claudeAccount.page.success.title": "Signed in with Claude",
  "claudeAccount.problem.planLimit": "Your Claude plan’s usage limit is reached",
  "claudeAccount.problem.planLimitUntil": "Your Claude plan’s usage limit is reached until {time}",
  "claudeAccount.problem.refused": "Claude refused this sign-in",
  "claudeAccount.problem.signInCancelled": "Claude sign-in canceled: nothing was kept",
  "claudeAccount.problem.signInExpired": "Your Claude sign-in has expired",
  "claudeAccount.problem.signedOut": "You’re not signed in to Claude",
  "claudeAccount.problem.unexpectedResponse": "Claude answered in a way IncarnaMind didn’t expect",
  "claudeAccount.wayBack.signIn": "Sign in with Claude",
} as const satisfies Record<string, string>;
