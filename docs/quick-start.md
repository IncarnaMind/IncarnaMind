# Quick start

**English** · [简体中文](quick-start.zh-CN.md)

IncarnaMind works with the AI program you already use — Claude Code, Codex, Antigravity, OpenCode or another agent. You do not need an IncarnaMind account, an API key or a model setup inside the app.

## 1. Install

Download the build for your computer from the [Releases page](https://github.com/IncarnaMind/IncarnaMind/releases):

- **macOS (Apple silicon):** open the .dmg and drag IncarnaMind to Applications.
- **Windows:** run the .exe installer.
- **Linux:** install the .deb package on Ubuntu or Debian, or make the .AppImage executable.

Test builds aren't signed yet, so macOS and Windows stop the first opening. [Troubleshooting](troubleshooting.md) says what to press, and what to do if Linux turns off the app's sandbox. IncarnaMind checks for updates automatically (off any time in `Settings` › `Privacy`) and shows your `Version` under `Settings` › `General` › `About`.

## 2. Connect your AI

When IncarnaMind opens for the first time, pick what you work on under `What do you work on?` and click `Send and continue`, `Continue without sending` or `Continue` (or click `Skip`). Next, `Your AI` lists the AI apps found on your computer, with the first one ticked. Make sure the one you use is ticked and click `Connect`. It can then read all your Documents and notes; what you ask and what it reads go to the AI model it uses. IncarnaMind then opens an example note so you can try it out right away.

**No AI program on this computer yet?** Neither of these needs a command typed:

- **With a paid Claude plan** (Pro, Max, Team or Enterprise), click `Install` beside Claude Code. IncarnaMind runs Anthropic's own installer, which needs no administrator rights, and your browser opens to sign in. The free Claude plan doesn't include Claude Code.
- **With ChatGPT,** click `Get the app` beside it, install the desktop app and sign in there. Come back to IncarnaMind, tick it and click `Connect`. You then ask in ChatGPT's own window.

Anthropic and OpenAI don't offer their services in every country. Where you can't use them, connect a program you can use, such as Qwen Code or Kimi Code, under `Another app…`. Those two are installed with a command; WorkBuddy is a desktop app.

**With an API key, or a model on your own computer,** use [OpenCode](https://opencode.ai/docs/), under `Another app…`. It is installed with a command, and you set the key or the model there.

Or click `Set up later`. Without an AI you can add, read and search your files, write notes and record meetings. Asking and checking need one: click `Connect your AI` when you're ready.

You can connect another AI, or let one read only some of your Folders, any time in `Settings` › `AI`. See [Connect your AI](connect-your-ai.md) for what a connection allows, and [docs/agents.md](agents.md) for each AI's own setup steps.

## 3. Add files

Open `Home` in the sidebar, click **+** (`New or add`) at the top of the sidebar, or click **+** in `All`:

- `Add Documents…` indexes PDF, Word, PowerPoint, Excel and text files where they already sit on your computer; it keeps a searchable copy of their text, not of the files (macOS: ⌘O, Windows and Linux: Ctrl+O).
- `Link a folder…` reads a folder on disk where it already sits, without copying it.

IncarnaMind reads and indexes your files on your computer. Nothing is uploaded to an IncarnaMind server.

## 4. Ask in a note

Click `New note` on `Home` (or from **+** at the top of the sidebar, or press ⌘T on macOS / Ctrl+T on Windows and Linux).

At the bottom of the note, click the box that says `Ask, or describe a change…`, type a question — or pick a starter such as `Summarize these Documents` — and press Enter (or click the **↑** button, `Send`). Your AI reads your files and answers there, or writes in the note when you ask it to.

## 5. Check a sentence and open its source

Click `Check` at the top of the note.

- Your AI compares each sentence with your Documents, and a Mark appears beside every one that needs a look.
- IncarnaMind confirms on your computer, word for word, that each quote is in its Document.

Click a sentence's Mark to read why, with the words from your Document. Click the quoted words in the card (or `Open the page` / `Open the Document` when shown) to open the source beside your note with those words highlighted. Where your Documents support a sentence, `Add as Citation` puts a numbered Citation after it.

## Next

- [Connect your AI](connect-your-ai.md) — supported programs, folder scopes, models and disconnecting.
- [How the check works](how-the-check-works.md) — what every verdict and Mark means.
- [Where your data goes](where-your-data-goes.md) — what stays on your computer and what goes to your AI.
- [Keyboard shortcuts](keyboard-shortcuts.md) — every shortcut in the app.
- [Troubleshooting](troubleshooting.md) — unsigned builds, updates, meeting permissions, unreadable files and AI sign-in.
- [New computer](new-computer.md)
