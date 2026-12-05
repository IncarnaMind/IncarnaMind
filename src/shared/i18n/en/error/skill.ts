export const messages = {
  "error.skill.builtInName": "A built-in Skill is named “{name}”. Rename yours in its SKILL.md.",
  "error.skill.notFound": "That Skill doesn’t exist or has been removed.",
  "error.skill.previewExpired": "That Skill preview has expired: choose the Skill again.",
} as const satisfies Record<string, string>;
