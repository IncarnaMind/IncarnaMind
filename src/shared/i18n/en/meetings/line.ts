export const messages = {
  "meetings.line.chooseAgain": "Choose again",
  "meetings.line.cloudCap": "Transcribing on this computer (the monthly cap was reached at {time})",
  "meetings.line.cloudCredit":
    "{provider} says this account is out of credit. Transcribing on this computer.",
  "meetings.line.cloudDropped": "Transcribing on this computer ({provider} dropped at {time})",
  "meetings.line.cloudLocalMode":
    "Transcribing on this computer: “Keep everything on this computer” is on.",
  "meetings.line.cloudMoved":
    "Transcribing on this computer: your {provider} key is for another region now.",
  "meetings.line.cloudRefused": "{provider} didn’t accept the key. Transcribing on this computer.",
  "meetings.line.cloudRefusedRegion":
    "{provider} refused the key (wrong, expired or another region). Transcribing on this computer.",
  "meetings.line.gapClosed": "{missed} not recorded at {time}: IncarnaMind was closed.",
  "meetings.line.gapSleep": "{missed} not recorded at {time}: the computer was asleep.",
  "meetings.line.interrupted":
    "IncarnaMind closed while recording. Everything up to {time} is saved.",
  "meetings.line.microphoneDenied": "IncarnaMind isn’t allowed to use the microphone.",
  "meetings.line.microphoneEnded": "The microphone stopped, and no other could be opened.",
  "meetings.line.microphoneSilent":
    "No sound from the microphone for 15 seconds: it may be muted, or the wrong one chosen.",
  "meetings.line.microphoneUnavailable": "No microphone was found.",
  "meetings.line.openSettings.mac": "Open System Settings",
  "meetings.line.openSettings.other": "Open Settings",
  "meetings.line.resume": "Resume",
  "meetings.line.saveFailed.denied":
    "IncarnaMind can’t write to its data folder: audio isn’t saved, but the Transcript goes on.",
  "meetings.line.saveFailed.error":
    "Audio isn’t saved right now, but the Transcript goes on and IncarnaMind keeps trying.",
  "meetings.line.saveFailed.full":
    "The disk is full: audio isn’t saved until you free up space, but the Transcript goes on.",
  "meetings.line.systemDenied": "Only your microphone is recorded: computer sound isn’t allowed.",
  "meetings.line.systemEnded": "The computer’s sound stopped. Your microphone is still recorded.",
  "meetings.line.systemSilent": "No sound from the call for a minute: recording may be blocked.",
  "meetings.line.systemUnavailable": "This computer records only your microphone.",
} as const satisfies Record<string, string>;
