export const messages = {
  "claim.noPassage": "No passage found in “{scope}”",
  "claim.noPassage.more": "No passage found in “{scope}” or {count} more",
  "claim.noPassage.transcript": "No passage found in the Transcript or “{scope}”",
  "claim.noPassage.transcript.more":
    "No passage found in the Transcript, “{scope}” or {count} more",
  "claim.pictureNotRead": "{name}: a picture in it isn’t read",
  "claim.pictureNotRead.at": "{name}, {place}: a picture there isn’t read",
} as const satisfies Record<string, string>;
