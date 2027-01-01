import { createContext, useContext, useEffect, useState } from "react";
import { messageOf } from "../../../shared/errorMessage";
import { logCaught } from "../errorLog";
import { loadDocumentBytes, MissingDocumentError, TooLargeDocumentError } from "./documentBytes";

/** When set, document viewers render these bytes read-only instead of reading the live file (#4171). */
export const VersionBytesContext = createContext<{
  key: string;
  contentHash: string;
  bytes: Uint8Array;
} | null>(null);

/** Returns the historical content hash when viewing an earlier version read-only, or null for current. */
export const useVersionContentHash = (): string | null =>
  useContext(VersionBytesContext)?.contentHash ?? null;

/** A Document's file, read for a view and made into what it shows. */
export type LoadedFile<T> =
  | { kind: "loading" }
  | { kind: "ready"; value: T }
  | { kind: "missing" }
  | { kind: "too-large" }
  | { kind: "failed"; message: string };

/**
 * Reads a Document's file from the main process and turns its bytes into what
 * a view shows (`read`, which may throw): read again when the Document changes,
 * as `version` (its contentHash) says, or at `reload`, as Retry asks.
 */
export function useDocumentFile<T>(
  documentId: string,
  version: string,
  read: (bytes: Uint8Array) => Promise<T> | T,
): { loaded: LoadedFile<T>; reload(): void; readOnly: boolean; versionHash: string | null } {
  const override = useContext(VersionBytesContext);
  const [loaded, setLoaded] = useState<LoadedFile<T>>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `read` is fixed per view
  useEffect(() => {
    const controller = new AbortController();
    setLoaded({ kind: "loading" });
    const bytesPromise = override
      ? Promise.resolve(override.bytes)
      : loadDocumentBytes(documentId, controller.signal);
    bytesPromise
      .then(async (bytes) => {
        const value = await read(bytes);
        if (!controller.signal.aborted) setLoaded({ kind: "ready", value });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof MissingDocumentError) setLoaded({ kind: "missing" });
        else if (error instanceof TooLargeDocumentError) setLoaded({ kind: "too-large" });
        else {
          logCaught(error, "viewer.loadDocument");
          setLoaded({ kind: "failed", message: messageOf(error) });
        }
      });
    return () => controller.abort();
  }, [documentId, version, attempt, override?.key]);
  return {
    loaded,
    reload: () => setAttempt((count) => count + 1),
    readOnly: override !== null,
    versionHash: override?.contentHash ?? null,
  };
}
