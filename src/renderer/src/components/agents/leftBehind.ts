import type { LeftBehind } from "./AllAgentsActions";

/**
 * What each Disconnect left, by the app that had it: the Skills the User changed, and the settings
 * files whose entry it couldn't take out.
 */
export const leftBehindBy = (left: readonly LeftBehind[]) =>
  left.flatMap((each) => [
    ...(each.left.skillsLeft.length > 0
      ? [
          {
            agent: each.agent,
            paths: each.left.skillsLeft.map((skill) => skill.shown),
            words: "agents.settings.skillLeft" as const,
          },
        ]
      : []),
    ...(each.left.settingsLeft
      ? [
          {
            agent: each.agent,
            paths: each.left.settingsLeft.map((file) => file.shown),
            words: "agents.settings.settingsLeft" as const,
          },
        ]
      : []),
  ]);
