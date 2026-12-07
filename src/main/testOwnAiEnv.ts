/** Test-only own-AI CLI override commands read from the environment in `--mode test` builds. */
export interface TestOwnAiCommands {
  command?: string;
  codexCommand?: string;
  opencodeCommand?: string;
  qwenCommand?: string;
  kimiCommand?: string;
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
  };
}

export const hasTestOwnAiCommand = (commands: TestOwnAiCommands): boolean =>
  Object.values(commands).some((value) => Boolean(value));
