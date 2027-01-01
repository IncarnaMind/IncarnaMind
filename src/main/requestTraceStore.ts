import { appendFile, lstat, mkdir, readdir, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/adapters";
import {
  MAX_TRACE_DATA_BYTES,
  type RequestTraceEvent,
  type RequestTraceStore,
} from "../core/agents/requestTrace";
import { REDACTED, redactSecrets } from "../core/redact";

const ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SECRET_FIELD =
  /(?:^|_)(?:access_key|api_key|authorization|cookie|credential|jwt|password|passwd|private_key|secret|secret_key|token)$/i;

const secretField = (key: string) =>
  SECRET_FIELD.test(key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replaceAll("-", "_"));

function traceData(data: unknown, secrets?: readonly string[]) {
  return JSON.stringify(data, function (this: { name?: unknown }, key, value: unknown) {
    if (
      secretField(key) ||
      (key === "value" && typeof this.name === "string" && secretField(this.name))
    ) {
      return REDACTED;
    }
    if (typeof value === "string") return redactSecrets(value, secrets);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
    let renamed = false;
    const entries = Object.entries(value);
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (!entry) continue;
      const safe = redactSecrets(entry[0], secrets);
      if (safe !== entry[0]) {
        renamed = true;
        entries[i] = [safe, entry[1]];
      }
    }
    return renamed ? Object.fromEntries(entries) : value;
  });
}

function clippedData(data: string): string {
  let fittingLength = 0;
  let maxLength = Math.min(data.length, MAX_TRACE_DATA_BYTES - 2);
  while (fittingLength < maxLength) {
    const length = Math.ceil((fittingLength + maxLength) / 2);
    if (Buffer.byteLength(JSON.stringify(data.slice(0, length))) <= MAX_TRACE_DATA_BYTES) {
      fittingLength = length;
    } else {
      maxLength = length - 1;
    }
  }
  return JSON.stringify(data.slice(0, fittingLength).replace(/[\uD800-\uDBFF]$/u, ""));
}

export function requestTraceLine(event: RequestTraceEvent, secrets?: readonly string[]): string {
  const { data, ...metadata } = event;
  const serialized = traceData(data, secrets);
  if (serialized === undefined) return `${JSON.stringify(metadata)}\n`;
  const truncated = Buffer.byteLength(serialized) > MAX_TRACE_DATA_BYTES;
  const header = JSON.stringify(truncated ? { ...metadata, truncated } : metadata).slice(0, -1);
  return `${header},"data":${truncated ? clippedData(serialized) : serialized}}\n`;
}

const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : "unknown";

async function sweep(directory: string, before: number, failed: (error: unknown) => void) {
  const filesIn = (folder: string) =>
    readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
      if (codeOf(error) !== "ENOENT") failed(error);
      return [];
    });
  const ignoreMissing = (error: unknown) => {
    if (codeOf(error) !== "ENOENT") failed(error);
  };
  async function sweepFolder(folder: string, includePairings: boolean) {
    for (const file of await filesIn(folder)) {
      if (includePairings && file.isDirectory() && ID.test(file.name)) {
        await sweepFolder(join(folder, file.name), false);
      }
      if (!file.isFile() || !file.name.endsWith(".jsonl") || !ID.test(file.name.slice(0, -6))) {
        continue;
      }
      const path = join(folder, file.name);
      try {
        if ((await stat(path)).mtimeMs < before) await rm(path, { force: true });
      } catch (error) {
        ignoreMissing(error);
      }
    }
    await rmdir(folder).catch((error: unknown) => {
      if (codeOf(error) !== "ENOTEMPTY" && codeOf(error) !== "EEXIST") ignoreMissing(error);
    });
  }
  for (const entry of await filesIn(directory)) {
    if (entry.isDirectory() && ID.test(entry.name)) {
      await sweepFolder(join(directory, entry.name), true);
    }
  }
}

/** Says that no file here is from before traces left out what tells of the program's own set-up. */
const KEPT_LIST_MARK = ".kept-list-1";

const entryAt = (path: string) =>
  lstat(path).catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  });

/**
 * Removes the traces of versions that kept a program's answers about itself whole, once: they can
 * hold the User's account and settings. One that can't be removed is tried again at the next start.
 */
async function removeUnlisted(directory: string, failed: (error: unknown) => void) {
  if ((await entryAt(directory))?.isSymbolicLink()) return;
  const mark = join(directory, KEPT_LIST_MARK);
  if (await entryAt(mark)) return;
  let left = false;
  await sweep(directory, Number.POSITIVE_INFINITY, (error) => {
    left = true;
    failed(error);
  });
  if (left) return;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(mark, "", { mode: 0o600 });
}

