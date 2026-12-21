# Troubleshooting

**English** · [简体中文](troubleshooting.zh-CN.md)

Each entry below starts with what you see in IncarnaMind or your operating system, followed by what to do.

## Unsigned build warning on macOS or Windows

Test builds are not yet signed on every platform (see the [code signing policy](code-signing-policy.md)).

- **macOS says it cannot verify IncarnaMind:** open it once and click **Done**, then open **System Settings › Privacy & Security** and click **Open Anyway**. Or clear the quarantine flag in Terminal:

```sh
xattr -dr com.apple.quarantine /Applications/IncarnaMind.app
```

- **Windows says "Windows protected your PC":** click **More info**, then **Run anyway**.
- **Linux says the app is running without its sandbox:** install the .deb package instead of the .AppImage, or see [Turning the sandbox back on, on Linux](linux-sandbox.md).

## Microphone or computer sound blocked in meetings

- **What you see:** `IncarnaMind isn’t allowed to use the microphone.` or `Only your microphone is recorded: computer sound isn’t allowed.`
- **What to do:**
  1. Click `Open System Settings` on macOS, or `Open Settings` on Windows and Linux.
  2. On macOS, turn IncarnaMind on under `Privacy & Security › Microphone` or `Privacy & Security › Screen & System Audio Recording`.
  3. For computer sound on macOS, once IncarnaMind shows `Done. Restart to record the computer’s sound.`, click `Restart`. For the microphone, stop the recording and start it again.
  4. On Windows and Linux, allow microphone access for desktop apps in your system privacy settings, then start recording again.

## Linux keyring when saving API keys

- **What you see:** `No keyring is running` — `No keyring is running: keys would be saved as plain text. Start GNOME Keyring or KWallet, then restart IncarnaMind.` (Or `This system can’t encrypt API keys, so they can’t be saved. Use Ollama or a server that needs no key.`)
- **What to do:** if you use your own connected AI program (such as Claude Code or Codex), you do not need an API key in IncarnaMind. If you do save an API key on Linux, start and unlock GNOME Keyring or KWallet for your session, then restart IncarnaMind. Only if your system has no keyring and you accept the risk, tick `Store keys without a keyring anyway. Anyone who can read my files could read them.`

## A file couldn't be read

- **What you see:** `1 file couldn’t be read` (which opens `What couldn’t be read`), or `Failed: the file couldn’t be read` / `The scanned pages couldn’t be read` on the Document.
- **What to do** depends on the reason shown beside the file:
  - `Locked with a password.`: click `Unlock…` and enter the PDF password.
  - `Password-protected. Remove the password and add it again.`: save an unprotected copy in its own app, then add it again.
  - `An older Office file: save it as .docx, then add it again.` (or .xlsx / .pptx): save it in the modern Office format and add it again.
  - `Format not read yet (.pages). Convert it to PDF, Word, PowerPoint or Excel.`: export to one of those formats first.
  - `A scan with no text that could be recognized (handwriting or a picture, say).`: click `Read with OCR` if OCR has not run yet; pages with only pictures or unreadable handwriting cannot be searched as text.
  - `The file is damaged or couldn’t be opened.`: verify the file opens in another app, then click `Retry`.

## An AI program isn't found or isn't signed in

- **Not found — what you see:** `Claude Code wasn’t found on this computer`, `Claude Code isn’t installed on this computer.`, or `Not found on this computer.` under `Available to install` in `Settings` › `AI` (with your program's name).
- **What to do:** install the program (or click `Install` beside it), confirm its command runs from a terminal on your login shell's PATH, then click `Refresh` in `Settings` › `AI`. If it uses a custom command name, add it under `Another program…` and click `Check and use`.
- **Not signed in — what you see:** `Claude Code isn’t signed in on this computer.` or `Claude Code isn’t signed in on this computer. Sign in to Claude Code in a terminal.` (with your program's name).
- **What to do:** click `Sign in` when offered, or sign in directly in that program's terminal or desktop app, then click `Try again`.

## See also

- [Quick start](quick-start.md)
- [Connect your AI](connect-your-ai.md)
- [Turning the sandbox back on, on Linux](linux-sandbox.md)
