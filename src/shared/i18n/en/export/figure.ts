export const messages = {
  "export.figure.analysis": "Calculated by the Analysis “{title}”: {figure}.",
  "export.figure.calculated": "Calculated: {formula} = {figure}.",
  "export.figure.cluster": "calculated from {cluster}",
  "export.figure.cluster.note": "Calculated from {cluster}",
  "export.figure.inputs": "{inputs}: {source}.",
  "export.figure.unavailable":
    "The saved inputs for {figure} aren’t available, so IncarnaMind writes it as its value.",
  "export.figure.whatIf":
    "Worked out from the workbook’s formulas ({cell} = {formula}) with {changes} changed: {figure}.",
  "export.figure.whatIfChange": "{input} to {value}",
  "export.figure.workbook":
    "Worked out from the workbook’s formulas ({cell} = {formula}): {figure}.",
} as const satisfies Record<string, string>;
