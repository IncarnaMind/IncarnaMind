# Client data statement

<!-- docs/client-data-statement.md and docs/client-data-statement.zh-CN.md match. Change them together. -->

**English** · [简体中文](client-data-statement.zh-CN.md)

For a practice that uses IncarnaMind on client work: what to tell clients about their documents, in paragraphs you can paste into an engagement letter. It describes how the app behaves. Check it against the version you install, and see [privacy.md](privacy.md) for the full detail.

## For the practice (not for the letter)

Paste the paragraphs under "For your engagement letter" and fill in the brackets.
- **Before you send it**, open Settings › Privacy in the app: it lists every service that is on.
- **Never promise "no training" on a provider's behalf.** Keep only the route line that applies. Your AI program works under your own account with its provider: read the terms of that plan or key, and check the program's own privacy settings. Consumer plans may train on what they receive unless you opt out.
- **Also good to know:**
  - Deleted items stay on your computer for at least 30 days unless you delete them for good sooner; meeting audio follows the rule below. After 30 days, the app tries to delete them for good when it next starts.
  - Older versions of a quoted document are kept so Citations still open.
  - Unless you keep it, a meeting's audio is due for deletion 24 hours after its last recorded stretch. The app tries to delete it at its next cleanup, which runs at startup and every minute while it is open; it cannot delete it while it is closed. The transcript and saved web pages stay in the app's data folder on your computer.
  - An AI program you ask in a note reads text copies of the documents you shared with it, in a folder on your computer. After an hour without a request, the app tries to remove the copies at its next cleanup if the conversation is not active. It runs cleanup at startup and every 15 minutes while it is open; it cannot clean them while it is closed. The program also has tools of its own, so it can open other files if its settings let it.
  - For requests to Claude Code, Codex and OpenCode, and for background checks, a record of what was sent and read stays in the data folder. After 14 days without an update, the app tries to remove it at its next cleanup, which it runs at startup and daily while it is open. It cannot clean it while it is closed.
  - The AI program keeps its own copy of a conversation. If it has lost that copy, your next request sends it the latest messages again. Deleting it in IncarnaMind also deletes the copy Claude Code, Codex and OpenCode keep; for the others, delete it there.
  - To limit what IncarnaMind shares with an AI program, share only that client's Folder. The program's own tools can still reach other files if its settings let them.
  - If you turn on an optional search service (Cohere or Voyage AI), it receives the search query and candidate passages, each with its document's name. If you turn on cloud search, the text read from your documents, their names and your search queries go to that service. If you choose cloud transcription, that service receives the audio of your meetings.
  - A searchable text copy of each document is kept in the app's data folder.
  - After the app deletes an item for good, it leaves only a small record that it existed.
  - The app keeps database copies in the data folder to restore your notes from. It keeps the newest until it makes another; older copies are normally kept for at most 7 days while you use the app. After a restore, what it replaced and files it used stay in “Old data” until you delete that folder. What you delete for good yourself leaves the copies with the next copy, usually within minutes; what the app deletes after 30 days, within 7 days of that deletion. If a new copy cannot be made, older copies stay until one can. Single words from deleted text can remain in unused parts of the search index in the database and its copies on this computer. They stay until the index rewrites those parts.
  - Usage data and crash reports are off unless you agree; test builds you were invited to may send usage data by default.

## For your engagement letter

**How we use IncarnaMind.** We use IncarnaMind, an open-source desktop application, to check our written work against your documents. It runs on our own computers.

**Where your documents are kept.** Your documents stay on our computers, in the folders where we keep them. IncarnaMind has no account and no server for your documents. By design, its maker never receives your documents or our questions about them.

**What is sent, and to whom.** To answer a question or check our work, IncarnaMind works with an AI program on our computers: [the program, for example Claude Code]. That program sends what we ask, the text we are checking and what it reads in your documents to its AI model service: [the provider, for example Anthropic]. It can read any document we have shared with it, and may read a whole one. Nothing is sent to that program until we have connected it. [If we use reranking, cloud search or cloud transcription:] [the service] also receives [our search queries, matching passages and their document names / the text read from your documents, their names and our search queries / the audio of our meetings].

**Training and retention.** IncarnaMind never trains on your documents. What a model service keeps, and whether it trains on what it receives, depends on how we use it. [Keep the line that applies.]
- [With an API key:] [the provider]'s API terms apply: [the provider's data terms, or "see [the provider]'s API terms"].
- [With a plan, for example Claude or ChatGPT:] [the provider]'s terms for that plan apply.
- [With an AI program that uses a model on our own computers, for example OpenCode:] your documents and our questions are not sent to any AI model service.

**Your choice.** If you would rather your documents were not sent to any model service, tell us. We will check our work with a model that runs on our own computers, or without AI.
