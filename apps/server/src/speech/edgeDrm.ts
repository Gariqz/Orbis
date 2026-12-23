export const EDGE_TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
export const EDGE_SEC_MS_GEC_VERSION = "2-143.0.3650.75";

const WIN_EPOCH_SEC = 11_644_473_600n;

const SHA256_INITIAL: ReadonlyArray<number> = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

const SHA256_STATE: ReadonlyArray<number> = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
];

const SHA256_SCHEDULE: ReadonlyArray<number> = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
];

const SHA256_ROUND_CONSTANTS: ReadonlyArray<number> = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_CONSTANTS: ReadonlyArray<number> = [
  ...SHA256_ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...SHA256_ROUND_CONSTANTS.slice(15),
];
const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;

const CS64_COEFFICIENTS: ReadonlyArray<readonly [number, number]> = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;

const textEncoder = new TextEncoder();

const rotr32 = (x: number, n: number): number => ((x >>> n) | (x << (32 - n))) >>> 0;
const rol16 = (x: number): number => ((x << 16) | (x >>> 16)) >>> 0;

function sigma0(value: number): number {
  return (rotr32(value, 7) ^ rotr32(value, 18) ^ (value >>> 3)) >>> 0;
}

function sigma1(value: number): number {
  return (rotr32(value, 17) ^ rotr32(value, 19) ^ (value >>> 10)) >>> 0;
}

function wordsLe4Even(data: Uint8Array): Array<number> {
  if (data.byteLength === 0) return [];
  const padLen = (4 - (data.byteLength % 4)) % 4;
  const padded = new Uint8Array(data.byteLength + padLen);
  padded.set(data);
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  const words: Array<number> = [];
  for (let offset = 0; offset < padded.byteLength; offset += 4) {
    words.push(view.getUint32(offset, true));
  }
  if (words.length % 2 === 1) {
    words.push(0);
  }
  return words;
}

function expandSha256Schedule(words: Array<number>, firstWord = 16): void {
  for (let index = firstWord; index < 64; index += 1) {
    const x = words[index - 2]!;
    const y = words[index - 15]!;
    const s1 = sigma1(x);
    const s0 = sigma0(y);
    words.push((s1 + words[index - 7]! + s0 + words[index - 16]!) >>> 0);
  }
}

function sha256Rounds(
  state: ReadonlyArray<number>,
  words: ReadonlyArray<number>,
  firstRound = 0,
): Array<number> {
  let a = state[0]!;
  let b = state[1]!;
  let c = state[2]!;
  let d = state[3]!;
  let e = state[4]!;
  let f = state[5]!;
  let g = state[6]!;
  let h = state[7]!;
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;

  for (let index = firstRound; index < 64; index += 1) {
    const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    const t1 = (h + s1 + ch + constants[index]! + words[index]!) >>> 0;
    const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
    const maj = ((a & b) | (c & (a | b))) >>> 0;
    const t2 = (s0 + maj) >>> 0;

    h = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) >>> 0;
  }

  return [a, b, c, d, e, f, g, h];
}

