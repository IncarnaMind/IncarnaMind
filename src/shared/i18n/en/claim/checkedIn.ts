export const messages = {
  "claim.checkedIn": "Checked against “{scope}”",
  "claim.checkedIn.citations": "Checked against its Citations in “{document}”",
  "claim.checkedIn.citations.more":
    "Checked against its Citations in “{document}” and {count} more",
  "claim.checkedIn.more": "Checked against “{scope}” and {count} more",
} as const satisfies Record<string, string>;
