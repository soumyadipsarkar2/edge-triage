import { pointsToPrivateAddress } from "./probes";
import type { DnsAnswer, Finding, HttpProbe } from "./types";

/** Cloudflare's own error codes. Each one points to a different part of the path. */
const CLOUDFLARE_ERRORS: Record<number, string> = {
  520: "The origin server sent Cloudflare an empty or broken response.",
  521: "The origin server refused the connection from Cloudflare. It may be down, or a firewall may block Cloudflare's IP ranges.",
  522: "Cloudflare could not open a TCP connection to the origin in time. Check the origin's load, firewall and IP address in DNS.",
  523: "Cloudflare could not reach the origin. The origin's DNS record or route may be wrong.",
  524: "The origin accepted the connection but took too long to answer. Look for slow requests on the origin.",
  525: "The TLS handshake between Cloudflare and the origin failed.",
  526: "Cloudflare could not validate the origin's TLS certificate. It may be expired or for another name.",
  530: "Cloudflare returned a 1xxx error. The page body holds the exact code.",
};

const SLOW_MS = 800;

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/**
 * Turns raw results into findings with plain rules. The model only explains
 * these findings, so it does not have to guess what a status code means.
 */
export function analyze(dns: DnsAnswer[], http: HttpProbe, timings: number[]): Finding[] {
  const out: Finding[] = [];
  const add = (severity: Finding["severity"], title: string, detail: string) => out.push({ severity, title, detail });

  const a = dns.find((d) => d.type === "A");
  const aaaa = dns.find((d) => d.type === "AAAA");
  const hasAddress = Boolean(a?.records.length || aaaa?.records.length);

  if (a?.status === 3) {
    add("critical", "The name does not exist", "DNS returned NXDOMAIN. Check the spelling, the domain's expiry date and its DNS records.");
  } else if (a?.status === 2) {
    add("critical", "DNS lookup fails", "DNS returned SERVFAIL. Common causes are broken DNSSEC or name servers that do not answer.");
  } else if (a?.status === -1 && !hasAddress) {
    add("warning", "DNS could not be checked", "The lookup itself failed, so this says nothing about the site's DNS.");
  } else if (!hasAddress) {
    add("critical", "No address records", "The name exists but has no A or AAAA record, so browsers have nowhere to connect.");
  } else if (pointsToPrivateAddress(dns)) {
    add("critical", "DNS points to a private address", "The public DNS record holds an address that only works inside a private network.");
  } else {
    add("ok", "DNS resolves", `${(a?.records.length ?? 0) + (aaaa?.records.length ?? 0)} address record(s) found.`);
    if (aaaa?.status === 0 && !aaaa.records.length) add("info", "No IPv6", "There is no AAAA record, so the site is reachable over IPv4 only.");
  }

  const last = http.hops.at(-1);
  if (http.error) add("critical", "The site could not be loaded", `${http.error}.`);
  if (!last) return out;

  const onCloudflare = Boolean(last.headers["cf-ray"]) || last.headers["server"] === "cloudflare";
  add("info", onCloudflare ? "Served through Cloudflare" : "No sign of Cloudflare", onCloudflare ? "The response carries Cloudflare headers." : "The response carries no Cloudflare headers.");

  const known = onCloudflare ? CLOUDFLARE_ERRORS[last.status] : undefined;
  if (known) add("critical", `Error ${last.status}`, known);
  else if (last.status >= 500) add("critical", `Server error ${last.status}`, "The request reached a server, but that server failed to handle it.");
  else if (last.headers["cf-mitigated"] === "challenge") add("warning", "A security challenge was shown", "Cloudflare challenged this automated check. Real browsers may load the site normally.");
  else if (last.status === 429) add("warning", "Rate limited (429)", "The site is limiting requests. It may only affect automated checks like this one.");
  else if (last.status === 401 || last.status === 403) add("warning", `Access denied (${last.status})`, "The site answered but refused this request. A firewall rule or a login may be the reason.");
  else if (last.status >= 400) add("warning", `Client error ${last.status}`, "The site answered, but not with a normal page for this address.");
  else if (last.status >= 200 && last.status < 300) add("ok", `Page loads (${last.status})`, "The site returned a normal response.");

  if (timings.length >= 2) {
    const mid = median(timings);
    const worst = Math.max(...timings);
    if (mid > SLOW_MS) add("warning", "Slow first response", `The median time to headers was ${mid} ms over ${timings.length} requests.`);
    else if (worst > SLOW_MS && worst > mid * 3) add("warning", "Uneven response times", `The median was ${mid} ms, but one request took ${worst} ms.`);
    else add("ok", "Quick first response", `The median time to headers was ${mid} ms over ${timings.length} requests.`);
  }

  const redirects = http.hops.length - 1;
  if (!http.error && redirects >= 3) add("warning", `${redirects} redirects`, "Each redirect adds a round trip before the page can load.");
  if (last.status < 300 && !last.headers["strict-transport-security"]) {
    add("info", "No HSTS header", "Browsers are not told to use HTTPS every time.");
  }
  return out;
}
