export const messages = {
  "agents.settings.connectAnother": "Connect another agent\u2026",
  "agents.settings.connectButton": "Connect",
  "agents.settings.connectFirst": "Connect an agent\u2026",
  "agents.settings.connectNamed": "Connect {agent}",
  "agents.settings.disconnectAll": "Disconnect all…",
  "agents.settings.disconnectAll.ask":
    "Disconnect all {count}? What they wrote in IncarnaMind stays.",
  "agents.settings.disconnectAll.confirm": "Disconnect all",
  "agents.settings.disconnectAll.keep": "Keep them",
  "agents.settings.help": "Step-by-step help",
  // Settings → AI → Your AI (#351, #3645): plain words for people who never edit a settings file.
  "agents.settings.intro": "Let the AI tool you use read your Documents.",
  "agents.settings.listFailed": "Couldn’t list the agents to connect",
  "agents.settings.paused": "Your AI paused: “Keep everything on this computer” is on.",
  "agents.settings.paused.open": "Change in Limits ›",
  "agents.settings.readFailed": "Couldn’t read your AI’s connections",
  "agents.settings.repairAll": "Repair all ({count})",
  "agents.settings.settingsLeft":
    "Disconnected {agent}. IncarnaMind is still in {path}: remove it there.",
  "agents.settings.skillLeft": "Disconnected {agent}. Its Skill stays at {path}: you changed it.",
  "agents.settings.switch": "Connect AI agents",
  "agents.settings.switch.off": "Off: no agent can reach your Documents.",
  "agents.settings.switch.on": "On: agents read what you share while IncarnaMind is open.",
} as const satisfies Record<string, string>;
