<!-- README.md and README.zh-CN.md match section for section. Change them together. -->

<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="build/icon/svg/mac-dark.svg">
    <img src="build/icon/svg/mac-light.svg" width="96" height="96" alt="">
  </picture>
</p>

<h1 align="center">IncarnaMind</h1>

<p align="center"><b>The artifact layer for any agent: what your AI writes, checked against your files.</b></p>

<p align="center">A free, open-source desktop app for macOS, Windows and Linux.<br>Your own AI writes here: notes, pages, decks, workbooks and Word files. They stay in one place with your files and meetings.<br>Check every sentence and figure against the page it came from, and keep earlier versions.</p>

<p align="center">No IncarnaMind account needed. Connect Claude Code or <a href="docs/agents.md">another AI you already use</a>.</p>

<p align="center"><a href="https://github.com/IncarnaMind/IncarnaMind/releases"><img src="docs/images/download-en.svg" width="216" height="40" alt="Download a test build"></a>&nbsp;&nbsp;<a href="https://tally.so/r/rjN2jL?ref=readme"><img src="docs/images/notify-en.svg" width="278" height="40" alt="Get notified when the alpha opens"></a></p>

<p align="center">
  <a href="#download">macOS, Windows and Linux</a> ·
  <a href="#how-the-check-works">How the check works</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="https://github.com/IncarnaMind/IncarnaMind/discussions">Discussions</a>
  <br><br>
  <img alt="Desktop app for macOS, Windows and Linux" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-desktop%20app-17191C">
  <a href="https://github.com/IncarnaMind/IncarnaMind/releases"><img alt="Latest pre-release" src="https://img.shields.io/github/v/release/IncarnaMind/IncarnaMind?include_prereleases&label=pre-release&color=17191C"></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/github/license/IncarnaMind/IncarnaMind?color=17191C"></a>
  <a href="https://github.com/IncarnaMind/IncarnaMind/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/IncarnaMind/IncarnaMind?color=17191C"></a>
</p>

<p align="center"><img src="docs/images/demo-agent-en.gif" width="880" alt="Claude Code is asked for a credit memo on Northwind Retail with a chart of its leverage against the covenant limit. It writes the memo into IncarnaMind from the files and checks it sentence by sentence. The note opens with its table and chart, and one sentence is marked Partly supported. Ask Claude Code on the mark's card hands the sentence back, Claude Code rewrites it from the files, and the mark is gone. Then a call is recorded and transcribed on the computer. After Stop, Prepare notes with Claude Code hands the meeting over, and Claude Code proposes the notes, each point quoting the transcript."></p>

<p align="center"><sub>Two real sessions in the app, from test documents and a test call in synthetic voices: Claude Code wrote, checked and fixed the memo and prepared the meeting notes on Claude Haiku 5.5, with no AI model set up in IncarnaMind. The call was transcribed on the computer. Waits are cut, and the Claude Code pane is drawn from the sessions' logs. <a href="https://github.com/IncarnaMind/IncarnaMind/releases/download/v0.1.0-alpha.6/IncarnaMind-film-2026-11-21-en.mp4">Download the 47-second film in HD</a> (MP4, 3 MB).<br>Alpha: free test builds, not yet signed. The public alpha opens in early 2027.</sub></p>

## Download

