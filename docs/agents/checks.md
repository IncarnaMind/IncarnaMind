# How the checks work

The machinery behind [`testing.md`](testing.md). Read the section you need when a check fails in a way you don't understand, or before you change a workflow. Each workflow file and script says how it runs; this page says what each check is for, and the traps.

## What CI runs on a pull request

`.github/workflows/ci.yml` runs on every pull request, except one that changes only ADRs (`docs/adr/`) or pictures (`docs/images/`). Every other document counts as code: unit tests read the READMEs, `CONTEXT.md` and the guides in `docs/` as text. A draft runs nothing until it is marked ready. The sign-off check is the only required check. There is no merge queue.

| Check | What it runs |
|---|---|
| Typecheck and lint | `npm run typecheck` and `npm run lint` |
| Unit tests (N/8) | Only the tests that import, directly or through other modules, a file the pull request changes (including renderer tests that load a component through a non-literal `import(path)` variable, found by `scripts/changed-dynamic-unit-tests.mjs`): a renderer change runs few or none, a `src/core` or `src/shared` change about half. A change to `package.json`, the lockfile, `vitest.config.ts`, `tests/setup/`, `ci.yml`, `scripts/changed-dynamic-unit-tests.mjs` or a Markdown file runs them all: a test reads a document as text and never imports it, so nothing else would pick that test. The tests that read source files as text run by name (`ci.yml` lists them). A change under `src/core/agents/`, `src/core/ownAi*`, `src/core/answers/checks/`, `src/main/`, `eval/`, or the own-AI stress drivers in `e2e/stress/` also runs every `tests/eval/*Profile*.test.ts` file and `tests/eval/liveShapeRegistry.test.ts` across the eight shards, because those tests start `eval/ownAiLive/profile.ts` and the scripted program as child processes that `--changed` does not follow. On shard 1, a change to `e2e/`, a Playwright config, `package.json`, `package-lock.json`, or `ci.yml` also runs `npx --no-install playwright test --list` (no browser download) so a spec that fails to load fails the pull request instead of waiting for Nightly |
| Smoke specs to run, then Smoke tests (N/M, Linux) | Only the specs the pull request adds or changes. A change to app code, to what every spec runs on (`e2e/app.ts`, `playwright.config.ts`) or to the dependencies runs no other spec (though shard 1 of Unit tests still checks that every smoke spec lists with `playwright test --list`); every spec runs nightly. To check the specs such a change reaches, use [Run named specs](#run-named-specs). A failed shard uploads its traces as `smoke-results-N` |
| Every commit is signed off (DCO) | Its own workflow, `dco.yml`, on every pull request: a `Signed-off-by:` line on each commit (`git commit -s`). No author, committer or sign-off at anthropic.com, and no `Co-Authored-By:` trailer naming Claude or an anthropic.com address: a commit carries its contributor's own name |

- Both test jobs are split into shards balanced by how long each file takes. Refresh `tests/durations.json` with `node scripts/unitDurations.ts <run id>` from a green nightly run, and `e2e/durations.json` from a green run's log, when files are added or slow down. A unit test file the table doesn't know yet counts by its size.
- A failed smoke spec whose machine stood still says so: `e2e/stoodStill.ts` watches from two processes that only tick, and when neither ticked for a second or more while the failed test ran, the run carries the warning "The machine stood still" with the time and the test. An app that holds itself up holds up neither, so it gets no such line. The test stays red either way, and without the line no such stop was seen
- On Linux the smoke specs, in CI, at night and by name, also fail when a program looks up a host that neither `docs/privacy.md` nor the provider catalog names: `scripts/namesLookedUp.ts` listens for the lookups while they run and names each such host in an error. No provider answers there: `launchApp` keeps their hosts from being found (`e2e/noProviders.cjs`), so a spec that needs a reply brings its own stand-in. A new host the app needs gets its words in `docs/privacy.md` first; one only the runner needs goes in the script's own list. On every system, `e2e/startsOffline.spec.ts` checks that a start and typing in a Note reach nothing
- CI runs the smoke specs with two workers, each on its own virtual display, because windows on one display take the keyboard focus from each other and share a clipboard. Locally and on macOS a run has one worker: keep `--workers=1` when you run a spec by hand.
- The file length baseline sets ceilings for files already over the standard limit. CI checks it against the pull request's base. A file can shrink without a baseline edit. Run `npm run lint:update-file-length-baseline` separately to lower ceilings and remove entries for deleted files or files back within the standard limit.

## What CI runs on `main`

Every push to `main` runs typecheck, lint and all eight unit test shards. A failed run's summary links the pull requests merged since the last successful push run. If there is no earlier green run, the summary covers the current push.

## Nightly

`.github/workflows/nightly.yml` runs at 02:23 UTC on `main`, and by hand from the Actions tab. It runs CI's checks with every smoke spec, on whatever merged that day, and the checks that need the app packaged as the User installs it, which no pull request runs. A red night is fixed before new work, like a red `main`, and shows itself in an issue (below).

| Job | What it checks |
|---|---|
| Packaged app (macOS) | Ad-hoc signed: every engine module loads the way the app runs it (#1239), the real OCR reads upright and rotated scans (#1819), the real speech engine and model transcribe a meeting, and every other packaged spec below runs. In the same job (even when an earlier packaged step fails), **The sweep and the OS sandbox (macOS)** runs the tests of the sweep and the Seatbelt profile, which run only on macOS (`INCARNAMIND_TEST_ATTACH_VOLUME=1` lets the sandbox test attach a disk image; it is off by default, so a local run never mounts anything) |
| Packaged app (Windows) | `npm run check:package`; the engines load; speech runs on the app's own ONNX Runtime library (#2152); an outside agent connects; secrets are kept; the first start adds the app to the login items (#3758); a new User's first hour in English and Chinese (`firstHourJourney.packaged.ts`: first run, files, an Answer, Check, export, a meeting, quit, start again); and, before packaging, the unit tests of how a write to Claude Code's own settings is known as Windows spells it (8.3 names, dots at a name's end, streams), which the Linux shards can't try (#3653) |
| Smoke specs (Windows) | A new User's way to a checked Word file, about 30 minutes: the first run, adding files, linking a folder, a Note, Check, a file's check, export to Word, a failed save, an outside AI's edit and Settings › AI. The specs are listed in `nightly.yml`; the rest of the suite runs there before a release ([the smoke sweep](#the-smoke-sweep-before-a-release)) |
| Packaged app (Linux) | The engines load, an outside agent connects, and the first start adds the app to the login items (#3758) |
| Packaged startup, quit and updates (Windows) | One instance, startup, quitting and the update between two packaged versions (below) |
| OS sandbox and bundled Python (Linux) | The OS sandbox's tests, with the sandbox required to start (the unit shards' newer image can't start it, so they skip them); the Python and pandas the app bundles; and a longer round of a User's AI program that misbehaves at points picked by a new seed each night (`programMisbehaves.test.ts`, #5179; a failure names its seed: `STRAY_SEED=<seed> STRAY_CASES=60` runs it again); and the core stopped at moments picked by another seed each night, then opened again and compared with what it said was kept (`stoppedApp.test.ts`, #5195; `STOP_SEED=<seed> STOP_DAYS=24 STOP_CASES=12` runs it again) |
| Files corrected and sent (N/4, Linux) | New Word, PowerPoint, Markdown and Excel files each night, made by seed and corrected in random order as a User does (`tests/core/sentFiles.test.ts`, #5189), with one in ten opened in LibreOffice. A failure names its seeds: `SENT_FILES="<seed>:1" npx vitest run tests/core/sentFiles.test.ts` runs one again |
| Files read whole (N/2, Linux) | New Excel, CSV, Word, PowerPoint, web page, Markdown and text files each night, made by seed, half of them in Chinese: every word and figure is read once, whole, under its own labels, and a Citation of it opens its place (`tests/core/givenFiles.test.ts`, #5198). One in ten of the Word files and workbooks is printed to PDF by LibreOffice first; there a label set on another line than its figures, and Chinese lines run together (#3702), are known and don't fail it. A failure names its seeds: `GIVEN_FILES="<seed>:1" npx vitest run tests/core/givenFiles.test.ts` runs one again, and with `GIVEN_FILES_OFFICE=1` in front, where LibreOffice and Poppler are installed, prints it too |
| A red night shows itself | Keeps the "Nightly is red" issue true (below) |

Nothing runs the smoke specs on macOS by itself, nor more than that small set on Windows: run the ones a change needs there with [Run named specs](#run-named-specs), and every one before a release with [the smoke sweep](#the-smoke-sweep-before-a-release).

**Packaged startup, quit and updates** packages one built main twice, at the old and updated versions in `tests/fixtures/lifecycle-versions.json`, and checks both hold the same main before it runs the specs. Only these test packages start through `e2e/lifecycleMain.cjs`, which loads the test fixtures before the unchanged main; release builds keep `out/main/index.js`. Every launch gets temporary home and app-data folders, and cleanup touches only processes with the run's own tag. Installers and native dialogs are still fixtures.

The Windows mapped-SHM probe (`e2e/singleInstance.spec.ts`) proves that opening a WAL database while another process still maps its `-shm` file succeeds with the saved text and one data owner ([#2067](https://github.com/IncarnaMind/IncarnaMind/issues/2067), fixed in Electron 44.13.3 / Node 24.24.0 / SQLite 3.54.1). Check it on each Electron update so a runtime regression is caught at once.

## The real-model night

`.github/workflows/nightly-real-model.yml` asks real models every night, since the scripted model can't tell whether an AI feature works: the live tests (`tests/live`, split into four parallel balanced shards `live-1` through `live-4` so the whole suite finishes every night) on Claude Haiku 5.5, a live test of Kimi International on Kimi K2.6, and a live test of DeepSeek on DeepSeek V4.1 Flash. Kimi and DeepSeek see only the evaluation's own public and made-up Documents. `scripts/nightlyRealModel.ts` says how the run picks a key and what it writes. A failing night is fixed like a red `main`.

- **Secrets (the owner sets them; use capped API keys):** `NIGHTLY_ANTHROPIC_KEY_1`, `NIGHTLY_ANTHROPIC_KEY_2`, `NIGHTLY_KIMI_KEY`, and optionally `NIGHTLY_DEEPSEEK_KEY`. A missing required secret fails the job at once, naming it; when `NIGHTLY_DEEPSEEK_KEY` is absent, the DeepSeek step (`deepseek-live`) is skipped cleanly with a plain line. When key 1 is out of credit, the run moves to key 2 for good and the summary says so.
- **Limits:** a step past its time is stopped, and a night that has spent over `NIGHTLY_MAX_USD` (10 by default) starts no further step. A cancelled night leaves a report headed "Unfinished".
- **Not measured is not failed.** Each key is first asked for one token, and only the status is read (under a cent); a refused key counts as out of credit. A step with no key left, one whose last key ran out part way, and one that a cancel or the spend limit stopped are **not measured**, in their own column of `summary.md`. A step that ran no case counts as failed.
- **What is public:** anyone who can see a run can download its artifact and read its log. So the artifact holds only `summary.md` (each case's result, the key used and the spend), `status.json` and each step's `usage.jsonl` (token counts). A step's own reports hold what the providers answered, account and key ids included, and stay on the runner: to read an everyday reply, run that request by hand. The summary and the log name a failed request by its status in our words (`refused: out of credit`); the log rewrites only the shapes of provider text it knows, so a provider's words in any other shape would still show.
- **By hand:** Actions › Nightly real models › Run workflow, or `NIGHTLY_ANTHROPIC_KEY_1=… NIGHTLY_ANTHROPIC_KEY_2=… NIGHTLY_KIMI_KEY=… NIGHTLY_DEEPSEEK_KEY=… npm run nightly:real-model`. `NIGHTLY_STEPS` (`live`, `kimi-live`, `deepseek-live`, separated by commas) runs only those, `NIGHTLY_SKIP_STEPS` leaves named steps out, and `NIGHTLY_LIVE_SHARD=i/N` runs one balanced shard of `live` (`tests/live`). Keep to a few requests for a check: the whole night costs a few dollars.

**A red night shows itself.** The last job of Nightly, Nightly real models and Stress (`scripts/nightlyIssue.ts`) keeps one issue, "Nightly is red" (`priority:P1`, `ready-to-build`). It reports only for the scheduled run on `main`, never for a run by hand, from another branch or on a pull request.

- It opens the issue or updates the open one, so there is never one issue per night. The first night after which every scheduled workflow is green comments "green again" and closes it.
- A night is **green** (everything ran and passed), **red** (a test failed) or **not measured** (a check couldn't run). Not measured is never green, and the issue says since which date nothing was measured.
- Each failing Playwright or Vitest test keeps the date it first failed, until it passes for a night. A failed job whose log names no test is listed by its name and its failed step.
- The issue holds only our own words (test, job and step names, dates, the commit, run links, a provider's name), never a log line, a request or a provider's answer. The job's only write access is `issues: write`, no other job has it, and it gets no secret.
- To see what it would write for a saved run: `gh run view <id> --json createdAt,headSha,url,jobs > run.json`, then `node scripts/nightlyIssue.ts nightly --dry-run --run run.json` (the script lists its other options).

## Scheduled stress suites

`.github/workflows/stress.yml` runs the `#4226` stress suites on `macos-latest`, separate from `nightly.yml` so they never add to Nightly's queue. Each suite runs in its own job through `.github/actions/stress-suite`, using scripted stand-in AIs with no API keys.

- **Schedule on `main`:** `stress:window`, `stress:note`, `stress:check`, `stress:check:export`, `stress:check:motion`, `stress:library` and `stress:meetings` run every night at 04:17 UTC (`17 4 * * *`). `stress:meetings:duration` (~40 minutes) runs once a week on Sunday at 05:17 UTC (`17 5 * * 0`).
- **What hosted CI judges vs records:** the scheduled run judges every functional, memory, layout-animation, reduced-motion, idle-CPU and scroll long-task check, and only records `rAF` frame-clock counts (`p95`, frames >32 ms) in metrics and the job summary because the hosted VM's virtual display steps at 30 Hz even with zero animations; strict display frame bounds stay enforced off CI on a real Mac display.
- **Speech models and caches:** all jobs cache npm and the Electron binary; the two meetings jobs also share Nightly's `incarnamind-packaged-models` cache (populated via `scripts/ensureSpeechModels.ts` on a cold cache) and cache synthesized meeting audio keyed on `e2e/stress/meetings/audio.ts`.
- **Summary and failures:** `Summarize stress suites` (`scripts/stressSummary.ts`) lists every suite's outcome and passed/failed/skipped counts in the run summary, failed jobs upload Playwright traces and metrics for 7 days, and a red scheduled run on `main` updates the shared "Nightly is red" issue under `Stress` or `Stress (weekly)`.
- **A random User, by hand:** suite `walk` (`e2e/stress/walk.stress.ts`, #5175) presses, types and quits its way through the app from a seed, and looks for what is wrong after each step: `gh workflow run stress.yml --ref <branch> -f suite=walk -f seed=1 -f seeds=40 -f steps=300`. Even seeds walk on Linux and odd ones on Windows, at most eight jobs at a time. A fault gives its seed, its last 30 steps, the shortest way to it that was found and a picture (the run's `stress-walk-…` artifacts); the same seed and steps walk it again.
- **Made calls:** each call's every word, side and moment is known, and what is kept is compared with it (#5203). A few run in the unit tests (`tests/core/keptCalls.test.ts`) and more in the Nightly, with a clock of their own, so hours take seconds. By hand: `-f suite=calls -f seed=1 -f seeds=32 -f steps=130`, with `-f minutes=180` for long ones. Suite `call-window` (`e2e/stress/meetings/captureWindow.stress.ts`) records in the real capture window from made devices that come, go and change, in real time: odd seeds on Windows and even ones on macOS.
- **By hand on any branch:** Actions › Stress › Run workflow (choose `nightly`, `all`, or a single suite), or `gh workflow run stress.yml --ref <branch> -f suite=nightly` (use `-f suite=all` to include `stress:meetings:duration`, or a single suite name such as `window` or `meetings`).

## Run named specs

`.github/workflows/specs.yml` runs the specs you name on a clean GitHub-hosted machine, Linux, macOS or Windows, set up as the smoke test is. Playwright loads your own computer, and several runs at once overload the owner's; some failures also show only on macOS or Windows (the traffic lights, full screen, a shortcut). It is apart from `ci.yml`, so it never runs or blocks a required check.

```sh
git push
node scripts/run-specs.mjs --os macos --repeat 3 e2e/undoPill.spec.ts e2e/scans.spec.ts:144
```

- **When:** by default for UI specs, instead of running them yourself. Always, on that system, for a behaviour only macOS or only Windows has (a spec that skips elsewhere with `test.skip(process.platform ...)`). Run locally only to look at the UI by hand or to record a flow.
- **Inputs:** spec paths under `e2e/` (`path` or `path:line`), `--os` (`linux` by default), `--repeat` (1 to 10, to tell a flaky spec from a broken one) and `--grep`. By hand they are Actions › Run named specs › Run workflow. Anything else is refused before anything is installed, and no input reaches a shell as code.
- **What you get:** the helper runs your branch's pushed commit (it stops if the branch isn't pushed) and prints pass, fail or skip for each spec; a spec that skips on that system shows as skip, not pass.
  - On a failure it downloads the results to `test-results/specs-<os>-<run>/`. Read them before your next local Playwright run, which clears `test-results/`.
  - Every test's trace, video and window picture is kept, passed or not, in the `specs-<os>-<run id>` artifact for 7 days: `npx playwright show-trace <trace-….zip>`.
  - The recording slows the app a little, so a feel check time that fails only here is worth one run in CI before you chase it.
- **Limits:** one run per branch and system at a time; a new dispatch cancels the one still going. macOS runners are few and the Nightly shares them, so ask for macOS only for what needs it. A run stops after 70 minutes: on Windows `noteQuestions.spec.ts` alone takes about 47. A green run here doesn't replace the pull request's checks.

A spec, here or on your computer, runs only on a test build made in your own worktree right before the run (`npx electron-vite build --mode test`), never on an `out/` you didn't just build. Any other build ignores the fakes, so a Meeting would record with the real microphone and download the real speech model; the launchers refuse to start one (#2941).

## System packages on a Linux runner

`.github/actions/apt-install` installs the apt packages a job needs: bubblewrap, socat and ripgrep for the unit tests (the OS sandbox), the Noto CJK fonts for the smoke specs and Run named specs, and ffmpeg for the feel check's videos. No workflow runs `apt-get` itself.

- **From a cache.** The `.deb` files are restored from a cache, so a slow package mirror (50 kB/s on some runners, #1731) holds a job up only for what the cache lacks. Only a run on `main` saves the cache, under a key that holds the runner image's version, and the nightly keeps it current.
- **The lists can lack a package.** `apt-get update` has ended with exit 0 and lists that held none of the packages (socat, ripgrep, the CJK fonts), so every try after it was "Unable to locate package": 13 jobs failed so on 9 and 10 December, each with a cache of its runner image (#1741). Each try therefore checks that apt lists a version of every package, whatever update said, and shows what update printed when it does not.
- **Five tries.** Each one after the first waits 15, 30, 45 and 60 seconds, deletes the lists so that update fetches them whole, and uses the other mirror of the Ubuntu archive. A download is dropped after 5 minutes, which also stops a slow mirror from holding the runner; the last try has no limit. A package is downloaded before it is installed, so the limit never stops dpkg half way.
- **Then the cache.** When all five fail and the cache is the one of this runner image, dpkg installs the files in it, which needs neither lists nor a mirror. A cache of another image is not used that way: dpkg could replace a library with an older one.
- **When nothing works,** the step prints an error that names the packages and fails, so the job stops before its tests and never runs without a tool they need. Only the ffmpeg step in Run named specs may fail (`continue-on-error`): its videos are optional.
- **To change the step,** prove it with the fault made on purpose, on a branch: a push-triggered workflow puts a script named `apt-get` in `/usr/local/bin` that runs the real one and then deletes the package lists in `/var/lib/apt/lists`, for the first update or for every update, and calls the action with and without a cache of this image.

## What a launched app's environment holds

A trace keeps the environment the app was launched with and the arguments of every call, so no key may reach a launch.

- Every launch, in a spec, the packaged checks or the UI audit, builds its environment with `launchEnvironment` (`e2e/launchEnvironment.ts`). It passes on from your shell only what an app needs to run, as that file lists. Everything else stays out, whatever its name: API keys, tokens, proxy URLs, `CI`, `NODE_OPTIONS`, and any `INCARNAMIND_*` flag the launch doesn't set itself. `e2e/launchEnvironment.spec.ts` checks a real trace and the app's log for planted keys.
- A test that needs a credential passes a made-up one by name: `launchApp(dataDir, { extraEnv: { OPENAI_API_KEY: "sk-proj-a-made-up-key" } })`. The trace keeps it, so never pass a real one. Electron's own debug variables (`ELECTRON_ENABLE_LOGGING` and the like) also go by name through `extraEnv`.
- The real-model checks (`tests/live`, the evaluation, the nightly run) run in plain Node and record no trace. The README recorder, the one recording with a real key, stops if its app keeps a trace.

## The packaged app's engine check

**The engine check** (`e2e/packaged/engines.packaged.ts`, #1239) starts the packaged app with `--check-engines=<report file>`. With no window and a data folder of its own, the app starts each engine process as it does for the User and loads its native modules (ONNX Runtime, the tokenizers, `@napi-rs/canvas`, sherpa-onnx-node, and the OS sandbox's module on macOS and Linux). It also runs a regression, a forecast, a clustering and a plot in the Analyses window. The spec fails naming each module that didn't load, and when the app checked other modules than the spec expects. No model is downloaded. The release runs it on each system's app before it uploads, and the nightly run every night.

- **To run it:** `npm run dist:dir`, then `npm run test:packaged -- engines.packaged.ts`. It finds the app `dist:dir` made on this computer; `INCARNAMIND_PACKAGED_APP` names another executable. On Linux it needs a display (`xvfb-run -a`) and Chromium's sandbox helper owned by root and setuid, without which Analyses don't run: `sudo chown root:root dist/linux-unpacked/chrome-sandbox && sudo chmod 4755 dist/linux-unpacked/chrome-sandbox`.
- **The other packaged checks** read upright and rotated scans with the real OCR (#1819), and transcribe a meeting with the real speech engine and model through Chromium's fake microphone (#1239). The release runs them on macOS before it uploads, and the nightly run every night. To run them: `npm run dist:dir`, then `npm run test:packaged`. Set `INCARNAMIND_MODEL_CACHE` to a folder to keep the models between runs.
- **The login item's check** (`openAtLogin.packaged.ts`, #3758) starts the app on its own data folder, the one the system opens at login: on macOS that is in the real Library, and it adds the app to the computer's login items (the Run value in the registry on Windows). So it runs only where `INCARNAMIND_LOGIN_ITEMS_ON_THROWAWAY_RUNNER=1` says the runner is thrown away after the job: the nightly's Windows and Linux packaged jobs set it, and so does `.github/actions/packaged-transcription`, which the nightly's macOS job and the release's macOS build use, so the release checks the signed app Users install. Never set it on your own computer. Even there it refuses to start where the app's data folder or login item is there already, and takes away only what it made. Every other launch is on a data folder of its own and leaves the login items alone.

## One real engine in a test build

A test build runs three engines as stand-ins, so a spec needs no download: the search model (with the reranker), text recognition (OCR) and speech-to-text. The launcher sets `INCARNAMIND_TEST_EMBEDDER=fake`, `INCARNAMIND_TEST_OCR=fake` and `INCARNAMIND_TEST_TRANSCRIBER=fake`; an engine whose flag is left out runs as the User's copy does. Only a test build reads the flags.

To try one real engine by hand, name it: `launchApp(dataDir, { real: ["ocr"] })`, or `"embedder"` or `"transcriber"` (several may be named together). Its model downloads into the test's data folder the first time something needs it: about 21 MB for OCR, 135 MB for the search model and 990 MB for speech. Without `real`, a test build reaches no host outside this computer; with it, only the model hosts (Hugging Face, its CDN and its mirror).

- **Smoke specs never use `real`.** The packaged app's checks (above) load the real engines.
- **Check the disk first** (`df -h /System/Volumes/Data`). A fresh data folder downloads the models again; copy them in first, as `seedModels` in `e2e/demo/workspace.ts` does.
- **Only temporary folders:** `launchApp` refuses a data folder or a `home` outside `os.tmpdir()`, so a check by hand never touches the User's own data or home. Make the data folder with `createDataFolder()`.
- **To run one by hand:** put a throwaway spec in `e2e/` that launches with `real`, add a Document and read what the engine made; build with `npx electron-vite build --mode test`; run `npx playwright test e2e/<spec> --workers=1`; delete the spec afterwards. For OCR, `(await coreOf(window)).evaluate((core, id) => core.readScannedText(id), documentId)` gives each page's text and `label.scan.reader`, which is "PP-OCRv5 mobile/2" for the real model. `getTextRecognitionModel()`, `getEmbeddingModel()` and `getTranscriptionModel()` say which models downloaded.

## The feel check

The feel check (`e2e/feel.ts`, and the specs `e2e/feel*.spec.ts`) holds the main flows to DESIGN.md › Feel. It runs each flow step by step in the built app and measures, in the window, what the User would feel. It fails a step on:

- **Shift:** layout shifts that no recent input caused sum to more than 0.001. The table names what moved.
- **Focus:** after a close, a create or a delete, focus isn't on the target the step names (the opener, the new thing's name, the next item).
- **Time:** input to next paint over 500 ms, or a long task over 1 s. The target is 100 ms on a laptop; CI's runners are two to five times slower, so these ceilings fail only a real freeze. Only CI fails on time, since a busy laptop varies too much: a local table marks a slow step "fails on CI".

What it can't see (#1331 adds what it can):

- **Shifts in the 500 ms after an input.** Chromium counts those as the User's own, so a shift the User's action set off elsewhere, or a jump while typing, goes unseen. A green check doesn't mean nothing moved: watch the video too.
- **A flash or a lost scroll position,** since nothing moves. The videos show both.
- Times on CI read a little high, because the check films every frame while it measures. On a Mac's first launch the filming also waits while the GPU compiles its first shaders. So the first-open flow run alone on a fresh macOS runner can read close to a second for the first Question, which the unfilmed app doesn't show. Run with the other feel specs, it comes after earlier launches and reads true (#3723).

To run it on what you touch, build once, then run each matching spec on its own:

```sh
npx electron-vite build --mode test
npx playwright test e2e/feelSidebar.spec.ts --workers=1
```

Each flow's table goes to `test-results/feel/<flow>.md` and its video to `<flow>.mp4` (without ffmpeg, its frames to `<flow>-frames/`). Each Playwright run clears `test-results/`, so read a spec's tables before you run the next. On CI the tables are also in the job summary.

When it fails:

1. Read the flow's table and watch its video at that step.
2. Fix it if your change caused it.
3. If `main` does it too, file it as its own issue, then add an entry for it to `KNOWN` in `e2e/feel.ts`, bounded by what was measured: anything worse, or in another step, still fails.
   - Focus: where it landed.
   - Shift: what moved, and the largest score. The bound holds under 0.001 too, so a listed shift that grows fails even while it is small.
   - Time: twice the slowest measured on CI, since runners vary two to five times.
   - Mark it `sometimes` when it depends on timing and doesn't happen on every run.
4. The pull request that fixes a known problem removes its entry. A shift or focus entry whose problem no longer happens fails the check, so the list stays true. A known time, or an entry marked `sometimes`, may simply not happen on a run: each run lists those in `test-results/feel/<flow>.unseen.txt` without failing, so remove their entries once their issues close.

## The interaction rules are checked for you

Three checks hold every object and command to [`interaction.md`](interaction.md). They read the registries, so a new command is checked with no edit to them:

- `tests/renderer/conformance.test.ts`: every kind in `OBJECT_KINDS` has a registered menu, in the order of rule 5; every command has English and Chinese labels, a group, `reversible` set, and a shortcut or a ⌘K entry.
- `tests/renderer/conformanceStatic.test.ts`: no "Back to…" label, no confirmation of a delete that no irreversible command stands behind, no right-click listener outside `useObjectMenu`, no `draggable` outside the drag layer.
- `e2e/conformance.spec.ts`: for each kind, on the built app with a slid mouse, right-click and ⋯ open one menu, rename works in place, and every reversible command from the menu followed by ⌘Z puts the core back. A command that only makes a Note is the exception: it leaves nothing for ⌘Z, and the check takes the Note back by deleting it.

A new kind of object needs a menu (`registerMenu`) and a stage in the e2e (how to make one and show it); the type-check fails until it has both. A reversible command that changes the core returns an `Undoable`. What `main` doesn't do yet is listed with its issue (`NO_MENU_YET`, `NO_UNDO_YET`, the known lists in the static test), never skipped: a fix takes its line out, and a stale line fails.

## Before a release, by hand

**Before a release,** try each first-class provider (ADR-0019) by hand once, with the cheapest model that answers: the ChatGPT plan (through the ChatGPT test profile below), Anthropic, OpenAI, Google, OpenRouter, Ollama (a local model and a cloud model), and, for mainland China, DeepSeek, Qwen (Alibaba Cloud Model Studio) and SiliconFlow. The `support` field in `src/core/providers/catalog/providers.ts` says which are first-class. Best-effort providers (Mistral, xAI, Kimi, GLM and an OpenAI-compatible server) have no release check. Models differ in how they follow instructions, cite and format, so this pass is where a problem with one provider shows up; file each as an issue.

Before each release tag, also try the Copilot plan's sign-in through IncarnaMind's own GitHub app (#876), with a real GitHub account that has a Copilot plan, in a temporary home and data folder: sign in with the device code, see the models the plan lists, ask a Question and check the Answer cites, and watch the sign-in renew. A plan holder told "no Copilot plan" (GitHub answering `no_copilot_access`) means the check failed. #876 stays open until this check has run once.

### The smoke sweep before a release

`gh workflow run smoke-sweep.yml --ref main -f os=windows` runs every smoke spec once on Windows, in 20 batches of about 25 minutes, six at a time; `-f os=macos` does the same on macOS, three at a time. Run both before the release tag. macOS runners are few and the Nightly needs them, so start the macOS one between 05:00 and 22:00 UTC. Each batch's traces and videos are in its `specs-<system>-sweep-<batch>-<run id>` artifact for 7 days, and its results alone, with the reason of each skipped test, in `specs-report-<system>-sweep-<batch>-<run id>`. A few tests fail now and then on these slow machines (#1741): run a red one again with `node scripts/run-specs.mjs --os <system> --repeat 3 e2e/<name>.spec.ts:<line>` before you call it a fault. What the first Windows sweep found is in #4983, and the first macOS one in #5185.

### The upgrade pass before a release

`.github/workflows/upgrade.yml` checks that a person on the last release can open the new build: `gh workflow run upgrade.yml --ref <branch> -f from=<last release tag> -f os=macos` (then once with `-f os=windows`). The earlier release, built from its tag, fills an English and a Chinese profile through its window (`e2e/upgrade/seed.upgrade.ts`); this build opens copies after a clean quit, a crash while reading, kills during the storage migration, a kill while reading Documents again and, on macOS, a nearly full disk (target 8 MB free, failing as not exercised above 12 MB or if the filler fails), and compares every item by script (`open.upgrade.ts`). Two more profiles hold checked files with results in every state, and what the window says of each before and after is compared (`checked.seed.upgrade.ts`, `checked.open.upgrade.ts`): a result that goes, changes or asks for a new check by itself fails. The earlier release must then refuse what this build left (`refuse.upgrade.ts`). The refusal check proves the final state after refusal (no user data file differs and the write-ahead file ends at 0 bytes), not that nothing was written in between. By default it runs at `small` size (a tenth of a month of use, covering every kind of item and upgrade path); `-f size=full` runs the full month-of-use size (300 Documents, 60 Notes, 900 Citations). The run's summary and `upgrade-report.json` give the times to a usable window and to every Document read, the migration-kill table, the Documents read again by kind, the sizes on disk before and after, and every difference found.

### Beside the last release

`gh workflow run versions.yml --ref <branch> -f from=<last release tag>` says whether this build is slower or heavier than an earlier release. On one Linux and one Windows machine, both run in turns on copies of one Library the earlier release made: starting, a long checked Note, 50 files, a check with the scripted program, and memory and processor use, at work and left alone. The run's summary has each middle value and its spread, and the installers' sizes. A difference smaller than the spread is no difference. Five rounds with ten idle minutes take about two and a half hours; `-f rounds=1 -f idle=0` is enough to try a change to it.

### Outside agents before a release

Settings → AI sets IncarnaMind up in the agents in wide use (`src/core/agents/clients.ts`, ADR-0019). `tests/core/agentClients.test.ts` checks the exact line, file entry or pasted settings each is given against its documentation, cited beside each agent. Before a release, try these by hand with a temporary HOME and a test Folder: connect it, ask it something the Folder answers, and check the answer carries Citations that IncarnaMind finds. Disconnect afterwards.

- the Claude desktop app (one click; a Free plan is enough), and Claude Code;
- the ChatGPT desktop app and Codex, which share one configuration;
- Cursor;
- Antigravity, and in China WorkBuddy.

Try "Other agent" with any one agent that takes pasted settings. The agents' own configuration formats change under us: when one stops working, or its documentation changes, fix it there, or move it to "Other agent".

**A check on Codex in the background** (ADR-0035) was measured on Codex 0.170.0, and any later Codex runs it once its preflight lists the check's Tools alone. Codex can keep accepting a setting it no longer honours, which nothing at run time catches, so before each release take the measurement again on the current Codex, with a test sign-in in a profile of its own and a temporary HOME and data folder: list the profile (names, sizes and times, never contents), then press Check on a Note in the background, once to the end, once stopped from the Note and once failing (a sign-out, or a 400 on a local test endpoint), listing the profile after each. Anything that differs beyond Codex's launcher folder (`tmp/arg0-…`) stops the release until the run holds it off, or ADR-0035 and the privacy page say what is kept.

### Decks edited by hand, before a release (#149)

A deck edited by hand is the User's own file, written itself. Before a release a person checks what CI can't (`eval/deck-editor/README.md` says more):

1. Make the files: `DECK_EDITOR_PHASE=person npx vitest run -c eval/deck-editor/vitest.config.ts`, with `DECK_EDITOR_DIR` set to a folder of your own. They land in its `person-check` folder, each beside the deck as published, with `CHECK.md`.
2. Open each saved deck in PowerPoint and in WPS, on macOS and on Windows: no repair prompt, and the changes `CHECK.md` lists are there.
3. In IncarnaMind, type in a slide's text box with a Chinese input method, on macOS and on Windows: the words land once, at the caret, in the run's formatting.
4. Send back the table in `CHECK.md`, and file each failure as an issue.

### The ChatGPT test profile

The owner signs in with ChatGPT once, in a test profile. Agents then use that sign-in for checks by hand on the owner's ChatGPT plan, without signing in themselves and without ever seeing a token.

- **What it is:** a folder outside every checkout and data folder, `~/.incarnamind-chatgpt-profile`. A development build (`npm run dev`) or a test build started with `INCARNAMIND_CHATGPT_PROFILE` set to it keeps the ChatGPT sign-in there instead of in its data folder, encrypted by the system's keychain like every secret, in a file only the owner's account can read. Everything else (Notes, Documents, settings) stays in the run's own temporary data folder. Release builds ignore the variable, and the smoke tests clear it.
- **Several agents at once:** the tokens rotate when they are refreshed, so a lock file in the folder makes processes take turns.

**The owner's one-time sign-in** (and again if it ever ends, for example after 30 days without use):

```sh
export INCARNAMIND_CHATGPT_PROFILE="$HOME/.incarnamind-chatgpt-profile"
export INCARNAMIND_DATA_DIR="$(mktemp -d)"
npm run dev
```

No temporary HOME here: on macOS the app finds the login keychain, which encrypts the sign-in, through HOME (`~/Library/Keychains`); with an empty HOME, the app can't store the sign-in. `INCARNAMIND_DATA_DIR` already keeps this run out of the owner's data folder. In the app, choose **ChatGPT plan** in the first window (or Settings → Models), then **Continue with ChatGPT**. Sign in with the ChatGPT Plus account in the browser, approve IncarnaMind and allow it to use the plan, then quit. In ChatGPT → Settings → Usage, the owner can cap IncarnaMind's weekly share of the plan.

**Using it as an agent** (on macOS):

```sh
export INCARNAMIND_CHATGPT_PROFILE="$HOME/.incarnamind-chatgpt-profile"
export INCARNAMIND_DATA_DIR="$(mktemp -d)"
TEMP_HOME="$(mktemp -d)"
mkdir -p "$TEMP_HOME/Library" && ln -s "$HOME/Library/Keychains" "$TEMP_HOME/Library/Keychains"
HOME="$TEMP_HOME" npm run dev
```

- **Why the link:** HOME stays temporary, so nothing the app writes there is the owner's. Only the keychains folder is linked, so the app reaches the login keychain, where macOS still decides what it may read. Don't link anything else.
- **No keychain prompt per worktree:** macOS knows the development app by its code signature, which is the same for every worktree on the same Electron version. After an Electron upgrade, macOS asks once to allow the new one; the owner answers that, not you.
- It starts signed in. GPT-6 Luna is the plan model to try first: choose it in the composer's model chip, or under Settings → Models (**Use for Questions** in the ChatGPT plan card, then the model under **Defaults › Answers**).
- Never read, copy, print or log anything in the profile folder, and never read another app's credentials (`~/.codex/auth.json` and the like). The app reads the profile; you don't.
- Never sign out in the profile: signing out ends the owner's session at OpenAI. The unit tests' fake OpenAI covers sign-out.
- Keep checks small: they use the owner's plan, whose limits are shared with the owner's own ChatGPT.
- If the app says you're signed out of ChatGPT or can't store the sign-in, or macOS asks to allow access to the keychain, stop and ask the owner. Don't sign in or answer the prompt yourself.
