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
