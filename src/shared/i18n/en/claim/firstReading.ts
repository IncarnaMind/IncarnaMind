export const messages = {
  "claim.firstReading.checking": "A first reading by {decision}. {model} is checking it.",
  "claim.firstReading.unconfirmed": "A first reading by {decision}, not confirmed. {reason}",
} as const satisfies Record<string, string>;
