export const messages = {
  "error.agent.askRequest": "That isn’t a request IncarnaMind can hand to your AI.",
  "error.agent.cantAsk": "That agent can’t read this note now.",
  "error.agent.cantAskNamed": "{agent} can’t read this note now.",
  "error.agent.cantAskCanvas": "That agent can’t read this Canvas now.",
  "error.agent.cantAskDocument": "That agent can’t read this Document now.",
  "error.agent.cantOrganize":
    "This agent can’t reach these Documents: check its shared Folders in Settings › AI.",
  "error.agent.enabledChoice": "Whether a program is enabled must be true or false.",
  "error.agent.keyUnreadable":
    "This agent’s key can’t be read here. Disconnect it and connect it again.",
  "error.agent.meetingUnavailable": "This meeting transcript is unavailable.",
  "error.agent.nameEmpty": "Give the agent a name.",
  "error.agent.nameTaken": "An agent named “{name}” is already connected.",
  "error.agent.nameTooLong": "An agent’s name can be at most {max} characters.",
  "error.agent.noFolders": "Choose at least one Folder for the agent to read.",
  "error.agent.notConnected": "That agent isn’t connected.",
  "error.agent.notConnectedNamed": "{agent} isn’t connected.",
  "error.agent.proposeChoice": "Whether an agent may propose changes must be true or false.",
  "error.agent.selectionTooLong":
    "That’s more than your AI can be handed at once. Select fewer words and ask again.",
  "error.agent.socketTooLong":
    "This folder’s path is too long for agents to reach IncarnaMind: use a shorter one.",
  "error.agent.socketUnavailable":
    "Agents can’t reach IncarnaMind at {path}: close another copy, or check that place’s permissions.",
  "error.agent.socketUntrusted":
    "Agents can’t reach IncarnaMind: {path} isn’t private to you. Fix its permissions or remove it.",
  "error.agent.undoChanged": "{path} has changed since, so IncarnaMind left it as it is.",
  "error.agent.unknownProgram": "Unknown command-line AI program.",
} as const satisfies Record<string, string>;
