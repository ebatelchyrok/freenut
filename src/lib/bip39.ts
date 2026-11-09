/**
 * BIP39 recovery phrases: make one, check one. Pure TypeScript with its own
 * SHA-256, so it works the same in the app and in Node tests.
 */
import { BIP39_ENGLISH } from "./bip39-wordlist";

/** The phrase lengths BIP39 allows. */
export const MNEMONIC_LENGTHS = [12, 15, 18, 21, 24] as const;
export type MnemonicLength = (typeof MNEMONIC_LENGTHS)[number];

const WORD_INDEX = new Map(BIP39_ENGLISH.map((word, i) => [word, i]));

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/** SHA-256 of `data`. */
export function sha256(data: Uint8Array): Uint8Array {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ]);
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bits = data.length * 8;
  view.setUint32(padded.length - 8, Math.floor(bits / 2 ** 32));
  view.setUint32(padded.length - 4, bits >>> 0);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const choice = (e & f) ^ (~e & g);
      const t1 = (k + s1 + choice + K[i] + w[i]) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + majority) | 0;
      k = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += k;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i]);
  return out;
}

function bitsOf(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(2).padStart(8, "0");
  return out;
}

/** The words of a phrase as typed or pasted: any case, commas, numbering. */
export function mnemonicWords(text: string): string[] {
  return text
    .normalize("NFKD")
    .toLowerCase()
    .split(/[\s,;]+/)
    .filter((word) => word !== "" && !/^\d+[.)]?$/.test(word));
}

/** The phrase in its usual form: lowercase words, single spaces. */
export function normalizeMnemonic(text: string): string {
  return mnemonicWords(text).join(" ");
}

export function isMnemonicLength(n: number): n is MnemonicLength {
  return (MNEMONIC_LENGTHS as readonly number[]).includes(n);
}

/** The phrase for 16 to 32 bytes of entropy (a multiple of 4). */
export function entropyToMnemonic(entropy: Uint8Array): string {
  if (entropy.length < 16 || entropy.length > 32 || entropy.length % 4 !== 0) {
    throw new RangeError("Entropy must be 16 to 32 bytes, a multiple of 4");
  }
  const checksum = bitsOf(sha256(entropy)).slice(0, entropy.length / 4);
  const bits = bitsOf(entropy) + checksum;
  const words: string[] = [];
  for (let i = 0; i < bits.length; i += 11) {
    words.push(BIP39_ENGLISH[Number.parseInt(bits.slice(i, i + 11), 2)]);
  }
  return words.join(" ");
}

function secureRandomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** A new random phrase: 12 words hold 128 bits, 24 words 256 bits. */
export function generateMnemonic(
  words: MnemonicLength = 12,
  randomBytes: (length: number) => Uint8Array = secureRandomBytes,
): string {
  if (!isMnemonicLength(words)) {
    throw new RangeError(`A phrase has 12 to 24 words, not ${words}`);
  }
  return entropyToMnemonic(randomBytes((words / 3) * 4));
}

/** The entropy and the checksum verdict of known words of a known length. */
function decode(words: readonly string[]): {
  entropy: Uint8Array;
  checksumOk: boolean;
} {
  let bits = "";
  for (const word of words) {
    bits += (WORD_INDEX.get(word) ?? 0).toString(2).padStart(11, "0");
  }
  const entropyBits = (words.length * 11 * 32) / 33;
  const entropy = new Uint8Array(entropyBits / 8);
  for (let i = 0; i < entropy.length; i++) {
    entropy[i] = Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  }
  const checksum = bitsOf(sha256(entropy)).slice(0, entropyBits / 32);
  return { entropy, checksumOk: bits.slice(entropyBits) === checksum };
}

export type MnemonicCheck =
  | { status: "empty" }
  | { status: "other" }
  | { status: "unknown-word"; word: string; position: number }
  | { status: "length"; words: number }
  | { status: "checksum"; words: number }
  | { status: "valid"; words: number };

/**
 * Whether `text` is a BIP39 phrase. "other" means it isn't meant to be one
 * (backup codes, a private key, a note), so the editor stays quiet about it.
 */
export function checkMnemonic(text: string): MnemonicCheck {
  const words = mnemonicWords(text);
  if (words.length === 0) return { status: "empty" };
  if (words.length < 12 || words.some((word) => !/^[a-z]+$/.test(word))) {
    return { status: "other" };
  }
  const known = words.filter((word) => WORD_INDEX.has(word)).length;
  if (known * 4 < words.length * 3) return { status: "other" };
  const unknown = words.findIndex((word) => !WORD_INDEX.has(word));
  if (unknown >= 0) {
    return {
      status: "unknown-word",
      word: words[unknown],
      position: unknown + 1,
    };
  }
  if (!isMnemonicLength(words.length)) {
    return { status: "length", words: words.length };
  }
  return decode(words).checksumOk
    ? { status: "valid", words: words.length }
    : { status: "checksum", words: words.length };
}

export function isValidMnemonic(text: string): boolean {
  return checkMnemonic(text).status === "valid";
}

/** The entropy a valid phrase stands for; throws on anything else. */
export function mnemonicToEntropy(text: string): Uint8Array {
  const check = checkMnemonic(text);
  if (check.status !== "valid") {
    throw new Error(`Not a valid BIP39 phrase (${check.status})`);
  }
  return decode(mnemonicWords(text)).entropy;
}
