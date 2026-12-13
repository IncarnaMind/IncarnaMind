export const messages = {
  "error.approval.commandOnce": "A command is allowed one call at a time, never always.",
  "error.approval.riskNotAccepted":
    "Confirm the risk warning before always running a Skill’s scripts.",
} as const satisfies Record<string, string>;
