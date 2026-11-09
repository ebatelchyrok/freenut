// node create-profiles.mjs <count> [name prefix] [proxies.txt]
// Creates Camoufox profiles; with a proxy file, profile N gets proxy N
// (host:port:user:pass or scheme://user:pass@host:port, one per line).
import { readFileSync } from "node:fs";
import { api } from "./api.mjs";

const [count = "5", prefix = "Profile", file] = process.argv.slice(2);
const proxies = file
  ? readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  : [];

function parseProxy(line) {
  if (line.includes("://")) {
    const u = new URL(line);
    return {
      proxy_type: u.protocol.replace(":", "").replace("socks5h", "socks5"),
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username) || undefined,
      password: decodeURIComponent(u.password) || undefined,
    };
  }
  const [host, port, username, password] = line.split(":");
  return { proxy_type: "http", host, port: Number(port), username, password };
}

for (let i = 0; i < Number(count); i++) {
  let proxyId;
  if (proxies.length) {
    const line = proxies[i % proxies.length];
    const proxy = await api("/v1/proxies", {
      method: "POST",
      body: { name: `${prefix} ${i + 1} proxy`, proxy_settings: parseProxy(line) },
    });
    proxyId = proxy.id;
  }
  const created = await api("/v1/profiles", {
    method: "POST",
    body: {
      name: `${prefix} ${i + 1}`,
      browser: "camoufox", // newest downloaded Camoufox
      proxy_id: proxyId,
    },
  });
  console.log(`created ${created.profile.name} (${created.profile.id})`);
}
