export const messages = {
  "localMode.change": "Change",
  "localMode.chosen": "Using {model} · Everything stays on this computer",
  "localMode.chosen.undone": "Turned off “Keep everything on this computer” · Still using {model}",
  "localMode.keep.agents.one": "1 connected agent",
  "localMode.turnOff": "Allow cloud models",
  "localMode.turnedOff": "Turned off “Keep everything on this computer”",
  "localMode.turnedOn": "Turned on “Keep everything on this computer”",
} as const satisfies Record<string, string>;
