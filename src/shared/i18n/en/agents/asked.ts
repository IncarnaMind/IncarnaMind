export const messages = {
  "agents.asked.again": "Ask again",
  "agents.asked.changing": "Changing the words you selected in {agent}.",
  "agents.asked.checkAgain": "Check again",
  "agents.asked.checking": "Checking this note in {agent}.",
  "agents.asked.queued": "Starts after {agent} finishes.",
  "agents.asked.checking.file": "Checking this file in {agent}.",
  "agents.asked.checking.item": "Checking this in {agent}.",
  "agents.asked.copied": "Copied for {agent}: paste the request there and send it.",
  "agents.asked.opened": "Asked {agent}: send the request there.",
  "agents.asked.organizing": "Organizing your Documents in {agent}.",
  "agents.asked.problem.isolation.apiKey":
    "{agent} tried to act outside this request and was stopped.",
  "agents.asked.problem.signed-out.apiKey":
    "{agent} has no API key set up here. Check its settings, then try again.",
  "agents.asked.problem.timeout":
    "{agent} took longer than 30 minutes, so the check stopped. Try again.",
  "agents.asked.quiet": "Nothing from {agent} yet. Send the request, or ask again.",
  "agents.asked.short.asked": "Asked {agent}",
  "agents.asked.short.failed": "{agent} stopped",
  "agents.asked.short.quiet": "No word from {agent}",
  "agents.asked.short.unavailable": "Couldn’t check",
  "agents.asked.short.unkept": "Partly checked",
  "agents.asked.short.working": "{agent} is checking",
  // A check run on the User's own command-line AI in the background (#3606).
  "agents.asked.stop": "Stop",
  "agents.asked.tryAgain": "Try again",
} as const satisfies Record<string, string>;
