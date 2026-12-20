import { createHandedFileTool } from "../handedFiles";
import type { AccessStage4 } from "./base";
import type { createCallFormat } from "./callFormat";
import { CHECK_WAIT_MS } from "./constants";
import type { AgentAccess } from "./interface";
import type { createNotePaging } from "./notePaging";
import { reachedFolders } from "./reach";
import type { createAccessScope } from "./scope";

export function createAccessHandedTool(
  base: AccessStage4,
  callFormatMod: ReturnType<typeof createCallFormat>,
  scopeMod: ReturnType<typeof createAccessScope>,
  notePagingMod: ReturnType<typeof createNotePaging>,
) {
  const { bound, call, deps, grant, opened, pairingId, t } = base;
  const conversationFiles = grant?.kind === "conversation" && grant.conversationFiles === true;
  const { fitResult, notStopped } = callFormatMod;
  const { scopeOf } = scopeMod;
  const { placeToWriteIn, reaches } = notePagingMod;
  const handedFileTool = createHandedFileTool({
    bound,
    deps,
    t,
    call,
    notStopped,
    reached: (pairing) => reachedFolders(deps, pairing),
    again: () => deps.admit(pairingId),
    documentsIn: (pairing) => new Set(scopeOf(pairing, undefined)),
    noteReached: (pairing, mindId) => {
      const mind =
        deps.minds().find((each) => each.id === mindId) ?? deps.fileCheckTarget?.(mindId);
      return mind !== undefined && reaches(pairing, mind);
    },
    placeToWriteIn,
    waitMs: deps.checkWaitMs ?? CHECK_WAIT_MS,
    within: grant?.kind === "conversation" ? (grant.front.folder ?? "") : null,
    ...(conversationFiles && {
      libraryDir: () => grant.libraryDir?.() ?? null,
    }),
    onHandedFile: (kind) =>
      deps.onHandedFile?.(
        kind,
        grant?.kind === "conversation" ? "note_conversation" : "outside_agent",
      ),
    onHandedFix: (fileId, mindId, versionKey) => {
      const askedMindId =
        grant?.kind === "conversation"
          ? grant.front.fixAsk === true
            ? grant.front.mindId
            : null
          : (deps.fixAskMindOf?.(pairingId) ?? null);
      const fromFixAsk =
        askedMindId !== null &&
        ((mindId !== null && askedMindId === mindId) ||
          deps.handedFileOfMind?.(askedMindId) === fileId);
      if (fromFixAsk) deps.onFixAskLanded?.(`handed:${versionKey}`);
    },
  });
  const methods: Pick<AgentAccess, "handOverFile"> & ThisType<AgentAccess> = {
    async handOverFile(input) {
      const handed = await handedFileTool.handOverFile(input);
      if (handed.mindId !== null) opened({ kind: "mind", mindId: handed.mindId });
      return fitResult(handed);
    },
  };
  return { handedFileTool, ...methods };
}
