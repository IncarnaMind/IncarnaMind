/**
 * A transcription service that hears which words were said (#5203), speaking Soniox's messages: a
 * word is final a moment after it was said, a pause ends the utterance, and it does what services
 * do: refuses, lags, goes quiet, closes, and can't be reached.
 */
import { MEETING_SAMPLE_RATE } from "../../../src/core/adapters";
import type { CloudConnect } from "../../../src/core/transcription/cloud/socket";
import type { Reading } from "./engine";
import { lineOf, WORD, WORD_SOUND, type Word, wordsIn } from "./speech";

/** A word's text is final this long after it was said. */
const FINAL_MS = 1500;
/** A pause this long ends an utterance. */
const PAUSE_MS = 700;
/** The service reads what it has this often. */
const EVERY = MEETING_SAMPLE_RATE / 2;
/** The most it goes back to when it reads: a word and the quiet around it. */
const KEPT = MEETING_SAMPLE_RATE;

const msOf = (samples: number) => Math.round((samples * 1000) / MEETING_SAMPLE_RATE);

export interface Service {
  /** How long its answers take. */
  lagMs: number;
  /** What it answers a new connection with instead of taking it: Soniox's error code. */
  refuses: number | null;
  /** No connection can be made, and those open are gone without a word. */
  away: boolean;
  /** It takes the audio and answers nothing. */
  quiet: boolean;
  /** It sends each line twice. */
  repeats: boolean;
  /** The User keeps everything on this computer from now on. */
  barred: boolean;
  /** Closes every connection, as a service that restarts does. */
  close(code: number): void;
  /** How much audio it was sent, in samples. */
  sent: number;
}

export function hearingService(words: readonly Word[], readings: Reading[]) {
  const closers = new Set<(code: number) => void>();
  const service: Service = {
    lagMs: 200,
    refuses: null,
    away: false,
    quiet: false,
    repeats: false,
    barred: false,
    close: (code) => {
      for (const closer of [...closers]) closer(code);
    },
    sent: 0,
  };

  const connect: CloudConnect = (_url, _key, events) => {
    let open = true;
    /** Its answers come in order, whatever each took. */
    const answers: { dueAt: number; text: string }[] = [];
    let sending = false;
    const deliver = () => {
      sending = false;
      if (!open || service.away) return;
      while (!service.quiet && answers[0] && answers[0].dueAt <= Date.now()) {
        events.message((answers.shift() as { text: string }).text);
        if (!open) return;
      }
      wait();
    };
    const wait = () => {
      if (sending || !answers[0]) return;
      sending = true;
      setTimeout(deliver, Math.max(service.quiet ? 500 : 1, answers[0].dueAt - Date.now()));
    };
    const close = (code: number) => {
      if (!open) return;
      open = false;
      closers.delete(close);
      events.closed(code);
    };
    const answer = (message: object) => {
      answers.push({ dueAt: Date.now() + service.lagMs, text: JSON.stringify(message) });
      wait();
    };

    /** The audio not read yet, and where it starts in the stream. */
    let held = new Float32Array(0);
    let from = 0;
    let read = 0;
    /** Words heard and not final yet, then those of the utterance already final. */
    const pending: { word: Word; at: number }[] = [];
    let utterance: Word[] = [];
    /** Its final words, as they were sent. */
    let line: object[] = [];
    let lastEnd = 0;
    let newest = 0;

    function listen(ending: boolean): void {
      const position = from + held.length;
      if (!ending && position - read < EVERY) return;
      read = position;
      for (const { id, at } of wordsIn(held)) {
        const word = words[id];
        const start = from + at;
        // One still being said is heard whole next time.
        if (!word || start < newest || start + WORD_SOUND > position) continue;
        pending.push({ word, at: start });
        newest = start + WORD_SOUND / 2;
      }
      const cut = Math.max(0, held.length - KEPT);
      held = held.slice(cut);
      from += cut;

      const tokens: object[] = [];
      const end = () => {
        if (utterance.length === 0) return;
        utterance = [];
        tokens.push({ text: "<end>", is_final: true });
        if (service.repeats) tokens.push(...line, { text: "<end>", is_final: true });
        line = [];
      };
      const tokenOf = ({ word, at }: { word: Word; at: number }, final: boolean) => {
        const before = utterance.at(-1);
        const joined = before && lineOf([before.text, word.text]) !== before.text + word.text;
        return {
          text: joined ? ` ${word.text}` : word.text,
          start_ms: msOf(at),
          end_ms: msOf(at + WORD_SOUND),
          speaker: "1",
          is_final: final,
        };
      };
      while (pending[0] && (ending || msOf(position - pending[0].at) > FINAL_MS)) {
        const next = pending.shift() as { word: Word; at: number };
        if (msOf(next.at - lastEnd) > PAUSE_MS) end();
        const token = tokenOf(next, true);
        tokens.push(token);
        line.push(token);
        if (utterance.length === 0) readings.push(utterance);
        utterance.push(next.word);
        lastEnd = next.at + WORD_SOUND;
      }
      if (ending || (pending.length === 0 && msOf(position - lastEnd) > FINAL_MS)) end();
      const [first] = pending;
      answer({
        tokens: [...tokens, ...pending.map((each) => tokenOf(each, false))],
        // It hasn't read a word that is still being said.
        final_audio_proc_ms: msOf(
          first ? first.at : Math.max(0, lastEnd, position - (ending ? 0 : WORD)),
        ),
        total_audio_proc_ms: msOf(position),
      });
    }

    if (service.away) {
      setTimeout(() => close(1006), 1000);
    } else {
      closers.add(close);
      setTimeout(() => {
        if (!open) return;
        events.open();
        const refused = service.refuses;
        if (refused !== null) answer({ error_code: refused });
      }, 100);
    }
    return {
      send(data) {
        if (!open) return;
        if (typeof data !== "string") {
          const bytes = Uint8Array.from(data);
          const samples = new Int16Array(bytes.buffer);
          service.sent += samples.length;
          const more = new Float32Array(held.length + samples.length);
          more.set(held);
          for (let i = 0; i < samples.length; i++) {
            more[held.length + i] = (samples[i] ?? 0) / 32_768;
          }
          held = more;
          listen(false);
        } else if (data === "") {
          listen(true);
          answer({ finished: true });
        }
      },
      close() {
        open = false;
        closers.delete(close);
      },
    };
  };
  return { service, connect };
}
