import { isPrivateAddress, parseHost } from "./host";
import type { DnsAnswer, Hop, HttpProbe } from "./types";

const TIMEOUT_MS = 10_000;
const MAX_HOPS = 6;
const USER_AGENT = "edge-triage/1.0 (site check requested by a user)";

/** Only these headers are kept. They are enough to diagnose, and they keep junk out of the prompt. */
const KEPT_HEADERS = [
  "server", "cf-ray", "cf-cache-status", "cf-mitigated", "cache-control", "age",
  "location", "retry-after", "strict-transport-security", "content-type", "via",
];

const RECORD_TYPES = { A: 1, NS: 2, AAAA: 28 } as const;

/** Looks up one record type with DNS over HTTPS on 1.1.1.1. */
export async function lookup(host: string, type: DnsAnswer["type"]): Promise<DnsAnswer> {
  const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`;
  try {
    const res = await fetch(url, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { type, status: -1, records: [] };
    const body = await res.json<{ Status: number; Answer?: { type: number; data: string }[] }>();
    const records = (body.Answer ?? [])
      .filter((a) => a.type === RECORD_TYPES[type]) // skip CNAME rows in the same answer
      .map((a) => String(a.data).slice(0, 255))
      .slice(0, 10);
    return { type, status: body.Status, records };
  } catch {
    return { type, status: -1, records: [] };
  }
}

export function lookupAll(host: string): Promise<DnsAnswer[]> {
  return Promise.all((["A", "AAAA", "NS"] as const).map((type) => lookup(host, type)));
}

export function pointsToPrivateAddress(dns: DnsAnswer[]): boolean {
  return dns.some((d) => d.type !== "NS" && d.records.some(isPrivateAddress));
}

async function request(url: string): Promise<Hop & { location: string | null }> {
  const started = Date.now();
  const res = await fetch(url, {
    redirect: "manual",
    headers: { "user-agent": USER_AGENT, accept: "text/html,*/*;q=0.8" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const ms = Date.now() - started;
  await res.body?.cancel(); // only the status and headers are needed

  const headers: Record<string, string> = {};
  for (const name of KEPT_HEADERS) {
    const value = res.headers.get(name);
    if (value) headers[name] = value.slice(0, 200);
  }
  return { url, status: res.status, ms, headers, location: res.headers.get("location") };
}

/** Requests the site and follows redirects by hand, so that each hop is recorded and checked. */
export async function probeHttp(host: string): Promise<HttpProbe> {
  const hops: Hop[] = [];
  let url = `https://${host}/`;
  let checkedHost = host;

  while (hops.length < MAX_HOPS) {
    let result;
    try {
      result = await request(url);
    } catch (err) {
      const timedOut = err instanceof Error && err.name === "TimeoutError";
      return { hops, error: timedOut ? `No response within ${TIMEOUT_MS / 1000} seconds` : "The connection failed" };
    }
    const { location, ...hop } = result;
    hops.push(hop);
    if (hop.status < 300 || hop.status >= 400 || !location) return { hops };

    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      return { hops, error: "The site redirects to an address that is not valid" };
    }
    const nextHost = parseHost(next.href);
    if (!nextHost) return { hops, error: "The site redirects to an address this tool will not visit" };
    if (nextHost !== checkedHost) {
      if (pointsToPrivateAddress(await lookupAll(nextHost))) {
        return { hops, error: "The site redirects to a private network address" };
      }
      checkedHost = nextHost;
    }
    next.hash = "";
    if (hops.some((h) => h.url === next.href)) return { hops, error: "Redirect loop" };
    url = next.href;
  }
  return { hops, error: `More than ${MAX_HOPS - 1} redirects` };
}

/** Times a few more requests, because one slow response proves very little. */
export async function sampleTimings(url: string, count = 3): Promise<number[]> {
  const timings: number[] = [];
  for (let i = 0; i < count; i++) {
    try {
      timings.push((await request(url)).ms);
    } catch {
      // A failed sample is left out. The main probe already reports hard failures.
    }
  }
  return timings;
}