| System | File on the [Releases page](https://github.com/IncarnaMind/IncarnaMind/releases) |
|---|---|
| macOS on Apple silicon (M1 or later) | `.dmg` |
| Windows | `.exe` |
| Linux | `.deb` for Ubuntu and Debian, or `.AppImage` |

Macs with an Intel processor aren't supported. Test builds change often and aren't signed yet, so your system warns you the first time. Windows builds will be signed through the SignPath Foundation ([code signing policy](docs/code-signing-policy.md)).

New to IncarnaMind? Start with [Quick start](docs/quick-start.md), [Connect your AI](docs/connect-your-ai.md), [Keyboard shortcuts](docs/keyboard-shortcuts.md), [Moving to a new computer](docs/new-computer.md), [Troubleshooting](docs/troubleshooting.md) and [When something goes wrong](docs/when-something-goes-wrong.md).

<details>
<summary>If your system won't open it</summary>

- **Edge** says the file “isn't commonly downloaded”: click **…** beside the file, then **Keep**. Click the arrow on **Delete**, then **Keep anyway**.
- **Windows** says “Windows protected your PC”: click **More info**, then **Run anyway**.
- **macOS** says it cannot verify IncarnaMind: open it once and click **Done**, not **Move to Trash**. Then open **System Settings › Privacy & Security**, scroll down, click **Open Anyway** there and again in the next warning, and enter your Mac's password. Until the app is signed and notarized (or if you open it from the .dmg instead of Applications), it can't update itself and offers Download when a new version is out.
- **Linux**: for the AppImage, run `chmod +x IncarnaMind-*.AppImage`. On Ubuntu 22.04 or later, also `sudo apt install libfuse2` (`libfuse2t64` on 24.04 and later). On 24.04 and later, the AppImage runs without the app's sandbox. The .deb package and an AppImage in a read-only folder can't update themselves and offer Download instead.

</details>

<details>
<summary>Run it from source</summary>

With Node.js 24 or newer:

```shell
git clone https://github.com/IncarnaMind/IncarnaMind.git && cd IncarnaMind
npm install && npm run dev
```

</details>

## What it does

| | |
|---|---|
| **Your AI makes it here** | Connect [Claude Code](docs/claude-code.md), [Codex](docs/codex.md), OpenCode, Antigravity or [another AI you already use](docs/agents.md) to all your Documents, or the Folders you choose. What it makes lands here: a Note, a page, a deck, a workbook or a Word file. A Note is a notebook for one topic. Changes you ask for write straight into your Note at once, and ⌘Z takes them back. |
| **All in one list** | Your own files (PDF, Word, PowerPoint, Excel and more, read where they sit on disk), everything your AI made and your meetings sit in one searchable list, **All**, filtered by Added by you, Made by AI, Meetings, Folder or Format. |
| **Open as a tab** | Click any item (a Note, a page, a deck, a workbook, a Word file, a PDF or a meeting) and it opens in a tab beside your files, ready to read, find with ⌘F or check; Notes and decks can be edited right in the tab. |
| **One Check for every item** | One press checks a Note, page, deck, workbook, Word file, PDF, saved web page or AI reply against your files, sentence by sentence and figure by figure. Only what needs a look is marked, with the page that decides it, and the result stays with that item and version. On a Note, one click hands a sentence back to your AI to fix. [Which AI programs check files](docs/agents.md#checking-files). |
| **One version list** | Every item keeps one version list beside its title: who changed it, when, and word-by-word comparison for text. Put back an earlier version in one step, undoable with ⌘Z; external files other than decks keep their older versions read-only. Your own decks keep the first state and the newest ones, up to 10. |
| **Meetings** | Record a call and transcribe it on your computer, with a live transcript and a Note that cites who said what. Your AI can read and cite meetings alongside your files. |
| **Word in and out** | Import a Word file as a Note and export it back as Word: the untouched parts stay as they were, and your edits can go in as tracked changes. Or export a checked Word file with only the sentences that need a look marked as Word comments, or export a Note to Word with footnotes. |

## How the check works

Each sentence is checked against the passages in your files that decide it. A sentence that holds shows nothing. One that needs a look is marked, says why, and opens the page in one click.

Figures are compared as numbers. One rounded from the source passes, and a different one is marked. A total, average or count over a whole sheet is worked out again by code on your computer, and the card shows the working.

Code confirms that every quote a verdict rests on is on its page. "Quote found" means the words are there; whether they prove your sentence is for you to judge. And the check only compares the writing with your files, so a mistake in the files themselves gets through. [The full rules](docs/how-the-check-works.md).

## How it compares

| | IncarnaMind | Gemini Notebook¹ | Open Notebook | AnythingLLM |
|---|:-:|:-:|:-:|:-:|
| Open source | ✓ | ✗ | ✓ | ◐ |
| Desktop app, no account | ✓ | ✗ | ◐ | ✓ |
| Reads local folders in place | ✓ | ✗ | ✗ | ◐ |
| Checks what your AI agent writes | ✓ | ✗ | ✗ | ✗ |
| Uses your own AI plan or key | ✓ | ✗ | ◐ | ◐ |
| Citation opens the page, quote highlighted | ✓ | ◐ | ✗ | ✗ |
| Checks your own draft | ✓ | ✗ | ✗ | ✗ |
| Edits a Word file, untouched parts kept | ✓ | ✗ | ✗ | ✗ |
| Spreadsheet analysis | ✓ | ✓ | ✗ | ◐ |
| Meetings | ✓ | ✗ | ✗ | ✓ |

<sub>✓ yes · ◐ partly, or not stated · ✗ not in their documentation. ¹ Formerly NotebookLM. From each product's documentation, October and November 2026: [Gemini Notebook](https://support.google.com/gemininotebook/), [Open Notebook](https://github.com/lfnovo/open-notebook), [AnythingLLM](https://docs.anythingllm.com/).</sub>

## Privacy

You don't need an account. IncarnaMind reads your files where they are and changes a file of yours only when you edit a deck by hand or confirm a change your AI proposes to one, keeping the file as it was first so you can put it back. What you ask, and what your AI reads to answer it, goes to the AI model your AI uses.

| What | Where it goes |
|---|---|
| Your files, Notes and search index | Your computer |
| Writing and checks | Your AI, and the AI model it uses. IncarnaMind gives it all your Documents and Notes, or only the Folders you choose (and a Note's Search scope); its own tools aren't limited by that. A background Check sends the sentences being checked, their surrounding context, and matching Passages |
| What an agent you connected reads from IncarnaMind | That agent's own AI model, under its service's terms. IncarnaMind gives it all your Documents and notes, or only the Folders you choose, and nothing while **Keep everything on this computer** is on. The agent's other tools stay under its own control |
| Your own AI in a note's conversation (Claude Code, Codex, OpenCode, Antigravity and others) | IncarnaMind lays out plain-text copies of the Documents and Notes it may read in the conversation's folder (removed within seconds if taken out of reach, and cleaned up while the app runs after an hour idle). Your AI can also act on this computer with its own tools (commands, files, the web), by its own settings for them. IncarnaMind shows each step and passes on what it asks, with the answers it can show plainly. An answer that lasts is kept in that program's own settings. IncarnaMind can't see or undo what those tools do |
| Meeting audio | Transcribed on your computer, unless you choose a cloud service |
| Optional cloud services (cloud transcription, cloud search, reranking, checking references, finding papers, calendars, installing Claude Code) | Only after you say yes |
| Usage data and crash reports | Test builds send usage data until you turn it off; release builds don't unless you turn it on. Crash reports only if you turn them on. Never with your files |
| API keys | Your system's secure storage. On Linux without a keyring, you can choose storage that is effectively plain text instead |

What your AI's service keeps depends on your plan and settings there; IncarnaMind can't control it. Only for a model set up in an earlier version does IncarnaMind ask the provider, where it offers the choice, not to keep your requests. What each one sends, and how to turn it off, is in [docs/privacy.md](docs/privacy.md) and **Settings → Privacy**. For client work, read the [client data statement](docs/client-data-statement.md).

<details>
<summary><b>Questions</b></summary>

- **Is it free?** Yes, open source under Apache 2.0. The model is billed by its provider, or covered by a plan you already have.
- **How is it different from NotebookLM (now Gemini Notebook)?** It runs on your computer, reads your files where they are and needs no account. It works with the AI you already use, checks what that AI writes as well as your own drafts, opens each citation at its page and exports to Word with footnotes. The table above has the rest.
- **Can a check miss something?** Yes: a check can miss a change of obligation, such as “should” where the Document says “may”.
- **Which AI can I use?** Connect an agent you already use, such as [Claude Code](docs/claude-code.md), [Codex](docs/codex.md), OpenCode or Antigravity; [docs/agents.md](docs/agents.md) lists the others.
- **Does it work offline?** Reading files, search and transcribing on your computer do, once their models are downloaded. Asking and checks need your AI.
- **Can I use it on client documents?** Your files stay on your computer, and only the AI you connected and the services you allow receive anything. Read the [client data statement](docs/client-data-statement.md) first.
- **Will it change my files?** Only when you edit a deck in it by hand or confirm a change your AI proposes to one. IncarnaMind keeps the file as it was first, so you can put it back. Everything else goes only to its own data folder and the files you export. An AI you ask in a note also has tools of its own, which follow your settings for that AI.
- **How do I back up?** Copy the data folder. It holds your Notes, the search index, your settings and a record of what Claude Code, Codex and OpenCode were sent and read in Note requests, and of background checks. That record is deleted after 14 days without an update. The files your own AI works with in a Note's conversation are in a folder beside it, whose name starts with "IncarnaMind Own AI conversations".

</details>

## Contributing

Code, testing with your own documents, translations and ideas are all welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), [open an issue](https://github.com/IncarnaMind/IncarnaMind/issues/new/choose) or ask in [Discussions](https://github.com/IncarnaMind/IncarnaMind/discussions).

## History

IncarnaMind began in 2023 as a Python tool for chatting with your PDFs, starred by about 800 of you. In 2026 it was rebuilt as a desktop app around one idea: an answer from your files is only useful if you can check it. The old tool is at the [`v1-python-cli`](https://github.com/IncarnaMind/IncarnaMind/tree/v1-python-cli) tag. If IncarnaMind helps you, a star helps other people find it.

<details>
<summary>Citing IncarnaMind</summary>

```bibtex
@misc{IncarnaMind2023, author = {Junru Xiong}, title = {IncarnaMind}, year = {2023},
  publisher = {GitHub}, journal = {GitHub Repository},
  howpublished = {\url{https://github.com/IncarnaMind/IncarnaMind}}}
```

</details>

## Licence

[Apache License 2.0](LICENSE). The bundled fonts (Source Serif 4, JetBrains Mono, Carlito, Caladea, and Noto Sans SC for the Chinese in Analyses' plots) are under the [SIL Open Font License 1.1](https://openfontlicense.org). The citation styles and locales come unmodified from the [Citation Style Language](https://citationstyles.org/) project under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/), formatted by [Hayagriva](https://github.com/typst/hayagriva) (MIT or Apache-2.0). Notices are in [`resources/notices`](resources/notices).
