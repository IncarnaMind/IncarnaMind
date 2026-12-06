export const messages = {
  "uncheckedFigure.heading": "Not checked",
  "uncheckedFigure.mark": "Not checked: a word a scan may have misread",
  "uncheckedFigure.why":
    "It comes from “{word}”, read from a scan and possibly misread: check it on the page.",
} as const satisfies Record<string, string>;
