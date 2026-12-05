export const messages = {
  "meetings.mic.pause": "Pause my mic",
  "meetings.mic.pauseTip": "Pause my mic. The other side is still recorded",
  "meetings.mic.pauseTipKeys": "Pause my mic. The other side is still recorded ({keys})",
  "meetings.mic.pausedSince": "My mic paused since {time}",
  "meetings.mic.pausedSpan": "My mic paused {from}–{to}",
  "meetings.mic.resume": "Resume my mic",
  "meetings.mic.resumeLine": "Resume",
  "meetings.mic.resumeTipKeys": "Resume my mic ({keys})",
} as const satisfies Record<string, string>;
