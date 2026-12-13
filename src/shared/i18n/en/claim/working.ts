export const messages = {
  "claim.working.library": "Counted on this computer from IncarnaMind’s own lists. {lists}.",
  "claim.working.rows.one": "Worked out on this computer from {count} row of “{name}” ({range}).",
  "claim.working.rows.other":
    "Worked out on this computer from {count} rows of “{name}” ({range}).",
  "claim.working.show": "Show how it was worked out",
} as const satisfies Record<string, string>;
