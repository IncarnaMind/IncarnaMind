# Live verification scripts for own-AI ACP programs (#4049)

One runnable script per program to compare Note conversations inside IncarnaMind against running the program alone, on the same two small test Documents and three everyday shapes in English and Simplified Chinese:

1. **Question with Citations**
2. **Three-point summary written into the Note**
3. **Check of that Note**

Every script answers ask cards with **Allow once** (or cancels the ask if a program offers no `allow_once` option, so it never selects `allow_always`), records every ask's **raw ACP wire frame** (`session/request_permission` and its response) to `raw-asks.jsonl`, and prints one summary table (plus writes `report.md` and `report.json`).

## Privacy & isolation

- `--data-dir` is a temporary IncarnaMind data folder (defaults to a fresh directory in `os.tmpdir()`).
- `--home` is passed **only** into the target program's environment (`HOME` / `USERPROFILE`) by `wireTap.mjs`; these scripts **never read** `--home`, and IncarnaMind itself runs with its own empty `<data-dir>/app-home`.
- Never run real sign-ins during automated tests; pass `--dry-run` to exercise the full pipeline against `eval/ownAiLive/dryRunFake.mjs` with an empty temporary `HOME`.

## One-command usage

Run these commands from the repository root. Once the program pull requests (#4203–#4207) are merged, all six scripts run end-to-end from `main` in both live and `--dry-run` modes (before a program's PR merges, run that script on its branch or pass `--app` pointing at a build that includes it). Start with Antigravity and Goose, then the other four:

```sh
# Antigravity CLI (agy acp)
npm run eval:live:antigravity -- --data-dir /tmp/im-live-agy --home "$HOME"

# Goose CLI (goose acp)
npm run eval:live:goose -- --data-dir /tmp/im-live-goose --home "$HOME"

# Another program (custom ACP v1 command)
npm run eval:live:custom-acp -- --data-dir /tmp/im-live-custom --home "$HOME" --command "/path/to/program acp"

# Gemini CLI (gemini --acp)
npm run eval:live:gemini -- --data-dir /tmp/im-live-gemini --home "$HOME"

# Cursor CLI (cursor-agent acp)
npm run eval:live:cursor -- --data-dir /tmp/im-live-cursor --home "$HOME"

# GitHub Copilot CLI (copilot --acp --stdio)
npm run eval:live:copilot -- --data-dir /tmp/im-live-copilot --home "$HOME"
```

Pass `--app /path/to/IncarnaMind.app` (or an executable / built `out/` folder) to run against a built Electron app instead of source, `--program-bin /path/to/binary` if the program is not on `PATH`, `--asks-out /path/to/raw-asks.jsonl` to pick the wire-frame log path, or `--dry-run` to verify end-to-end against the scripted ACP fake.

## Dry-run verification (no sign-in, no network)

```sh
npm run eval:live:antigravity -- --dry-run
npm run eval:live:goose -- --dry-run
npm run eval:live:custom-acp -- --dry-run
npm run eval:live:gemini -- --dry-run
npm run eval:live:cursor -- --dry-run
npm run eval:live:copilot -- --dry-run
```

## Long meetings: Write notes and the request size (#4341)

Write notes on a stopped meeting of 10, 30 and 60 minutes of speech, by the meeting's own button words. Each run gets a fresh IncarnaMind; the report gives seconds, requests to the model, reads of the Transcript, whether it came in the request, tool results that came back cut, and the Citations from each third of the Transcript with the fact planted in each. `EVAL_LONG_MEETING_MINUTES=60` runs one length, and `60,60` runs it twice.

```sh
npm run eval:live:profile -- --program claude-code --shapes long-meeting-notes --home "$HOME" --out /tmp/im-long-meeting-claude/report.md
npm run eval:live:profile -- --program antigravity --shapes long-meeting-notes --home "$HOME" --out /tmp/im-long-meeting-agy/report.md
npm run eval:live:profile -- --program claude-code --shapes long-meeting-notes --dry-run
```

The request-size ladder puts a payload in the request itself, in the words and tags a preloaded Transcript goes in, at 32, 64, 128, 256 and 512 kB of English and of Chinese, and reports whether the reply still sees its start, middle and end. Claude Code runs with the launch arguments IncarnaMind gives a turn with no tools.

```sh
npm run eval:live:result-limit -- --formats request --home "$HOME" --out /tmp/im-request-ladder-agy
npm run eval:live:result-limit -- --program claude-code --home "$HOME" --out /tmp/im-request-ladder-claude
npm run eval:live:result-limit -- --program claude-code --dry-run --dry-run-request-limit 300000
```

## Tasks in meeting notes (#3602)

Write notes on four hand-written calls of 38 to 39 minutes, two English and two Chinese, in the words of the meeting's own button. Each call (`meetingTasks/calls/<id>.txt`, a line said per line) holds 12 tasks and decisions the notes must have, 2 that change later, 1 that is cancelled and 5 that are no task, marked `{t1}` at the end of their lines; `meetingTasks/truth.ts` says what each is, whose and for when. The speakers are told apart as the app tells them: “Me” and “Speaker 1, 2…” on a call, no “Me” in a room.

```sh
# One call, once; --repeats 3 runs it three times; with no --calls, --langs en runs the two English ones
npm run eval:live:profile -- --program claude-code --shapes meeting-tasks --calls en-weekly --model haiku --home "$HOME" --out /tmp/im-tasks/en-weekly.md
# The same with no sign-in and no AI
npm run eval:live:profile -- --program claude-code --shapes meeting-tasks --calls en-weekly --dry-run --out /tmp/im-tasks/dry.md
# Written again after the User ticked two tasks and reworded one
npm run eval:live:profile -- --program claude-code --shapes meeting-tasks --calls en-customer,zh-weekly --again --model haiku --home "$HOME" --out /tmp/im-tasks/again.md
# The Transcript past the program's limit, so the AI reads its file
npm run eval:live:profile -- --program claude-code --shapes meeting-tasks --transcript-as-file --model haiku --home "$HOME" --out /tmp/im-tasks/file.md
# Score notes kept in reports again, after a change to the truth or the scorer
node --import ./eval/ownAiLive/tsLoader.mjs eval/ownAiLive/meetingTasks/score.ts /tmp/im-tasks/en-weekly.json
```

The report says for each item whether it is there, with the right person and day, or stale (as first said); what is listed twice; what is listed as a task and is none; and what is listed and in no truth item, for a person to read. Notes have no Citations until a Check: `--check-after` presses it and counts those at the right line.

## Long reports: what a background Check costs (#4036)

Checks the same report at two lengths, as a Note and as a Word file in the Folder of its evidence. It has prose and yearly tables with the same ports in each, and errors planted from start to end; a table's wrong cell is the port's figure of another year. The report gives each run's tokens (fresh, written, cached, output), their total and use, requests, the first request of each session, seconds to the first mark, the longest silence and the end, the errors caught by third, and what was right and called wrong. With two lengths it says how many times the shorter one's cost, use and time the longer one took.

```sh
npm run eval:live:profile -- --program claude-code --model claude-haiku-5-5 --home "$HOME" --shapes check-long --sentences 100,400 --of note --langs en --timeout-s 3600 --keep-data --out /tmp/im-check-long/en-note.md
```

`--of file` checks the Word file, `--langs zh` the Chinese report, `--sentences` takes multiples of 50 up to 400, and `--dry-run` needs no sign-in (it gives no tokens).

## Everyday requests: large PDF, Folder summary, and single-paragraph edit (#4392)

Measures three natural everyday requests in English and Simplified Chinese, both in a Note's conversation (with `--conversation-files` or without it) and with the program alone in a folder holding the same generated files:

1. A question on a generated ~300-page varied PDF with eight planted facts at known pages (checks exact figure, planted page, and which Documents the steps opened).
2. `"Summarise this folder."` / `"总结一下这个文件夹。"` over a Folder of twelve mixed-format Documents (Markdown, Word, PDF, workbook; 2 to 20 pages each) with twelve planted facts (checks how many planted figures the Note—or reply alone—holds, and how many Documents were opened).
3. `"Make the third paragraph shorter. Keep its numbers."` / `"把第三段写短一些，保留里面的数字。"` on a six-paragraph Note (checks that only the third paragraph changed, it is shorter, and every number it held is still present).

Files are generated at run start and never checked in. Add `--replies <file>` to append one JSON line per request with its reply and the Note's text after it; for custom runs on your own folder of files (any format, copied as raw bytes), pass `--docs-dir <folder>` and `--docs-folder-name <name>`.

```sh
# Dry run of the full everyday set (both arms, English and Chinese, no sign-in)
npm run eval:live:profile -- --program antigravity --shapes everyday --conversation-files --dry-run --out /tmp/im-everyday-dry/report.md

# Real run with conversation files on, saving replies JSONL
npm run eval:live:profile -- --program antigravity --shapes everyday --conversation-files --home "$HOME" --replies /tmp/im-everyday-agy/replies.jsonl --out /tmp/im-everyday-agy/report.md

# Real run on a custom folder of Documents (read as bytes)
npm run eval:live:profile -- --program antigravity --docs-dir /path/to/docs --docs-folder-name "My Folder" --requests /path/to/requests.json --replies /tmp/im-custom/replies.jsonl --conversation-files --home "$HOME" --out /tmp/im-custom/report.md
```

## Large Library: 2,000 Documents in two languages (#4392)

Generates a deterministic 2,000-Document bilingual Library (1,000 English, 1,000 Simplified Chinese across 20 subject Folders, plain text and Markdown only) from a fixed seed, then compares Note conversations against the program alone on six search requests:

1. Single-Document answer with five near-wrong same-project distractors in other years (English; Chinese).
2. Three-part answer spread across three Documents in three Folders (English; Chinese).
3. Cross-language answer: English question answered only in a Chinese Document, and the reverse.

Setup (adding and reading 2,000 Documents) is timed separately. Pass `--keep-data` with a stable `--data-dir` to keep and reuse the prepared data folder whenever the Library hash and app version match. Pass `--check-after` to write request 2's reply into the Note and measure the conversation's Check (`firstMarkMs` and sentences with a source).

```sh
# Dry run with the scripted fake (both arms, English and Chinese, no sign-in)
npm run eval:live:profile -- --program antigravity --shapes largeLibrary --conversation-files --langs en,zh --dry-run --out /tmp/im-ll-dry/report.md

# Real run keeping the prepared 2,000-Document data folder and running Check after request 2
npm run eval:live:profile -- --program antigravity --shapes largeLibrary --conversation-files --langs en,zh --keep-data --check-after --data-dir /tmp/im-ll-data --home "$HOME" --out /tmp/im-ll-agy/report.md
```
