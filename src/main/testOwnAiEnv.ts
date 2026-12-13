/** Test-only own-AI CLI override commands read from the environment in `--mode test` builds. */
export interface TestOwnAiCommands {
  command?: string;
  codexCommand?: string;
  opencodeCommand?: string;
  qwenCommand?: string;
  kimiCommand?: string;
  antigravityCommand?: string;
  geminiCommand?: string;
  gooseCommand?: string;
  customAcp?: boolean;
}

export function readTestOwnAiCommands(
  env: Readonly<Record<string, string | undefined>>,
): TestOwnAiCommands {
  return {
    ...(env.INCARNAMIND_TEST_OWN_AI && { command: env.INCARNAMIND_TEST_OWN_AI }),
    ...(env.INCARNAMIND_TEST_OWN_CODEX && { codexCommand: env.INCARNAMIND_TEST_OWN_CODEX }),
    ...(env.INCARNAMIND_TEST_OWN_OPENCODE && {
      opencodeCommand: env.INCARNAMIND_TEST_OWN_OPENCODE,
    }),
    ...(env.INCARNAMIND_TEST_OWN_QWEN && { qwenCommand: env.INCARNAMIND_TEST_OWN_QWEN }),
    ...(env.INCARNAMIND_TEST_OWN_KIMI && { kimiCommand: env.INCARNAMIND_TEST_OWN_KIMI }),
    ...(env.INCARNAMIND_TEST_OWN_ANTIGRAVITY && {
      antigravityCommand: env.INCARNAMIND_TEST_OWN_ANTIGRAVITY,
    }),
    ...(env.INCARNAMIND_TEST_OWN_GEMINI && { geminiCommand: env.INCARNAMIND_TEST_OWN_GEMINI }),
    ...(env.INCARNAMIND_TEST_OWN_GOOSE && { gooseCommand: env.INCARNAMIND_TEST_OWN_GOOSE }),
    ...(env.INCARNAMIND_TEST_CUSTOM_ACP === "1" && { customAcp: true }),
  };
}

export const hasTestOwnAiCommand = (commands: TestOwnAiCommands): boolean =>
  Object.values(commands).some((value) => Boolean(value));

export function wrapTestMeetingSummaryAgent<T extends { client: "codex" | "claude-code" }, R>(
  base: (request: T & { command?: string }) => R,
  commands: TestOwnAiCommands,
): (request: T) => R {
  if (!commands.command && !commands.codexCommand) return base;
  return (request) =>
    base({
      ...request,
      command: request.client === "codex" ? commands.codexCommand : commands.command,
    });
}
