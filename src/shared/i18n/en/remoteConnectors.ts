export const messages = {
  "remoteConnectors.answer.signInRequired":
    "Not used: {connector} needs sign-in · Settings › Connectors",
  "remoteConnectors.page.failure.body": "Close this tab and try again in IncarnaMind.",
  "remoteConnectors.page.failure.title": "Signing in to {name} didn’t work",
  "remoteConnectors.page.success.body": "You can close this tab and go back to IncarnaMind.",
  "remoteConnectors.page.success.title": "Signed in to {name}",
  "remoteConnectors.signIn.heldBack.details":
    "“Keep everything on this computer” is on, and this sign-in is with a server on another computer, so it isn’t renewed or started and its Tools aren’t used. Turn that off and it goes on from where it was.",
  "remoteConnectors.storage.tryAgain": "Try again",
} as const satisfies Record<string, string>;
