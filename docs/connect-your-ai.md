# Connect your AI

**English** · [简体中文](connect-your-ai.zh-CN.md)

IncarnaMind connects to the AI program you already have on your computer, so you can ask about your files in a Note or use IncarnaMind from your AI's own window. No IncarnaMind account or API key is required.

## Programs connected in one press

Open `Settings` › `AI` (or `Your AI` on first run):

- **Ask directly in a Note** (one switch under `On this computer`, with no settings file written): Claude Code, Codex, OpenCode, Antigravity, Gemini CLI, Qwen Code, Kimi Code and Goose. IncarnaMind lists whichever are installed; press `Refresh` after installing one, or choose `Another program…` for another compatible command-line program.

  All of them check a Note. Claude Code, Codex, OpenCode and Qwen Code also check a file where it is. With only one of the others, press `Check` on a Word file, then `Check it as a note`: the check runs in a note made from the file, and the file stays as it is. A PDF, a deck or a workbook needs one of the four.
- **Use IncarnaMind from your AI's own app** (`Connect` → `Allow and connect`): Claude Code (~/.claude.json, with a backup kept until you disconnect), ChatGPT and Codex (~/.codex/config.toml), VS Code (~/.copilot/mcp-config.json), Antigravity (~/.gemini/config/mcp_config.json), Cline (~/.cline/data/settings/cline_mcp_settings.json), Kimi Code (~/.kimi-code/mcp.json) and WorkBuddy (~/.workbuddy/mcp.json) have IncarnaMind added to their settings file after a preview, keeping everything else in the file. Where the agent reads Skills, connecting also adds a short incarnamind Skill file. Claude (desktop app) and Cursor open their own install dialog where you click **Install**.

Other programs — including OpenClaw, Devin Desktop, Kilo Code, Zed, Trae, Qoder, CodeBuddy, MiniMax Code, or connecting OpenCode, Gemini CLI, Qwen Code and Goose from their own terminal — use a copied command or pasted settings. For exact file paths, setup commands and the full list of Tools, see [docs/agents.md](agents.md).

Behind a company proxy, a program IncarnaMind starts uses the proxy your computer is set to use, unless you set one for it yourself. A proxy that asks a program for a name and password, or a SOCKS proxy alone, isn't supported yet. If your company runs its own address for the AI and only the program's settings file names it, add that address to NO_PROXY in your terminal's settings to keep it out of the proxy.

## What "connected" allows

When you connect an AI, you pick its scope:

- `All my Documents and notes, and what I add later` lets it read your Library as it changes. It never includes a Folder set to `Keep this Folder’s work inside it`, and it leaves out the app's examples unless you ask inside an example.
- `Choose Folders` limits it to the Folders you tick (and Folders inside them). Change an app connection's scope any time under `Folders…`.

Within that scope, a connected AI can list and search Documents, read Passages, Notes and Meeting Transcripts, verify quotes, and ask IncarnaMind to work out figures over your sheets on your computer. When allowed to write, it can create Notes and Canvases and edit your Notes, each change with Undo. From a Note's conversation, a change to another Note waits for you. A change to a PowerPoint deck always waits until you confirm it.

When you ask a command-line program inside a Note, it runs on your computer under its own settings and tools. What it asks before it acts shows as a card. Set to act on its own, it doesn't ask.

## Choose which AI and model answer in a note

At the bottom of a Note, next to `Ask, or describe a change…`, use the AI picker to choose which connected program answers that Note, and use `Model` beside it to pick from the models that program offers. Each Note keeps its own choice, and a new Note starts with the last program you used.

## What is sent and to whom

What you type and the Passages, Notes or Transcripts your AI reads go from your computer to that AI program and on to the AI model it uses, under that provider's plan and privacy terms. IncarnaMind has no server in between.

Turning on `Keep everything on this computer` in `Settings` › `AI` pauses every connected AI at once, also one that uses a model on your computer. For the exact fields each flow sends, see [Where your data goes](where-your-data-goes.md).

## Undo or disconnect

Right after connecting an app whose settings file IncarnaMind edited, click `Undo` to take that edit and Skill file back at once. Later, open `Settings` › `AI`:

- Turn off a program's switch under `On this computer` to stop using it in Notes.
- Click `Disconnect` beside an app connection (or `Disconnect all…`) to revoke its key, close open connections, and remove any entry IncarnaMind wrote and its unmodified Skill file (remove registrations added in other apps inside those apps).

Each app connection also offers `Activity`, which lists what it read and wrote, and `Repair` if its settings file needs to be written again.

## See also

- [Quick start](quick-start.md)
- [Connect your AI agent — technical reference](agents.md)
- [Where your data goes](where-your-data-goes.md)
- [Troubleshooting](troubleshooting.md)
