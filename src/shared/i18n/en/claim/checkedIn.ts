export const messages = {
  "claim.checkedIn": "Checked against “{scope}”",
  "claim.checkedIn.citations": "Checked against its Citations in “{document}”",
  "claim.checkedIn.citations.more":
    "Checked against its Citations in “{document}” and {count} more",
  "claim.checkedIn.more": "Checked against “{scope}” and {count} more",
  "claim.checkedIn.notRead": "“{name}” wasn’t read",
  "claim.checkedIn.notRead.more": "“{name}” and {count} more weren’t read",
} as const satisfies Record<string, string>;
