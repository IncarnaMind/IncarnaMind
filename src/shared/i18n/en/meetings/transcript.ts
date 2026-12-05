export const messages = {
  "meetings.transcript.behind":
    "Recording… Live text fell behind; the transcript catches up when you stop.",
  "meetings.transcript.behindPaused": "Not all transcribed yet; it catches up when you stop.",
  "meetings.transcript.downloadFailed": "The speech model couldn’t be downloaded: {message}",
  "meetings.transcript.downloadFailed.everySource":
    "Couldn’t download the speech model from any source",
  "meetings.transcript.downloading":
    "Downloading the speech model: {percent}% of {size}. Still recording.",
  "meetings.transcript.empty": "Nothing to transcribe, so no transcript was saved.",
  "meetings.transcript.engineStopped": "Transcription stopped.",
  "meetings.transcript.finishing": "Finishing the transcript…",
  "meetings.transcript.finishingDownload":
    "Finishing the transcript: downloading the speech model, {percent}% of {size}…",
  "meetings.transcript.inNote": "{meeting} · Transcript",
  "meetings.transcript.inNoteAt": "{meeting} · Transcript, {time}",
  "meetings.transcript.name": "Transcript · {meeting}",
  "meetings.transcript.nameAlone": "Transcript",
  "meetings.transcript.notSaved":
    "The transcript wasn’t saved: no folder was chosen for new files.",
  "meetings.transcript.open": "Open transcript",
  "meetings.transcript.retry": "Try again",
  "meetings.transcript.save": "Save it",
  "meetings.transcript.saveFailed": "The transcript couldn’t be saved: {message}",
  "meetings.transcript.saved": "Transcript saved",
  "meetings.transcript.separating": "Telling the speakers apart…",
  "meetings.transcript.speakersFailed":
    "Transcript saved, but its speakers couldn’t be told apart.",
  "meetings.transcript.starting": "Starting the transcript…",
  "meetings.transcript.stoppedBeforeEnd":
    "Transcription stopped before the end. Your recording is kept.",
  "meetings.transcript.stoppedBeforeEndToday":
    "Transcription stopped before the end. Your recording is kept until {time} today.",
  "meetings.transcript.stoppedBeforeEndTomorrow":
    "Transcription stopped before the end. Your recording is kept until {time} tomorrow.",
} as const satisfies Record<string, string>;
