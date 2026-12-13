import { dirname, resolve } from "node:path";
import { object, processes, readJsonLines } from "./agentCommand";
import { APP_SERVER_ARGS, appServerWriter, initializeParams } from "./codexAppServer";
import { keptBytes } from "./keptBytes";

const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Whether Codex answered that it has no thread `id`, as Codex 0.170 words it: "no rollout found"
 * to `thread/resume` and `thread/delete`, "thread not loaded" to `thread/read`. Any other error,
 * an unknown method's (-32601) among them, says nothing of the thread.
 */
export function missingThread(error: unknown, id: string | null): boolean {
  const { code, message } = object(error);
  return (
    id !== null &&
    code === -32600 &&
    (message === `no rollout found for thread id ${id}` || message === `thread not loaded: ${id}`)
  );
}

/** Whether a thread's folder, as Codex keeps it, is the conversation's own. */
export const ownFolder = (cwd: string, folders: readonly string[]) =>
  cwd !== "" && folders.some((folder) => resolve(folder) === resolve(cwd));

/**
 * Deletes the threads Codex keeps a conversation as, by their ids, through its app-server: true
 * when Codex deleted each, or had none of them. A thread Codex keeps of another folder than the
 * conversation's `folders` is never deleted: it isn't the conversation's.
 */
export async function deleteCodexThreads(
  path: string,
  threads: readonly string[],
  folders: readonly string[],
  signal: AbortSignal,
): Promise<boolean> {
  if (threads.length === 0) return true;
  const child = await processes.spawn(
    path,
    [...APP_SERVER_ARGS, "-c", "check_for_update_on_startup=false"],
    { cwd: dirname(folders[0] ?? ""), processGroup: true },
  );
  let rpc: ReturnType<typeof appServerWriter<boolean>> | null = null;
  let left = threads.length;
  let all = true;
  const settled = (deleted: boolean) => {
    if (!deleted) all = false;
    left--;
    return left === 0 ? all : undefined;
  };
  return readJsonLines<boolean>(child, {
    agent: "Codex",
    signal,
    kept: keptBytes(1024 * 1024),
    lineMaxBytes: 8 * 1024 * 1024,
    begin(stdin) {
      rpc = appServerWriter<boolean>(stdin);
      const writer = rpc;
      writer.request("initialize", initializeParams("incarnamind"), (message) => {
        if (message.error !== undefined) throw new Error("Codex didn't take the handshake.");
        writer.notify("initialized");
        for (const threadId of threads) {
          writer.request("thread/read", { threadId }, (read) => {
            if (read.error !== undefined) return settled(missingThread(read.error, threadId));
            const cwd = text(object(object(read.result).thread).cwd);
            if (!ownFolder(cwd, folders)) {
              console.warn(
                "A conversation's thread in Codex was of another folder, so it was kept.",
              );
              return settled(true);
            }
            writer.request("thread/delete", { threadId }, (deleted) =>
              settled(deleted.error === undefined || missingThread(deleted.error, threadId)),
            );
            return undefined;
          });
        }
        return undefined;
      });
    },
    onMessage(message) {
      if ("method" in message && "id" in message) {
        rpc?.unsupported(message.id, text(message.method));
        return undefined;
      }
      return rpc?.answered(message)?.value;
    },
  });
}
