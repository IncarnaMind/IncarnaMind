/**
 * Short self-contained sentence Citation handles (#4065): each sentence of a cited Passage carries
 * `[:P.Sxx]` on both read and write, where `P` is a monotonic per-pairing Passage number (never
 * reused), `S` is the 1-based sentence index, and `xx` is a 2-letter check bigram computed as
 * `(H + 5 * S) mod 422` where `H` is portable synchronous SHA-256 over Passage-level values
 * `(pairingId, passageId, contentHash)`. Because `gcd(5, 422) = 1`, every change to `S` within a
 * Passage (for `S` in `1..421`) and every change to `xx` is caught by construction.
 *
 * Known limits:
 * - A Passage with more than `MAX_SHORT_HANDLE_SENTENCES` (421) sentences does not use the short
 *   form at all: all its sentences keep the legacy `[cite:xxxxxx.S]` handles so `S = 1` and
 *   `S = 423` never share a check bigram.
 * - A handle from another pairing's session can match this pairing's own Passage at the same
 *   number `P` with probability 1 in 422. It can only ever resolve to this pairing's own Passage
 *   within its own scope, never to another pairing's Passage, and handles are not carried between
 *   pairings by the app.
 */

const BIGRAM_LIST =
  "aa ab ac ae af ag ah ai aj ak al ao ap aq ar au av aw ax ay az " +
  "ba bb bd bf bg bi bj bl bm bn bo br bs bt bu bx " +
  "ca cb cd ce cf ci ck cn co cp cq cr cs cu cv cx cy cz " +
  "da dc dd de df dh di dk dn dp dr ds dt du dv dw dx dy dz " +
  "fa fb fc fd fe ff fg fh fi fk fl fn fo fp fr fs fu fw fx fy " +
  "ga gd ge gg gh gi gl gm gn gp gs gt gu gy gz " +
  "hd hh hk hm hn ho hs ht hu hv hw hy " +
  "ia ib ic id ie ig ih ii ij ik il im io ip iq ir iu iv iw ix iy iz " +
  "ja jd je ji jj jk jm jn jo js jt ju " +
  "ka kc kd ke kh ki kj kk ko kr ks kt ku ky " +
  "la lc ld le lf lg li lj lk ll ln lo lp lr ls lt lu lv ly " +
  "mc md mk mn mp mq mr mt mu mx " +
  "na nb nc ne nf ng nh ni nj nk nl nn np nr nt nu nx ny " +
  "oa ob oc od oe og oi oj ol om oo op os ot ou ov ow oy " +
  "pd pe pf pg pi pj pk pl pn po pr pu py " +
  "qa qd qi ql qp qq qr qs qu " +
  "ra rb rc re rf rg rh ri rk rl rm rn ro rp rr rs rt ru rv rw rx ry rz " +
  "sa sb sc sd se sf sg sh si sk sl sm sn sp sq sr ss su sv sw sy sz " +
  "ta tc td te tf ti tk tl tm tn tp tr ts tt tu tv tw tx ty tz " +
  "ub uc ud ue uf uh ui uj uk un uo ur ut uu uw ux uy uz " +
  "va vc vd ve vg vi vl vm vn vo vp vr vs vt vu vv vy " +
  "wa wb wc wd wh wi wl wm wn wo wp wr ws wt wu ww wx wy " +
  "xa xb xc xd xe xf xi xl xo xs xt xx xy " +
  "ya yb yc ye yg yi yk yl ym yn yo yp ys yt yu yw yx yy yz " +
  "za zb zd ze zh zi zk zm zn zo zs zt zu zw zy zz";

/**
 * 422 lowercase ASCII bigrams that tokenize as a single token after digits before `]` across
 * major model tokenizers, excluding ordinals (`st/nd/rd/th`), common SI units, 2-letter
 * standalone words, and `e*` exponent prefixes (#4065).
 */
export const SHORT_CITE_BIGRAMS: readonly string[] = BIGRAM_LIST.split(" ");
export const SHORT_CITE_BIGRAM_SET: ReadonlySet<string> = new Set(SHORT_CITE_BIGRAMS);
const SHORT_CITE_BIGRAM_INDEX: ReadonlyMap<string, number> = new Map(
  SHORT_CITE_BIGRAMS.map((bigram, index) => [bigram, index]),
);

