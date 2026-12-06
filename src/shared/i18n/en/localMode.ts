export const messages = {
  "localMode.change": "Change",
  "localMode.chosen": "Using {model} · Everything stays on this computer",
  "localMode.chosen.undone": "Turned off “Keep everything on this computer” · Still using {model}",
  "localMode.keep.agents": "{count} connected agents",
  "localMode.keep.agents.one": "1 connected agent",
  "localMode.keep.label": "Also keep everything on this computer",
  "localMode.keep.list.last": "{rest} and {last}",
  "localMode.keep.nothing": "Nothing in the cloud is set up yet.",
  "localMode.keep.pauses": "Pauses {services} until you turn it off.",
  "localMode.turnOff": "Allow cloud models",
  "localMode.turnedOff": "Turned off “Keep everything on this computer”",
  "localMode.turnedOn": "Turned on “Keep everything on this computer”",
} as const satisfies Record<string, string>;
