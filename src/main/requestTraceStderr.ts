import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { MAX_TRACE_DATA_BYTES } from "../core/agents/requestTrace";
import { REDACTED } from "../core/redact";

const KEY_ENDING = "PRIVATE KEY-----";
const KEY_PART = /-----BEGIN |-----END |PRIVATE KEY-----/g;

function privateKeyBoundary(found: (opening: boolean) => void) {
  let tail = "";
  let opening: boolean | undefined;
  function scan(text: string, endOfLine: boolean) {
    const input = tail + text;
    // Only an incomplete delimiter needs to survive the next chunk.
    const limit = endOfLine ? input.length : Math.max(0, input.length - KEY_ENDING.length + 1);
    let cursor = 0;
    for (const part of input.matchAll(KEY_PART)) {
      if (part.index >= limit) break;
      if (/[^A-Z ]/.test(input.slice(cursor, part.index))) opening = undefined;
      if (part[0] === KEY_ENDING) {
        if (opening !== undefined) found(opening);
        opening = undefined;
      } else {
        opening = part[0] === "-----BEGIN ";
      }
      cursor = part.index + part[0].length;
    }
    if (endOfLine || /[^A-Z ]/.test(input.slice(cursor, limit))) opening = undefined;
    tail = input.slice(Math.max(cursor, limit));
  }
  return scan;
}

export function recordStderr(stderr: Readable, record: (line: string) => void) {
  const decode = new StringDecoder("utf8");
  let line = "";
  let bytes = 0;
  let clipped = false;
  let inKey = false;
  let keyLine = false;
  let opened = false;
  const scan = privateKeyBoundary((opening) => {
    keyLine = true;
    opened ||= opening;
    inKey = opening;
  });
  function piece(text: string, endOfLine: boolean) {
    scan(text, endOfLine);
    if (!clipped) {
      bytes += Buffer.byteLength(text);
      clipped = bytes > MAX_TRACE_DATA_BYTES;
      // A partial line could retain the start of an unrecognizable credential.
      line = clipped ? "" : line + text;
    }
    if (!endOfLine) return;
    if (opened) record(REDACTED);
    else if (!keyLine) record(clipped ? "[truncated]" : line.replace(/\r$/, ""));
    line = "";
    bytes = 0;
    clipped = false;
    keyLine = inKey;
    opened = false;
  }
  function data(chunk: Buffer | string) {
    const lines = (typeof chunk === "string" ? chunk : decode.write(chunk)).split("\n");
    const last = lines.pop() ?? "";
    for (const complete of lines) piece(complete, true);
    piece(last, false);
  }
  const end = () => {
    stderr.off("data", data);
    stderr.off("end", end);
    const rest = decode.end();
    if (bytes || rest) piece(rest, true);
  };
  stderr.on("data", data);
  stderr.once("end", end);
  return end;
}
