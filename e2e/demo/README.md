# The README film recorder and cut script

`e2e/demo/agentFilm.demo.ts` and `e2e/demo/meetingFilm.demo.ts` record the two parts of the README
film, in English (`DEMO_LANGUAGE=en`) and Simplified Chinese (`DEMO_LANGUAGE=zh-CN`).
`e2e/demo/cutFilm.mjs` cuts a take folder into the 1920 × 1080 MP4 (no sound) and the README GIF
(1280 wide, 15 fps, under 5 MB).

Every test Document written by `agentDocuments.ts` is invented for the recording and never
committed: no company, person, figure or publisher's text is real. `e2e/demoScenes.spec.ts` runs
both rehearsals end to end on CI with the scripted stand-in (`rehearse: true`) so the recorder
cannot rot as screens evolve.

## Recording a real take

Build the test app first (`npx electron-vite build --mode test`). Set `INCARNAMIND_MODEL_CACHE`
to the parent directory holding `models/` (defaults to `~/.cache/incarnamind-eval`, so models live
at `$INCARNAMIND_MODEL_CACHE/models/`), and either set `ANTHROPIC_API_KEY` or sign in to Claude
Code (`CLAUDE_CONFIG_DIR`, defaults to `~/.claude`). Optional: `DEMO_WRITER` (default
`claude-haiku-5-5`) and `DEMO_CLAUDE_BIN` (default `claude`).

Live meeting takes (`meetingFilm`) generate synthetic call audio with macOS `say` and `ffmpeg` on
`PATH`, and require the selected voices (`Daniel` and `Samantha` for English; `Tingting` and
`Meijia` for Simplified Chinese) to be installed. Note that `FFMPEG_BIN` applies only to cutting,
not speech generation.

English take:

```sh
TAKE=/tmp/readme-take

DEMO_OUT="$TAKE/en/agent" DEMO_LANGUAGE=en DEMO_REHEARSE=0 \
  npx playwright test -c e2e/demo/playwright.demo.config.ts agentFilm

DEMO_OUT="$TAKE/en/meeting" DEMO_LANGUAGE=en DEMO_REHEARSE=0 \
  npx playwright test -c e2e/demo/playwright.demo.config.ts meetingFilm
```

Simplified Chinese take:

```sh
DEMO_OUT="$TAKE/zh-CN/agent" DEMO_LANGUAGE=zh-CN DEMO_REHEARSE=0 \
  npx playwright test -c e2e/demo/playwright.demo.config.ts agentFilm

DEMO_OUT="$TAKE/zh-CN/meeting" DEMO_LANGUAGE=zh-CN DEMO_REHEARSE=0 \
  npx playwright test -c e2e/demo/playwright.demo.config.ts meetingFilm
```

To run a scripted rehearsal instead of a live AI, set `DEMO_REHEARSE=1`.

## Cutting the MP4 and README GIF

The cut points live in one list (`CUT_SEGMENTS`) at the top of `e2e/demo/cutFilm.mjs`. The terminal
pane for the side-by-side opening is rendered strictly from `turn-1.stream.jsonl` and
`turn-1.times.json`.

Requires `ffmpeg` on `PATH` (or `/opt/homebrew/bin/ffmpeg`, or `FFMPEG_BIN`).

```sh
# Cuts both en/ and zh-CN/ under $TAKE into $TAKE/cut/:
node e2e/demo/cutFilm.mjs "$TAKE"

# Or cut into a specific output folder:
node e2e/demo/cutFilm.mjs "$TAKE" --out /tmp/readme-cut
```

Outputs per language (`en` and `zh-CN`):

- `demo-agent-<lang>.mp4` — 1920 × 1080, 30 fps, H.264 (`yuv420p`), no sound
- `demo-agent-<lang>.gif` — 1280 × 720, 15 fps, under 5 MB
- `cut-plan-<lang>.json` — the exact segment timestamps and durations applied
