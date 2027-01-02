export const messages = {
  "meetings.settings.cantRecord": "This copy of IncarnaMind can’t record audio.",
  "meetings.settings.helpModel": "Model",
  "meetings.settings.helpModel.answers": "Same as checks and edits ({model})",
  "meetings.settings.helpModel.fastest": "Fastest ({model})",
  "meetings.settings.helpModel.fastestUnnamed": "Fastest",
  "meetings.settings.helpModel.notOffered":
    "Fastest isn’t offered for {model}, so call help uses it.",
  "meetings.settings.helpModel.tip": "Fastest uses the quick model of the same provider.",
  "meetings.settings.helpModel.trade":
    "Fastest: a second or two, less complete, cites less carefully.",
  "meetings.settings.hidden": "Keep the panel out of my screen share",
  "meetings.settings.keepAudio": "Keep a meeting’s audio",
  "meetings.settings.keepAudioOff":
    "Off: new recordings stay on this computer and are deleted a day after the meeting ends.",
  "meetings.settings.keepAudioOffCloud":
    "Off: new recordings stay on this computer and are deleted a day after the meeting ends.",
  "meetings.settings.keepAudioOn":
    "On: new recordings stay on this computer until you delete them.",
  "meetings.settings.keepAudioOnCloud":
    "On: new recordings stay on this computer until you delete them.",
  "meetings.settings.keys": "Shortcuts",
  "meetings.settings.keysBody.mac": "They work over the meeting app, only while recording.",
  "meetings.settings.keysBody.other":
    "Keys you set work over the meeting app, only while recording.",
  "meetings.settings.keysChange": "Change the shortcut for “{name}”",
  "meetings.settings.keysChooseAnother": "Choose another",
  "meetings.settings.keysDefault": "Use the default",
  "meetings.settings.keysInUse": "In use by another app",
  "meetings.settings.keysInvalid.mac": "Hold ⌘, ⌃ or ⌥ with a letter, a digit or an F-key.",
  "meetings.settings.keysInvalid.other": "Hold Ctrl or Alt with a letter, a digit or an F-key.",
  "meetings.settings.keysNone": "No key set",
  "meetings.settings.keysPress": "Press the new keys…",
  "meetings.settings.keysRemove": "Remove",
  "meetings.settings.keysTaken": "Already the shortcut for “{name}”",
  "meetings.settings.panelBody":
    "While recording, a small panel floats above the meeting app with call help.",
  "meetings.settings.pictureLimit": "Pictures per meeting",
  "meetings.settings.pictureLimitBody": "Set to zero to send only text.",
  "meetings.settings.route": "Transcribe on",
  "meetings.settings.routeChange": "Change in Settings › AI",
  "meetings.settings.screen": "Ask to read the shared screen when a meeting starts",
  "meetings.settings.screenBody": "Choose a window to read during each meeting.",
  "meetings.settings.templates": "Meeting templates",
  "meetings.settings.title": "Recording",
  "meetings.settings.what": "What is recorded",
  "meetings.settings.whatBoth": "Your microphone and the other people (the computer’s sound).",
  "meetings.settings.whatMe": "Only your microphone.",
} as const satisfies Record<string, string>;
