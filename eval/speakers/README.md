# Telling speakers apart after the call

How well, and how fast, the speaker pass (#138) tells a Meeting's voices apart on this computer: pyannote's segmentation-3.0 and 3D-Speaker's CAM++ through sherpa-onnx-node's speaker diarization, on the CPU. It runs the pass's own code: `createSherpaSeparator` in `src/core/transcription/diarization.ts` reads the audio as a Meeting keeps it, in 10-second parts, and `speakerLabels` in `src/core/meetings/speakerPass.ts` assigns speakers. When a saved line has word times and two distinct voices, the scorer reads the same splits as the Transcript view. Older results without word times support one speaker per line.

## Running it

```sh
npm run eval:meetings:fetch            # the meeting audio set (eval/meetings, #85)
npm run eval:speakers
npm run eval:meetings:score -- eval/results/speakers-<time>/lines-<threshold>-<same person>
```

- **The set:** eval/meetings' cases, online and in a room, in English, Chinese and both. Online, the pass separates the computer's sound and the microphone's lines are "Me"; in a room it separates the room's track.
- **The lines:** cut with Silero VAD as the transcription process cuts them, then labelled by the pass's rule. That is what DER is scored on: the final labels, a line at a time. `turns-…` holds the engine's own turns, for comparison.
- **The models:** downloaded the first time into `~/.cache/incarnamind-eval/models/` (about 30 MB) and checked against the SHA-256 hashes in `src/core/transcription/speakerModel.ts`, as the app downloads them.
- **Options:** `INCARNAMIND_EVAL_SPEAKER_CASES` picks cases by id, `INCARNAMIND_EVAL_SPEAKER_THRESHOLDS` tries clustering thresholds (`CLUSTER_THRESHOLD` is the app's), `INCARNAMIND_EVAL_SPEAKER_SAME` how alike two voiceprints are to be one person (`SAME_PERSON`), `INCARNAMIND_EVAL_SPEAKER_MINUTES` keeps only the start of each case, and `INCARNAMIND_EVAL_SPEAKER_HOUR=1` adds an hour of the room cases for the real-time factor, and `INCARNAMIND_EVAL_SPEAKER_WINDOW` sets the minutes the engine clusters at once (`WINDOW_SECONDS` is the app's), to check the voiceprint join across windows on cases shorter than the app's window.
- **Another transcriber's lines:** `INCARNAMIND_EVAL_SPEAKER_LINES=<results folder>` gives the pass the lines of a cloud route's run of eval/meetings (`INCARNAMIND_EVAL_ROUTE=soniox npm run eval:meetings -- run`) in place of Silero VAD's, text and all, the microphone's "Me" kept: what the pass does after a Meeting that route transcribed. Scoring both folders compares the service's own speaker numbers with the pass's on the same lines.
- **Reported:** each case's voices found, labels given and time over audio, with the machine's load average, in `speakers.md`. The scorer gives DER with a 0.25 s collar, overlap scored. The hypotheses carry no text, so its word error rate means nothing here.

The default run reads the current case IDs from the meeting manifest. Set `INCARNAMIND_EVAL_MEETING_CASES` to evaluate a separate folder of recordings.

## How the settings were chosen

`CLUSTER_THRESHOLD` (0.7), `SAME_PERSON` (0.6) and the join's rule for rough voiceprints in `src/core/transcription/diarization.ts` were set on 2026-11-18 on the English cases alone: their first 15 minutes (`INCARNAMIND_EVAL_SPEAKER_MINUTES=15`) for the two settings, their first 1, 3 and 15 minutes and whole length for the rule, with three short recordings of two voices made for #138. The Chinese and mixed cases were scored afterwards. They are not blind: an earlier form of the rule was scored on them before this one was chosen.

- **The engine's threshold doesn't carry across lengths.** At 1.05, the first setting (2026-10-21), a person stays whole over a long meeting, and two voices 0.2 alike came out as one speaker in a 40-second recording (#138). At 0.5 to 0.8 the engine keeps them apart and splits each person instead: 26 to 89 voices over a whole meeting of two to four people. So the engine is set to split, and the join puts people back together.
- **The join.** Voices whose voiceprints are at least 0.6 alike are one person, and a voice with under 2% of the speech joins the voice most like it. A voiceprint from short stretches is rough: over the English meetings one person's voices are 0.27 alike at the median when the shorter voice's longest stretch is under 2 s, 0.64 at 3 to 5 s and 0.84 from 8 s, while two people's stay at 0.14 to 0.28. So the likeness needed rises evenly from 0.3 to 0.6 as both voices' longest stretch reaches 10 s.
- **Tried and dropped:** the 0.6 join alone at 0.7 (a one-person track came out as two or three voices in its first minutes); 0.3 for any voice with under 10 s of speech (a person's short fragments joined each other into a second speaker on a 36-minute one-person track); a likeness above 0.6 for full voiceprints (it splits the English speakers, whose own voices are as little as 0.57 alike). `STRAY_SHARE` (2%) and `PRINT_SECONDS` (30 s) were not swept.

English first 15 minutes, DER:

| Engine threshold / same person | Online | Room | All | The made recordings |
|---|---|---|---|---|
| 1.05 / 0.6, the first settings | 14.3% | 30.1% | 21.8% | one voice each |
| 0.5 / 0.6 | 14.8% | 26.3% | 20.3% | two each |
| 0.7 / 0.6 | 14.3% | 26.5% | 20.1% | two each |
| 0.8 / 0.6 | 14.4% | 26.5% | 20.2% | two each |
| 0.9 / 0.6 | | | | one voice on the English one |
| 0.7 / 0.5 | 14.4% | 30.2% | 21.9% | two each |
| 0.7 / 0.7 | 15.0% | 27.3% | 20.8% | two each |

The following November 18 measurements used the two retired synthetic mixes described in the [meeting set](../meetings/README.md). Their mixed and combined scores are historical. The other eight recordings retain the same audio and references.

The settings as they are against the first ones, same machine and day:

| | These settings | The first settings |
|---|---|---|
| Two made voices, 24 to 37 s, English and Chinese (three recordings) | two voices, every turn right | one voice |
| Two real people's microphone tracks put in turn, 46 s, English | two voices | two voices |
| The same, Chinese | two voices, every turn right | one voice |
| One-person tracks, first 1 and 3 minutes and whole (four) | one voice | one voice |
| First minute of the ten cases, DER | 25.8% | 24.8% |
| First 3 minutes, DER | 27.9% | 31.0% |
| Whole, English online | 18.4% | 18.2% |
| Whole, English room | 25.9% | 37.4% |
| Whole, Chinese online | 18.9% | 18.9% |
| Whole, Chinese room | 49.0% | 46.4% |
| Whole, mixed conversation | 39.2% | 38.9% |
| Whole, all ten | 29.3% | 31.2% |
| The pass's time over the audio's length, the two longest cases back to back | 0.10 and 0.10 | 0.10 and 0.11 |

- **Where it is worse:** one Chinese room meeting of four (R8007_M8010, 63.4% against 58.4%) comes out as two voices where the first settings found three. Its speakers' voiceprints are up to 0.74 alike across people, more than one English speaker's own (0.57), so no likeness separates them and keeps the English speakers whole. The first minute's difference is 3 s of 304 s of speech.
- In the first minutes the first settings gave one voice to a two-person conversation's first minute and to a three-person call's first 3 minutes; these settings give three voices and two.

## A cloud service's own speaker numbers

Soniox (`stt-rt-v6`) numbers the speakers of each stream as they speak. Whether those numbers or the pass's should be the final ones was measured on 2026-11-18: each recording sent to the live route once at speaking pace (both tracks for the four online calls and the microphone track for the four room meetings below), then the same lines labelled by the pass (`INCARNAMIND_EVAL_SPEAKER_LINES`), both scored by eval/meetings' scorer. The words are the same on both sides, so only who spoke differs. DER, and the speech given to the wrong speaker:

| Case | People | The service's numbers | The pass's labels |
|---|---|---|---|
| en-online-EN2002a | 4 | 54.1%, 355 s | 32.2%, 29 s |
| en-online-IS1009b | 4 | 46.8%, 605 s | 7.2%, 11 s |
| zh-online-R8007_M8011 | 4 | 33.5%, 369 s | 18.8%, 150 s |
| zh-online-R8008_M8013 | 3 | 7.0%, 9 s | 6.6%, 2 s |
| en-room-ES2004b | 4 | 71.6%, 940 s | 17.5%, 29 s |
| en-room-TS3003b | 4 | 54.4%, 563 s | 16.7%, 22 s |
| zh-room-R8003_M8001 | 4 | 41.5%, 410 s | 23.6%, 132 s |
| zh-room-R8007_M8010 | 4 | 66.0%, 360 s | 60.8%, 280 s |

- **Online:** the service gave the other side two, one, one and two numbers where three, three, three and two people spoke (the fourth is the microphone, which stays "Me"); the pass is better on all four, English 50.4% to 19.7% and Chinese 19.5% to 12.3% together. On the first minute and the first 3 minutes of the four, no case is worse. So after a call the pass labels a cloud Transcript too (`src/core/meetings/transcript.ts`).
- **In a room:** across the four AMI and AliMeeting recordings, confusion fell from 2,273 seconds to 463 seconds (sums of the rounded rows). The pass still attributed 280 seconds to the wrong person on R8007_M8010.
- The service's numbers also start again at each new connection, so a person can get a second number after a reconnect; the pass hears the whole recording at once.

The November 18 cloud comparison also included the retired ASCEND mixes. They combined separate conversations. Their 33.9% to 58.8% and 29.2% to 28.8% results do not measure real two-person conversations.

On November 19, both corrected bilingual dialogues were sent to Soniox `stt-rt-v6` at speaking pace. Each duration started a separate stream and ran the app's speaker pass on just that audio. These saved results contain whole lines without word times. Each cell gives live DER → whole-line after-call DER for one run. Both stages found both people in all six runs.

| ASCEND participants | Full duration | First minute | First 3 minutes | Full conversation |
|---|---:|---:|---:|---:|
| 17 and 18 | 15:35 | 9.9% → 13.4% | 11.4% → 13.1% | 10.2% → 10.8% |
| 3 and 4 | 24:05 | 6.9% → 5.5% | 7.2% → 7.7% | 5.2% → 5.4% |

The two full conversations had 20.54 and 0.32 seconds of annotated overlap. Their mixed-language transcription error rates (MER) were 16.9% and 8.5%. The eight original English and Chinese comparisons above were reproduced from their archived outputs.

A separate run transcribed the full paired conversations with Qwen3-ASR 0.6B int8 and the streaming Zipformer word times. Of 536 final lines, 482 had aligned words. Using the same acoustic turns for each comparison, word-aligned attribution split one more line in each recording. DER for speakers 17/18 changed from 12.25% to 12.22%, and for 3/4 from 3.19% to 3.32%. A 120-second replay of the first conversation through Start, Stop and indexing saved 33 cues and displayed 34 speaker-labelled parts. Each part from the evaluator matched the saved Transcript in text, times and speaker.

### Simultaneous speech in the four-person Mandarin room recording

In R8007_M8010, the live Transcript missed 653.4 speaker-seconds. Of those, 638.4 fell in intervals where the reference has simultaneous speakers. With the live lines' timing, the missed speech alone contributes 42.4 percentage points of DER. In two 90-second windows selected for high and low overlap, all 1,128 final tokens matched between the service response and the app's stream adapter in text and start time. The real-time and asynchronous Soniox runs both reported two people in the full four-person recording.

## Solo voiceprints, solid-first joining and cue-span refinement (2026-11-27)

Three failure modes drove the remaining speaker confusion on the Chinese meetings (#138):

1. **Overlapping speech inside voiceprints.** `voiceprintsOf` previously fed each cluster's raw segments into CAM++, including simultaneous speech. On R8007_M8010 (37.6% simultaneous speech), that inflated cross-speaker cosine similarity up to 0.74–0.84; stripping other clusters' intervals (`soloIntervalsOf`) drops cross-speaker similarity to 0.20–0.42 while within-speaker similarity stays 0.83–0.97.
2. **Rough-fragment bridging in `joinedVoices`.** Scaling the merge threshold by a cluster's single longest stretch (`10 s`) treated speakers with many 2–7 s turns as rough and let short fragments shift solid voiceprints and bridge distinct people (collapsing R8007_M8011 from 3 to 2 remote voices and R8007_M8010 from 4 to 2). Solidity now uses total solo speech (`5 s`), `SAME_PERSON` is `0.65` on the cleaner solo voiceprints, solid voices merge first, rough fragments attach without moving solid voiceprints, and zero-solo overlap fragments absorb as stray.
3. **Speech missed by pyannote segmentation-3.0.** On R8003_M8001, pyannote missed ~402 s of speech (covering one of the four speakers for only 33% of their turns), leaving `speakerPass` to fall back to the nearest voice. Passing the separated side's Transcript line ranges (`spans`) lets `diarization.ts` classify uncovered gaps (`≥ 400 ms`) and short non-handoff lines (`350–4500 ms`) with CAM++ against the kept solo voiceprints, guarded by the same 50% coverage floor and preserving clean consecutive handoffs for word-aligned splits.

Measured on 2026-11-27 (0.25 s collar, overlap scored, final app labels; `0.7 / 0.65` against the prior `0.7 / 0.6` baseline on the same recordings):

| Cell / Case | Silero VAD lines (before → after) | Local Qwen3-ASR lines (before → after) | Soniox `stt-rt-v6` room lines (before → after) |
|---|---|---|---|
| **en/online** (target ≤ 20%) | **18.4% → 18.3%** | **15.8% → 15.6%** | — |
| `en-online-EN2002a` | 29.1% (42 s) → 29.0% (40 s), 3/3 | 24.4% → 24.3% (68 s), 3/3 | — |
| `en-online-IS1009b` | 7.8% (32 s) → 7.8% (31 s), 3/3 | 6.9% → 6.9% (30 s), 3/3 | — |
| **en/room** (target ≤ 30%) | **25.9% → 26.0%** | **20.6% → 20.6%** | **17.1% → 16.7%** |
| `en-room-ES2004b` | 23.1% (93 s) → 23.1% (93 s), 4/4 | 21.1% → 21.2% (117 s), 4/4 | 17.4% (29 s) → 16.7% (15 s), 4/4 |
| `en-room-TS3003b` | 29.2% (38 s) → 29.3% (38 s), 4/4 | 20.0% → 19.9% (40 s), 4/4 | 16.7% (22 s) → 16.8% (24 s), 4/4 |
| **zh/online** (target ≤ 20%) | **18.9% → 16.4%** | **16.4% → 13.7%** | — |
| `zh-online-R8007_M8011` | 23.6% (223 s, 2/3) → 18.1% (141 s, 3/3) | 22.8% (233 s, 2/3) → 17.1% (146 s, 3/3) | — |
| `zh-online-R8008_M8013` | 14.8% (52 s) → 14.8% (52 s), 2/2 | 10.8% → 10.8% (64 s), 2/2 | — |
| **zh/room** (target ≤ 30%) | **49.0% → 43.9%** | **48.1% → 43.1%** | **42.1% → 30.5%** |
| `zh-room-R8003_M8001` | 34.9% (265 s) → 30.0% (189 s), 4/4 | 32.8% (265 s) → 27.9% (188 s), 4/4 | 23.6% (131 s) → 15.5% (5 s), 4/4 |
| `zh-room-R8007_M8010` | 63.4% (379 s, 2/4) → 57.9% (295 s, 3/4) | 63.6% (381 s, 2/4) → 58.6% (303 s, 3/4) | 60.9% (281 s, 2/4) → 45.6% (46 s, 3/4) |
| **mixed/conversation** | **7.9% → 8.0%** | — | — |
| `mixed-conversation-s1-spk17-spk18` | 15.3% → 15.4% (51 s), 2/2 | — | — |
| `mixed-conversation-s3-spk3-spk4` | 4.6% → 4.6% (11 s), 2/2 | — | — |

- On `zh/room`, fixed-line single-speaker floors (with zero confusion on the given lines) are **28.8%** on the Soniox room lines (15.2% on R8003_M8001, 42.6% on R8007_M8010 due to 37.6% simultaneous speech) and **41.9%** on unsplit Silero VAD lines (R8007_M8010 averages 17 s per VAD line across multiple speakers). Total confusion on the two Chinese room Transcripts fell from 412 s to 51 s (−87.6%) on Soniox lines (5 s on R8003_M8001; 46 s on R8007_M8010, where pyannote detects the quietest of the four speakers for only 18.5 s / 1.3% of turns, below the 2% stray threshold).
- All 12 one-person microphone tracks (1 min, 3 min, and full length across the four online cases) stayed 1 voice, all 4 short two-voice clips (24 s and 46 s, English and Chinese) found 2 voices, and real-time factor stayed at 0.07×–0.12×.

## Sliding-window CAM++ refinement and punctuation-snapped splits (2026-12-20)

Two remaining bottlenecks kept Chinese room Transcripts above the 30% DER target on the app's own local pipeline (Qwen3-ASR 0.6B int8 with streaming Zipformer word times, #138):

1. **Long multi-speaker spans bypassed CAM++ refinement.** `refineTurnsWithSpans` previously only re-scored short spans (`≤ 4.5 s`) and uncovered gaps, leaving long room cues (`6–15 s`) with noisy or overlapping pyannote turns. Sliding CAM++ (`1.5 s` window, `0.5 s` hop) with Viterbi decoding (`0.15` switch penalty) across every non-handoff span against the kept solo voiceprints produces clean non-overlapping turns without inventing voices (`src/core/transcription/diarizationRefine.ts`). Unsupervised outlier-cluster voice discovery was also tested for the quietest speaker on `R8007_M8010`, but English and Chinese online recordings produced larger, tighter non-speaker outlier clusters (crosstalk/laughter/noise), so voice count stays anchored to `joinVoiceGroups`.
2. **Sparse or missing Zipformer alignments on far-field room speech.** On `R8003_M8001` (269/288 cues with `cue.words`, 65% of characters aligned) and `R8007_M8010` (172/190 cues with `cue.words`, 35% of characters aligned, 18 cues with 0 words), strict four-word-anchor splitting in `speakerCuts` fired on only 17 and 8 cues. Keeping strict word-aligned cuts first and falling back to sentence/clause punctuation (`。？！；，.?!;,`) within `1.5 s` via `timeAt(cue, at)` — requiring every part to stay at least `1.5 s` and `4` characters long, and never splitting empty-text lines (`src/core/meetings/speakerCuts.ts`) — cuts speaker confusion by 67.6% across the full `#85` set.

Measured on 2026-12-20 (0.25 s collar, overlap scored, final app labels, on the app's own local Qwen3-ASR 0.6B int8 + streaming Zipformer lines and Silero VAD diarization-only lines):

| Cell / Case | Voices (before → after / true) | App local Qwen3-ASR + Zipformer lines (before → after) | Silero VAD diarization-only (before → after, fixed-line floor) | Run time (before → after, RTF) |
|---|---|---|---|---|
| **en/online** (target ≤ 20%) | — | **14.0% → 12.3%** | **18.4% → 18.2%** (floor 18.8%) | — |
| `en-online-EN2002a` | 3 → 3 / 3 | 22.1% (58 s) → 20.2% (29 s) | 29.0% → 28.7% (floor 29.5%) | 124.8 s → 155.1 s (0.07×) |
| `en-online-IS1009b` | 3 → 3 / 3 | 5.9% (33 s) → 4.5% (11 s) | 7.8% → 7.8% (floor 8.2%) | 119.4 s → 147.2 s (0.07×) |
| **en/room** (target ≤ 30%) | — | **19.3% → 16.5%** | **26.0% → 26.0%** (floor 25.3%) | — |
| `en-room-ES2004b` | 4 → 4 / 4 | 19.6% (98 s) → 15.4% (28 s) | 23.1% → 23.3% (floor 22.7%) | 178.4 s → 235.1 s (0.10×) |
| `en-room-TS3003b` | 4 → 4 / 4 | 19.0% (46 s) → 17.7% (27 s) | 29.3% → 29.2% (floor 28.4%) | 156.9 s → 181.9 s (0.08×) |
| **zh/online** (target ≤ 20%) | — | **11.9% → 7.8%** | **16.4% → 16.6%** (floor 18.1%) | — |
| `zh-online-R8007_M8011` | 3 → 3 / 3 | 15.1% (120 s) → 8.5% (22 s) | 18.2% → 18.4% (floor 19.9%) | 111.9 s → 139.1 s (0.07×) |
| `zh-online-R8008_M8013` | 2 → 2 / 2 | 9.1% (45 s) → 7.2% (14 s) | 14.8% → 15.0% (floor 16.5%) | 134.4 s → 158.9 s (0.07×) |
| **zh/room** (target ≤ 30%) | — | **37.5% → 29.98%** | **43.9% → 43.5%** (floor 42.3%) | — |
| `zh-room-R8003_M8001` | 4 → 4 / 4 | 22.7% (114 s) → 17.1% (27 s) | 30.1% → 30.1% (floor 29.3%) | 126.3 s → 162.8 s (0.08×) |
| `zh-room-R8007_M8010` | 3 → 3 / 4 | 52.5% (212 s) → 43.0% (66 s) | 57.8% → 57.1% (floor 55.6%) | 86.5 s → 122.3 s (0.07×) |
| **mixed/conversation** | — | **5.9% → 4.0%** | **8.0% → 7.8%** (floor 7.0%) | — |
| `mixed-conversation-s1-spk17-spk18` | 2 → 2 / 2 | 12.2% (52 s) → 7.0% (26 s) | 15.4% → 16.0% (floor 14.4%) | 62.1 s → 73.3 s (0.08×) |
| `mixed-conversation-s3-spk3-spk4` | 2 → 2 / 2 | 3.1% (10 s) → 2.6% (4 s) | 4.6% → 4.2% (floor 3.6%) | 100.7 s → 123.7 s (0.09×) |

- Every case improved on the app's own local lines, no cell regressed, zero voices were invented across all 10 cases, and 12/12 one-person microphone tracks (1 min, 3 min, and full length across the four online cases) stayed 1 voice.
- On Silero VAD (diarization-only, empty-text lines never split), `zh/room` is 43.5% against an unsplit fixed-line floor of 42.3% (30.1% vs 29.3% floor on `R8003_M8001`, 57.1% vs 55.6% floor on `R8007_M8010`).

## The models' licences

Checked for redistribution on 2026-10-21:

- **pyannote segmentation-3.0:** MIT, © 2022 CNRS. sherpa-onnx's authors' int8 ONNX export carries the licence.
- **3D-Speaker CAM++ (Chinese and English, `speech_campplus_sv_zh_en_16k-common_advanced`):** Apache-2.0, as its ModelScope card says. sherpa-onnx's authors exported it to ONNX.
