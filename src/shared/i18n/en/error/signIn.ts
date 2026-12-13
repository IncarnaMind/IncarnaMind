export const messages = {
  "error.signIn.storeUnreadable":
    "The file that keeps saved sign-ins on this computer is damaged, so the {provider} sign-in can’t be read. Signing in again won’t fix it.",
  "error.signIn.unreadable":
    "The {provider} sign-in saved on this computer can’t be read. Sign in again to replace it.",
} as const satisfies Record<string, string>;
