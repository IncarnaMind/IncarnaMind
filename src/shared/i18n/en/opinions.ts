export const messages = {
  "opinions.both.one.one": "1 opinion and 1 sentence about this note left out",
  "opinions.both.one.other": "1 opinion and {itself} sentences about this note left out",
  "opinions.both.other.one": "{opinions} opinions and 1 sentence about this note left out",
  "opinions.both.other.other":
    "{opinions} opinions and {itself} sentences about this note left out",
  "opinions.count": "{count} opinions left out",
  "opinions.itself": "{count} sentences about this note left out",
  "opinions.itself.one": "1 sentence about this note left out",
  "opinions.one": "1 opinion left out",
  "opinions.show": "Show",
} as const satisfies Record<string, string>;
