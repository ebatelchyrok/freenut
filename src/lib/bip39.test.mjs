import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { importLib } from "./ts-test-loader.mjs";

const { BIP39_ENGLISH } = await importLib("bip39-wordlist");
const {
  MNEMONIC_LENGTHS,
  checkMnemonic,
  entropyToMnemonic,
  generateMnemonic,
  isMnemonicLength,
  isValidMnemonic,
  mnemonicToEntropy,
  mnemonicWords,
  normalizeMnemonic,
  sha256,
} = await importLib("bip39");

const hex = (bytes) => Buffer.from(bytes).toString("hex");
const fromHex = (text) => new Uint8Array(Buffer.from(text, "hex"));
const repeat = (word, count) => Array(count).fill(word).join(" ");

// The reference vectors of BIP39 (trezor/python-mnemonic, vectors.json).
const VECTORS = [
  ["00".repeat(16), `${repeat("abandon", 11)} about`],
  [
    "7f".repeat(16),
    "legal winner thank year wave sausage worth useful legal winner thank yellow",
  ],
  [
    "80".repeat(16),
    "letter advice cage absurd amount doctor acoustic avoid letter advice cage above",
  ],
  ["ff".repeat(16), `${repeat("zoo", 11)} wrong`],
  ["00".repeat(24), `${repeat("abandon", 17)} agent`],
  [
    "7f".repeat(24),
    "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal will",
  ],
  [
    "80".repeat(24),
    "letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter always",
  ],
  ["ff".repeat(24), `${repeat("zoo", 17)} when`],
  ["00".repeat(32), `${repeat("abandon", 23)} art`],
  [
    "7f".repeat(32),
    "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title",
  ],
  [
    "80".repeat(32),
    "letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless",
  ],
  ["ff".repeat(32), `${repeat("zoo", 23)} vote`],
  [
    "9e885d952ad362caeb4efe34a8e91bd2",
    "ozone drill grab fiber curtain grace pudding thank cruise elder eight picnic",
  ],
  [
    "6610b25967cdcca9d59875f5cb50b0ea75433311869e930b",
    "gravity machine north sort system female filter attitude volume fold club stay feature office ecology stable narrow fog",
  ],
  [
    "68a79eaca2324873eacc50cb9c6eca8cc68ea5d936f98787c60c7ebc74e6ce7c",
    "hamster diagram private dutch cause delay private meat slide toddler razor book happy fancy gospel tennis maple dilemma loan word shrug inflict delay length",
  ],
  [
    "c0ba5a8e914111210f2bd131f3d5e08d",
    "scheme spot photo card baby mountain device kick cradle pact join borrow",
  ],
  [
    "f585c11aec520db57dd353c69554b21a89b20fb0650966fa0a9d6f74fd989d8f",
    "void come effort suffer camp survey warrior heavy shoot primary clutch crush open amazing screen patrol group space point ten exist slush involve unfold",
  ],
];

