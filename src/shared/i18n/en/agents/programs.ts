export const messages = {
  "agents.customAcp.add": "Add…",
  "agents.customAcp.change": "Change command",
  "agents.customAcp.checking": "Checking…",
  "agents.customAcp.commandLabel": "Command that starts it in ACP mode",
  "agents.customAcp.detail": "Use any command-line AI that speaks ACP.",
  "agents.customAcp.placeholder": "mytool acp",
  "agents.customAcp.problem.empty": "Enter the command to start the program.",
  "agents.customAcp.problem.failed": "Couldn’t start this program to check it.",
  "agents.customAcp.problem.missing": "“{program}” wasn’t found on this computer.",
  "agents.customAcp.problem.noAcp": "This program didn’t answer as an ACP program.",
  "agents.customAcp.problem.noSessionServer":
    "This program doesn’t accept IncarnaMind’s server per session.",
  "agents.customAcp.problem.shell-syntax":
    "Enter one command and arguments, with no shell operators.",
  "agents.customAcp.problem.unterminated-quote": "Close the quotation marks in the command.",
  "agents.customAcp.problem.wrongProtocol":
    "This program speaks ACP {found}; IncarnaMind needs ACP v1.",
  "agents.customAcp.remove": "Remove",
  "agents.customAcp.title": "Another program…",
  "agents.customAcp.use": "Check and use",
  "agents.programs.checksOnly": "Used for checks",
  "agents.programs.consent.antigravity":
    "Note requests run Antigravity in the note’s conversation; ask for a check there. It can read your Documents and write or edit notes; what it reads goes to its AI model.",
  "agents.programs.consent.claude":
    "Checks and note requests run Claude Code in the background on your Claude plan or API key. It can read your Documents and notes and write or edit notes; what it reads goes to its AI model.",
  "agents.programs.consent.codex":
    "Checks and note requests run Codex in the background on your ChatGPT plan or API key. It can read your Documents and notes and write or edit notes; what it reads goes to its AI model.",
  "agents.programs.consent.copilotCli":
    "Note requests run GitHub Copilot CLI in the note’s conversation; ask for a check there. It can read your Documents and write or edit notes; what it reads goes to its AI model. Copilot CLI runs reads inside the working folder, its sql tool, read-only shell commands, and built-in GitHub read tools with no ask, and keeps its own session files (~/.copilot, or COPILOT_HOME if set); deleting a conversation here doesn’t remove them.",
  "agents.programs.consent.gemini":
    "Note requests run Gemini CLI in the note’s conversation; ask for a check there. It can read your Documents and write or edit notes; what it reads goes to its AI model. Gemini CLI keeps its own session files on this computer (~/.gemini, or GEMINI_CLI_HOME if set); deleting a conversation here doesn’t remove them.",
  "agents.programs.consent.goose":
    "Note requests run Goose in the note’s conversation; ask for a check there. It can read your Documents and write or edit notes; what it reads goes to its AI model.",
  "agents.programs.consent.customAcp":
    "You chose this program. Note requests run it in the note’s conversation; ask for a check there. It can read your Documents and write or edit notes; what it reads goes to its AI model.",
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
