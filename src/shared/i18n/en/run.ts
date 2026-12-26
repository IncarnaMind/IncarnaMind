export const messages = {
  "run.notChecked.cost-cap": "not checked: cost cap",
  "run.notChecked.plan-limit": "not checked: plan limit",
  "run.stopped.cancelled": "Stopped",

  "run.stopped.cost-cap": "Nothing was sent: this could go over your monthly cap",
  "run.stopped.plan-limit": "Plan limit reached",
  "run.stopped.tryAfter": "Try again after {time}",
} as const satisfies Record<string, string>;
