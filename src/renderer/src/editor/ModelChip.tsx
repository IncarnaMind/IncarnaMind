import type * as Y from "yjs";
import { useModelInUse } from "../modelInUse";
import { useAppStore } from "../store";

/** The model a run in the Mind uses: the one in use, else the default the composer shows. */
export function useRunModel(doc: Y.Doc | null): {
  providerId: string | null;
  modelId: string | null;
} {
  const inUse = useModelInUse(doc);
  const providerId = useAppStore((state) =>
    state.chatReadiness?.ready ? state.chatReadiness.provider.id : null,
  );
  const modelId = useAppStore((state) =>
    state.chatReadiness?.ready ? state.chatReadiness.modelId : null,
  );
  return inUse ?? { providerId, modelId };
}