function sha256Init(data: Uint8Array): Array<number> {
  const words: Array<number> = Array.from({ length: 14 }, () => 0);
  words.push(((data[0]! << 16) | (data[1]! << 8) | data[2]!) >>> 0);
  words.push(((data[3]! << 24) | (data[4]! << 16) | (data[5]! << 8) | data[6]!) >>> 0);

  for (let index = 16; index < 30; index += 1) {
    let value = SHA256_SCHEDULE[index - 16]!;
    if (index - 2 >= 14) {
      const s1 = sigma1(words[index - 2]!);
      value = (value + (index === 16 ? (s1 ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0 : s1)) >>> 0;
    }
    if (index - 7 >= 14) {
      value = (value + words[index - 7]!) >>> 0;
    }
    if (index - 15 >= 14) {
      const s0 = sigma0(words[index - 15]!);
      value = (value + (index === 29 ? (s0 ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0 : s0)) >>> 0;
    }
    words.push(value >>> 0);
  }

  words.push(
    (sigma1(words[28]!) +
      words[23]! +
      sigma0(words[15]!) +
      words[14]! +
      SHA256_ADJUSTMENT -
      SHA256_ROUND_CONSTANTS[14]!) >>>
      0,
  );
  expandSha256Schedule(words, 31);
  const working = sha256Rounds(SHA256_STATE, words, 14);
  return SHA256_INITIAL.map((x, idx) => (x + working[idx]!) >>> 0);
}

function sha256Digest(data: Uint8Array): Uint8Array {
  if (data.byteLength < 7) {
    throw new Error("Token salt must contain at least seven bytes");
  }
  const length = 57 + data.byteLength;
  const zeroPadLen = (((55 - length) % 64) + 64) % 64;
  const tail = data.subarray(7);
  const padded = new Uint8Array(tail.byteLength + 1 + zeroPadLen + 8);
  padded.set(tail, 0);
  padded[tail.byteLength] = 0x80;
  const padView = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  padView.setBigUint64(padded.byteLength - 8, BigInt(length) * 8n, false);

  let state = sha256Init(data.subarray(0, 7));
  for (let offset = 0; offset < padded.byteLength; offset += 64) {
    const words: Array<number> = [];
    for (let i = 0; i < 16; i += 1) {
      words.push(padView.getUint32(offset + i * 4, false));
    }
    expandSha256Schedule(words);
    const working = sha256Rounds(state, words);
    state = state.map((x, idx) => (x + working[idx]!) >>> 0);
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) {
    outView.setUint32(i * 4, state[i]!, false);
  }
  return out;
}

function cs64Digest(data: Uint8Array, digest: Uint8Array): readonly [number, number] {
  const digestView = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const keyA = (digestView.getUint32(0, true) | 1) >>> 0;
  const keyB = (digestView.getUint32(4, true) | 1) >>> 0;
  const factors: readonly [number, number] = [
    Math.imul(keyA, CS64_FACTOR) >>> 0,
    Math.imul(keyB, CS64_FACTOR) >>> 0,
  ];

  const terms: Array<number> = CS64_COEFFICIENTS.map(
    ([coeff], index) => Math.imul(coeff, factors[index % 2]!) >>> 0,
  );
  const offsets: Array<number> = CS64_COEFFICIENTS.map(([, offset]) => offset);

  const prefixed = new Uint8Array(1 + data.byteLength);
  prefixed[0] = 0;
  prefixed.set(data, 1);

  const leWords = wordsLe4Even(prefixed);
  for (let index = 0; index < leWords.length; index += 1) {
    const word = leWords[index]!;
    let term = Math.imul(word, index % 2 === 0 ? keyA : keyB) >>> 0;
    let offset = Math.imul(rol16(word), index % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (index === 0) {
      term = (term + (Math.imul(CS64_ADJUSTMENT0, factors[0]) >>> 0)) >>> 0;
      offset = (offset + CS64_ADJUSTMENT1) >>> 0;
    }
    terms.push(term >>> 0);
    offsets.push(offset >>> 0);
  }

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;

  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index]!;
    const y = terms[index + 1]!;

    let t = rol16((offsets[index]! + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;

    t = rol16((offsets[index + 1]! + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;

    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }

  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function toUpperHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex.toUpperCase();
}

export function generateEdgeSecMsGecV2(nowMs: number): string {
  const unixPlusWinEpochSec = BigInt(Math.floor(nowMs / 1000)) + WIN_EPOCH_SEC;
  const roundedSec = unixPlusWinEpochSec - (unixPlusWinEpochSec % 300n);
  const ticks = roundedSec * 10_000_000n;
  const data = textEncoder.encode(`${ticks}${EDGE_TRUSTED_CLIENT_TOKEN}`);

  const digest = sha256Digest(data);
  const [cs0, cs1] = cs64Digest(data, digest);
  const csBytes = new Uint8Array(8);
  const csView = new DataView(csBytes.buffer);
  csView.setUint32(0, cs0, true);
  csView.setUint32(4, cs1, true);

  return `${toUpperHex(csBytes)}-${toUpperHex(digest)}`;
}
