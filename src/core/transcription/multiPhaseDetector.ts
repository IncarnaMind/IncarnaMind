import { MEETING_SAMPLE_RATE } from "../adapters";
import { SPEECH_PAD_MS, type VoiceDetector } from "./speech";

const SILERO_WINDOW = 512;
const DEFAULT_BACKUP_PHASES = [
  Math.round(SILERO_WINDOW / 3),
  Math.round((2 * SILERO_WINDOW) / 3),
] as const;
const DEFAULT_MIN_EARLIER_SAMPLES = Math.round((SPEECH_PAD_MS * MEETING_SAMPLE_RATE) / 1000);
const KEPT_SAMPLES = 30 * MEETING_SAMPLE_RATE;
/**
 * Worst-case samples a sherpa-onnx stretch can start before `activeStart`: its internal lookback
 * (~1152 samples), up to one unfilled wrapper window (511), and one `feedSlice` step (512),
 * rounded up to whole windows (#4843).
 */
const ACTIVE_START_LOOKBACK_WINDOWS = 5;

interface Stretch {
  start: number;
  samples: Float32Array;
}

const endOf = (stretch: Stretch) => stretch.start + stretch.samples.length;

function mergeStretches(stretches: readonly Stretch[]): Stretch {
  const first = stretches[0] as Stretch;
  let start = first.start;
  let end = endOf(first);
  for (const stretch of stretches.slice(1)) {
    start = Math.min(start, stretch.start);
    end = Math.max(end, endOf(stretch));
  }
  const samples = new Float32Array(end - start);
  for (const stretch of stretches) {
    samples.set(stretch.samples, stretch.start - start);
  }
  return { start, samples };
}

function createSampleHistory(maxSamples: number) {
  const chunks: Float32Array[] = [];
  let from = 0;
  let length = 0;

  return {
    push(samples: Float32Array) {
      if (samples.length === 0) return;
      chunks.push(samples.slice());
      length += samples.length;
      while (chunks.length > 1 && length - (chunks[0] as Float32Array).length >= maxSamples) {
        const dropped = chunks.shift() as Float32Array;
        from += dropped.length;
        length -= dropped.length;
      }
    },
    start: () => from,
    slice(start: number, end: number): Float32Array {
      const clampedStart = Math.max(from, start);
      const clampedEnd = Math.min(from + length, end);
      if (clampedEnd <= clampedStart) return new Float32Array(0);
      const out = new Float32Array(clampedEnd - clampedStart);
      let at = from;
      let written = 0;
      for (const chunk of chunks) {
        const chunkEnd = at + chunk.length;
        if (chunkEnd > clampedStart && at < clampedEnd) {
          const part = chunk.subarray(
            Math.max(0, clampedStart - at),
            Math.min(chunk.length, clampedEnd - at),
          );
          out.set(part, written);
          written += part.length;
        }
        at = chunkEnd;
      }
      return out;
    },
  };
}

function prependPrefix(
  primary: Stretch,
  backups: readonly Stretch[],
  history: ReturnType<typeof createSampleHistory>,
  earlierStart: number,
): Stretch {
  const out = new Float32Array(endOf(primary) - earlierStart);
  const prefixEnd = primary.start;
  const fromHistory = history.slice(earlierStart, prefixEnd);
  if (fromHistory.length > 0) {
    const historyStart = Math.max(earlierStart, history.start());
    out.set(fromHistory, historyStart - earlierStart);
  }
  for (const stretch of backups) {
    const from = Math.max(earlierStart, stretch.start);
    const to = Math.min(prefixEnd, endOf(stretch));
    if (to <= from) continue;
    out.set(
      stretch.samples.subarray(from - stretch.start, to - stretch.start),
      from - earlierStart,
    );
  }
  out.set(primary.samples, primary.start - earlierStart);
  return { start: earlierStart, samples: out };
}

/**
 * Runs backup detectors shifted by `backupOffsets` samples alongside the primary (offset 0)
 * detector so a short first word after silence is caught regardless of window phase (#4520).
 * Keeps the primary detector's stretch unchanged and releases it without waiting on active
 * backups, extending its start only when a backup opens more than `minEarlierSamples` earlier
 * or emitting a standalone stretch the primary missed entirely.
 */
