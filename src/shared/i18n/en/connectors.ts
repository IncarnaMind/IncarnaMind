export const messages = {
  "connectors.call.arguments": "Arguments sent",
  "connectors.call.details": "What was sent",
  "connectors.call.done": "Asked {connector}: {tool}",
  "connectors.call.failed": "Asking {connector} failed: {tool}",
  "connectors.call.running": "Asking {connector}: {tool}…",
} as const satisfies Record<string, string>;
