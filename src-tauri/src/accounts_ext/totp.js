// RFC 6238 codes with WebCrypto, for the keys in data.js.
const FreenutTotp = (() => {
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const base32 = (text) => {
    let bits = 0;
    let value = 0;
    const out = [];
    for (const c of String(text).replace(/[\s=-]/g, "").toUpperCase()) {
      const i = ALPHABET.indexOf(c);
      if (i < 0) continue;
      value = ((value << 5) | i) & 0xffff;
      bits += 5;
      if (bits >= 8) {
        out.push((value >>> (bits - 8)) & 0xff);
        bits -= 8;
      }
    }
    return new Uint8Array(out);
  };
  const HASH = { SHA1: "SHA-1", SHA256: "SHA-256", SHA512: "SHA-512" };
  const code = async (key, now = Date.now()) => {
    const period = key.period || 30;
    const digits = key.digits || 6;
    const counter = Math.floor(now / 1000 / period);
    const message = new ArrayBuffer(8);
    const view = new DataView(message);
    view.setUint32(0, Math.floor(counter / 4294967296));
    view.setUint32(4, counter >>> 0);
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      base32(key.secret),
      { name: "HMAC", hash: HASH[key.algorithm] || "SHA-1" },
      false,
      ["sign"],
    );
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, message));
    const offset = sig[sig.length - 1] & 15;
    const binary =
      ((sig[offset] & 127) << 24) |
      (sig[offset + 1] << 16) |
      (sig[offset + 2] << 8) |
      sig[offset + 3];
    return String(binary % 10 ** digits).padStart(digits, "0");
  };
  const secondsLeft = (key, now = Date.now()) => {
    const period = key.period || 30;
    return period - (Math.floor(now / 1000) % period);
  };
  return { code, secondsLeft };
})();
