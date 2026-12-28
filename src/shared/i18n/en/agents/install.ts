export const messages = {
  "agents.install.action": "Install Claude Code",
  "agents.install.connectYourAi": "Connect your AI",
  "agents.install.disclosure":
    "Downloads and installs Claude Code from Anthropic into your user folder.",
  "agents.install.failed.blocked":
    "Couldn’t reach Anthropic. It may be blocked on this network or not offered in your country.",
  "agents.install.failed.checksum": "The installer’s verification check didn’t match.",
  "agents.install.failed.generic":
    "Anthropic’s installer didn’t finish. Try again, or follow Anthropic’s own instructions.",
  "agents.install.failed.gitBash": "Claude Code needs Git for Windows. Install it, then try again.",
  "agents.install.failed.gitBashLink": "Get Git for Windows ↗",
  "agents.install.failed.guide": "Anthropic’s setup guide ↗",
  "agents.install.failed.localMode":
    "“Keep everything on this computer” is on, so nothing was downloaded.",
  "agents.install.failed.localModeAction": "Turn it off and install",
  "agents.install.failed.network":
    "Couldn’t reach Anthropic’s installer. Check your internet connection.",
  "agents.install.failed.noPlan":
    "Claude Code needs a paid Claude plan, which this account doesn’t have.",
  "agents.install.failed.retry": "Try again",
  "agents.install.failed.root":
    "Run IncarnaMind as your normal user account to install Claude Code.",
  "agents.install.failed.signIn": "The browser sign-in with Anthropic didn’t finish.",
  "agents.install.failed.signInTitle": "Couldn’t finish signing in to Claude Code",
  "agents.install.failed.title": "Couldn’t install Claude Code",
  "agents.install.failed.unsupported":
    "Anthropic’s installer doesn’t support this computer. Follow Anthropic’s own instructions.",
  "agents.install.jobs.detail": "Needs an AI program, such as Claude Code or Codex.",
  "agents.install.jobs.title": "Background note checks",
  "agents.install.noPlan.keepAsking.desktop": "Keep asking through your desktop app",
  "agents.install.noPlan.keepAsking.named": "Keep asking through {agent}",
  "agents.install.noPlan.tryOther": "Try another account",
  "agents.install.progress.cancel": "Cancel",
  "agents.install.progress.detail":
    "Running Anthropic’s installer into {directory}. This usually takes under a minute.",
  "agents.install.progress.title": "Installing Claude Code…",
  "agents.install.settings.detail":
    "Downloads and installs Claude Code from Anthropic into your user folder.",
  "agents.install.settings.title": "Claude Code",
  "agents.install.short": "Install",
  "agents.install.signIn.detail":
    "Claude Code is installed. Finish signing in with Anthropic in your browser.",
  "agents.install.signIn.done": "I’ve signed in",
  "agents.install.signIn.notYet":
    "Sign-in hasn’t finished yet. Finish signing in in your browser, then try again.",
  "agents.install.signIn.reopen": "Open sign-in again",
  "agents.install.signIn.signedIn": "Signed in to Claude Code.",
  "agents.install.signIn.title": "Sign in to Claude Code in your browser",
  "agents.install.update": "Update from Anthropic",
  "agents.install.update.done": "Claude Code is updated.",
  "agents.install.update.running": "Updating Claude Code from Anthropic…",
  "agents.install.useAnother": "Use another app",
} as const satisfies Record<string, string>;
