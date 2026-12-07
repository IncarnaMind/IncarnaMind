export const messages = {
  "meetings.transcript.behind": "Live text fell behind and will catch up when you stop.",
  "meetings.transcript.behindPaused": "Not all transcribed yet; it catches up when you stop.",
  "meetings.transcript.downloadFailed": "The speech model couldn’t be downloaded: {message}",
  "meetings.transcript.downloadFailed.everySource":
    "Couldn’t download the speech model from any source",
  "meetings.transcript.downloading":
    "Recording while the speech model downloads · {percent}% of {size}",
  "meetings.transcript.empty": "Nothing to transcribe, so no transcript was saved.",
  "meetings.transcript.engineStopped":
    "Transcription stopped — still recording. Try again transcribes what was missed.",
  "meetings.transcript.engineStoppedNoAudio":
    "Transcription stopped and recording ended; audio wasn’t kept.",
  "meetings.transcript.engineStoppedPaused":
    "Transcription stopped while recording is paused. Try again transcribes what was missed.",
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
    "Transcription stopped before the end. Recording ended, audio kept — Try again transcribes what was missed.",
  "meetings.transcript.stoppedBeforeEndToday":
    "Transcription stopped before the end. Recording ended, audio kept until {time} today — Try again transcribes what was missed.",
  "meetings.transcript.stoppedBeforeEndTomorrow":
    "Transcription stopped before the end. Recording ended, audio kept until {time} tomorrow — Try again transcribes what was missed.",
} as const satisfies Record<string, string>;
