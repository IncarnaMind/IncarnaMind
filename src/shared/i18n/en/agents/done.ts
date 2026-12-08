export const messages = {
  "agents.done.bundle": "Claude opened: click Install there to finish.",
  "agents.done.bundleRotated": "Install the file just opened; the old install stops now.",
  "agents.done.command": "Paste it into a terminal and run it.",
  "agents.done.copied": "Copied. {instruction}",
  "agents.done.link": "Opened {agent}: click Install there to finish.",
  "agents.done.paste.codebuddy":
    "In CodeBuddy, open CodeBuddy Settings › MCP, click Add MCP, paste it and save.",
  "agents.done.paste.copilot-cli":
    "Paste as ~/.copilot/mcp-config.json (or $COPILOT_HOME), or add its incarnamind entry to mcpServers.",
  "agents.done.paste.devin":
    "In Devin Desktop: Customize › MCPs › This computer; add it under mcpServers.",
  "agents.done.paste.goose":
    "In Goose, run goose configure and add a Command-line Extension using each part from Details.",
  "agents.done.paste.kilo-code":
    "In Kilo Code: Settings › MCP › Add Server › Local (stdio); fill in each part from Details.",
  "agents.done.paste.minimax-code":
    "In MiniMax Code: plugin management › MCP Servers › JSON; paste it and save.",
  "agents.done.paste.qoder":
    "In Qoder: Qoder IDE Settings › MCP › My Servers › + Add; add it and save.",
  "agents.done.paste.trae":
    "In Trae, open Settings › MCP, choose Add › Add Manually, paste it and confirm.",
  "agents.done.paste.zed":
    "In Zed: Settings › AI › MCP Servers › Add Server › Add Local Server; replace the example.",
  "agents.done.settings": "In {agent}, add it as a new server, then restart it.",
  "agents.done.settings.other":
    "Paste it where your agent adds a server, then restart it. Each part is under Details.",
  "agents.done.undo": "Undo",
  "agents.done.unreadable":
    "Couldn’t read the settings file of {agent}. The settings are copied: paste them into {path}.",
  "agents.done.unreadable.command":
    "Couldn’t change the settings file of {agent}. The command is copied: run it in a terminal.",
  "agents.done.unreadable.command.manual":
    "Couldn’t change the settings file of {agent}. Copy and run the command below.",
  "agents.done.unreadable.manual":
    "Couldn’t read the settings file of {agent}. Copy and paste the settings into {path}.",
  "agents.done.wrote":
    "Added to the settings of {agent}. Start a new session in {agent} to use it.",
  "agents.done.wrote.codex":
    "Start a new chat in {agent}; when it asks to hand over a file, choose “Allow for this session”.",
} as const satisfies Record<string, string>;
