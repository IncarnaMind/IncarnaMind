export const messages = {
  "agents.chart.notDrawn": "Chart not drawn: {reason}.",
  "agents.chart.refused.json": "its ```chart block isn’t JSON that gives its kind and title",
  "agents.chart.refused.kind": "its kind is bar, line, pie or scatter",
  "agents.chart.refused.needsTwo": "a scatter chart needs two columns of numbers",
  "agents.chart.refused.noNumbers":
    "its table holds no column of figures: put each figure alone in its cell, with its token",
  "agents.chart.refused.noTable":
    "a ```chart block goes right under the table of the figures it draws",
} as const satisfies Record<string, string>;
