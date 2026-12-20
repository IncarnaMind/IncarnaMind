export const messages = {
  "connectors.call.arguments": "Arguments sent",
  "connectors.call.details": "What was sent",
  "connectors.call.done": "Asked {connector}: {tool}",
  "connectors.call.failed": "Asking {connector} failed: {tool}",
  "connectors.call.running": "Asking {connector}: {tool}…",
  "connectors.state.paused": "Not used while everything stays on this computer",
} as const satisfies Record<string, string>;
