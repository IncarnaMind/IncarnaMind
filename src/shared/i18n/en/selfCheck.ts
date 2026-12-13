export const messages = {
  "selfCheck.changeCap": "Change the cap",
  "selfCheck.checkedOnly": "Checked {checked} sentences",
  "selfCheck.checkedOnly.one": "Checked 1 sentence",
  "selfCheck.checking": "Checking: {count} of {total} sentences done",
  "selfCheck.checking.one": "Checking: {count} of 1 sentence done",
  "selfCheck.consentRevoked":
    "{count} sentences couldn’t be checked: you turned off sending to this service",
  "selfCheck.consentRevoked.one":
    "1 sentence couldn’t be checked: you turned off sending to this service",
  "selfCheck.consentWidened":
    "{count} sentences couldn’t be checked: checks now send more than when you allowed them",
  "selfCheck.consentWidened.one":
    "1 sentence couldn’t be checked: checks now send more than when you allowed them",
  "selfCheck.costCap": "{count} sentences couldn’t be checked: spending cap reached",
  "selfCheck.costCap.one": "1 sentence couldn’t be checked: spending cap reached",
  "selfCheck.failed": "{count} sentences couldn’t be checked",
  "selfCheck.failed.one": "1 sentence couldn’t be checked",
  "selfCheck.leftPart": "{left} sentences not checked yet",
  "selfCheck.leftPart.one": "1 sentence not checked yet",
  "selfCheck.localMode": "{count} sentences couldn’t be checked: everything stays on this computer",
  "selfCheck.localMode.one": "1 sentence couldn’t be checked: everything stays on this computer",
  "selfCheck.look": "{count} need a look",
  "selfCheck.look.one": "1 needs a look",
  "selfCheck.planLimit": "{count} sentences couldn’t be checked: plan limit reached",
  "selfCheck.planLimit.one": "1 sentence couldn’t be checked: plan limit reached",
  "selfCheck.resumesAt": "Resumes at {time}",
  "selfCheck.show": "Show",
  "selfCheck.stopped": "Stopped, {count} not checked yet",
  "selfCheck.stopped.one": "Stopped, 1 not checked yet",
  "selfCheck.waiting": "Waiting to check",
} as const satisfies Record<string, string>;
