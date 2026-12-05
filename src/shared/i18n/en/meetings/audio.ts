export const messages = {
  "meetings.audio.both": "Me and them",
  "meetings.audio.confirm": "Delete this meeting’s audio for good? The note stays.",
  "meetings.audio.delete": "Delete audio now",
  "meetings.audio.deleteConfirm": "Delete audio",
  "meetings.audio.deleted": "Audio deleted",
  "meetings.audio.deletedOn": "Audio deleted on {date}",
  "meetings.audio.expired":
    "Restored “{name}” with its transcript. Its audio was deleted 24 hours after the call.",
  "meetings.audio.expiredAlone":
    "Restored “{name}”. Its audio was deleted 24 hours after the call.",
  "meetings.audio.keep": "Keep it",
  "meetings.audio.keepAudio": "Keep audio",
  "meetings.audio.kept": "Stays on this computer; deleted a day after the meeting ends.",
  "meetings.audio.keptCloud":
    "The recording stays on this computer; deleted a day after the meeting ends.",
  "meetings.audio.keptForGood": "Audio kept",
  "meetings.audio.keptLine": "Keeping this meeting’s audio",
  "meetings.audio.keptToDelete": "Stays on this computer until you delete it.",
  "meetings.audio.keptToDeleteCloud": "The recording stays on this computer until you delete it.",
  "meetings.audio.keptUntil": "Audio stays on this computer until {time}",
  "meetings.audio.keptUntilShort": "Audio kept until {time}",
  "meetings.audio.keptUntilToday": "Audio kept until {time} today",
  "meetings.audio.keptUntilTomorrow": "Audio kept until {time} tomorrow",
  "meetings.audio.keptWhile": "Audio stays on this computer until a day after the meeting.",
  "meetings.audio.me": "Only me",
  "meetings.audio.none": "No audio was recorded",
  "meetings.audio.notRestored":
    "Restored “{name}” without its audio: it was no longer on this computer.",
  "meetings.audio.recorded": "Recorded {time}",
  "meetings.audio.someExpired":
    "Restored {count} items. Some audio was deleted 24 hours after it was recorded.",
  "meetings.audio.someNotRestored":
    "Restored {count} items without some meeting audio: it was no longer on this computer.",
} as const satisfies Record<string, string>;