export function withBackupPhases(
  make: () => VoiceDetector,
  backupOffsets: readonly number[] = DEFAULT_BACKUP_PHASES,
  minEarlierSamples = DEFAULT_MIN_EARLIER_SAMPLES,
  windowSize = SILERO_WINDOW,
): VoiceDetector {
  const offsets = [0, ...backupOffsets];
  const detectors = offsets.map(() => make());
  const skips = [...offsets];
  const activeStart: (number | null)[] = offsets.map(() => null);
  const absorbedActive: boolean[] = offsets.map(() => false);
  const primaryEnded: Stretch[] = [];
  const backupEnded: Stretch[][] = backupOffsets.map(() => []);
  const history = createSampleHistory(KEPT_SAMPLES);
  let received = 0;
  let emittedEnd = 0;
  let flushed = false;

  const collect = () => {
    const primaryDetector = detectors[0] as VoiceDetector;
    for (let found = primaryDetector.next(); found; found = primaryDetector.next()) {
      primaryEnded.push(found);
    }
    for (let i = 1; i < detectors.length; i++) {
      const detector = detectors[i] as VoiceDetector;
      const offset = offsets[i] as number;
      const list = backupEnded[i - 1] as Stretch[];
      for (let found = detector.next(); found; found = detector.next()) {
        const start = found.start + offset;
        if (start <= emittedEnd) continue;
        list.push({ start, samples: found.samples });
      }
    }
  };

  const anyUnabsorbedBackupActiveBefore = (limit: number) => {
    for (let i = 1; i < detectors.length; i++) {
      if (detectors[i]?.speaking() && !absorbedActive[i] && (activeStart[i] ?? 0) <= limit) {
        return true;
      }
    }
    return false;
  };

  const absorbActiveUpTo = (limit: number) => {
    for (let i = 1; i < detectors.length; i++) {
      const since = activeStart[i];
      if (detectors[i]?.speaking() && typeof since === "number" && since <= limit) {
        absorbedActive[i] = true;
      }
    }
  };

  const earliestBackup = (): Stretch | undefined => {
    let best: Stretch | undefined;
    for (const list of backupEnded) {
      const head = list[0];
      if (head && (!best || head.start < best.start)) best = head;
    }
    return best;
  };

  const connectedBackupEnd = (initialEnd: number): number => {
    let limit = initialEnd;
    let grew = true;
    while (grew) {
      grew = false;
      for (const list of backupEnded) {
        for (const item of list) {
          if (item.start <= limit && endOf(item) > limit) {
            limit = endOf(item);
            grew = true;
          }
        }
      }
    }
    return limit;
  };

  const takeBackupsUpTo = (limit: number): Stretch[] => {
    const taken: Stretch[] = [];
    for (const list of backupEnded) {
      while (list[0] && list[0].start <= limit) {
        taken.push(list.shift() as Stretch);
      }
    }
    return taken;
  };

  const feedSlice = (slice: Float32Array) => {
    received += slice.length;
    for (let i = 0; i < detectors.length; i++) {
      const detector = detectors[i] as VoiceDetector;
      const skip = skips[i] as number;
      const later = slice.subarray(Math.min(skip, slice.length));
      skips[i] = skip - (slice.length - later.length);
      if (later.length > 0) detector.accept(later);
      if (i === 0) continue;
      if (detector.speaking()) {
        activeStart[i] ??= Math.max(0, received - 2 * windowSize - (offsets[i] as number));
      } else {
        activeStart[i] = null;
        absorbedActive[i] = false;
      }
    }
  };

  return {
    accept(samples) {
      history.push(samples);
      for (let at = 0; at < samples.length; at += windowSize) {
        feedSlice(samples.subarray(at, Math.min(samples.length, at + windowSize)));
      }
    },

    speaking() {
      if (detectors[0]?.speaking() || primaryEnded.length > 0) return true;
      for (let i = 1; i < detectors.length; i++) {
        const since = activeStart[i];
        if (
          detectors[i]?.speaking() &&
          !absorbedActive[i] &&
          typeof since === "number" &&
          received - since > minEarlierSamples
        ) {
          return true;
        }
      }
      return false;
    },

    speechStart() {
      let best: number | null = null;
      const backup = earliestBackup();
      if (backup) best = Math.max(emittedEnd, backup.start);
      for (let i = 1; i < detectors.length; i++) {
        const since = activeStart[i];
        if (detectors[i]?.speaking() && !absorbedActive[i] && typeof since === "number") {
          const at = Math.max(emittedEnd, since - ACTIVE_START_LOOKBACK_WINDOWS * windowSize);
          best = best === null ? at : Math.min(best, at);
        }
      }
      return best;
    },

    next() {
      collect();
      const primary = primaryEnded[0];
      const backup = earliestBackup();
      if (!primary && !backup) return null;

      if (backup) {
        const clusterEnd = connectedBackupEnd(endOf(backup));
        if (!primary) {
          // Hold a standalone backup stretch while the primary detector is speaking: sherpa-onnx
          // starts stretches earlier than its first speaking() window, so releasing while primary
          // is active can overlap the primary stretch that follows (#4520).
          if (
            !flushed &&
            (detectors[0]?.speaking() || anyUnabsorbedBackupActiveBefore(clusterEnd))
          ) {
            return null;
          }
          const merged = mergeStretches(takeBackupsUpTo(clusterEnd));
          emittedEnd = Math.max(emittedEnd, endOf(merged));
          absorbActiveUpTo(emittedEnd);
          return merged;
        }
        if (clusterEnd < primary.start && !anyUnabsorbedBackupActiveBefore(clusterEnd)) {
          const merged = mergeStretches(takeBackupsUpTo(clusterEnd));
          emittedEnd = Math.max(emittedEnd, endOf(merged));
          absorbActiveUpTo(emittedEnd);
          return merged;
        }
      }

      if (!primary) return null;
      primaryEnded.shift();
      const primaryEnd = endOf(primary);
      const absorbed = takeBackupsUpTo(primaryEnd);
      let earlierStart = primary.start;
      for (const stretch of absorbed) {
        if (stretch.start < earlierStart) earlierStart = stretch.start;
      }
      for (let i = 1; i < detectors.length; i++) {
        const since = activeStart[i];
        if (
          detectors[i]?.speaking() &&
          !absorbedActive[i] &&
          typeof since === "number" &&
          since <= primaryEnd &&
          since < earlierStart
        ) {
          earlierStart = since;
        }
      }
      const floor = Math.max(
        emittedEnd,
        absorbed.reduce((min, stretch) => Math.min(min, stretch.start), history.start()),
      );
      earlierStart = Math.max(earlierStart, floor);
      emittedEnd = Math.max(emittedEnd, primaryEnd);
      absorbActiveUpTo(emittedEnd);
      if (primary.start - earlierStart > minEarlierSamples) {
        return prependPrefix(primary, absorbed, history, earlierStart);
      }
      return primary;
    },

    flush() {
      for (const detector of detectors) detector.flush();
      flushed = true;
    },
  };
}