test("sha256 matches the standard vectors and node:crypto", () => {
  assert.equal(
    hex(sha256(new Uint8Array())),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.equal(
    hex(sha256(new TextEncoder().encode("abc"))),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  // Around the padding edges of one and two 64-byte blocks.
  for (const length of [1, 55, 56, 63, 64, 65, 119, 120, 1000]) {
    const data = Uint8Array.from({ length }, (_, i) => (i * 31 + 7) & 255);
    assert.equal(
      hex(sha256(data)),
      createHash("sha256").update(data).digest("hex"),
      `${length} bytes`,
    );
  }
});

test("the word list is the official English one", () => {
  assert.equal(BIP39_ENGLISH.length, 2048);
  assert.equal(
    createHash("sha256")
      .update(`${BIP39_ENGLISH.join("\n")}\n`)
      .digest("hex"),
    "2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda",
  );
  assert.deepEqual([...BIP39_ENGLISH].sort(), [...BIP39_ENGLISH]);
  // Four letters are enough to tell any two words apart.
  const prefixes = new Set(BIP39_ENGLISH.map((word) => word.slice(0, 4)));
  assert.equal(prefixes.size, 2048);
});

test("entropy becomes the reference phrases and back", () => {
  for (const [entropy, phrase] of VECTORS) {
    assert.equal(entropyToMnemonic(fromHex(entropy)), phrase);
    assert.equal(hex(mnemonicToEntropy(phrase)), entropy);
    assert.deepEqual(checkMnemonic(phrase), {
      status: "valid",
      words: phrase.split(" ").length,
    });
    assert.equal(isValidMnemonic(phrase), true);
  }
});

test("bad entropy sizes are refused", () => {
  for (const length of [0, 4, 12, 15, 17, 33, 36]) {
    assert.throws(() => entropyToMnemonic(new Uint8Array(length)), RangeError);
  }
});

test("new phrases have the asked length and a valid checksum", () => {
  assert.deepEqual([...MNEMONIC_LENGTHS], [12, 15, 18, 21, 24]);
  for (const words of MNEMONIC_LENGTHS) {
    for (let i = 0; i < 20; i++) {
      const phrase = generateMnemonic(words);
      assert.equal(phrase.split(" ").length, words);
      assert.equal(isValidMnemonic(phrase), true, phrase);
    }
  }
  assert.equal(generateMnemonic().split(" ").length, 12);
  assert.notEqual(generateMnemonic(), generateMnemonic());
  // The random source alone decides the phrase.
  assert.equal(
    generateMnemonic(12, (n) => new Uint8Array(n)),
    `${repeat("abandon", 11)} about`,
  );
  assert.equal(
    generateMnemonic(24, (n) => new Uint8Array(n).fill(255)),
    `${repeat("zoo", 23)} vote`,
  );
  assert.throws(() => generateMnemonic(13), RangeError);
});

test("pasted phrases are cleaned up", () => {
  const phrase = `${repeat("abandon", 11)} about`;
  const pasted = ` 1. Abandon, 2) ABANDON\n3 abandon\t${repeat("abandon", 8)} ;about `;
  assert.equal(normalizeMnemonic(pasted), phrase);
  assert.equal(isValidMnemonic(pasted), true);
  assert.deepEqual(mnemonicWords("A, b;c\nd"), ["a", "b", "c", "d"]);
  assert.deepEqual(mnemonicWords("  "), []);
  assert.equal(isMnemonicLength(12), true);
  assert.equal(isMnemonicLength(24), true);
  assert.equal(isMnemonicLength(13), false);
  assert.equal(isMnemonicLength(0), false);
});

test("the checker tells typos, lengths and checksums apart", () => {
  const phrase = `${repeat("abandon", 11)} about`;
  assert.deepEqual(checkMnemonic(""), { status: "empty" });
  assert.deepEqual(checkMnemonic("  \n "), { status: "empty" });
  // Not meant as a phrase (backup codes, a key, a sentence): no warnings.
  for (const other of [
    "1234-5678 9012-3456 7890-1234",
    "abandon about",
    "my wallet seed is written in the blue notebook at home today ok",
    "0x4c0883a69102937d6231471b5dbb6204fe512961708279f2e3e8a5d4b8e3e2b1",
  ]) {
    assert.deepEqual(checkMnemonic(other), { status: "other" }, other);
    assert.equal(isValidMnemonic(other), false);
  }
  assert.deepEqual(checkMnemonic(phrase.replace("about", "abuot")), {
    status: "unknown-word",
    word: "abuot",
    position: 12,
  });
  assert.deepEqual(checkMnemonic(`${phrase} abandon`), {
    status: "length",
    words: 13,
  });
  assert.deepEqual(checkMnemonic(repeat("abandon", 12)), {
    status: "checksum",
    words: 12,
  });
  assert.throws(() => mnemonicToEntropy(repeat("abandon", 12)), /checksum/);
  assert.throws(() => mnemonicToEntropy(""), /empty/);
});
