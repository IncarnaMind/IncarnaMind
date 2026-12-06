export const messages = {
  "error.secrets.plainText":
    "No keyring running, so keys would be unencrypted. Start GNOME Keyring or KWallet.",
  "error.secrets.unencrypted": "This system can’t encrypt API keys, so they can’t be saved.",
} as const satisfies Record<string, string>;
