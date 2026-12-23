# Troubleshooting

**English** · [简体中文](troubleshooting.zh-CN.md)

Each entry starts with what you see, then what to do.

## Unsigned build warning on macOS or Windows

Test builds are not yet signed on every platform (see the [code signing policy](code-signing-policy.md)).

- **macOS says it cannot verify IncarnaMind:** open it once and click **Done**, not **Move to Trash**. Then open **System Settings › Privacy & Security**, scroll down, click **Open Anyway** there and again in the next warning, and enter your Mac's password.
- **Edge says the file “isn't commonly downloaded”:** click **…** beside the file, then **Keep**. Click the arrow on **Delete**, then **Keep anyway**.
- **Windows says “Windows protected your PC”:** click **More info**, then **Run anyway**.
- **Linux says the app is running without its sandbox:** install the .deb package instead of the .AppImage, or see [Turning the sandbox back on, on Linux](linux-sandbox.md).

## Microphone or computer sound blocked in meetings

- **What you see:** `IncarnaMind isn’t allowed to use the microphone.` or `Only your microphone is recorded: computer sound isn’t allowed.`
- **What to do:**
  1. Click `Open System Settings` on macOS, or `Open Settings` on Windows and Linux.
  2. On macOS, turn IncarnaMind on under `Privacy & Security › Microphone` or `Privacy & Security › Screen & System Audio Recording`.
  3. For computer sound on macOS, once IncarnaMind shows `Done. Restart to record the computer’s sound.`, click `Restart`. For the microphone, stop the recording and start it again.
  4. On Windows and Linux, allow microphone access for desktop apps in your system privacy settings, then record again.

## Linux keyring when saving API keys

- **What you see:** `No keyring is running` — `No keyring is running: keys would be saved as plain text. Start GNOME Keyring or KWallet, then restart IncarnaMind.` (Or `This system can’t encrypt API keys, so they can’t be saved. Use Ollama or a server that needs no key.`)
- **What to do:** your own connected AI program (such as Claude Code or Codex) needs no API key in IncarnaMind. To save one, start and unlock GNOME Keyring or KWallet, then restart IncarnaMind. Only if your system has no keyring and you accept the risk, tick `Store keys without a keyring anyway. Anyone who can read my files could read them.`

## A file couldn't be read

- **What you see:** in `All` or beside a check, `1 file couldn’t be read` with `Show` (expanding the list in place), or `Failed: the file couldn’t be read` / `The scanned pages couldn’t be read` on the Document. Files skipped when added directly appear at the bottom of the sidebar as `Skipped 1 file` with `Show`.
- **What to do** depends on the reason shown:
  - `Locked with a password.`: click `Unlock…` and enter the PDF password.
  - `Password-protected. Remove the password and add it again.`: save an unprotected copy and add it again.
  - `An older Office file: save it as .docx, then add it again.` (or .xlsx / .pptx): save in the modern Office format, or click `Convert with LibreOffice` on the Document (or in `Skipped 1 file` when skipped on add).
  - `Export it as PDF from Pages, then add it` (`Skipped 1 file`) or `Format not read yet (.pages). Convert it to PDF, Word, PowerPoint or Excel.` (linked folder): export first.
  - `A scan with no text that could be recognized (handwriting or a picture, say).`: click `Read with OCR` if OCR has not run yet; pages with only pictures or unreadable handwriting cannot be searched as text.
  - `The file is damaged or couldn’t be opened.`: confirm it opens in another app, then click `Retry`.

## An AI program isn't found or isn't signed in

- **Not found — what you see:** `Claude Code wasn’t found on this computer`, `Claude Code isn’t installed on this computer.`, or `Not found on this computer.` under `Available to install` in `Settings` › `AI` (with your program's name).
- **What to do:** install the program (or click `Install` beside it), then click `Refresh` in `Settings` › `AI`. If it still isn't found, check that its command runs in a new terminal window. If it uses a custom command name, add it under `Another program…` and click `Check and use`.
- **Not signed in — what you see:** `Claude Code isn’t signed in on this computer.` or `Claude Code isn’t signed in on this computer. Sign in to Claude Code in a terminal.` (with your program's name).
- **What to do:** click `Sign in` when offered and finish in your browser; the line then says `Signed in to Claude Code.` For another program, sign in there. Then send your message again, or click `Try again`.

## Moving to a new computer

Everything you keep in IncarnaMind is in its data folder: `Settings` › `General` › `Open data folder`. Your own files stay where they are, so move those too.

1. On the old computer, quit IncarnaMind and copy the data folder.
2. On the new one, install IncarnaMind, open it once, click `Open data folder`, and quit. Put the copy in that folder's place, then open IncarnaMind again.
3. **Files you linked with their folder:** if the folder is at another place now, choose `Locate folder…` in its menu in the sidebar. `Link a folder…` works too: IncarnaMind says `This is your Linked folder`.
4. **Files you added on their own:** add them again, all at once. Each is found as the file it was, with its Citations and highlights, as long as its content is the same. Or open one and click `Locate file…`.
5. Enter your API keys again, and sign in to your AI program and calendars there. Keys are locked to the old computer.

This works between macOS, Windows and Linux too.

## See also

- [Quick start](quick-start.md)
- [Connect your AI](connect-your-ai.md)
- [Turning the sandbox back on, on Linux](linux-sandbox.md)
