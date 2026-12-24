# When something goes wrong

**English** · [简体中文](when-something-goes-wrong.zh-CN.md)

Setting up, files that couldn't be read, and an AI program that isn't found or signed in are in [Troubleshooting](troubleshooting.md).

## An AI program stops, or a check doesn't finish

- **Its plan is used up — what you see:** `Your Claude Code plan or API key has reached its limit.` Wait until the program says its limit starts again, or choose another program under `Settings` › `AI`.
- **It is too old — what you see:** the version you have and the one IncarnaMind needs. Update the program the way you installed it, then send your message again.
- **It stopped — what you see:** `Claude Code stopped before it finished.` Send it again. If it stops each time, ask it anything in its own window: what it says there is usually the cause.
- **A check stands still:** nothing is lost. After 15 minutes with no new result it ends by itself with `Claude Code gave no new result for 15 minutes, so the check stopped. Try again.`, and what it had checked keeps its result. You can stop it sooner and press `Check again`.

## A company network, or no connection

- **What you see:** `Claude Code couldn’t reach its AI service. Check your internet connection or sign in to this network.` or `Your network checks secure connections, and Claude Code won’t accept its certificate. Ask your IT team.`
- **What to do:** open a web page to see whether the network wants you to sign in first. For the certificate, ask your IT team how to make your AI program trust the company's certificate; IncarnaMind uses the program as it is set up. Notes, files and export work with no connection.

## A result is wrong

- Open the sentence's result and read the quoted source beside it. If the mark doesn't follow from the source, the mark is wrong: IncarnaMind relies on your AI program to read, and it can misread.
- Tell us, please: a wrong “supported” is the fault we most want to know of. Write the sentence and the quote in the form with other names and other figures if they are confidential.

## The disk is full

- **What you see:** `Couldn’t save your recent changes: the disk is full. Keep IncarnaMind open`
- **What to do:** leave IncarnaMind open, free up some space, then click `Try again`. If you can't free up space, click `Save a copy…` and choose another disk.

## IncarnaMind freezes or doesn't open

- **It freezes:** wait a minute. Then quit it (on macOS, **⌥⌘Esc**; on Windows, Task Manager) and open it again. What you wrote is saved as you type.
- **It doesn't open after an update — what you see:** `IncarnaMind couldn’t start` with the reason. Click `Relaunch` once. With `Update IncarnaMind to open your data`, a newer version saved your data: click `Download the latest version`. Your data stays as it was.
- **It says the file that holds your notes is missing, empty or damaged:** IncarnaMind stops there rather than open without your notes. With a backup of the data folder, click `Show the folder`, put the backup in its place and open IncarnaMind again. Without one, tell us as below before you do anything else. `Start empty` opens IncarnaMind with no notes and keeps the files that were there in a folder named `Old data` and the day.
- **Nothing shows at all:** restart the computer, then tell us as below. Don't delete the data folder: your notes are in it.

## Word repairs an exported file

- **What you see:** Word says it found unreadable content, or that it repaired the file.
- **What to do:** let Word open it and compare it with the note, or export the note as PDF. Tell us what the note holds, such as a table, a chart, footnotes or a contents list, and whether it came from a Word file.

## A meeting's notes didn't come

- **The transcript is there, the notes aren't:** press `Write notes` under the meeting again. Your AI program writes them, so what stops it is the same as [above](#an-ai-program-stops-or-a-check-doesnt-finish).
- **Nobody is heard:** open `Recording details` in the meeting's note. It says how much of the microphone or the computer's sound was lost, and why.

## Tell us about a problem

Choose `Send feedback…` in the Help menu, or on [GitHub](https://github.com/IncarnaMind/IncarnaMind/issues/new/choose), which is public. Say what you pressed, what you saw, and about when.

A problem report helps most. In `Send feedback…`, click `Save a problem report…` and choose where to save it. It is one text file with the app's steps, versions and errors of its last day, never your text or file names. Read it first if you like, then attach it to the form: the app sends nothing itself.

If IncarnaMind doesn't open, `IncarnaMind couldn’t start` has the same button. Don't send anything from the data folder: it holds your notes.
