export const messages = {
  "error.decision.alibabaWorkspace":
    "Enter your Model Studio workspace ID, as it appears in the workspace’s endpoint.",
  "error.decision.checkFailed": "Couldn’t check the key with {provider}: {message}",
  "error.decision.cloudflareAccount":
    "Enter your Cloudflare account ID: 32 letters and digits, shown on the Workers AI page.",
  "error.decision.keyRefused": "{provider} didn’t accept this key: {message}",
  "error.decision.unknownHost": "That isn’t a decision model host.",
} as const satisfies Record<string, string>;
