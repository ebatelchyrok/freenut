/** Match the parsed host, never a substring in a path, query or lookalike domain. */
export function aiNeedsNoKey(baseUrl: string): "free" | "local" | null {
  try {
    const url = new URL(baseUrl.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "pollinations.ai" || host.endsWith(".pollinations.ai"))
      return "free";
    if (["localhost", "127.0.0.1", "::1", "0.0.0.0"].includes(host))
      return "local";
  } catch {
    // Invalid URLs require a key and will be rejected by the provider request.
  }
  return null;
}
