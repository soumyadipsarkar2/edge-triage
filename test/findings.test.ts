import { expect, test } from "vitest";
import { analyze, median } from "../src/findings";
import { isPrivateAddress } from "../src/host";
import type { DnsAnswer, HttpProbe } from "../src/types";

const dns: DnsAnswer[] = [{ type: "A", status: 0, records: ["203.0.113.5"] }, { type: "AAAA", status: 0, records: [] }];
const page = (status: number, headers: Record<string, string> = {}): HttpProbe => ({ hops: [{ url: "https://a.example/", status, ms: 50, headers }] });
const titles = (http: HttpProbe, timings: number[] = []) => analyze(dns, http, timings).map((f) => f.title);

test("median", () => {
  expect(median([300, 100, 200])).toBe(200);
  expect(median([100, 200, 300, 400])).toBe(250);
});

test("a 522 only means a Cloudflare error when Cloudflare sent it", () => {
  expect(titles(page(522, { server: "cloudflare" }))).toContain("Error 522");
  expect(titles(page(522))).toContain("Server error 522");
});

test("separates a slow site from one slow request", () => {
  expect(titles(page(200), [900, 1000, 1100])).toContain("Slow first response");
  expect(titles(page(200), [100, 120, 2000])).toContain("Uneven response times");
  expect(titles(page(200), [100, 120, 130])).toContain("Quick first response");
});

test("a security challenge is not reported as an outage", () => {
  const found = analyze(dns, page(403, { "cf-ray": "1", "cf-mitigated": "challenge" }), []);
  expect(found.map((f) => f.title)).toContain("A security challenge was shown");
  expect(found.some((f) => f.severity === "critical")).toBe(false);
});

test("private addresses", () => {
  for (const ip of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.31.0.1", "192.168.0.1", "100.64.0.1", "::1", "fd00::1", "fe80::1"]) expect(isPrivateAddress(ip), ip).toBe(true);
  for (const ip of ["1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
});
