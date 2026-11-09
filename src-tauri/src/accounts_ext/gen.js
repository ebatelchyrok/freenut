// Strong random passwords for sign-up forms: every character class at least
// once, no look-alike characters (l/1, O/0), from crypto.getRandomValues.
const FreenutPassword = (() => {
  const SETS = {
    lower: "abcdefghijkmnopqrstuvwxyz",
    upper: "ABCDEFGHJKLMNPQRSTUVWXYZ",
    digits: "23456789",
    symbols: "!@#$%^&*-_=+?",
  };
  const random = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
  const pick = (set) => set[random(set.length)];
  function generate(length = 16, symbols = true) {
    const size = Math.max(8, Math.min(64, Number(length) || 16));
    const sets = [SETS.lower, SETS.upper, SETS.digits].concat(symbols ? [SETS.symbols] : []);
    const all = sets.join("");
    const chars = sets.map(pick);
    while (chars.length < size) chars.push(pick(all));
    for (let i = chars.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join("");
  }
  return { generate };
})();
