export const messages = {
  "approvals.answer.waiting": "Waiting for your approval",
  "approvals.call.allowed": "Asked {connector} with your approval: {tool}",
  "approvals.call.denied": "Not allowed: {connector}: {tool}",
  "approvals.call.notSent": "Not sent",
  "approvals.call.waiting": "Waiting for your approval: {connector}: {tool}",
} as const satisfies Record<string, string>;
