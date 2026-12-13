export const messages = {
  "error.consent.declined": "You declined sending data to {service}, so nothing was sent.",
  "error.consent.needed": "Waiting until you allow sending data to {service}. Nothing was sent.",
  "error.consent.revoked": "Stopped: you turned off sending to {service}",
} as const satisfies Record<string, string>;
