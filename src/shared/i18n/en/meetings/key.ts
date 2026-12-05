export const messages = {
  "meetings.key.checking": "Checking…",
  "meetings.key.get": "Get a key",
  "meetings.key.line": "Kept on this computer and never shown again.",
  "meetings.key.lineChecked":
    "Kept on this computer and never shown again. Saving it first checks it with {provider}, by a request that reads nothing of yours.",
  "meetings.key.placeholder": "Paste the key",
  "meetings.key.save": "Save",
  "meetings.key.server": "Server",
  "meetings.key.serverPlaceholder": "Deepgram’s own",
  "meetings.key.serverTip":
    "Empty for Deepgram; paste Cloudflare Workers AI’s Nova-3 address, or your own server’s.",
  "meetings.key.title": "{provider} key",
} as const satisfies Record<string, string>;
