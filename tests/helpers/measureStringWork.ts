const STRING_SCAN_METHODS = [
  "startsWith",
  "endsWith",
  "includes",
  "indexOf",
  "lastIndexOf",
  "slice",
  "substring",
  "trim",
  "trimStart",
  "trimEnd",
  "charCodeAt",
  "codePointAt",
  "charAt",
  "match",
  "matchAll",
  "replace",
  "replaceAll",
  "search",
  "split",
  "toLowerCase",
  "toUpperCase",
] as const;

type StringScanMethod = (typeof STRING_SCAN_METHODS)[number];

/**
 * Counts string-scan, RegExp, and Array#join character work performed synchronously inside `fn`,
 * so linear-scaling tests compare deterministic work counts rather than wall-clock timings (#1741).
 */
export function measureStringWork(fn: () => void): { scannedChars: number; ops: number } {
  let scannedChars = 0;
  let ops = 0;
  const restores: (() => void)[] = [];
  const stringProto = String.prototype as unknown as Record<
    StringScanMethod,
    (this: string, ...args: unknown[]) => unknown
  >;
  for (const name of STRING_SCAN_METHODS) {
    const original = stringProto[name];
    stringProto[name] = function (this: string, ...args: unknown[]) {
      scannedChars += this.length;
      ops += 1;
      return Reflect.apply(original, this, args);
    };
    restores.push(() => {
      stringProto[name] = original;
    });
  }
  const regexProto = RegExp.prototype as unknown as Record<
    "test" | "exec",
    (this: RegExp, input: string) => unknown
  >;
  for (const name of ["test", "exec"] as const) {
    const original = regexProto[name];
    regexProto[name] = function (this: RegExp, input: string) {
      scannedChars += String(input).length;
      ops += 1;
      return Reflect.apply(original, this, [input]);
    };
    restores.push(() => {
      regexProto[name] = original;
    });
  }
  const arrayProto = Array.prototype as unknown as {
    join: (this: unknown[], separator?: string) => string;
  };
  const originalJoin = arrayProto.join;
  arrayProto.join = function (this: unknown[], separator?: string) {
    const result = Reflect.apply(originalJoin, this, separator === undefined ? [] : [separator]);
    scannedChars += result.length;
    ops += 1;
    return result;
  };
  restores.push(() => {
    arrayProto.join = originalJoin;
  });
  try {
    fn();
  } finally {
    for (let i = restores.length - 1; i >= 0; i--) restores[i]?.();
  }
  return { scannedChars, ops };
}
