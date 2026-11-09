// Tiny client for the FreeNut local API, shared by the Node examples.
export const API = process.env.FREENUT_API ?? "http://127.0.0.1:10108";
const TOKEN = process.env.FREENUT_TOKEN ?? "";

export async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} -> HTTP ${response.status}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

export async function profiles({ tag, name } = {}) {
  const { profiles } = await api("/v1/profiles");
  return profiles.filter(
    (p) =>
      (!tag || (p.tags ?? []).includes(tag)) &&
      (!name || p.name.toLowerCase().includes(name.toLowerCase())),
  );
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