interface ConversationWrites {
  tail: Promise<unknown>;
  deleted: boolean;
}

export function createRequestTraceStore(
  dataDir: string,
  log: Logger,
  onWake?: (listener: () => Promise<void>) => void,
): RequestTraceStore {
  const directory = join(dataDir, "request-traces");
  let sweepFailed = false;
  const reportSweep = (error: unknown) => {
    if (sweepFailed) return;
    sweepFailed = true;
    log.warn("request.traceSweepFailed", { code: codeOf(error) });
  };
  let ready = removeUnlisted(directory, reportSweep)
    .catch(reportSweep)
    .then(() => sweep(directory, Date.now() - RETENTION_MS, reportSweep))
    .catch(reportSweep);
  const groups = new Map<string, ConversationWrites>();
  const disconnected = new Set<string>();
  let nextSweep = Date.now() + SWEEP_INTERVAL_MS;
  const sweepIfDue = () => {
    const now = Date.now();
    if (now < nextSweep) return;
    nextSweep = now + SWEEP_INTERVAL_MS;
    ready = Promise.all([ready, ...Array.from(groups.values(), (group) => group.tail)])
      .then(() => sweep(directory, now - RETENTION_MS, reportSweep))
      .catch(reportSweep);
    for (const group of groups.values()) group.tail = ready;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        sweepIfDue();
        schedule();
      },
      Math.max(0, nextSweep - Date.now()),
    );
    timer.unref();
  };
  schedule();
  onWake?.(() => {
    sweepIfDue();
    schedule();
    return ready;
  });
  const groupFor = (id: string) => {
    const existing = groups.get(id);
    if (existing) return existing;
    const group = { tail: ready, deleted: false };
    groups.set(id, group);
    return group;
  };
  return {
    open(conversationId, requestId, secrets, checkPairingId) {
      if (
        !ID.test(conversationId) ||
        !ID.test(requestId) ||
        (checkPairingId !== undefined && !ID.test(checkPairingId))
      ) {
        log.warn("request.traceWriteFailed", { code: "invalid-id" });
        return () => undefined;
      }
      const scope = join(directory, conversationId);
      const folder = checkPairingId ? join(scope, checkPairingId) : scope;
      const file = join(folder, `${requestId}.jsonl`);
      const group = groupFor(conversationId);
      const deleted = () =>
        group.deleted || (checkPairingId !== undefined && disconnected.has(checkPairingId));
      let batch: RequestTraceEvent[] = [];
      let scheduled = false;
      let failed = false;
      return (event) => {
        if (failed || deleted()) return;
        batch.push(event);
        if (scheduled) return;
        scheduled = true;
        const flush = group.tail.then(async () => {
          await new Promise<void>((resolve) => setImmediate(resolve));
          const events = batch;
          batch = [];
          scheduled = false;
          if (failed || deleted()) return;
          try {
            await mkdir(folder, { recursive: true, mode: 0o700 });
            await appendFile(
              file,
              events.map((event) => requestTraceLine(event, secrets)).join(""),
              { mode: 0o600 },
            );
          } catch (error) {
            failed = true;
            log.warn("request.traceWriteFailed", {
              conversationId,
              requestId,
              code: codeOf(error),
            });
          }
        });
        group.tail = flush;
      };
    },
    async remove(conversationId) {
      if (!ID.test(conversationId)) return false;
      const group = groupFor(conversationId);
      group.deleted = true;
      const removal = group.tail.then(() =>
        rm(join(directory, conversationId), { recursive: true, force: true, maxRetries: 3 }),
      );
      const settled = removal.catch(() => undefined);
      group.tail = settled;
      try {
        await removal;
        return true;
      } catch (error) {
        log.warn("request.traceDeleteFailed", { code: codeOf(error) });
        return false;
      } finally {
        if (group.tail === settled) groups.delete(conversationId);
      }
    },
    async removePairing(pairingId) {
      if (!ID.test(pairingId)) return;
      disconnected.add(pairingId);
      try {
        await Promise.all([ready, ...Array.from(groups.values(), (group) => group.tail)]);
        const entries = await readdir(directory, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && ID.test(entry.name)) {
            await rm(join(directory, entry.name, pairingId), {
              recursive: true,
              force: true,
              maxRetries: 3,
            });
          }
        }
      } catch (error) {
        if (codeOf(error) !== "ENOENT")
          log.warn("request.traceDeleteFailed", { code: codeOf(error) });
      }
    },
  };
}
