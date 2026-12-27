/**
 * The app makes requests to hosts that strangers type in, so every host is
 * checked before use. That includes each redirect target.
 */

const BLOCKED_SUFFIXES = [".local", ".localhost", ".internal", ".home.arpa", ".test", ".invalid", ".onion"];

/** Returns a clean hostname, or null when the input is not a public DNS name. */
export function parseHost(input: string): string | null {
  const text = input.trim().toLowerCase();
  if (!text || text.length > 300) return null;

  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;

  const host = url.hostname.replace(/\.$/, "");
  if (host.length > 253 || !host.includes(".")) return null;
  // URL parsing turns forms such as 0x7f.1 into 127.0.0.1, so this also catches those.
  if (/^[\d.]+$/.test(host) || host.startsWith("[")) return null;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null;

  const labels = host.split(".");
  if (!labels.every((l) => /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/.test(l))) return null;
  return host;
}

/** True for loopback, private, link-local and other addresses that are not public. */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const v6 = ip.toLowerCase();
  return v6 === "::" || v6 === "::1" || v6.startsWith("::ffff:") || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6);
}
