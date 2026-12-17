import type { OwnAiEnd } from "../core/adapters";
import type { appServerWriter } from "./codexAppServer";
import type { CodexConversation, CodexWarmServerHandle } from "./codexConversation";
import { isCodexCustomProviderReply } from "./ownAiPersistedPreflight";

/**
 * Finishes Codex's `initialize` once its version passed: on a kept preflight pass it first reads
 * the config, so a custom provider keeps the server out of the pool, then tells the run its
 * version was verified (#4213).
 */
export function finishCodexInitialize(
  writer: ReturnType<typeof appServerWriter<OwnAiEnd>>,
  warm: CodexWarmServerHandle | null | undefined,
  reported: string,
  run: Pick<CodexConversation, "verifyInitializeVersion" | "onInitializeVerified">,
  environment: Readonly<Record<string, string | undefined>>,
  afterInit: () => void,
): void {
  const finish = (customProvider?: boolean) => {
    if (warm) {
      if (customProvider) warm.doNotPool = true;
      warm.initialized = true;
      warm.userAgent = reported;
    }
    if (customProvider !== undefined)
      run.onInitializeVerified?.({ version: reported, customProvider });
    afterInit();
  };
  if (!run.verifyInitializeVersion) {
    finish();
    return;
  }
  writer.request("config/read", {}, (reply) => {
    finish(reply.error === undefined && isCodexCustomProviderReply(reply.result, environment));
    return undefined;
  });
}
