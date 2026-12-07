export const messages = {
  "agents.programs.checksOnly": "Used for checks",
  "agents.programs.consent.antigravity":
    "Note requests run Antigravity in the note’s conversation; ask for a check there. It can read your Documents and write or edit notes; what it reads goes to its AI model.",
  "agents.programs.consent.claude":
    "Checks and note requests run Claude Code in the background on your Claude plan or API key. It can read your Documents and notes and write or edit notes; what it reads goes to its AI model.",
  "agents.programs.consent.codex":
    "Checks and note requests run Codex in the background on your ChatGPT plan or API key. It can read your Documents and notes and write or edit notes; what it reads goes to its AI model.",
  "agents.programs.consent.copilotCli":
    "Note requests run GitHub Copilot CLI in the note’s conversation; ask for a check there. It can read your Documents and write or edit notes; what it reads goes to its AI model. Copilot CLI runs reads inside the working folder, its sql tool, read-only shell commands, and built-in GitHub read tools with no ask, and keeps its own session files (~/.copilot, or COPILOT_HOME if set); deleting a conversation here doesn’t remove them.",
  "agents.programs.consent.kimi":
    "Note requests run Kimi Code in the note’s conversation; ask for a check there. It can read your Documents and write or edit notes; what it reads goes to its AI model.",
  "agents.programs.consent.opencode":
    "Note requests run OpenCode in the note’s conversation and can read your Documents and write or edit notes. With no model set up in OpenCode, what you send and what it reads go to OpenCode’s own servers (opencode.ai).",
  "agents.programs.consent.qwen":
    "Note requests run Qwen Code in the note’s conversation; ask for a check there, or use a checked version with an API key for background checks. It can read your Documents and write or edit notes; what it reads goes to its AI model.",
  "agents.programs.external.configured": "Set up",
  "agents.programs.external.detail": "Adds IncarnaMind to {agent} settings and installs its Skill.",
  "agents.programs.external.setupButton": "Set up in {agent}…",
  "agents.programs.external.title": "Also use IncarnaMind from {agent} itself",
  "agents.programs.foundCount.one": "1 detected",
  "agents.programs.foundCount.other": "{count} detected",
  // Settings → AI → command-line AI programs (tick to use, optional external setup).
  "agents.programs.foundTitle": "On this computer",
  "agents.programs.installLink": "Install",
  "agents.programs.notFoundCount.one": "1 program",
  "agents.programs.notFoundCount.other": "{count} programs",
  "agents.programs.notFoundDetail": "Not found on this computer.",
  "agents.programs.notFoundTitle": "Available to install",
  "agents.programs.otherAppsTitle": "Other AI apps",
  "agents.programs.refresh": "Refresh",
  "agents.programs.refreshing": "Refreshing…",
  "agents.programs.toggleAria": "Use {agent} in IncarnaMind",
} as const satisfies Record<string, string>;
