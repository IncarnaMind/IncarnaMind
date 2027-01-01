export const messages = {
  "error.action": "That didn’t work: {message}",
  "error.action.plain": "That didn’t work.",
  "error.serviceSaid": "The service said: {words}",
} as const satisfies Record<string, string>;