/**
 * Maximum sentence count for issuing `[:P.Sxx]` handles (421): Passages read with more than 421
 * sentences receive no Passage number and keep legacy `[cite:xxxxxx.S]` handles for all sentences
 * so `S` and `S + 422` never share a check bigram. Already-issued short handles (`S <= 421`) keep
 * resolving identically to legacy handles if a live Transcript later grows past 421 sentences;
 * short handles with `S > 421` stay unknown (#4065).
 */
export const MAX_SHORT_HANDLE_SENTENCES = SHORT_CITE_BIGRAMS.length - 1;

/**
 * Minimum stand-in Passage number and check bigram for weighing a result before indexing Passages.
 * Callers widen the stand-in from the pairing's largest issued number when numbers pass 99,999.
 */
export const SHORT_NUMBER_STAND_IN = 99_999;
export const SHORT_CHECK_STAND_IN = "aa";

/** Step co-prime to `SHORT_CITE_BIGRAMS.length` (422 = 2 * 211) so `5 * S mod 422` is bijective over `1..421`. */
const CHECK_SENTENCE_STEP = 5;
/** Multiplicative inverse of `CHECK_SENTENCE_STEP` mod 422 (`5 * 169 = 845 ≡ 1 mod 422`). */
const CHECK_SENTENCE_STEP_INV = 169;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

/** Synchronous SHA-256 (FIPS 180-4) with no Node built-ins so `src/core` stays portable. */
export function sha256(data: Uint8Array): Uint8Array {
  const bitLenHi = Math.floor(data.length / 0x20000000);
  const bitLenLo = (data.length << 3) >>> 0;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

const textEncoder = new TextEncoder();

/**
 * Passage-level check seed `H mod 422` over `(pairingId, passageId, contentHash)` (#4065). Both
 * `pairingId` and `passageId` are random UUIDs unknown to any Document's text, so a Document
 * cannot forge a valid handle; sentence-text validation for growing Transcripts and segmenter
 * updates stays on the stored `textHash` and `leading` sentences in `passageCites.ts`.
 */
export function passageCheckSeed(
  pairingId: string,
  passageId: string,
  contentHash: string,
): number {
  const digest = sha256(textEncoder.encode(`${pairingId}\u0000${passageId}\u0000${contentHash}`));
  const val =
    (((digest[0] ?? 0) << 24) |
      ((digest[1] ?? 0) << 16) |
      ((digest[2] ?? 0) << 8) |
      (digest[3] ?? 0)) >>>
    0;
  return val % SHORT_CITE_BIGRAMS.length;
}

/** Check bigram from an already-computed Passage seed `seed` and 1-based sentence index `S`. */
export function shortCiteCheckFromSeed(seed: number, sentenceNumber: number): string {
  const mod = SHORT_CITE_BIGRAMS.length;
  const idx = (seed + CHECK_SENTENCE_STEP * (((sentenceNumber % mod) + mod) % mod)) % mod;
  return SHORT_CITE_BIGRAMS[idx] ?? "aa";
}

/** Unique sentence index `S` in `1..421` whose check bigram for `seed` is `bigram`, or `null`. */
export function sentenceFromShortCheck(seed: number, bigram: string): number | null {
  const idx = SHORT_CITE_BIGRAM_INDEX.get(bigram);
  if (idx === undefined) return null;
  const mod = SHORT_CITE_BIGRAMS.length;
  const s = ((((idx - seed) % mod) + mod) % mod) * CHECK_SENTENCE_STEP_INV;
  const resolved = s % mod;
  return resolved >= 1 && resolved <= MAX_SHORT_HANDLE_SENTENCES ? resolved : null;
}

/**
 * Derives the 2-letter check bigram `(H + 5 * S) mod 422` for sentence `sentenceNumber` of a
 * Passage (#4065). Since `gcd(5, 422) = 1` and the 422 values map one to one onto
 * `SHORT_CITE_BIGRAMS`, every change of `S` within a Passage (for `S < 422`) and every change of
 * the check letters is caught by construction; a slip in `P` has a 1-in-422 collision chance.
 */
export function shortCiteCheck(
  pairingId: string,
  passageId: string,
  contentHash: string,
  sentenceNumber: number,
): string {
  return shortCiteCheckFromSeed(
    passageCheckSeed(pairingId, passageId, contentHash),
    sentenceNumber,
  );
}

/** Self-contained short Citation handle shown on read and written back (`[:P.Sxx]`). */
export function shortSentenceTag(
  passageNumber: number,
  sentenceNumber: number,
  check: string,
): string {
  return `[:${passageNumber}.${sentenceNumber}${check}]`;
}
