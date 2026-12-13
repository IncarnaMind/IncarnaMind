export const messages = {
  "agents.cite.fileHidden":
    "IncarnaMind doesn’t read a hidden file, or a file in a hidden or system folder, so it can’t cite it.",
  "agents.cite.fileKind": "IncarnaMind can’t read that kind of file, so it can’t cite it.",
  "agents.cite.left.one":
    "The last of your {total} quotes wasn’t checked, to keep this answer short: send it again in another call.",
  "agents.cite.left.other":
    "The last {count} of your {total} quotes weren’t checked, to keep this answer short: send them again in another call.",
} as const satisfies Record<string, string>;
